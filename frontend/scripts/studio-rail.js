/* ================================
   JAIFORE — STUDIO GARMENT RAIL + GRAPHICS WHEEL
   frontend/scripts/studio-rail.js

   Loaded after configurator.js and only adds to it (nothing there is replaced):
   1. A revolving clothes rail of the customisable garments. Clicking one opens
      that garment in the Studio, keeping the chosen gender (?gender=).
   2. Gender buttons are hidden for a gender the garment has no photo for.
   3. The graphics grid becomes a vertical wheel. Turning it previews the graphic
      on the garment; clicking a graphic (or Enter) places it with the existing
      addDesign(). A "Grid view" button brings the old grid back.
   Any failure leaves the Studio exactly as it was.
   ================================ */
(function () {
  'use strict';

  const reduceMotion = window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches;
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

  /* ── waits for configurator.js init() to have loaded the product ── */
  function whenProductReady(cb) {
    let tries = 0;
    const t = setInterval(() => {
      tries++;
      if (typeof product !== 'undefined' && product && product.id) { clearInterval(t); cb(); }
      else if (tries > 100) clearInterval(t);
    }, 100);
  }

  /* ── GENDER: hide a button that has no photo ───────────────────── */
  function hasPhotos(gender) {
    return !!(product['front_' + gender] || product['back_' + gender]);
  }
  function trimGenderButtons() {
    const m = hasPhotos('male'), f = hasPhotos('female');
    if (m === f) return; // both, or neither: leave both buttons
    const missing = m ? 'female' : 'male';
    const btn = document.querySelector('.gender-btn[data-gender="' + missing + '"]');
    if (btn) btn.hidden = true;
  }

  /* ── GARMENT RAIL ──────────────────────────────────────────────── */
  const HANGER = '<path d="M64 -4c0-9-12-9-12-1M52 -1v10M52 9L14 27c-3 2-1 5 2 5h76c3 0 5-3 2-5z" fill="none" stroke="#cfc8d6" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"/>';

  async function initRail() {
    const band = document.getElementById('studioRail');
    const ring = document.getElementById('railRing');
    if (!band || !ring) return;

    let list;
    try {
      const data = await fetchJson(`${API}/api/products?category=${encodeURIComponent('Apparels & Merchandise')}`);
      list = (Array.isArray(data) ? data : []).filter(p => !p.ready_made);
    } catch { return; } // no rail: the Studio still works
    if (list.length < 2) return;

    const flat = reduceMotion || window.matchMedia('(max-width: 760px), (hover: none) and (pointer: coarse)').matches; // touch screens get the swipe row at any width
    band.classList.toggle('rail-flat', flat);
    band.hidden = false;

    const N = list.length;
    const items = list.map((p, i) => {
      const el = document.createElement('button');
      el.type = 'button';
      el.className = 'rail-item';
      el.setAttribute('role', 'listitem');
      const thumb = typeof jfThumb === 'function' ? jfThumb(p.thumb_url || p.image_url) : (p.thumb_url || p.image_url);
      el.setAttribute('aria-label', `${p.name}, ${formatPrice(p.price)}`);
      el.innerHTML =
        `<span class="rail-hook"><svg viewBox="0 -14 104 46" aria-hidden="true">${HANGER}</svg></span>` +
        `<span class="rail-card">${thumb ? `<img src="${esc(thumb)}" alt="" loading="lazy" decoding="async" width="100" height="110"/>` : ''}</span>` +
        `<span class="rail-tag">${esc(p.name)} &middot; ${esc(formatPrice(p.price))}</span>`;
      el.classList.toggle('on', String(p.id) === String(product.id));
      el.addEventListener('click', () => choose(p));
      ring.appendChild(el);
      return el;
    });

    const currentIndex = Math.max(0, list.findIndex(p => String(p.id) === String(product.id)));
    let angle = -(currentIndex / N) * 360;
    let auto = !flat, hover = false;
    const R = Math.max(210, Math.round((N * 132) / (2 * Math.PI)));

    function place() {
      if (flat) return;
      items.forEach((el, i) => {
        const a = (i / N) * 360 + angle;
        const front = Math.cos(a * Math.PI / 180);
        el.style.transform = `rotateY(${a}deg) translateZ(${R}px)`;
        el.style.opacity = String(0.3 + 0.7 * Math.max(0, (front + 1) / 2));
        el.style.zIndex = String(Math.round(front * 50) + 50);
        el.style.pointerEvents = front > 0.15 ? 'auto' : 'none';
        el.tabIndex = front > 0.15 ? 0 : -1;
      });
    }
    function face(i) { angle = -(i / N) * 360; place(); }

    if (flat) {
      items.forEach(el => { el.style.transform = ''; el.style.opacity = ''; });
      const on = items[currentIndex];
      if (on && on.scrollIntoView) setTimeout(() => ring.scrollTo({ left: on.offsetLeft - ring.clientWidth / 2 + on.offsetWidth / 2 }), 50);
    } else {
      place();
      let last = performance.now();
      (function tick(t) {
        const dt = t - last; last = t;
        if (auto && !hover && !document.hidden) { angle -= dt * 0.01; place(); }
        requestAnimationFrame(tick);
      })(last);
      band.addEventListener('pointerenter', (e) => { if (e.pointerType === 'mouse') hover = true; }); // a tap is not a hover
      band.addEventListener('pointerleave', () => { hover = false; });
      band.addEventListener('focusin', () => { hover = true; });
      band.addEventListener('focusout', () => { hover = false; });
    }

    let spun = currentIndex;
    const pause = document.getElementById('railPause');
    const setPause = (on) => {
      auto = !on && !flat;
      if (pause) { pause.textContent = auto ? 'Pause' : 'Spin'; pause.setAttribute('aria-pressed', String(!auto)); }
    };
    if (pause) pause.addEventListener('click', () => setPause(auto));
    const step = (d) => {
      if (flat) { ring.scrollBy({ left: d * 130, behavior: 'smooth' }); return; }
      setPause(true); spun = (spun + d + N) % N; face(spun);
    };
    document.getElementById('railPrev')?.addEventListener('click', () => step(-1));
    document.getElementById('railNext')?.addEventListener('click', () => step(1));
    if (flat && pause) pause.hidden = true;

    function choose(p) {
      if (String(p.id) === String(product.id)) return;
      const has = (g) => !!(p['front_' + g] || p['back_' + g]);
      let g = currentGender || 'male';
      if (!has(g) && has(g === 'male' ? 'female' : 'male')) g = g === 'male' ? 'female' : 'male';
      if (allDesigns().length &&
          !confirm('Switching garment clears the designs on your canvas. Switch anyway?')) return;
      try { clearDraft(); } catch { /* nothing to clear */ }
      window.location.href = `configurator.html?product=${encodeURIComponent(p.id)}&gender=${g}`;
    }
  }

  /* ── GRAPHICS WHEEL ────────────────────────────────────────────── */
  function initWheel() {
    const box = document.getElementById('gdDrum');
    const grid = document.getElementById('graphicGrid');
    if (!box || !grid) return;

    const SLOTS = [-3, -2, -1, 0, 1, 2, 3];
    const GAP = 86;
    let idx = 0, pos = 0, gridMode = false, ghost = null, ghostTimer = null;

    box.innerHTML =
      '<div class="gd-wheel" id="gdWheel"></div>' +
      '<div class="gd-sel" aria-hidden="true"></div>' +
      '<div class="gd-bar"><div class="gd-cur" id="gdCur" aria-live="polite"></div></div>' +
      '<button type="button" class="gd-switch" id="gdSwitch">Grid view</button>';
    const wheel = box.querySelector('#gdWheel');
    const cur = box.querySelector('#gdCur');
    const slots = SLOTS.map(() => {
      const d = document.createElement('div');
      d.className = 'gd-slot';
      wheel.appendChild(d);
      return d;
    });

    const list = () => (typeof gdFiltered !== 'undefined' ? gdFiltered : []);
    const clamp = (n) => Math.max(0, Math.min(list().length - 1, n));

    function paint() {
      const L = list();
      const base = Math.round(pos);
      slots.forEach((el, s) => {
        const k = SLOTS[s], i = base + k, d = i - pos, a = Math.abs(d);
        const gd = L[i];
        el.style.transform = `translateY(${d * GAP}px) translateZ(${-a * 55}px) rotateX(${d * -24}deg) scale(${1 - Math.min(a, 3) * 0.06})`;
        el.style.opacity = gd ? String(Math.max(0.12, 1 - a * 0.3)) : '0';
        el.style.zIndex = String(10 - Math.round(a));
        el.classList.toggle('c', gd && i === Math.round(pos));
        if (el.dataset.i !== String(i)) {
          el.dataset.i = String(i);
          const t = gd && (typeof jfThumb === 'function' ? jfThumb(gd.thumb_url || gd.image_url) : (gd.thumb_url || gd.image_url));
          el.innerHTML = gd ? (t ? `<img src="${esc(t)}" alt="" draggable="false" loading="lazy" decoding="async" width="72" height="72"/>` : '<span>🎨</span>') : '';
        }
      });
      const g = L[clamp(Math.round(pos))];
      cur.textContent = g ? `${g.name} (${clamp(Math.round(pos)) + 1} of ${L.length})` : '';
    }

    function go(i, preview = true) {
      idx = clamp(i); pos = idx; paint();
      if (preview) showGhost();
    }

    /* Preview: a faint copy of the centred graphic in the print area, as
       addDesign() would place it. Removed when it is added or after a pause. */
    function clearGhost() { clearTimeout(ghostTimer); if (ghost) { ghost.remove(); ghost = null; } }
    function showGhost() {
      clearGhost();
      const g = list()[idx];
      const container = document.getElementById('canvasContainer');
      if (!g || !container || !container.offsetWidth || typeof zoneFor !== 'function') return;
      const cw = container.offsetWidth, ch = container.offsetHeight;
      const z = zoneFor(currentView);
      const zL = parseFloat(z.left) / 100 * cw, zT = parseFloat(z.top) / 100 * ch;
      const zW = parseFloat(z.width) / 100 * cw, zH = parseFloat(z.height) / 100 * ch;
      const w = Math.round(zW * 0.5), h = Math.round(zH * 0.5);
      ghost = document.createElement('div');
      ghost.className = 'design-ghost';
      ghost.style.cssText = `left:${Math.round(zL + (zW - w) / 2)}px;top:${Math.round(zT + (zH - h) / 2)}px;width:${w}px;height:${h}px;`;
      const src = typeof jfWeb === 'function' ? jfWeb(g.image_url || g.thumb_url) : (g.image_url || g.thumb_url);
      ghost.innerHTML = `<img src="${esc(src)}" alt="" draggable="false"/>`;
      container.appendChild(ghost);
      ghostTimer = setTimeout(clearGhost, 4000);
    }

    function addCurrent() {
      const g = list()[idx];
      if (!g) return;
      clearGhost();
      addDesign(g.image_url || null, g.name, 0);
    }

    /* input: wheel, drag, keys, click */
    let wheelLock = 0;
    box.addEventListener('wheel', (e) => {
      if (gridMode) return;
      e.preventDefault();
      const now = Date.now();
      if (now - wheelLock < 110) return;
      wheelLock = now;
      go(idx + Math.sign(e.deltaY));
    }, { passive: false });

    let y0 = null, p0 = 0, dragged = false, downSlot = null;
    wheel.addEventListener('pointerdown', (e) => {
      y0 = e.clientY; p0 = pos; dragged = false;
      downSlot = e.target.closest('.gd-slot'); // remembered: capturing the pointer would hide it from click
      wheel.classList.add('drag');
    });
    wheel.addEventListener('pointermove', (e) => {
      if (y0 === null) return;
      const dy = e.clientY - y0;
      if (Math.abs(dy) > 6 && !dragged) {
        dragged = true;
        try { wheel.setPointerCapture(e.pointerId); } catch { /* ignore */ }
      }
      if (dragged) { pos = Math.max(0, Math.min(list().length - 1, p0 - dy / GAP)); paint(); }
    });
    const endDrag = () => {
      if (y0 === null) return;
      y0 = null; wheel.classList.remove('drag');
      if (dragged) { go(Math.round(pos)); setTimeout(() => { dragged = false; }, 0); }
    };
    wheel.addEventListener('pointerup', endDrag);
    wheel.addEventListener('pointercancel', endDrag);

    wheel.addEventListener('click', (e) => {
      if (dragged) return;
      const slot = downSlot || e.target.closest('.gd-slot');
      downSlot = null;
      if (!slot || !slot.dataset.i) return;
      const i = Number(slot.dataset.i);
      go(i, false);   // centre it, then put it on the garment
      addCurrent();
    });
    box.addEventListener('keydown', (e) => {
      if (e.key === 'ArrowDown') { e.preventDefault(); go(idx + 1); }
      else if (e.key === 'ArrowUp') { e.preventDefault(); go(idx - 1); }
      else if (e.key === 'Enter') { e.preventDefault(); addCurrent(); }
    });

    const sw = box.querySelector('#gdSwitch');
    function setMode(useGrid) {
      gridMode = useGrid;
      grid.style.display = useGrid ? '' : 'none';
      wheel.hidden = useGrid;
      box.querySelector('.gd-sel').hidden = useGrid;
      box.querySelector('.gd-bar').hidden = useGrid;
      box.classList.toggle('grid-mode', useGrid);
      sw.textContent = useGrid ? 'Wheel view' : 'Grid view';
      if (useGrid) clearGhost();
    }
    sw.addEventListener('click', () => setMode(!gridMode));

    /* rebuild whenever configurator.js (re)filters the graphics list */
    window.addEventListener('jaifore:designs', () => {
      if (!list().length) { box.hidden = true; grid.style.display = ''; return; }
      box.hidden = false;
      setMode(gridMode);
      idx = 0; pos = 0; slots.forEach(s => { s.dataset.i = ''; });
      paint();
    });
    // The event can already have fired before this script ran.
    if (list().length) window.dispatchEvent(new Event('jaifore:designs'));
  }

  /* ── start ─────────────────────────────────────────────────────── */
  try { initWheel(); } catch (e) { console.error('[studio-rail] wheel:', e.message); }
  whenProductReady(() => {
    try { trimGenderButtons(); } catch (e) { console.error('[studio-rail] gender:', e.message); }
    initRail().catch(e => console.error('[studio-rail] rail:', e.message));
  });
})();
