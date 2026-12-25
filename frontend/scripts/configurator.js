/* ================================
   JAIFORE — CONFIGURATOR
   scripts/configurator.js
   ================================ */

const API = window.JAIFORE_API;

// ── MOCKUPS ──────────────────────────────────────────
const MOCKUPS = {
  male:   { front: '', back: '' },
  female: { front: '', back: '' },
};

// ── PRINT ZONES (as % of canvas) ────────────────────
const PRINT_ZONES = {
  front: { top: '22%', left: '25%', width: '50%', height: '30%' },
  back:  { top: '18%', left: '20%', width: '60%', height: '38%' },
  side:  { top: '30%', left: '30%', width: '40%', height: '25%' }, // caps (side view)
};

// The second view keeps the 'back' key internally (designsByView, saved
// drafts and carts); a product with second_view 'side' just shows it as Side.
function zoneFor(view) {
  const own = ownZone(view);
  if (own) {
    const pct = n => `${n * 100}%`;
    return { top: pct(own.top), left: pct(own.left), width: pct(own.width), height: pct(own.height) };
  }
  return (view === 'back' && product?.second_view === 'side') ? PRINT_ZONES.side : PRINT_ZONES[view];
}

// A product's own print area for the photo on screen: the box Claude found
// on that mockup when the admin saved it (backend/printZones.js). Null when
// the product has none, or it was found on a different photo.
function ownZone(view = currentView, gender = currentGender || 'male') {
  const z = product?.print_zones?.[`${view}_${gender}`];
  return z && z.url === MOCKUPS[gender]?.[view] ? z : null;
}

// View button names per print target. Keep in sync with TARGETS in backend/printZones.js.
const TARGET_LABELS = {
  top_front: 'Front', top_back: 'Back', bag: 'Bag', leg_left: 'Left leg',
  leg_right: 'Right leg', beanie: 'Front', cup: 'Front',
};

// ── STATE ───────────────────────────────────────────
let product           = null;
let currentView       = 'front';
let currentGender     = null;

const designsByView = {
  male_front:   [],
  male_back:    [],
  female_front: [],
  female_back:  [],
};

let selectedDesign    = null;
let undoStack         = [];
let redoStack         = [];
let selectedSize      = null;
let printPricing      = [];
// The last print size the customer picked. Every design carries its own
// `printSize`; new designs start with this one so a second design doesn't
// need a second tap, and they can still change it per design.
let lastPrintSize     = null;
let cheapestPrice     = 1;
let uploadFee         = 0.50;
// At most 2 designs in total on a garment (front or back, any mix).
// Keep in sync with MAX_DESIGNS_PER_LINE in backend/pricing.js.
const MAX_DESIGNS     = 2;

// ── DESIGN HELPERS ───────────────────────────────────
function allDesigns() { return Object.values(designsByView).flat(); }

// Plain data for a design (no DOM element) — drafts, undo/redo, cart and wishlist all use this
function serializeDesign(d) {
  return {
    id: d.id, src: d.src, name: d.name, price: d.price,
    viewKey: d.viewKey, x: d.x, y: d.y, w: d.w, h: d.h,
    printSize: d.printSize || null
  };
}

// One design costs its own fee (0 for catalog art, the upload fee for uploads)
// plus the price of the print size chosen for that design.
function designPrice(d) {
  return (d.price || 0) + (d.printSize ? parseFloat(d.printSize.price) || 0 : 0);
}

function unitTotal() {
  return parseFloat(product?.price || 0) + allDesigns().reduce((sum, d) => sum + designPrice(d), 0);
}

function designsMissingSize() { return allDesigns().filter(d => !d.printSize); }

function sizeBadge(ps) {
  return ps?.size_label ? ps.size_label.charAt(0).toUpperCase() : '?';
}

// item 18 — quantity for the whole configured garment. All designs + print
// fees scale together as N identical physical shirts (product decision:
// "whole bundle x qty" — each unit is a fully printed, separate shirt).
let quantity          = 1;
const MIN_QUANTITY    = 1;

// ── ZOOM ─────────────────────────────────────────────
let zoomLevel   = 1;
const ZOOM_STEP = 0.25;
const ZOOM_MIN  = 0.5;
const ZOOM_MAX  = 3;

// item 20 — draft persistence, so an in-progress design survives navigating
// away and back within a 45-minute window. Single GLOBAL draft (not
// per-product) — product decision. Stored in localStorage since this is
// pre-cart state, nothing to send to a backend for.
const DRAFT_KEY          = 'jaifore_configurator_draft';
const DRAFT_EXPIRY_MS    = 45 * 60 * 1000; // 45 minutes

function saveDraft() {
  try {
    localStorage.setItem(DRAFT_KEY, JSON.stringify({
      productId:      productId,
      currentGender:  currentGender,
      currentView:    currentView,
      designsByView:  serializeDesignsByView(),
      lastActivity:   Date.now(),
    }));
  } catch (e) {
    console.error('[draft] Failed to save:', e.message);
  }
}

// Design objects normally hold a live DOM element reference (`el`), which
// can't survive JSON serialization — strip it out for storage, the same way
// saveToUndo()'s snapshots already do for the undo/redo stack.
function serializeDesignsByView() {
  const out = {};
  for (const key of Object.keys(designsByView)) {
    out[key] = designsByView[key].map(d => (serializeDesign(d)));
  }
  return out;
}

function loadDraft() {
  try {
    const raw = localStorage.getItem(DRAFT_KEY);
    if (!raw) return null;
    const draft = JSON.parse(raw);
    if (!draft.lastActivity || (Date.now() - draft.lastActivity) > DRAFT_EXPIRY_MS) {
      clearDraft(); // stale — clean it up rather than leave dead data sitting around
      return null;
    }
    return draft;
  } catch (e) {
    console.error('[draft] Failed to load:', e.message);
    return null;
  }
}

function clearDraft() {
  try {
    localStorage.removeItem(DRAFT_KEY);
  } catch (e) {
    console.error('[draft] Failed to clear:', e.message);
  }
}

// Rebuilds designsByView + DOM layers from a saved draft's plain data,
// mirroring restoreSnapshot()'s approach for the undo/redo stack (same
// reasoning: designs need real DOM elements + drag/resize handlers wired
// back up, not just the plain data restored).
function restoreDraftDesigns(draftDesignsByView, draftGender) {
  const container = document.getElementById('canvasContainer');
  for (const key of Object.keys(draftDesignsByView)) {
    const list = draftDesignsByView[key];
    designsByView[key] = [];
    list.forEach(d => {
      const el = document.createElement('div');
      el.className     = 'design-layer';
      el.style.cssText = `left:${d.x}px;top:${d.y}px;width:${d.w}px;height:${d.h}px;`;
      el.innerHTML = `
        <img src="${jfWeb(d.src)}" alt="${d.name}" draggable="false" decoding="async"/>
        <div class="resize-handle"></div>
      `;
      const design = { ...d, el };

      // Only the currently-active gender/view combo should be visible on
      // load — everything else stays in memory but hidden, same convention
      // setView()/restoreSnapshot() already use elsewhere in this file.
      if (key !== `${draftGender || 'male'}_${currentView}`) {
        el.style.display = 'none';
      }

      designsByView[key].push(design);
      makeDraggable(el, design);
      makeResizable(el, design);
      el.addEventListener('pointerdown', (e) => {
        if (e.target.classList.contains('resize-handle')) return;
        selectDesign(design);
      });
      container.appendChild(el);
    });
  }
  lastPrintSize = allDesigns().map(d => d.printSize).filter(Boolean).pop() || lastPrintSize;
}

// ── RECENTLY VIEWED (item 20) ────────────────────────
// Same implementation as services.js/category.js — see those files for the
// fuller reasoning on why this is engagement-only, not render-based.
// configurator.js has exactly one call site for this: right after init()
// confirms a real product loaded, since simply landing on this page with a
// valid ?product= param already IS the engagement (there's no separate
// "card" to click first, unlike the grid pages).
function recordProductView(productId) {
  const token = localStorage.getItem('jaifore_token');
  if (!token) return;
  fetch(`${API}/api/recently-viewed`, {
    method:  'POST',
    headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${token}` },
    body:    JSON.stringify({ productId })
  }).catch(() => { /* silent — fire-and-forget instrumentation */ });
}

// ── HELPERS ─────────────────────────────────────────
function viewKey() {
  return `${currentGender || 'male'}_${currentView}`;
}
function currentDesigns() {
  return designsByView[viewKey()];
}

// ── INIT ────────────────────────────────────────────
const params    = new URLSearchParams(window.location.search);
const productId = params.get('product');

async function init() {
  if (!productId) {
    document.getElementById('studioProductName').textContent = 'No product selected.';
    document.getElementById('studioMsg').textContent = 'Please select a product from the services page.';
    return;
  }

  try {
    [product, printPricing] = await Promise.all([
      fetchJson(`${API}/api/products/${productId}`),
      fetchJson(`${API}/api/print-pricing`)
    ]);

    // item 20 — recording the view here, right after the product is
    // confirmed to have actually loaded (not at the top of init(), before
    // we know productId resolved to something real). Matches services.js/
    // category.js's rule: engagement, not mere page-existence.
    recordProductView(product.id);
    try { window.JFTrack && window.JFTrack.viewContent({ id: product.id, name: product.name, price: product.price, category: product.category }); } catch (e) { /* tracking must never break the page */ }

    document.getElementById('studioProductName').textContent = product.name;
    document.getElementById('panelMerchName').textContent    = product.name;
    document.getElementById('panelMerchPrice').textContent   = formatPrice(product.price);
    document.title = `Design — ${product.name} | Jai'fore`;

    if (printPricing.length) {
      cheapestPrice = Math.min(...printPricing.map(p => parseFloat(p.price)));
      uploadFee     = parseFloat((cheapestPrice / 2).toFixed(2));
    }

    // A product can limit its print sizes (caps and cups offer one). The
    // upload fee above still uses the cheapest size overall, as checkout does.
    const allowedIds = (product.print_sizes || []).map(s => s.id);
    if (allowedIds.length) {
      printPricing = printPricing.filter(p => allowedIds.includes(p.id));
      if (printPricing.length === 1) lastPrintSize = printPricing[0];
    }
    applyStudioOptions();

    renderPrintSizes();

    MOCKUPS.male.front   = product.front_male   || product.image_url || '';
    MOCKUPS.male.back    = product.back_male    || product.image_url || '';
    MOCKUPS.female.front = product.front_female || product.image_url || '';
    MOCKUPS.female.back  = product.back_female  || product.image_url || '';

    // item 19 — a wishlist resume takes priority over the item 20 draft
    // flow entirely: arriving here via ?wishlist=<id> is an explicit,
    // deliberate action (clicking Move to Cart on the wishlist page), so
    // there's nothing to prompt about the way there is with an incidental
    // leftover draft. Falls through to the normal draft/gender-modal flow
    // if no wishlist param is present, or if the fetch fails for any reason.
    const wishlistId = params.get('wishlist');
    let resumedFromWishlist = false;

    if (wishlistId) {
      resumedFromWishlist = await tryResumeFromWishlist(wishlistId);
    }

    if (!resumedFromWishlist) {
      // item 20 — check for an existing draft BEFORE showing the gender modal,
      // since the prompt (if needed) must appear on load, ahead of anything else.
      const draft = loadDraft();

      if (draft && String(draft.productId) === String(productId)) {
        // Same product as the draft — restore directly, no prompt needed at all.
        // ORDER MATTERS: currentGender/currentView must be set from the draft
        // BEFORE selectGender() runs below. selectGender() calls setView(),
        // which only hides/shows designs when viewKey() changes between calls
        // (prevKey !== nextKey) — since these two globals already match the
        // draft's values by the time selectGender() re-sets them to the same
        // thing, prevKey === nextKey, so the just-restored designs correctly
        // stay visible instead of being hidden by that visibility-toggle logic.
        currentGender = draft.currentGender;
        currentView   = draft.currentView;
        restoreDraftDesigns(draft.designsByView, draft.currentGender);
        selectGender(draft.currentGender); // sets active toggle state + calls setView()
      } else if (draft) {
        // Draft belongs to a DIFFERENT product — ask before doing anything else.
        showDraftPromptModal(
          draft,
          () => {
            // Continue: redirect to the draft's own product. That reload will
            // hit the "same product" branch above and restore cleanly.
            window.location.href = `configurator.html?product=${draft.productId}`;
          },
          () => {
            // Start fresh: discard the old draft, proceed normally for THIS product.
            clearDraft();
            showGenderModal();
          }
        );
      } else {
        // No draft at all — completely normal flow. The garment rail passes
        // ?gender= so switching garments doesn't ask again.
        const wanted = params.get('gender');
        if (wanted === 'male' || wanted === 'female') selectGender(wanted);
        else showGenderModal();
      }
    }

  } catch (err) {
    console.error('Init error:', err);
    showError('studioProductName', friendlyError(err), () => window.location.reload());
  }

  updateTotal();
  loadGraphicDesigns();
  updateSlots();
  updateUndoRedoBtns();
  updateQuantityUI();
}

// ── RESUME FROM WISHLIST (item 19) ────────────────────
// Rehydrates a saved wishlist item back into the configurator. Reuses
// restoreDraftDesigns() (built for item 20's draft system) since the shape
// needed is identical: a designsByView-keyed object of plain design data
// that needs real DOM elements + drag/resize handlers wired back up. Also
// restores selectedSize / per-design printSize / notes / gender, none of
// which the draft system needed to touch (a draft is pre-cart, so it never
// captured print size or garment size — only in-progress canvas state).
async function tryResumeFromWishlist(wishlistId) {
  const token = localStorage.getItem('jaifore_token');
  if (!token) return false; // not logged in — nothing to resume, fall through normally

  try {
    const res = await fetch(`${API}/api/wishlist`, {
      headers: { 'Authorization': `Bearer ${token}` }
    });
    if (!res.ok) return false;

    const items = await res.json();
    const item  = items.find(i => String(i.id) === String(wishlistId));
    if (!item || !item.config_signature) return false; // plain products have nothing to rehydrate

    const data = item.snapshot_data;
    if (!data.customDesigns?.length) return false;

    currentGender = data.gender || 'male';
    currentView   = 'front';

    // Rebuild a designsByView-shaped object from the flat customDesigns
    // list, keyed the same way addDesign()/restoreDraftDesigns() expect —
    // each design already carries its own viewKey from when it was saved.
    const rebuilt = { male_front: [], male_back: [], female_front: [], female_back: [] };
    data.customDesigns.forEach(d => {
      const key = d.viewKey || `${currentGender}_front`;
      if (!rebuilt[key]) rebuilt[key] = [];
      // Older saves carried one line-level print size — hand it to designs without their own
      rebuilt[key].push({ ...d, id: d.id || Date.now() + Math.random(), printSize: d.printSize || data.printSize || null });
    });

    restoreDraftDesigns(rebuilt, currentGender);
    selectGender(currentGender);

    // Restore the panel selections a draft never needed to carry.
    if (data.selectedSize) {
      selectedSize = data.selectedSize;
      document.querySelectorAll('.sz-btn').forEach(b => {
        b.classList.toggle('selected', b.dataset.size === data.selectedSize);
      });
    }
    // restoreDraftDesigns() above already set lastPrintSize from the designs;
    // an old save's line-level size is the fallback when none had their own.
    if (data.printSize && !lastPrintSize) lastPrintSize = data.printSize;
    syncPrintSizePicker();
    if (data.notes) {
      document.getElementById('designNotes').value = data.notes;
    }

    showMsg('Picked up your saved design — review and add to cart when ready.');
    return true;
  } catch (e) {
    console.error('[wishlist] resume failed:', e.message);
    return false;
  }
}

// ── DRAFT CONTINUE/RESTART MODAL (item 20) ───────────
// Shown on page load ONLY when a fresh (non-expired) draft exists for a
// DIFFERENT product than the one currently being opened. Fires before the
// gender modal or any product setup, per product decision ("on page load").
function showDraftPromptModal(draft, onContinue, onStartFresh) {
  const existing = document.getElementById('draftPromptModal');
  if (existing) existing.remove();

  const overlay = document.createElement('div');
  overlay.id = 'draftPromptModal';
  overlay.innerHTML = `
    <div class="gender-modal-box">
      <div class="gender-modal-title">Continue your last design?</div>
      <div class="gender-modal-sub">You have an unfinished design on another product. Pick up where you left off, or start fresh here.</div>
      <div class="gender-modal-options">
        <button class="gender-opt" data-choice="continue">
          <span class="gender-icon">↩</span>
          <span class="gender-label">Continue Draft</span>
        </button>
        <button class="gender-opt" data-choice="fresh">
          <span class="gender-icon">✕</span>
          <span class="gender-label">Start Fresh</span>
        </button>
      </div>
    </div>
  `;

  overlay.querySelectorAll('.gender-opt').forEach(btn => {
    btn.addEventListener('click', () => {
      const choice = btn.dataset.choice;
      overlay.classList.add('fade-out');
      setTimeout(() => {
        overlay.remove();
        if (choice === 'continue') onContinue(draft);
        else onStartFresh();
      }, 300);
    });
  });

  document.body.appendChild(overlay);
  requestAnimationFrame(() => overlay.classList.add('visible'));
}

// ── GENDER MODAL ─────────────────────────────────────
function showGenderModal() {
  const existing = document.getElementById('genderModal');
  if (existing) existing.remove();

  const overlay = document.createElement('div');
  overlay.id = 'genderModal';
  overlay.innerHTML = `
    <div class="gender-modal-box">
      <div class="gender-modal-title">Who are you designing for?</div>
      <div class="gender-modal-sub">Choose a view to start designing on</div>
      <div class="gender-modal-options">
        <button class="gender-opt" data-gender="male">
          <span class="gender-icon">👨</span>
          <span class="gender-label">Male</span>
        </button>
        <button class="gender-opt" data-gender="female">
          <span class="gender-icon">👩</span>
          <span class="gender-label">Female</span>
        </button>
      </div>
    </div>
  `;

  overlay.querySelectorAll('.gender-opt').forEach(btn => {
    btn.addEventListener('click', () => {
      selectGender(btn.dataset.gender);
      overlay.classList.add('fade-out');
      setTimeout(() => overlay.remove(), 300);
    });
  });

  document.body.appendChild(overlay);
  requestAnimationFrame(() => overlay.classList.add('visible'));
}

// ── PER-PRODUCT STUDIO OPTIONS ───────────────────────
// second_view: 'back' (default), 'side' (caps) or 'none' (cups, bags).
// one_size: swap the XS-XXL picker for a fixed "One Size".
function applyStudioOptions() {
  if (product.ready_made) {
    location.replace('category.html?cat=apparel');
    return;
  }
  const secondBtn = document.querySelector('.view-btn[data-view="back"]');
  if (secondBtn) {
    if (product.second_view === 'none') secondBtn.hidden = true;
    else if (product.second_view === 'side') secondBtn.textContent = 'Side';
  }
  // Named print targets ("Left leg", "Bag"...) label the view buttons.
  const targets = product.print_targets || {};
  const frontBtn = document.querySelector('.view-btn[data-view="front"]');
  if (frontBtn && TARGET_LABELS[targets.front]) frontBtn.textContent = TARGET_LABELS[targets.front];
  if (secondBtn && TARGET_LABELS[targets.back]) secondBtn.textContent = TARGET_LABELS[targets.back];

  if (product.one_size) {
    selectedSize = 'One Size';
    const row = document.querySelector('.size-row');
    const section = row?.closest('.panel-section');
    if (section) {
      section.querySelector('.size-guide-link')?.remove();
      row.innerHTML = '<button class="sz-btn selected" type="button" disabled>One Size</button>';
    }
  }
}

// ── SELECT GENDER ─────────────────────────────────────
function selectGender(gender) {
  currentGender = gender;
  document.querySelectorAll('.gender-btn').forEach(b => {
    b.classList.toggle('active', b.dataset.gender === gender);
  });
  setView(currentView);
}

// ── RENDER PRINT SIZES ────────────────────────────────
function renderPrintSizes() {
  const wrap = document.getElementById('printSizeRow');
  if (!wrap) return;
  wrap.innerHTML = '';

  printPricing.forEach(p => {
    const btn = document.createElement('button');
    btn.className     = 'print-size-btn';
    btn.dataset.id    = p.id;
    btn.dataset.price = p.price;
    btn.innerHTML = `
      <span class="ps-label">${p.size_label}</span>
      <span class="ps-dim">${p.dimensions}</span>
      <span class="ps-price">+${formatPrice(parseFloat(p.price))}</span>
    `;
    btn.addEventListener('click', () => {
      lastPrintSize = p;
      // With a design selected the pick applies to THAT design only;
      // with none selected it is just the default for the next design added.
      if (selectedDesign) {
        saveToUndo();
        selectedDesign.printSize = p;
      }
      updateSlots();
      updateTotal();
      saveDraft();
    });
    wrap.appendChild(btn);
  });
  syncPrintSizePicker();
}

// Highlights the size of the selected design (or the default for new designs)
// and updates the hint + "Apply to all" button next to the picker.
function syncPrintSizePicker() {
  const shown = selectedDesign ? selectedDesign.printSize : lastPrintSize;
  document.querySelectorAll('.print-size-btn').forEach(b => {
    b.classList.toggle('selected', !!shown && String(b.dataset.id) === String(shown.id));
  });

  const hint = document.getElementById('printSizeHint');
  if (hint) {
    hint.textContent = selectedDesign
      ? `Size for "${selectedDesign.name}"${selectedDesign.printSize ? '' : ' — not chosen yet'}`
      : 'Select a design to set its own size. New designs start with your last choice.';
  }

  const applyAll = document.getElementById('applySizeAllBtn');
  if (applyAll) applyAll.disabled = allDesigns().length < 2 || !(selectedDesign?.printSize || lastPrintSize);
}

document.getElementById('applySizeAllBtn')?.addEventListener('click', () => {
  const size = selectedDesign?.printSize || lastPrintSize;
  if (!size) return;
  allDesigns().forEach(d => { d.printSize = size; });
  lastPrintSize = size;
  updateSlots();
  updateTotal();
  saveDraft();
  showMsg(`${size.size_label} applied to all designs.`);
});

// ── SET VIEW ─────────────────────────────────────────
function setView(view) {
  const prevKey = viewKey();
  currentView   = view;
  const nextKey = viewKey();

  const gender = currentGender || 'male';
  const mockup = document.getElementById('merchMockup');
  const src    = MOCKUPS[gender][view] || '';

  mockup.style.opacity = '0';
  setTimeout(() => {
    const sameSrc = mockup.getAttribute('src') === jfWeb(src);
    mockup.src           = jfWeb(src);
    mockup.style.opacity = '1';
    // Two views can share one scene photo (e.g. left leg / right leg), which
    // fires no new load event, so re-frame here.
    if (sameSrc && mockup.complete) refitView();
  }, 200);

  const zone = document.getElementById('printZone');
  if (zone) {
    const z = zoneFor(view);
    zone.style.top    = z.top;
    zone.style.left   = z.left;
    zone.style.width  = z.width;
    zone.style.height = z.height;
  }

  if (prevKey !== nextKey) {
    (designsByView[prevKey] || []).forEach(d => { d.el.style.display = 'none'; });
    (designsByView[nextKey] || []).forEach(d => { d.el.style.display = ''; });
  }

  selectedDesign = null;
  designs_deselect_all();
  updateSlots();
  updateTotal();
  updatePrintZoneVisibility();
}

function designs_deselect_all() {
  Object.values(designsByView).forEach(arr => {
    arr.forEach(d => d.el.classList.remove('selected'));
  });
}

function updatePrintZoneVisibility() {
  const zone = document.getElementById('printZone');
  if (!zone) return;
  zone.style.transition = 'opacity 0.4s ease';
  zone.style.opacity    = currentDesigns().length > 0 ? '0' : '1';
}

// ── SIDE TOGGLE ──────────────────────────────────────
document.querySelectorAll('.view-btn').forEach(btn => {
  btn.addEventListener('click', () => {
    document.querySelectorAll('.view-btn').forEach(b => b.classList.remove('active'));
    btn.classList.add('active');
    setView(btn.dataset.view);
  });
});

// ── GENDER TOGGLE ────────────────────────────────────
document.addEventListener('DOMContentLoaded', () => {
  document.querySelectorAll('.gender-btn').forEach(btn => {
    btn.addEventListener('click', () => selectGender(btn.dataset.gender));
  });
});

// ── DESELECT ON CANVAS BACKGROUND CLICK ─────────────
document.getElementById('canvasContainer').addEventListener('pointerdown', (e) => {
  if (
    e.target.id === 'canvasContainer' ||
    e.target.id === 'merchMockup'     ||
    e.target.id === 'printZone'
  ) {
    selectedDesign = null;
    designs_deselect_all();
    updateSlots();
  }
});

// ── LOAD GRAPHIC DESIGNS ─────────────────────────────
// The picker used to fetch and draw all ~141 designs at full size. Now:
// one slim request (cached for the session), 24 thumbnails at a time with
// lazy images, search, and "more" via scroll (or the Load more button).
const GD_PAGE      = 24;
const GD_CACHE_KEY = 'jaifore_gd_list_v1';
const GD_CACHE_MS  = 10 * 60 * 1000;

let gdAll = [], gdFiltered = [], gdShown = 0, gdObserver = null, gdSearchTimer = null;

function gdEsc(value) {
  return String(value ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

// Slim list from the API (fields=lite once the backend supports it; an older
// backend just ignores the parameter, and a failing lite request falls back
// to the plain one), cached in sessionStorage.
async function fetchDesignList() {
  try {
    const cached = JSON.parse(sessionStorage.getItem(GD_CACHE_KEY) || 'null');
    if (cached && Date.now() - cached.t < GD_CACHE_MS && Array.isArray(cached.list)) return cached.list;
  } catch { /* unreadable cache — refetch */ }

  const base = `${API}/api/products?category=Graphic%20Design`;
  let data;
  try {
    data = await fetchJson(`${base}&fields=lite`);
  } catch (err) {
    if (err.message === 'timeout' || err instanceof TypeError) throw err; // unreachable — don't retry
    data = await fetchJson(base);
  }

  const list = (Array.isArray(data) ? data : []).map(p => ({
    id: p.id, name: p.name, image_url: p.image_url, thumb_url: p.thumb_url || null
  }));
  try { sessionStorage.setItem(GD_CACHE_KEY, JSON.stringify({ t: Date.now(), list })); } catch { /* storage full — fine */ }
  return list;
}

function renderDesignPage() {
  const grid     = document.getElementById('graphicGrid');
  const moreBtn  = document.getElementById('gdLoadMore');
  const slice    = gdFiltered.slice(gdShown, gdShown + GD_PAGE);

  slice.forEach(gd => {
    const item = document.createElement('div');
    item.className = 'gd-item';
    const thumb = jfThumb(gd.thumb_url || gd.image_url);
    item.innerHTML = thumb
      ? `<img src="${gdEsc(thumb)}" alt="${gdEsc(gd.name)}" width="120" height="120" loading="lazy" decoding="async"/>
         <div class="gd-name">${gdEsc(gd.name)}</div>`
      : `<div class="gd-placeholder">🎨</div>
         <div class="gd-name">${gdEsc(gd.name)}</div>`;

    // The full-size image is only used once a design is actually placed on the garment
    item.addEventListener('click', () => addDesign(gd.image_url || null, gd.name, 0));
    grid.appendChild(item);
  });

  gdShown += slice.length;
  if (moreBtn) moreBtn.hidden = gdShown >= gdFiltered.length;
}

function applyDesignSearch() {
  const term = (document.getElementById('gdSearch')?.value || '').trim().toLowerCase();
  gdFiltered = term ? gdAll.filter(d => (d.name || '').toLowerCase().includes(term)) : gdAll.slice();
  gdShown = 0;

  const grid = document.getElementById('graphicGrid');
  grid.innerHTML = '';
  if (!gdFiltered.length) {
    grid.innerHTML = `<div style="grid-column:1/-1;color:#888;font-size:0.8rem">No designs match "${gdEsc(term)}".</div>`;
    document.getElementById('gdLoadMore').hidden = true;
    window.dispatchEvent(new Event('jaifore:designs'));
    return;
  }
  renderDesignPage();
  window.dispatchEvent(new Event('jaifore:designs')); // the graphics drum rebuilds from gdFiltered
}

async function loadGraphicDesigns() {
  const grid = document.getElementById('graphicGrid');
  grid.innerHTML = Array(6).fill('<div class="skel skel-img"></div>').join('');
  document.getElementById('gdLoadMore').hidden = true;

  try {
    gdAll = await fetchDesignList();

    if (!gdAll.length) {
      grid.innerHTML = `<div style="grid-column:1/-1;color:#888;font-size:0.8rem">No graphic designs available yet.</div>`;
      return;
    }

    document.querySelector('.upload-text').innerHTML =
      `Click to upload<br/><span>PNG, JPG, SVG — max 5MB</span><br/>
       <span style="color:#8932bb;font-weight:600">Print fee: ${formatPrice(uploadFee)}</span>`;

    applyDesignSearch();

    // Scrolling the sentinel into view loads the next 24
    if (gdObserver) gdObserver.disconnect();
    if ('IntersectionObserver' in window) {
      gdObserver = new IntersectionObserver(entries => {
        if (entries[0].isIntersecting && gdShown < gdFiltered.length) renderDesignPage();
      }, { rootMargin: '200px' });
      gdObserver.observe(document.getElementById('gdSentinel'));
    }
  } catch (err) {
    showError(grid, friendlyError(err), loadGraphicDesigns);
  }
}

document.getElementById('gdSearch')?.addEventListener('input', () => {
  clearTimeout(gdSearchTimer);
  gdSearchTimer = setTimeout(() => { if (gdAll.length) applyDesignSearch(); }, 250);
});
document.getElementById('gdLoadMore')?.addEventListener('click', renderDesignPage);

// ── ADD DESIGN ───────────────────────────────────────
function addDesign(src, name, price = 0) {
  if (allDesigns().length >= MAX_DESIGNS) { showMsg(`Maximum ${MAX_DESIGNS} designs per garment (front and back combined).`); return; }
  if (!src) { showMsg('This design has no image yet.'); return; }

  saveToUndo();

  const container = document.getElementById('canvasContainer');
  const cw = container.offsetWidth;
  const ch = container.offsetHeight;

  const zone  = zoneFor(currentView);
  const zLeft = parseFloat(zone.left)   / 100 * cw;
  const zTop  = parseFloat(zone.top)    / 100 * ch;
  const zW    = parseFloat(zone.width)  / 100 * cw;
  const zH    = parseFloat(zone.height) / 100 * ch;

  const w = Math.round(zW * 0.5);
  const h = Math.round(zH * 0.5);
  const x = Math.round(zLeft + (zW - w) / 2);
  const y = Math.round(zTop  + (zH - h) / 2);

  const el = document.createElement('div');
  el.className = 'design-layer';
  el.style.cssText = `left:${x}px;top:${y}px;width:${w}px;height:${h}px;`;
  el.innerHTML = `
    <img src="${jfWeb(src)}" alt="${name}" draggable="false" decoding="async"/>
    <div class="resize-handle"></div>
  `;

  const id     = Date.now();
  const design = { id, src, name, price, viewKey: viewKey(), el, x, y, w, h, printSize: lastPrintSize };

  designsByView[viewKey()].push(design);
  makeDraggable(el, design);
  makeResizable(el, design);

  el.addEventListener('pointerdown', (e) => {
    if (e.target.classList.contains('resize-handle')) return;
    selectDesign(design);
  });

  container.appendChild(el);
  selectDesign(design);
  updateSlots();
  updateTotal();
  updatePrintZoneVisibility();
  updateUndoRedoBtns();
  saveDraft();
  showMsg('');
}

function selectDesign(design) {
  designs_deselect_all();
  selectedDesign = design;
  if (design) design.el.classList.add('selected');
  updateSlots(); // re-marks the selected slot and re-syncs the print size picker
}

// ── DRAG ─────────────────────────────────────────────
function makeDraggable(el, design) {
  el.addEventListener('pointerdown', (e) => {
    if (e.target.classList.contains('resize-handle')) return;
    e.preventDefault();
    const startX = e.clientX, startY = e.clientY;
    const startL = design.x,  startT = design.y;
    const container = document.getElementById('canvasContainer');
    const cw = container.offsetWidth, ch = container.offsetHeight;
    let moved = false;

    function onMove(e) {
      moved = true;
      // Pointer moves in screen pixels; the canvas is scaled by zoomLevel.
      // Products with their own print area keep designs inside it.
      const b = ownZoneBox() || { x: 0, y: 0, w: cw, h: ch };
      design.x = Math.max(b.x, Math.min(b.x + b.w - design.w, startL + (e.clientX - startX) / zoomLevel));
      design.y = Math.max(b.y, Math.min(b.y + b.h - design.h, startT + (e.clientY - startY) / zoomLevel));
      el.style.left = design.x + 'px';
      el.style.top  = design.y + 'px';
    }
    function onUp() {
      document.removeEventListener('pointermove', onMove);
      document.removeEventListener('pointerup',   onUp);
      if (moved) saveToUndo();
    }
    document.addEventListener('pointermove', onMove);
    document.addEventListener('pointerup',   onUp);
  });
}

// ── RESIZE ───────────────────────────────────────────
function makeResizable(el, design) {
  const handle = el.querySelector('.resize-handle');
  handle.addEventListener('pointerdown', (e) => {
    e.preventDefault(); e.stopPropagation();
    const startX = e.clientX, startY = e.clientY;
    const startW = design.w,  startH = design.h;

    function onMove(e) {
      design.w = Math.max(40, startW + (e.clientX - startX) / zoomLevel);
      design.h = Math.max(40, startH + (e.clientY - startY) / zoomLevel);
      const b = ownZoneBox();
      if (b) {
        design.w = Math.max(20, Math.min(design.w, b.x + b.w - design.x));
        design.h = Math.max(20, Math.min(design.h, b.y + b.h - design.y));
      }
      el.style.width  = design.w + 'px';
      el.style.height = design.h + 'px';
    }
    function onUp() {
      document.removeEventListener('pointermove', onMove);
      document.removeEventListener('pointerup',   onUp);
      saveToUndo();
    }
    document.addEventListener('pointermove', onMove);
    document.addEventListener('pointerup',   onUp);
  });
}

// ── UPDATE TOTAL ─────────────────────────────────────
// item 18: the whole bundle (merch + designs + print fees) now scales by
// quantity — "5 separate shirts, each fully printed" per product decision,
// not just the garment price scaling while print/design fees stay flat.
function updateTotal() {
  // base garment + Σ(design fee + that design's own print price), then x quantity
  const total = unitTotal() * quantity;

  document.getElementById('cartBtnPrice').textContent = formatPrice(total);
}

// ── QUANTITY (item 18) ───────────────────────────────
// Stepper (-/+) with an editable number input in between, per product
// decision. No upper cap requested — only enforces a floor of MIN_QUANTITY
// (can't go to 0 or negative). Typing a non-numeric or sub-minimum value
// snaps back to the minimum rather than silently accepting bad input.
function updateQuantityUI() {
  const input = document.getElementById('quantityInput');
  if (input) input.value = quantity;

  const minusBtn = document.getElementById('qtyMinusBtn');
  if (minusBtn) minusBtn.disabled = quantity <= MIN_QUANTITY;
}

function setQuantity(newQty) {
  const parsed = parseInt(newQty, 10);
  quantity = (isNaN(parsed) || parsed < MIN_QUANTITY) ? MIN_QUANTITY : parsed;
  updateQuantityUI();
  updateTotal();
}

document.getElementById('qtyMinusBtn')?.addEventListener('click', () => {
  setQuantity(quantity - 1);
});

document.getElementById('qtyPlusBtn')?.addEventListener('click', () => {
  setQuantity(quantity + 1);
});

document.getElementById('quantityInput')?.addEventListener('change', (e) => {
  setQuantity(e.target.value);
});

// ── SLOTS ─────────────────────────────────────────────
function updateSlots() {
  const wrap = document.getElementById('designSlots');
  wrap.innerHTML = '';
  const cd = currentDesigns();
  document.getElementById('designCount').textContent = `${allDesigns().length} / ${MAX_DESIGNS}`;

  for (let i = 0; i < MAX_DESIGNS; i++) {
    const slot = document.createElement('div');
    slot.className = 'design-slot' + (cd[i] ? ' filled' : '') + (cd[i] && selectedDesign?.id === cd[i].id ? ' selected' : '');
    if (cd[i]) {
      const d = cd[i];
      slot.innerHTML = `
        <img src="${jfThumb(d.src)}" alt="${d.name}" loading="lazy" decoding="async"/>
        <span class="slot-size${d.printSize ? '' : ' unset'}" title="${d.printSize ? d.printSize.size_label : 'Print size not chosen'}">${sizeBadge(d.printSize)}</span>
        <button class="slot-remove" data-id="${d.id}">✕</button>
      `;
      slot.querySelector('.slot-remove').addEventListener('click', (e) => { e.stopPropagation(); removeDesignById(d.id); });
      slot.addEventListener('click', () => { if (selectedDesign?.id !== d.id) selectDesign(d); });
    } else {
      slot.textContent = `${i + 1}`;
    }
    wrap.appendChild(slot);
  }
  syncPrintSizePicker();
}

// ── REMOVE ───────────────────────────────────────────
function removeDesignById(id) {
  saveToUndo();
  for (const key of Object.keys(designsByView)) {
    const idx = designsByView[key].findIndex(d => d.id === id);
    if (idx !== -1) {
      designsByView[key][idx].el.remove();
      designsByView[key].splice(idx, 1);
      if (selectedDesign?.id === id) selectedDesign = null;
      break;
    }
  }
  updateSlots();
  updateTotal();
  updatePrintZoneVisibility();
  updateUndoRedoBtns();
  saveDraft();
}

document.getElementById('removeBtn').addEventListener('click', () => {
  if (!selectedDesign) { showMsg('Select a design first.'); return; }
  removeDesignById(selectedDesign.id);
});

document.getElementById('clearBtn').addEventListener('click', () => {
  saveToUndo();
  currentDesigns().forEach(d => d.el.remove());
  designsByView[viewKey()] = [];
  selectedDesign = null;
  updateSlots();
  updateTotal();
  updatePrintZoneVisibility();
  updateUndoRedoBtns();
  saveDraft();
});

// ── UNDO / REDO ───────────────────────────────────────
function saveToUndo() {
  undoStack.push({
    key:      viewKey(),
    snapshot: currentDesigns().map(d => (serializeDesign(d)))
  });
  if (undoStack.length > 30) undoStack.shift();
  redoStack = [];
  updateUndoRedoBtns();
}

function restoreSnapshot(key, snapshot) {
  (designsByView[key] || []).forEach(d => d.el.remove());
  designsByView[key] = [];
  selectedDesign = null;

  const savedView   = currentView;
  const savedGender = currentGender;
  const parts       = key.split('_');
  currentGender     = parts[0];
  currentView       = parts[1];

  snapshot.forEach(d => {
    const container = document.getElementById('canvasContainer');
    const el = document.createElement('div');
    el.className     = 'design-layer';
    el.style.cssText = `left:${d.x}px;top:${d.y}px;width:${d.w}px;height:${d.h}px;`;
    el.innerHTML = `
      <img src="${jfWeb(d.src)}" alt="${d.name}" draggable="false" decoding="async"/>
      <div class="resize-handle"></div>
    `;
    const design = { ...d, el };

    if (key !== `${savedGender || 'male'}_${savedView}`) {
      el.style.display = 'none';
    }

    designsByView[key].push(design);
    makeDraggable(el, design);
    makeResizable(el, design);
    el.addEventListener('pointerdown', (e) => {
      if (e.target.classList.contains('resize-handle')) return;
      selectDesign(design);
    });
    container.appendChild(el);
  });

  currentGender = savedGender;
  currentView   = savedView;
}

document.getElementById('undoBtn').addEventListener('click', () => {
  if (!undoStack.length) { showMsg('Nothing to undo.'); return; }

  redoStack.push({
    key:      viewKey(),
    snapshot: currentDesigns().map(d => (serializeDesign(d)))
  });

  const { key, snapshot } = undoStack.pop();
  restoreSnapshot(key, snapshot);
  updateSlots(); updateTotal(); updatePrintZoneVisibility(); updateUndoRedoBtns();
  saveDraft();
  showMsg('');
});

document.getElementById('redoBtn').addEventListener('click', () => {
  if (!redoStack.length) { showMsg('Nothing to redo.'); return; }

  undoStack.push({
    key:      viewKey(),
    snapshot: currentDesigns().map(d => (serializeDesign(d)))
  });

  const { key, snapshot } = redoStack.pop();
  restoreSnapshot(key, snapshot);
  updateSlots(); updateTotal(); updatePrintZoneVisibility(); updateUndoRedoBtns();
  saveDraft();
  showMsg('');
});

function updateUndoRedoBtns() {
  const undoBtn = document.getElementById('undoBtn');
  const redoBtn = document.getElementById('redoBtn');
  if (undoBtn) undoBtn.disabled = undoStack.length === 0;
  if (redoBtn) redoBtn.disabled = redoStack.length === 0;
}

// ── UPLOAD ───────────────────────────────────────────
document.getElementById('uploadInput').addEventListener('change', (e) => {
  const file = e.target.files[0];
  if (!file) return;
  if (file.size > 5 * 1024 * 1024) { showMsg('File too large. Max 5MB.'); return; }
  const token = localStorage.getItem('jaifore_token');
  if (!token) { showMsg('Please log in to upload your own artwork.'); e.target.value = ''; return; }
  const reader = new FileReader();
  reader.onload = async (ev) => {
    showMsg('Uploading…');
    try {
      // Stored in Supabase Storage; the cart/checkout carry the short URL, not the image bytes.
      const res  = await fetch(`${API}/api/uploads`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${token}` },
        body: JSON.stringify({ dataUrl: ev.target.result, name: file.name })
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) { showMsg(data.error || 'Upload failed. Please try again.'); return; }
      showMsg('');
      addDesign(data.url, file.name, uploadFee);
    } catch {
      showMsg('Upload failed. Check your connection and try again.');
    }
  };
  reader.readAsDataURL(file);
  e.target.value = '';
});

// ── GARMENT SIZE — selection only, no image effect ───
document.querySelectorAll('.sz-btn').forEach(btn => {
  btn.addEventListener('click', () => {
    document.querySelectorAll('.sz-btn').forEach(b => b.classList.remove('selected'));
    btn.classList.add('selected');
    selectedSize = btn.dataset.size;
  });
});

// ── DESIGN PREVIEW (cart / wishlist thumbnail) ────────
// Draws the garment photo plus every design on it into a small JPEG, uploads it
// and returns its short URL. Any failure returns the fallback (the blank
// mockup), so adding to the cart is never blocked by this.
function loadCorsImage(src) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => resolve(img);
    img.onerror = reject;
    img.src = src;
  });
}

async function designedSnapshot(fallback) {
  try {
    const token = localStorage.getItem('jaifore_token');
    const container = document.getElementById('canvasContainer');
    const cw = container && container.offsetWidth, ch = container && container.offsetHeight;
    if (!token || !cw || !ch) return fallback;
    const gender = currentGender || 'male';
    // Prefer the front view; otherwise the first view of this garment that has designs.
    const view = (designsByView[`${gender}_front`] || []).length ? 'front'
      : ['back', 'side'].find(v => (designsByView[`${gender}_${v}`] || []).length);
    const mockupSrc = view && MOCKUPS[gender]?.[view];
    if (!mockupSrc) return fallback;

    const OUT_W = 600, k = OUT_W / cw;
    const canvas = document.createElement('canvas');
    canvas.width = OUT_W; canvas.height = Math.round(ch * k);
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(await loadCorsImage(jfWeb(mockupSrc)), 0, 0, canvas.width, canvas.height);
    for (const d of designsByView[`${gender}_${view}`]) {
      ctx.drawImage(await loadCorsImage(jfWeb(d.src)), d.x * k, d.y * k, d.w * k, d.h * k);
    }

    const res = await fetch(`${API}/api/uploads`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${token}` },
      body: JSON.stringify({ dataUrl: canvas.toDataURL('image/jpeg', 0.85), name: 'design-preview.jpg', kind: 'preview' })
    });
    const data = await res.json().catch(() => ({}));
    return res.ok && data.url ? data.url : fallback;
  } catch {
    return fallback; // tainted canvas, offline, quota... keep the blank mockup
  }
}

// ── ADD TO CART ───────────────────────────────────────
// item 18: quantity is fulfilled by calling addToCart() N times (Option A —
// no changes needed to cart.js's accumulation model). cart.js's existing
// `existing.qty += 1` logic naturally accumulates to the right count, and the
// item 18 config-signature fix in cart.js ensures these N calls always merge
// into ONE line (same designs/gender/printSize) rather than creating N
// separate lines or accidentally merging into an unrelated configuration.
document.getElementById('addToCartBtn').addEventListener('click', async () => {
  if (!selectedSize) { showMsg('Please select a garment size first.'); return; }

  if (!allDesigns().length) { showMsg('Add at least one design to your merch.'); return; }
  const unsized = designsMissingSize();
  if (unsized.length) { showMsg(`Please choose a print size for ${unsized.map(d => `"${d.name}"`).join(' and ')}.`); return; }

  const unitPrice    = unitTotal();

  // Use the mockup currently shown (front view of the selected gender) as the
  // cart/checkout thumbnail, so the customer sees their configured product,
  // not a blank icon.
  const gender          = currentGender || 'male';
  const addBtn = document.getElementById('addToCartBtn');
  if (addBtn.disabled) return; // a second click while the preview is being made
  addBtn.disabled = true;
  let snapshotImage;
  try { snapshotImage = await designedSnapshot(MOCKUPS[gender]?.front || product.image_url || ''); }
  finally { addBtn.disabled = false; }

  const cartProduct = {
    ...product,
    _id:           product.id,   // addToCart() in cart.js matches on _id — must align with product schema
    id:            product.id,
    price:         unitPrice,    // per-unit price — addToCart() is called `quantity` times below, cart.js accumulates qty
    gender:        currentGender,
    snapshot:      snapshotImage,
    customDesigns: allDesigns().map(d => { const { id, ...rest } = serializeDesign(d); return rest; }),
    printSize:    null, // sizes live on each design
    selectedSize,
    notes:        document.getElementById('designNotes').value.trim(),
    isCustom:     true
  };

  // One call with the quantity — cart.js accumulates qty on the matching line
  addToCart(cartProduct, selectedSize, 'apparel', quantity);

  // item 20 — once added to cart, this design is no longer "in progress";
  // clear the draft so it doesn't linger and incorrectly prompt to
  // "continue" a design that's already been purchased.
  clearDraft();

  showMsg(`✓ Added ${quantity} to cart! Redirecting to checkout...`);
  setTimeout(() => window.location.href = 'checkout.html', 1200);
});

// ── SAVE FOR LATER (item 19) ──────────────────────────
// Deliberately mirrors addToCartBtn's own validation (size / at least one
// design / print size required) rather than allowing a half-configured
// design to be wishlisted — a saved design should be just as "complete" as
// one that was actually added to cart, since Move to Cart later re-opens
// the configurator expecting a fully valid state to redisplay.
document.getElementById('saveForLaterBtn')?.addEventListener('click', async () => {
  const token = localStorage.getItem('jaifore_token');
  if (!token) {
    // Same redirect convention cart.js's goToCheckout() already uses for
    // an unauthenticated user, so Save for Later doesn't silently fail.
    sessionStorage.setItem('jaifore_return', window.location.href);
    window.location.href = 'loginsys.html';
    return;
  }

  if (!selectedSize) { showMsg('Please select a garment size first.'); return; }

  if (!allDesigns().length) { showMsg('Add at least one design to your merch.'); return; }
  const unsized = designsMissingSize();
  if (unsized.length) { showMsg(`Please choose a print size for ${unsized.map(d => `"${d.name}"`).join(' and ')}.`); return; }

  const unitPrice     = unitTotal();

  const gender        = currentGender || 'male';
  const snapshotImage = await designedSnapshot(MOCKUPS[gender]?.front || product.image_url || '');

  const payload = {
    productId:     product.id,
    name:          product.name,
    price:         unitPrice,
    snapshot:      snapshotImage,
    gender:        currentGender,
    printSize:     null, // sizes live on each design
    customDesigns: allDesigns().map(d => { const { id, ...rest } = serializeDesign(d); return rest; }),
    selectedSize:  selectedSize,
    notes:         document.getElementById('designNotes').value.trim(),
  };

  const btn = document.getElementById('saveForLaterBtn');
  btn.disabled = true;

  try {
    const res = await fetch(`${API}/api/wishlist`, {
      method:  'POST',
      headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${token}` },
      body:    JSON.stringify(payload)
    });
    if (!res.ok) throw new Error('Save failed');

    btn.classList.add('saved');
    btn.textContent = '♥ Saved';
    showMsg('Saved to your wishlist.');
  } catch {
    showMsg('Could not save — please try again.');
  } finally {
    btn.disabled = false;
  }
});

// ── ZOOM ─────────────────────────────────────────────
// One-size items (beanies, cups, bags) and side-view items get auto-fit: the
// frame keeps its size and the photo zooms in so the small print area fills it.
function autoFitProduct() {
  return !!product && (product.one_size || product.second_view === 'side');
}

function applyZoom(animate = true) {
  document.getElementById('zoomLabel').textContent = `${Math.round(zoomLevel * 100)}%`;

  const container = document.getElementById('canvasContainer');
  container.style.transition      = animate ? 'transform 0.2s ease' : 'none';
  container.style.transformOrigin = 'top left';
  container.style.transform       = `scale(${zoomLevel})`;

  const outer = document.getElementById('canvasOuter');
  if (outer) {
    outer.style.overflowX = zoomLevel > 1 ? 'auto' : 'hidden';
    outer.style.overflowY = zoomLevel > 1 ? 'auto' : 'hidden';
    outer.style.minHeight = zoomLevel > 1 && !autoFitProduct()
      ? `${container.offsetHeight * zoomLevel}px`
      : '';
  }
}

// Zoom so the print zone fills ~85% of the frame, then scroll it to the centre.
function fitToPrintZone() {
  const outer = document.getElementById('canvasOuter');
  const zone  = document.getElementById('printZone');
  if (!outer || !zone || !zone.offsetWidth || !zone.offsetHeight) return;

  const fit = Math.min(
    (outer.clientWidth  * 0.85) / zone.offsetWidth,
    (outer.clientHeight * 0.85) / zone.offsetHeight,
  );
  zoomLevel = Math.max(1, Math.min(ZOOM_MAX, Math.floor(fit * 20) / 20));
  applyZoom(false);

  outer.scrollLeft = (zone.offsetLeft + zone.offsetWidth  / 2) * zoomLevel - outer.clientWidth  / 2;
  outer.scrollTop  = (zone.offsetTop  + zone.offsetHeight / 2) * zoomLevel - outer.clientHeight / 2;
}

document.getElementById('zoomInBtn').addEventListener('click', () => {
  if (zoomLevel < ZOOM_MAX) {
    zoomLevel = Math.min(ZOOM_MAX, +(zoomLevel + ZOOM_STEP).toFixed(2));
    applyZoom();
  }
});
document.getElementById('zoomOutBtn').addEventListener('click', () => {
  if (zoomLevel > ZOOM_MIN) {
    zoomLevel = Math.max(ZOOM_MIN, +(zoomLevel - ZOOM_STEP).toFixed(2));
    applyZoom();
  }
});
document.getElementById('zoomResetBtn').addEventListener('click', () => {
  zoomLevel = 1;
  applyZoom();
  const outer = document.getElementById('canvasOuter');
  if (outer) { outer.style.overflowX = ''; outer.style.overflowY = ''; outer.style.minHeight = ''; }
});

// ── MSG ───────────────────────────────────────────────
function showMsg(text) {
  document.getElementById('studioMsg').textContent = text;
}

// ── MERCH IMAGE — fade only, no transform ────────────
document.getElementById('merchMockup').style.transition = 'opacity 0.2s ease';
// Each new mockup photo (first load and every view switch) re-fits one-size and side-view items.
document.getElementById('merchMockup').addEventListener('load', () => refitView());

// ── ITEM-ONLY VIEW ───────────────────────────────────
// A view with its own print area shows only that item: the frame takes the
// box's shape, the photo is scaled and shifted so the box fills it, and the
// zoom buttons are hidden. Everything else on the photo stays out of sight.
let itemFramed = false;

function clearItemFrame() {
  const outer = document.getElementById('canvasOuter');
  const container = document.getElementById('canvasContainer');
  if (outer) Object.assign(outer.style, { width: '', height: '', minHeight: '', overflowX: '', overflowY: '', marginLeft: '', marginRight: '' });
  container.style.width = '';
  container.style.transform = '';
  document.getElementById('zoomInBtn').parentElement.hidden = false;
  itemFramed = false;
  zoomLevel = 1;
  applyZoom(false);
}

function fitToItem(own) {
  const outer = document.getElementById('canvasOuter');
  const container = document.getElementById('canvasContainer');
  const cw = container.offsetWidth, ch = container.offsetHeight;
  if (!outer || !cw || !ch) return;

  const zoneW = own.width * cw, zoneH = own.height * ch;
  // Fill the frame's width, but keep the frame from growing taller than
  // most of the screen (a full trouser leg is tall and thin).
  const maxH = Math.max(240, window.innerHeight * 0.7);
  const s = Math.min(cw / zoneW, maxH / zoneH);

  container.style.width      = `${cw}px`; // design positions are px of this width
  container.style.transition = 'none';
  container.style.transformOrigin = 'top left';
  container.style.transform  = `translate(${-own.left * cw * s}px, ${-own.top * ch * s}px) scale(${s})`;
  Object.assign(outer.style, {
    width: `${zoneW * s}px`, height: `${zoneH * s}px`, minHeight: '', overflowX: 'hidden', overflowY: 'hidden',
    marginLeft: 'auto', marginRight: 'auto',
  });
  outer.scrollLeft = outer.scrollTop = 0;
  document.getElementById('zoomInBtn').parentElement.hidden = true;
  zoomLevel = s; // drag and resize divide pointer moves by this
  itemFramed = true;
}

// Re-frames the canvas for the current view and photo.
function refitView() {
  const own = ownZone();
  if (itemFramed) clearItemFrame();
  if (own) fitToItem(own);
  else if (autoFitProduct()) fitToPrintZone();
}

let refitTimer;
window.addEventListener('resize', () => {
  if (!itemFramed) return;
  clearTimeout(refitTimer);
  refitTimer = setTimeout(refitView, 150);
});

// Keeps a design inside the product's own print area (when it has one).
// Returns the box in container px, or null for products without one.
function ownZoneBox() {
  const own = ownZone();
  if (!own) return null;
  const container = document.getElementById('canvasContainer');
  const cw = container.offsetWidth, ch = container.offsetHeight;
  return { x: own.left * cw, y: own.top * ch, w: own.width * cw, h: own.height * ch };
}

// ── START ─────────────────────────────────────────────
window.JaiforeCurrency?.init().then(() => {
  init();
}).catch(() => init());
// ── MOBILE BOTTOM SHEET ──────────────────────────────
// On phones the control panel is a bottom sheet: collapsed it shows the
// price + Add to Cart; the handle expands it to the full controls.
(function () {
  const panel  = document.querySelector('.studio-panel');
  const handle = document.getElementById('sheetHandle');
  if (!panel || !handle) return;

  const hideBtn = document.getElementById('sheetHide');
  const setHidden = (hidden) => {
    panel.classList.toggle('sheet-hidden', hidden);
    document.body.classList.toggle('sheet-is-hidden', hidden);
    if (hidden) panel.classList.remove('expanded');
    handle.setAttribute('aria-expanded', String(!hidden && panel.classList.contains('expanded')));
  };

  handle.addEventListener('click', () => {
    if (panel.classList.contains('sheet-hidden')) { setHidden(false); return; } // bring the bar back
    const open = panel.classList.toggle('expanded');
    handle.setAttribute('aria-expanded', String(open));
  });
  if (hideBtn) hideBtn.addEventListener('click', () => setHidden(true));
})();
