/* ================================
   JAIFORE ADMIN — JS
   frontend/admin/admin.js
   ================================ */

const API = window.JAIFORE_API || location.origin; // the backend also serves /admin same-origin

// Chart.js glass-theme defaults — the CDN script can fail to load, so guard it
if (typeof Chart !== 'undefined') {
  Chart.defaults.color       = '#c9c5d8';
  Chart.defaults.borderColor = 'rgba(255, 255, 255, 0.10)';
  Chart.defaults.font.family = "'DM Sans', sans-serif";
}

// ── STATE ───────────────────────────────────────────
let token       = localStorage.getItem('jaifore_admin_token');
let adminUser   = JSON.parse(localStorage.getItem('jaifore_admin_user') || 'null');
let editingProductId = null;
let calYear, calMonth;
let availablePrintSizes = []; // cached from /api/print-pricing, populated when the form needs it
let selectedPrintSizeIds = new Set();

// ── INIT ────────────────────────────────────────────
document.addEventListener('DOMContentLoaded', () => {
  if (token && adminUser?.role === 'admin') {
    showDashboard();
  } else {
    showLogin();
  }
});

// ── LOGIN ────────────────────────────────────────────
function showLogin() {
  document.getElementById('loginScreen').classList.remove('hidden');
  document.getElementById('dashboard').classList.add('hidden');
}

function showDashboard() {
  document.getElementById('loginScreen').classList.add('hidden');
  document.getElementById('dashboard').classList.remove('hidden');
  document.getElementById('adminName').textContent = `Welcome, ${adminUser?.name || 'Admin'}`;
  switchTab('overview');
  if (window.startOrderAlerts) startOrderAlerts();
}

// Password toggle
document.getElementById('togglePw').addEventListener('click', function () {
  const input = document.getElementById('loginPassword');
  input.type = input.type === 'password' ? 'text' : 'password';
  this.textContent = input.type === 'password' ? 'show' : 'hide';
});


const forgotBtn = document.getElementById("forgotBtn");
const forgotModal = document.getElementById("forgotModal");
const closeForgotBtn = document.getElementById("closeForgotBtn");
const sendResetBtn = document.getElementById("sendResetBtn");
const forgotMsg = document.getElementById("forgotMsg");

forgotBtn.addEventListener("click", () => {
  forgotModal.classList.remove("hidden");
});

closeForgotBtn.addEventListener("click", () => {
  forgotModal.classList.add("hidden");
});

sendResetBtn.addEventListener("click", async () => {
  const email = document.getElementById("forgotEmail").value.trim();
 
  if (!email) {
    forgotMsg.textContent = "Please enter your email.";
    return;
  }
 
  sendResetBtn.disabled = true;
  forgotMsg.textContent = "Sending...";
 
  try {
    const res  = await fetch(`${API}/api/auth/forgot-password`, {
      method:  'POST',
      headers: { 'Content-Type': 'application/json' },
      body:    JSON.stringify({ email })
    });
    const data = await res.json();
 
    forgotMsg.textContent = data.message || 'If an account exists with that email, a reset link has been sent.';
  } catch {
    forgotMsg.textContent = 'Network error. Please try again.';
  } finally {
    sendResetBtn.disabled = false;
  }
});

// Login button
document.getElementById('loginBtn').addEventListener('click', async () => {
  const email    = document.getElementById('loginEmail').value.trim();
  const password = document.getElementById('loginPassword').value;
  const errEl    = document.getElementById('loginError');
  const btnText  = document.getElementById('loginBtnText');
  const spinner  = document.getElementById('loginSpinner');

  if (!email || !password) { errEl.textContent = 'Email and password are required.'; return; }

  btnText.classList.add('hidden');
  spinner.classList.remove('hidden');
  errEl.textContent = '';

  try {
    const res  = await fetch(`${API}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email, password })
    });
    const data = await res.json();

    if (!res.ok)                        { errEl.textContent = data.error || 'Login failed.'; return; }
    if (data.user.role !== 'admin')     { errEl.textContent = 'Access denied. Admins only.'; return; }

    token     = data.token;
    adminUser = data.user;
    localStorage.setItem('jaifore_admin_token', token);
    localStorage.setItem('jaifore_admin_user',  JSON.stringify(adminUser));
    showDashboard();

  } catch { errEl.textContent = 'Network error. Try again.'; }
  finally {
    btnText.classList.remove('hidden');
    spinner.classList.add('hidden');
  }
});

// Allow Enter key on login
document.getElementById('loginPassword').addEventListener('keydown', e => {
  if (e.key === 'Enter') document.getElementById('loginBtn').click();
});


// Sidebar open / close (remembered per browser)
(function () {
  const dash = document.getElementById('dashboard');
  const toggle = document.getElementById('sidebarToggle');
  const close = document.getElementById('sidebarClose');
  function setOpen(open) {
    dash.classList.toggle('sidebar-collapsed', !open);
    toggle.setAttribute('aria-expanded', String(open));
    const label = open ? 'Close sidebar' : 'Open sidebar';
    toggle.setAttribute('aria-label', label);
    toggle.title = label;
    try { localStorage.setItem('jaifore_admin_sidebar', open ? 'open' : 'closed'); } catch (e) {}
  }
  toggle.addEventListener('click', () => setOpen(dash.classList.contains('sidebar-collapsed')));
  close.addEventListener('click', () => setOpen(false));
  let saved = null;
  try { saved = localStorage.getItem('jaifore_admin_sidebar'); } catch (e) {}
  if (saved === 'closed') setOpen(false);
})();

// Logout
document.getElementById('logoutBtn').addEventListener('click', () => {
  localStorage.removeItem('jaifore_admin_token');
  localStorage.removeItem('jaifore_admin_user');
  token = null; adminUser = null;
  if (window.stopOrderAlerts) stopOrderAlerts();
  showLogin();
});

// ── TAB NAVIGATION ──────────────────────────────────
document.querySelectorAll('.nav-item').forEach(btn => {
  btn.addEventListener('click', () => switchTab(btn.dataset.tab));
});

// Overview stat cards double as shortcuts to their underlying tab
document.querySelectorAll('.stat-card[data-tab]').forEach(card => {
  card.addEventListener('click', () => switchTab(card.dataset.tab));
});

function switchTab(name) {
  document.querySelectorAll('.nav-item').forEach(b => b.classList.toggle('active', b.dataset.tab === name));
  document.querySelectorAll('.tab').forEach(t => t.classList.add('hidden'));
  document.getElementById(`tab-${name}`).classList.remove('hidden');

  const titles = { overview: 'Overview', products: 'Products', orders: 'Orders', transactions: 'Transactions', users: 'Users', pricing: 'Print Pricing', qrcodes: 'QR Codes', bossy: 'Bossy Bot' };
  document.getElementById('mainTitle').textContent = titles[name];

  if (name === 'overview')     loadOverview();
  if (name === 'products')     loadProducts();
  if (name === 'orders')       loadOrders();
  if (name === 'transactions') initCalendar();
  if (name === 'users')        loadUsers();
  if (name === 'pricing') loadPrintPricing();
  if (name === 'qrcodes') loadQrCodes();
  if (name === 'bossy')   loadBossy();
  }

// ── MONEY ────────────────────────────────────────────
// Prices and revenue are USD now. Orders from the old Flutterwave period
// carry their own currency (e.g. NGN) and are shown in it.
const CURRENCY_SYMBOLS = { USD: '$', NGN: '₦', GBP: '£', EUR: '€' };

// Customer-supplied text (names, emails, references) must pass through this before going into innerHTML.
function escHtml(value) {
  return String(value ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

function formatMoney(amount, currency = 'USD') {
  const code  = String(currency || 'USD').toUpperCase();
  const value = Number(amount);
  const text  = (Number.isFinite(value) ? value : 0)
    .toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  return CURRENCY_SYMBOLS[code] ? `${CURRENCY_SYMBOLS[code]}${text}` : `${code} ${text}`;
}

// ── AUTH HEADER ──────────────────────────────────────
function authHeaders() {
  return { 'Content-Type': 'application/json', 'Authorization': `Bearer ${token}` };
}

// ── OVERVIEW ─────────────────────────────────────────
async function loadOverview() {
  document.getElementById('overviewError').innerHTML = '';
  showStatSkeleton(['statProducts', 'statOrders', 'statRevenue', 'statUsers']);

  // Revenue panels load in parallel with the stat cards, each with its own skeleton
  loadRevenueQuickTotals();
  loadRevenueChart(currentRevenuePeriod);

  try {
    const [products, orders, transactions, users] = await Promise.all([
      fetchJson(`${API}/api/products`,     { headers: authHeaders() }),
      fetchJson(`${API}/api/orders`,       { headers: authHeaders() }),
      fetchJson(`${API}/api/transactions`, { headers: authHeaders() }),
      fetchJson(`${API}/api/users`,        { headers: authHeaders() }),
    ]);

    document.getElementById('statProducts').textContent = Array.isArray(products) ? products.length : '—';
    document.getElementById('statOrders').textContent   = Array.isArray(orders)   ? orders.length   : '—';
    document.getElementById('statUsers').textContent    = Array.isArray(users)    ? users.length    : '—';

    const revenue = Array.isArray(transactions)
      ? transactions.filter(t => t.status === 'success').reduce((sum, t) => sum + parseFloat(t.amount || 0), 0)
      : 0;
    document.getElementById('statRevenue').textContent = formatMoney(revenue, 'USD');

    renderLowStockBanner(Array.isArray(products) ? products : []);
  } catch (err) {
    console.error('Overview error:', err);
    ['statProducts', 'statOrders', 'statRevenue', 'statUsers'].forEach(id => { document.getElementById(id).textContent = '—'; });
    showError('overviewError', friendlyError(err), loadOverview);
  }
}

const LOW_STOCK_THRESHOLD = 5; // kept in sync with backend/routes/products.js

// Only apparel has a stock count. Graphic designs and web development are
// never stock-tracked, so they never count toward the low-stock banner or
// get a "Low" badge — even if an old row still has a stray stock number.
// Kept in sync with STOCK_TRACKED_CATEGORY in backend/routes/products.js.
const STOCK_TRACKED_CATEGORY = 'Apparels & Merchandise';

function isStockTracked(product) {
  return product.category === STOCK_TRACKED_CATEGORY;
}

function isLowStockProduct(product) {
  return isStockTracked(product) &&
    product.stock !== null &&
    product.stock !== undefined &&
    product.stock <= LOW_STOCK_THRESHOLD;
}

function renderLowStockBanner(products) {
  const banner = document.getElementById('lowStockBanner');
  if (!banner) return;

  const lowStockItems = products.filter(isLowStockProduct);

  if (!lowStockItems.length) {
    banner.classList.add('hidden');
    return;
  }

  // List the lowest few by name so the banner stays one readable line
  const MAX_NAMES = 4;
  const sorted = [...lowStockItems].sort((a, b) => a.stock - b.stock);
  const shown  = sorted.slice(0, MAX_NAMES).map(p => `${p.name} (${p.stock})`).join(', ');
  const extra  = sorted.length > MAX_NAMES ? ` and ${sorted.length - MAX_NAMES} more` : '';

  banner.classList.remove('hidden');
  banner.innerHTML = `
    <span class="low-stock-icon">⚠</span>
    <span><strong>${lowStockItems.length}</strong> apparel item${lowStockItems.length > 1 ? 's' : ''} low on stock: ${shown}${extra}</span>
    <button class="low-stock-goto" onclick="switchTab('products')">View →</button>
  `;
}

// ── REVENUE DASHBOARD (item 11) ──────────────────────
let revenueChart = null;
let currentRevenuePeriod = 'daily';

async function loadRevenueQuickTotals() {
  showStatSkeleton(['revToday', 'revWeek', 'revMonth']);
  try {
    const data = await fetchJson(`${API}/api/orders/revenue/quick-totals`, { headers: authHeaders() });
    document.getElementById('revToday').textContent = formatMoney(data.today, 'USD');
    document.getElementById('revWeek').textContent   = formatMoney(data.this_week, 'USD');
    document.getElementById('revMonth').textContent  = formatMoney(data.this_month, 'USD');
  } catch (err) {
    console.error('Revenue quick totals error:', err);
    ['revToday', 'revWeek', 'revMonth'].forEach(id => { document.getElementById(id).textContent = '—'; });
  }
}

async function loadRevenueChart(period = 'daily') {
  currentRevenuePeriod = period;
  const canvas = document.getElementById('revenueChart');
  const state  = document.getElementById('revenueChartState');
  canvas.classList.add('hidden');
  state.innerHTML = '<span class="skel skel-block chart"></span>';

  try {
    const data = await fetchJson(`${API}/api/orders/revenue/summary?period=${period}`, { headers: authHeaders() });
    if (!Array.isArray(data.series)) throw new Error('Unexpected response from the server.');
    if (typeof Chart === 'undefined') throw new Error('The chart library could not be loaded.');
    state.innerHTML = '';
    canvas.classList.remove('hidden');

    const labels = data.series.map(pt => formatRevenueLabel(pt.date, period));
    const values = data.series.map(pt => pt.revenue);

    const ctx = document.getElementById('revenueChart').getContext('2d');
    if (revenueChart) revenueChart.destroy();

    revenueChart = new Chart(ctx, {
      type: 'bar',
      data: {
        labels,
        datasets: [{
          label: 'Revenue (USD)',
          data: values,
          backgroundColor: 'rgba(185, 163, 227, 0.55)',
          borderColor: '#c6aef0',
          borderWidth: 1,
          borderRadius: 4,
        }]
      },
      options: {
        responsive: true,
        plugins: { legend: { display: false } },
        scales: {
          y: { beginAtZero: true, ticks: { callback: v => formatMoney(v, 'USD') } }
        }
      }
    });
  } catch (err) {
    console.error('Revenue chart error:', err);
    showError(state, friendlyError(err), () => { loadRevenueQuickTotals(); loadRevenueChart(period); });
  }
}

function formatRevenueLabel(dateStr, period) {
  const d = new Date(dateStr);
  if (period === 'monthly') return d.toLocaleDateString('en-US', { month: 'short', year: '2-digit' });
  if (period === 'weekly')  return `Wk of ${d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' })}`;
  return d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
}

document.querySelectorAll('.period-btn').forEach(btn => {
  btn.addEventListener('click', () => {
    document.querySelectorAll('.period-btn').forEach(b => b.classList.remove('active'));
    btn.classList.add('active');
    loadRevenueChart(btn.dataset.period);
  });
});

// ── PRODUCTS ─────────────────────────────────────────
async function loadProducts() {
  showTableSkeleton('productsBody', 5, 6);
  try {
    const data = await fetchJson(`${API}/api/products`, { headers: authHeaders() });
    const body = document.getElementById('productsBody');
    body.innerHTML = '';

    if (!data.length) { body.innerHTML = `<tr><td colspan="5" style="text-align:center;color:var(--ink-muted);padding:2rem">No products yet.</td></tr>`; return; }

    data.forEach(p => {
      const tr = document.createElement('tr');
      const tracked    = isStockTracked(p);
      const isLowStock = isLowStockProduct(p);

      // Stock controls only exist for apparel; graphics and web development show N/A
      const stockDisplay = !tracked
        ? `<span class="stock-untracked">N/A</span>`
        : (p.stock === null || p.stock === undefined)
          ? `<span class="stock-untracked">Untracked</span>`
          : `<button class="stock-btn" onclick="adjustStock(${p.id}, -1)">−</button>
             <span class="stock-count">${p.stock}</span>
             <button class="stock-btn" onclick="adjustStock(${p.id}, 1)">+</button>
             ${isLowStock ? `<span class="badge badge-lowstock">Low</span>` : ''}`;

      const priceDisplay = p.category === 'Web Development'
        ? '<span class="stock-untracked">Enquiry only</span>'
        : p.category === 'Graphic Design'
          ? formatPrintSizesSummary(p.print_sizes)
          : `$${parseFloat(p.price || 0).toFixed(2)}`;

      tr.innerHTML = `
        <td>${p.name}</td>
        <td>${p.category || '—'}</td>
        <td>${priceDisplay}</td>
        <td>
          <div class="stock-cell">${stockDisplay}</div>
          ${tracked ? `<span class="badge ${p.in_stock ? 'badge-success' : 'badge-failed'}">${p.in_stock ? 'In Stock' : 'Out'}</span>` : ''}
        </td>
        <td>
          <button class="action-btn" onclick="openEditProduct(${p.id})">Edit</button>
          <button class="action-btn danger" onclick="deleteProduct(${p.id})">Delete</button>
        </td>`;
      body.appendChild(tr);
    });
  } catch (err) {
    console.error('Products error:', err);
    showError('productsBody', friendlyError(err), loadProducts);
  }
}

// p.print_sizes here is the LIVE expanded array {id, size_label, dimensions,
// price} the backend joins in — never a value the admin form wrote itself.
function formatPrintSizesSummary(printSizes) {
  if (!printSizes || !printSizes.length) return '<span class="stock-untracked">No sizes set</span>';
  return printSizes.map(s => `${s.size_label}: $${Number(s.price).toFixed(2)}`).join(', ');
}

// Quick stock +/- from the table (item 12) — skips the full edit form for routine adjustments
async function adjustStock(id, delta) {
  try {
    const res = await fetch(`${API}/api/products/${id}/stock`, {
      method: 'PATCH',
      headers: authHeaders(),
      body: JSON.stringify({ delta })
    });
    if (res.ok) loadProducts();
  } catch (err) { console.error('Stock adjust error:', err); }
}

// ── CATEGORY-AWARE FORM FIELDS ────────────────────────
function updateFormForCategory(category) {
  const apparelFields = document.querySelectorAll('.cat-field-apparel');
  const webdevFields  = document.querySelectorAll('.cat-field-webdev');
  const designFields  = document.querySelectorAll('.cat-field-design');
  const printFields   = document.querySelectorAll('.cat-field-prints');
  const withPrints    = category === 'Graphic Design' || category === 'Apparels & Merchandise';

  apparelFields.forEach(el => el.classList.toggle('hidden', category !== 'Apparels & Merchandise'));
  webdevFields.forEach(el  => el.classList.toggle('hidden', category !== 'Web Development'));
  designFields.forEach(el  => el.classList.toggle('hidden', category !== 'Graphic Design'));
  printFields.forEach(el   => el.classList.toggle('hidden', !withPrints));

  const hint = document.getElementById('printSizeHint');
  if (hint) hint.textContent = category === 'Apparels & Merchandise'
    ? '(leave all unticked to offer every size in the Studio)'
    : '(the design itself is free — prices come from Print Pricing)';

  if (withPrints) loadPrintSizeCheckboxes();
}

document.getElementById('pCategory').addEventListener('change', (e) => {
  updateFormForCategory(e.target.value);
});

// ── PRINT SIZE CHECKBOXES (Graphic Design) ────────────
// Pulls live sizes+prices from the SAME Print Pricing table the "Print
// Pricing" tab manages — a design just says WHICH sizes it offers, never
// its own price, so changing a size's price in one place updates every
// design that offers it automatically.
async function loadPrintSizeCheckboxes() {
  const wrap = document.getElementById('printSizeCheckboxes');
  wrap.innerHTML = skelLines(3);

  try {
    availablePrintSizes = await fetchJson(`${API}/api/print-pricing`, { headers: authHeaders() });
  } catch (err) {
    showError(wrap, friendlyError(err), loadPrintSizeCheckboxes);
    return;
  }

  renderPrintSizeCheckboxes();
}

function renderPrintSizeCheckboxes() {
  const wrap = document.getElementById('printSizeCheckboxes');

  if (!availablePrintSizes.length) {
    wrap.innerHTML = '<p style="color:var(--ink-muted);font-size:0.82rem">No print sizes configured yet — add some in the Print Pricing tab first.</p>';
    return;
  }

  wrap.innerHTML = availablePrintSizes.map(size => `
    <label class="print-size-checkbox-row">
      <input type="checkbox" class="ps-checkbox" value="${size.id}" ${selectedPrintSizeIds.has(size.id) ? 'checked' : ''}/>
      <span>${size.size_label} (${size.dimensions}) — $${Number(size.price).toFixed(2)}</span>
    </label>
  `).join('');

  wrap.querySelectorAll('.ps-checkbox').forEach(cb => {
    cb.addEventListener('change', (e) => {
      const id = Number(e.target.value);
      if (e.target.checked) selectedPrintSizeIds.add(id);
      else selectedPrintSizeIds.delete(id);
    });
  });
}

// Studio options for apparel: second view, one size, and the four mockups.
const STUDIO_IMAGE_FIELDS = [
  ['pFrontMale', 'front_male'], ['pBackMale', 'back_male'],
  ['pFrontFemale', 'front_female'], ['pBackFemale', 'back_female'],
];
function setStudioFields(p) {
  document.getElementById('pSecondView').value = p.second_view || 'back';
  document.getElementById('pOneSize').value    = p.one_size ? 'true' : 'false';
  document.getElementById('pReadyMade').value  = p.ready_made ? 'true' : 'false';
  document.getElementById('pBackorder').value  = p.allow_backorder ? 'true' : 'false';
  STUDIO_IMAGE_FIELDS.forEach(([elId, key]) => { document.getElementById(elId).value = p[key] || ''; });
  const targets = p.print_targets || {};
  document.getElementById('pTargetFront').value = targets.front || '';
  document.getElementById('pTargetBack').value  = targets.back || '';
  document.getElementById('pRedetect').checked  = false;
  storedZones = p.print_zones || {};
  manualZones = {};
  renderZonePreview(p.image_url || '');
}

// ── PRINT AREA PREVIEW ────────────────────────────────
// Shows the box Claude found on each Studio photo. Dragging a box (or its
// corner) marks it as hand-fixed; it is sent as print_zones_manual on save.
let storedZones = {};
let manualZones = {};
const ZONE_SLOT_NAMES = { front_male: 'Front (male)', back_male: 'Second (male)', front_female: 'Front (female)', back_female: 'Second (female)' };
const ZONE_STATUS_TEXT = { found: 'found', kept: 'unchanged', manual: 'fixed by hand', not_found: 'not found, try again', failed: 'could not check, try again' };

function renderZonePreview(mainImage) {
  const wrap = document.getElementById('zonePreview');
  wrap.innerHTML = '';
  STUDIO_IMAGE_FIELDS.forEach(([elId, slot]) => {
    const url  = document.getElementById(elId).value.trim() || mainImage;
    const zone = manualZones[slot] || storedZones[slot];
    if (!url || !zone || (zone.url !== url && !manualZones[slot])) return;

    const card = document.createElement('div');
    card.className = 'zone-card';
    card.innerHTML = `<div class="zone-photo"><img alt="" src="${url}"/><div class="zone-box"><span class="zone-handle"></span></div></div>
      <div class="zone-name">${ZONE_SLOT_NAMES[slot]}${manualZones[slot] || zone.manual ? ' · fixed by hand' : ''}</div>`;
    wrap.appendChild(card);
    const box = card.querySelector('.zone-box');
    const place = z => Object.assign(box.style, {
      left: `${z.left * 100}%`, top: `${z.top * 100}%`, width: `${z.width * 100}%`, height: `${z.height * 100}%`,
    });
    place(zone);
    makeZoneEditable(card.querySelector('.zone-photo'), box, slot, { left: zone.left, top: zone.top, width: zone.width, height: zone.height }, place);
  });
  if (!wrap.children.length) wrap.innerHTML = '<p class="zone-help">No print areas yet. Pick what each view prints on, then save.</p>';
}

function makeZoneEditable(photo, box, slot, start, place) {
  box.addEventListener('pointerdown', (e) => {
    e.preventDefault();
    const resizing = e.target.classList.contains('zone-handle');
    const rect = photo.getBoundingClientRect();
    const from = { x: e.clientX, y: e.clientY };
    const base = { ...(manualZones[slot] || start) };
    const clamp = (v, lo, hi) => Math.min(Math.max(v, lo), hi);
    function onMove(ev) {
      const dx = (ev.clientX - from.x) / rect.width, dy = (ev.clientY - from.y) / rect.height;
      const z = { ...base };
      if (resizing) {
        z.width  = clamp(base.width + dx, 0.03, 1 - base.left);
        z.height = clamp(base.height + dy, 0.03, 1 - base.top);
      } else {
        z.left = clamp(base.left + dx, 0, 1 - base.width);
        z.top  = clamp(base.top + dy, 0, 1 - base.height);
      }
      manualZones[slot] = z;
      place(z);
    }
    function onUp() {
      document.removeEventListener('pointermove', onMove);
      document.removeEventListener('pointerup', onUp);
    }
    document.addEventListener('pointermove', onMove);
    document.addEventListener('pointerup', onUp);
  });
}

// Short "Print areas: ..." line for the save message.
function describeZoneStatus(status) {
  const parts = Object.entries(status || {}).map(([slot, s]) => `${ZONE_SLOT_NAMES[slot]} ${ZONE_STATUS_TEXT[s] || s}`);
  return parts.length ? ` Print areas: ${parts.join(', ')}.` : '';
}

// ── PRODUCT PHOTO UPLOAD ──────────────────────────────
// Each "Upload" button sends a photo to the product-images bucket as the
// next free number and fills its link field. The link is then loaded from
// jaifore.org to prove the site can serve it.
const PRODUCT_IMAGE_MAX = 6 * 1024 * 1024; // keep in sync with PRODUCT_MAX_BYTES in backend/routes/uploads.js
let uploadTarget = null;

function setUploadMsg(text, isError = false) {
  const el = document.getElementById('uploadMsg');
  el.textContent = text;
  el.classList.toggle('error', isError);
}

document.querySelectorAll('[data-upload-for]').forEach(btn => {
  btn.addEventListener('click', () => {
    uploadTarget = btn;
    document.getElementById('productImageFile').click();
  });
});

document.getElementById('productImageFile').addEventListener('change', async (e) => {
  const file = e.target.files[0];
  e.target.value = '';
  const btn = uploadTarget;
  if (!file || !btn) return;
  if (!['image/jpeg', 'image/png', 'image/webp'].includes(file.type)) {
    setUploadMsg('Choose a JPG, PNG or WEBP photo.', true); return;
  }
  if (file.size > PRODUCT_IMAGE_MAX) {
    setUploadMsg('That photo is over 6MB. Please make it smaller first.', true); return;
  }

  btn.disabled = true;
  btn.textContent = 'Uploading…';
  setUploadMsg(`Uploading ${file.name}…`);
  try {
    const dataUrl = await new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result);
      reader.onerror = () => reject(new Error('Could not read that file.'));
      reader.readAsDataURL(file);
    });
    const res = await fetch(`${API}/api/uploads/product-image`, {
      method: 'POST', headers: authHeaders(), body: JSON.stringify({ dataUrl }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || 'Upload failed.');

    document.getElementById(btn.dataset.uploadFor).value = data.url;
    const seen = await new Promise(resolve => {
      const img = new Image();
      img.onload = () => resolve(true);
      img.onerror = () => resolve(false);
      img.src = `${data.url}?check=${Date.now()}`;
    });
    setUploadMsg(seen
      ? `Uploaded as ${data.name}. Save the product to use it.`
      : `Uploaded as ${data.name}, but the site can't show it yet. Check that the backend's Supabase project is the one the site reads from.`, !seen);
  } catch (err) {
    setUploadMsg(err.message, true);
  } finally {
    btn.disabled = false;
    btn.textContent = 'Upload';
  }
});

// Open Add form
document.getElementById('openAddProduct').addEventListener('click', () => {
  editingProductId = null;
  document.getElementById('productFormTitle').textContent = 'Add Product';
  document.getElementById('pName').value      = '';
  document.getElementById('pPrice').value     = '';
  document.getElementById('pCategory').value  = '';
  document.getElementById('pImage').value     = '';
  document.getElementById('pBackImage').value = '';
  document.getElementById('pLiveLink').value  = '';
  setStudioFields({});
  document.getElementById('pDesc').value      = '';
  document.getElementById('pStock').value     = 'true';
  document.getElementById('pStockCount').value = '';
  selectedPrintSizeIds = new Set();
  updateFormForCategory('');
  document.getElementById('productForm').classList.remove('hidden');
});

// Open Edit form
async function openEditProduct(id) {
  try {
    const res = await fetch(`${API}/api/products/${id}`, { headers: authHeaders() });
    const p   = await res.json();
    editingProductId = id;
    document.getElementById('productFormTitle').textContent = 'Edit Product';
    document.getElementById('pName').value      = p.name;
    document.getElementById('pPrice').value     = p.price || '';
    document.getElementById('pCategory').value  = p.category || '';
    document.getElementById('pImage').value     = p.image_url  || '';
    document.getElementById('pBackImage').value = p.back_image || '';
    document.getElementById('pLiveLink').value  = p.live_link  || '';
    setStudioFields(p);
    document.getElementById('pDesc').value      = p.description || '';
    document.getElementById('pStock').value     = p.in_stock ? 'true' : 'false';
    document.getElementById('pStockCount').value = (p.stock === null || p.stock === undefined) ? '' : p.stock;

    // p.print_sizes is the backend's LIVE-joined array — pull just the ids
    // back out to pre-check the right boxes.
    selectedPrintSizeIds = new Set((p.print_sizes || []).map(s => s.id));

    updateFormForCategory(p.category || '');
    document.getElementById('productForm').classList.remove('hidden');
    document.getElementById('productForm').scrollIntoView({ behavior: 'smooth' });
  } catch (err) { console.error('Edit product error:', err); }
}

// Cancel form
document.getElementById('cancelProductBtn').addEventListener('click', () => {
  document.getElementById('productForm').classList.add('hidden');
  editingProductId = null;
});

// Save product
document.getElementById('saveProductBtn').addEventListener('click', async () => {
  const msgEl    = document.getElementById('productMsg');
  const category = document.getElementById('pCategory').value.trim();
  const stockRaw = document.getElementById('pStockCount').value.trim();

  const body = {
    name:        document.getElementById('pName').value.trim(),
    category:    category,
    image_url:   document.getElementById('pImage').value.trim(),
    description: document.getElementById('pDesc').value.trim(),
  };

  if (!body.name) { msgEl.textContent = 'Name is required.'; msgEl.className = 'form-msg error'; return; }
  if (!category)  { msgEl.textContent = 'Category is required.'; msgEl.className = 'form-msg error'; return; }

  if (category === 'Apparels & Merchandise') {
    body.price      = document.getElementById('pPrice').value;
    body.back_image = document.getElementById('pBackImage').value.trim();
    body.in_stock   = document.getElementById('pStock').value === 'true';
    body.stock      = stockRaw === '' ? null : parseInt(stockRaw, 10);
    body.second_view = document.getElementById('pSecondView').value;
    body.one_size    = document.getElementById('pOneSize').value === 'true';
    body.ready_made  = document.getElementById('pReadyMade').value === 'true';
    body.allow_backorder = document.getElementById('pBackorder').value === 'true';
    STUDIO_IMAGE_FIELDS.forEach(([elId, key]) => { body[key] = document.getElementById(elId).value.trim(); });
    body.print_targets = {
      front: document.getElementById('pTargetFront').value || null,
      back:  document.getElementById('pTargetBack').value || null,
    };
    if (Object.keys(manualZones).length) body.print_zones_manual = manualZones;
    body.redetect_zones = document.getElementById('pRedetect').checked;
    body.print_size_ids = Array.from(selectedPrintSizeIds);

    if (!body.price) { msgEl.textContent = 'Price is required for Apparel & Merchandise.'; msgEl.className = 'form-msg error'; return; }
  }

  if (category === 'Web Development') {
    body.live_link = document.getElementById('pLiveLink').value.trim();
    body.in_stock  = true; // not meaningful for webdev, kept true so it never shows as "Out"
  }

  if (category === 'Graphic Design') {
    body.print_size_ids = Array.from(selectedPrintSizeIds);
    body.in_stock        = true; // free/always-browsable — not stock-tracked
  }

  try {
    const url    = editingProductId ? `${API}/api/products/${editingProductId}` : `${API}/api/products`;
    const method = editingProductId ? 'PUT' : 'POST';
    if (body.print_targets && (body.print_targets.front || body.print_targets.back)) {
      msgEl.textContent = 'Saving… finding the print areas can take a few seconds.';
      msgEl.className   = 'form-msg';
    }
    const res    = await fetch(url, { method, headers: authHeaders(), body: JSON.stringify(body) });
    const data   = await res.json();

    if (!res.ok) { msgEl.textContent = data.error || 'Failed.'; msgEl.className = 'form-msg error'; return; }

    const zoneNote = describeZoneStatus(data.zone_status);
    const zoneTrouble = /not found|could not/.test(zoneNote);
    msgEl.textContent = (editingProductId ? 'Product updated.' : 'Product added.') + zoneNote;
    msgEl.className   = zoneTrouble ? 'form-msg error' : 'form-msg success';
    if (zoneTrouble) {
      // Keep the form open so the admin can try again; a new product is now
      // an edit, so a second save updates it instead of adding a duplicate.
      if (!editingProductId && data.id) editingProductId = data.id;
      storedZones = data.print_zones || {};
      manualZones = {};
      document.getElementById('pRedetect').checked = false;
      renderZonePreview(data.image_url || '');
      return;
    }
    setTimeout(() => {
      document.getElementById('productForm').classList.add('hidden');
      editingProductId = null;
      loadProducts();
    }, 1000);
  } catch { msgEl.textContent = 'Network error.'; msgEl.className = 'form-msg error'; }
});

// Delete product
async function deleteProduct(id) {
  if (!confirm('Delete this product?')) return;
  try {
    await fetch(`${API}/api/products/${id}`, { method: 'DELETE', headers: authHeaders() });
    loadProducts();
  } catch (err) { console.error('Delete error:', err); }
}

// ── ORDERS ───────────────────────────────────────────
// Customer uploads are public copies; the untouched print original sits in a
// private bucket under the same <userId>/<uuid>.<ext> path.
const UPLOAD_PATH = /\/object\/public\/[^/]+\/(\d+\/[0-9a-f-]{36}\.(?:png|jpg|webp|gif))$/;

function addOriginalButtons(cell, order) {
  const items = Array.isArray(order.items) ? order.items : [];
  items.forEach(item => (item.designs || []).forEach(d => {
    const m = UPLOAD_PATH.exec(String(d.src || ''));
    if (!m) return;
    const btn = document.createElement('button');
    btn.className = 'action-btn';
    btn.textContent = `Original: ${d.name || 'Design'}`;
    btn.addEventListener('click', () => openPrintOriginal(m[1]));
    cell.appendChild(document.createElement('br'));
    cell.appendChild(btn);
  }));
}

async function openPrintOriginal(path) {
  // Open the tab now (inside the click) so the popup blocker allows it.
  const tab = window.open('', '_blank');
  try {
    const data = await fetchJson(`${API}/api/uploads/original?path=${encodeURIComponent(path)}`, { headers: authHeaders() });
    if (tab) tab.location = data.url; else window.location = data.url;
  } catch (err) {
    if (tab) tab.close();
    alert(friendlyError(err));
  }
}

// "2026-11-25..." -> "Wed, Nov 25" (calendar dates carry no zone, so read as UTC).
function formatDay(value) {
  const [y, m, d] = String(value).slice(0, 10).split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d)).toLocaleDateString('en-US', { timeZone: 'UTC', weekday: 'short', month: 'short', day: 'numeric' });
}
const DELIVERY_NAMES = { express: 'Express', standard: 'Standard', no_rush: 'No-Rush' };

// Under the status badge: the option the customer chose, the date promised, and a backorder flag.
function deliveryCell(o) {
  const parts = [];
  if (o.shipping_method) {
    const when = o.est_delivery_max ? ` · by ${formatDay(o.est_delivery_max)}` : '';
    parts.push(`<small style="color:var(--ink-muted)">${escHtml(DELIVERY_NAMES[o.shipping_method] || o.shipping_method)}${escHtml(when)}</small>`);
  }
  if (o.backordered) parts.push('<small style="color:#f59e0b;font-weight:700">BACKORDER, restock first</small>');
  return parts.length ? `<br>${parts.join('<br>')}` : '';
}

async function loadOrders() {
  showTableSkeleton('ordersBody', 6, 6);
  try {
    const data = await fetchJson(`${API}/api/orders`, { headers: authHeaders() });
    const body = document.getElementById('ordersBody');
    body.innerHTML = '';

    if (!data.length) { body.innerHTML = `<tr><td colspan="6" style="text-align:center;color:var(--ink-muted);padding:2rem">No orders yet.</td></tr>`; return; }

    data.forEach(o => {
      const tr = document.createElement('tr');
      tr.innerHTML = `
        <td>#${escHtml(o.id)}</td>
        <td>${escHtml(o.customer_name || '—')}<br><small style="color:var(--ink-muted)">${escHtml(o.customer_email || '')}</small></td>
        <td>${formatMoney(o.total, o.currency)}</td>
        <td><span class="badge badge-${o.status === 'delivered' ? 'success' : o.status === 'cancelled' ? 'failed' : 'pending'}">${escHtml(o.status)}</span>${deliveryCell(o)}</td>
        <td>${new Date(o.created_at).toLocaleDateString()}</td>
        <td>
          <select class="status-select" onchange="updateOrderStatus(${Number(o.id)}, this.value)">
            <option ${o.status === 'processing' ? 'selected' : ''}>processing</option>
            <option ${o.status === 'shipped'    ? 'selected' : ''}>shipped</option>
            <option ${o.status === 'delivered'  ? 'selected' : ''}>delivered</option>
            <option ${o.status === 'cancelled'  ? 'selected' : ''}>cancelled</option>
          </select>
          <button class="action-btn danger" onclick="refundOrder(${Number(o.id)}, ${Number(o.total)}, '${escHtml(o.currency || 'USD')}')"
            ${(o.payment_status === 'refunded' || !o.payment_ref) ? 'disabled' : ''}>
            ${o.payment_status === 'refunded' ? 'Refunded' : 'Refund'}
          </button>
        </td>`;
      addOriginalButtons(tr.lastElementChild, o);
      body.appendChild(tr);
    });
  } catch (err) {
    console.error('Orders error:', err);
    showError('ordersBody', friendlyError(err), loadOrders);
  }
}

async function refundOrder(id, total, currency = 'USD') {
  if (!confirm(`Refund order #${id} for ${formatMoney(total, currency)}? This cannot be undone from here.`)) return;
  try {
    const res  = await fetch(`${API}/api/orders/${id}/refund`, {
      method: 'POST',
      headers: authHeaders(),
      body: JSON.stringify({}) // full refund by default
    });
    const data = await res.json();
    if (!res.ok) { alert(data.error || 'Refund failed.'); return; }
    alert('Refund initiated successfully.');
    loadOrders();
  } catch (err) {
    console.error('Refund error:', err);
    alert('Network error — refund request failed.');
  }
}

async function updateOrderStatus(id, status) {
  if (status === 'cancelled' && !confirm('Cancel this order? Stock it took goes back on the shelf, and a cancelled order can\u2019t be reopened. Cancelling does not refund the customer: use Refund for that.')) {
    loadOrders();
    return;
  }
  try {
    const res = await fetch(`${API}/api/orders/${id}/status`, {
      method: 'PUT',
      headers: authHeaders(),
      body: JSON.stringify({ status })
    });
    if (!res.ok) {
      const data = await res.json().catch(() => ({}));
      alert(data.error || 'Could not change the status.');
      loadOrders();
    } else if (status === 'cancelled') {
      loadOrders();
    }
  } catch (err) { console.error('Update status error:', err); }
}

// ── CALENDAR / TRANSACTIONS ───────────────────────────
function initCalendar() {
  const now = new Date();
  calYear   = now.getFullYear();
  calMonth  = now.getMonth() + 1;
  renderCalendar();
}

document.getElementById('calPrev').addEventListener('click', () => {
  calMonth--;
  if (calMonth < 1) { calMonth = 12; calYear--; }
  renderCalendar();
});

document.getElementById('calNext').addEventListener('click', () => {
  calMonth++;
  if (calMonth > 12) { calMonth = 1; calYear++; }
  renderCalendar();
});

async function renderCalendar() {
  const months = ['January','February','March','April','May','June','July','August','September','October','November','December'];
  document.getElementById('calTitle').textContent = `${months[calMonth - 1]} ${calYear}`;

  const grid = document.getElementById('calGrid');
  grid.innerHTML = Array.from({ length: 35 }, () => '<span class="skel cal-skel"></span>').join('');

  let summary = [];
  try {
    summary = await fetchJson(`${API}/api/transactions/summary/${calYear}/${calMonth}`, { headers: authHeaders() });
  } catch (err) {
    console.error('Calendar error:', err);
    showError(grid, friendlyError(err), renderCalendar);
    return;
  }

  const datesWithData = new Set((Array.isArray(summary) ? summary : []).map(s => s.date?.slice(0, 10)));

  grid.innerHTML = '';

  ['Sun','Mon','Tue','Wed','Thu','Fri','Sat'].forEach(d => {
    const el = document.createElement('div');
    el.className = 'cal-day-name';
    el.textContent = d;
    grid.appendChild(el);
  });

  const firstDay = new Date(calYear, calMonth - 1, 1).getDay();
  const daysInMonth = new Date(calYear, calMonth, 0).getDate();
  const today = new Date().toISOString().slice(0, 10);

  for (let i = 0; i < firstDay; i++) {
    const el = document.createElement('div');
    el.className = 'cal-day empty';
    grid.appendChild(el);
  }

  for (let d = 1; d <= daysInMonth; d++) {
    const dateStr = `${calYear}-${String(calMonth).padStart(2,'0')}-${String(d).padStart(2,'0')}`;
    const el = document.createElement('div');
    el.className = 'cal-day';
    if (dateStr === today)             el.classList.add('today');
    if (datesWithData.has(dateStr))    el.classList.add('has-data');
    el.textContent = d;
    el.addEventListener('click', () => loadDayTransactions(dateStr, el));
    grid.appendChild(el);
  }

  document.getElementById('txDetail').classList.add('hidden');
}

async function loadDayTransactions(dateStr, dayEl) {
  document.querySelectorAll('.cal-day').forEach(d => d.classList.remove('selected'));
  dayEl.classList.add('selected');

  const detail = document.getElementById('txDetail');
  detail.classList.remove('hidden');
  document.getElementById('txDetailDate').textContent = new Date(dateStr + 'T00:00:00').toDateString();

  document.getElementById('txOrders').innerHTML   = skelLines(3);
  document.getElementById('txPayments').innerHTML = skelLines(3);

  try {
    const [orders, payments] = await Promise.all([
      fetchJson(`${API}/api/orders/by-date/${dateStr}`,       { headers: authHeaders() }),
      fetchJson(`${API}/api/transactions/by-date/${dateStr}`, { headers: authHeaders() }),
    ]);

    const ordersEl = document.getElementById('txOrders');
    if (!orders.length) {
      ordersEl.innerHTML = `<p class="tx-empty">No orders on this date.</p>`;
    } else {
      ordersEl.innerHTML = orders.map(o => `
        <div class="tx-item">
          <span class="tx-item-label">#${escHtml(o.id)} — ${escHtml(o.customer_name || 'Guest')}</span>
          <span class="tx-item-val">${formatMoney(o.total, o.currency)}</span>
        </div>`).join('');
    }

    const paymentsEl = document.getElementById('txPayments');
    if (!payments.length) {
      paymentsEl.innerHTML = `<p class="tx-empty">No payments on this date.</p>`;
    } else {
      paymentsEl.innerHTML = payments.map(t => `
        <div class="tx-item">
          <span class="tx-item-label">${escHtml(t.reference || 'N/A')}</span>
          <span class="tx-item-val">${formatMoney(t.amount, 'USD')} <span class="badge badge-${t.status === 'success' ? 'success' : 'failed'}">${escHtml(t.status)}</span></span>
        </div>`).join('');
    }

  } catch (err) {
    console.error('Day transactions error:', err);
    showError('txOrders', friendlyError(err), () => loadDayTransactions(dateStr, dayEl));
    document.getElementById('txPayments').innerHTML = '';
  }
}

// ── USERS ─────────────────────────────────────────────
async function loadUsers() {
  showTableSkeleton('usersBody', 5, 5);
  try {
    const data = await fetchJson(`${API}/api/users`, { headers: authHeaders() });
    const body = document.getElementById('usersBody');
    body.innerHTML = '';

    if (!data.length) { body.innerHTML = `<tr><td colspan="5" style="text-align:center;color:var(--ink-muted);padding:2rem">No users yet.</td></tr>`; return; }

    data.forEach(u => {
      const tr = document.createElement('tr');
      tr.innerHTML = `
        <td>${escHtml(u.name)}</td>
        <td>${escHtml(u.email)}</td>
        <td><span class="badge badge-${u.role === 'admin' ? 'admin' : 'user'}">${escHtml(u.role)}</span></td>
        <td><span class="badge badge-${u.verified ? 'success' : 'pending'}">${u.verified ? 'Yes' : 'No'}</span></td>
        <td>${new Date(u.created_at).toLocaleDateString()}</td>`;
      body.appendChild(tr);
    });
  } catch (err) {
    console.error('Users error:', err);
    showError('usersBody', friendlyError(err), loadUsers);
  }
}

// ── BOSSY BOT (read-only chat log) ───────────────────
// Everything a customer or Bossy wrote goes in with textContent, never innerHTML.
let bossyPage = 1;
let bossyPages = 1;

function bossyEl(tag, cls, text) {
  const n = document.createElement(tag);
  if (cls) n.className = cls;
  if (text != null) n.textContent = text;
  return n;
}
const bossyWhen = (iso) => new Date(iso).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' });

async function loadBossy() {
  document.getElementById('bossyError').innerHTML = '';
  showBossyList();
  loadBossyStats();
  loadBossyList(bossyPage);
}

async function loadBossyStats() {
  try {
    const s = await fetchJson(`${API}/api/bossy-admin/stats`, { headers: authHeaders() });
    document.getElementById('bossyToday').textContent = s.conversations.today;
    document.getElementById('bossyWeek').textContent = s.conversations.week;
    document.getElementById('bossyMonth').textContent = s.conversations.month;
    document.getElementById('bossyQuestions').textContent = s.userMessages30d;
    const tools = s.topTools.map(t => `${t.name} ×${t.count}`).join(' · ');
    document.getElementById('bossyNote').textContent =
      `Last 30 days: ${s.signedIn} signed-in, ${s.guests} guest.` + (tools ? ` Most used tools: ${tools}.` : '');
  } catch (err) {
    console.error('Bossy stats error:', err);
    showError('bossyError', friendlyError(err), loadBossy);
  }
}

async function loadBossyList(page) {
  showTableSkeleton('bossyBody', 4, 5);
  try {
    const data = await fetchJson(`${API}/api/bossy-admin/conversations?page=${page}`, { headers: authHeaders() });
    bossyPage = data.page;
    bossyPages = Math.max(1, Math.ceil(data.total / data.pageSize));
    const body = document.getElementById('bossyBody');
    body.replaceChildren();

    if (!data.conversations.length) {
      const td = bossyEl('td', null, 'No conversations yet. They appear here once customers start chatting with Bossy.');
      td.colSpan = 4;
      td.style.cssText = 'text-align:center;color:var(--ink-muted);padding:2rem';
      body.append(bossyEl('tr')).append(td);
    }
    data.conversations.forEach(c => {
      const tr = bossyEl('tr', 'bossy-row');
      tr.tabIndex = 0;
      tr.append(
        bossyEl('td', null, c.who),
        bossyEl('td', null, bossyWhen(c.updatedAt)),
        bossyEl('td', null, c.messageCount),
        bossyEl('td', 'bossy-preview', c.preview || '—'),
      );
      const open = () => openBossyChat(c.id);
      tr.addEventListener('click', open);
      tr.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); open(); } });
      body.append(tr);
    });

    document.getElementById('bossyPageLabel').textContent = `Page ${bossyPage} of ${bossyPages}`;
    document.getElementById('bossyPrev').disabled = bossyPage <= 1;
    document.getElementById('bossyNext').disabled = bossyPage >= bossyPages;
  } catch (err) {
    console.error('Bossy list error:', err);
    showError('bossyBody', friendlyError(err), () => loadBossyList(bossyPage));
  }
}

function showBossyList() {
  document.getElementById('bossyListView').classList.remove('hidden');
  document.getElementById('bossyDetailView').classList.add('hidden');
}

async function openBossyChat(id) {
  const thread = document.getElementById('bossyThread');
  thread.replaceChildren(bossyEl('p', 'bossy-note', 'Loading…'));
  document.getElementById('bossyListView').classList.add('hidden');
  document.getElementById('bossyDetailView').classList.remove('hidden');
  try {
    const c = await fetchJson(`${API}/api/bossy-admin/conversations/${encodeURIComponent(id)}`, { headers: authHeaders() });
    const who = c.who ? `${c.who.name}${c.who.email ? ` (${c.who.email})` : ''}` : 'Guest';
    document.getElementById('bossyDetailMeta').textContent = `${who} · started ${bossyWhen(c.createdAt)}`;
    thread.replaceChildren();
    c.messages.forEach(m => {
      if (m.role === 'tool') {
        thread.append(bossyEl('div', 'bossy-tool', `⚙ ${m.tool || 'tool'}  ${m.text}`));
      } else {
        thread.append(bossyEl('div', `bossy-msg bossy-msg--${m.role === 'user' ? 'user' : 'bot'}`, m.text));
      }
    });
  } catch (err) {
    console.error('Bossy chat error:', err);
    thread.replaceChildren(bossyEl('p', 'bossy-note', friendlyError(err)));
  }
}

document.getElementById('bossyPrev').addEventListener('click', () => loadBossyList(bossyPage - 1));
document.getElementById('bossyNext').addEventListener('click', () => loadBossyList(bossyPage + 1));
document.getElementById('bossyBack').addEventListener('click', showBossyList);

// ── PRINT PRICING ─────────────────────────────────────
async function loadPrintPricing() {
  showTableSkeleton('pricingBody', 4, 3);
  try {
    const data = await fetchJson(`${API}/api/print-pricing`, { headers: authHeaders() });
    const body = document.getElementById('pricingBody');
    body.innerHTML = '';

    data.forEach(p => {
      const tr = document.createElement('tr');
      tr.innerHTML = `
        <td>${p.size_label}</td>
        <td>${p.dimensions}</td>
        <td>
          <input class="pricing-input" type="number" value="${p.price}" 
            step="0.01" min="0" data-id="${p.id}" 
            style="background:var(--surface2);border:1px solid var(--border);
            color:var(--ink);border-radius:6px;padding:0.3rem 0.6rem;width:80px"/>
        </td>
        <td>
          <button class="action-btn" onclick="savePrintPrice(${p.id})">Save</button>
        </td>`;
      body.appendChild(tr);
    });
  } catch (err) {
    console.error('Print pricing error:', err);
    showError('pricingBody', friendlyError(err), loadPrintPricing);
  }
}

let editingQrId = null;
let qrStatsChart = null;

// ── LOAD QR CODES LIST ───────────────────────────────
async function loadQrCodes() {
  showTableSkeleton('qrBody', 6, 4);
  try {
    const data = await fetchJson(`${API}/api/qr`, { headers: authHeaders() });
    const body = document.getElementById('qrBody');
    body.innerHTML = '';

    if (!data.length) {
      body.innerHTML = `<tr><td colspan="6" style="text-align:center;color:var(--ink-muted);padding:2rem">No QR codes yet. Create one to get started.</td></tr>`;
      return;
    }

    data.forEach(qr => {
      const tr = document.createElement('tr');
      tr.innerHTML = `
        <td>${qr.label || '—'}</td>
        <td><code>${qr.slug}</code></td>
        <td style="max-width:220px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap" title="${qr.destination_url}">${qr.destination_url}</td>
        <td>${qr.scan_count}</td>
        <td><span class="badge badge-${qr.is_active ? 'success' : 'failed'}">${qr.is_active ? 'Active' : 'Inactive'}</span></td>
        <td>
          <button class="action-btn" onclick="downloadQrImage(${qr.id}, '${qr.slug}')">Download</button>
          <button class="action-btn" onclick="openQrStats(${qr.id}, '${(qr.label || qr.slug).replace(/'/g, "\\'")}')">Stats</button>
          <button class="action-btn" onclick="openEditQr(${qr.id})">Edit</button>
          <button class="action-btn danger" onclick="deleteQrCode(${qr.id})">Delete</button>
        </td>`;
      body.appendChild(tr);
    });
  } catch (err) {
    console.error('QR codes error:', err);
    showError('qrBody', friendlyError(err), loadQrCodes);
  }
}

// ── OPEN ADD FORM ─────────────────────────────────────
document.getElementById('openAddQr').addEventListener('click', () => {
  editingQrId = null;
  document.getElementById('qrFormTitle').textContent = 'New QR Code';
  document.getElementById('qrLabel').value       = '';
  document.getElementById('qrSlug').value        = '';
  document.getElementById('qrSlug').disabled     = false;
  document.getElementById('qrDestination').value = '';
  document.getElementById('qrMsg').textContent   = '';
  document.getElementById('qrForm').classList.remove('hidden');
});

// ── OPEN EDIT FORM ─────────────────────────────────────
async function openEditQr(id) {
  try {
    const res  = await fetch(`${API}/api/qr`, { headers: authHeaders() });
    const list = await res.json();
    const qr   = list.find(q => q.id === id);
    if (!qr) return;

    editingQrId = id;
    document.getElementById('qrFormTitle').textContent = 'Edit QR Code';
    document.getElementById('qrLabel').value       = qr.label || '';
    document.getElementById('qrSlug').value        = qr.slug;
    document.getElementById('qrSlug').disabled     = true;
    document.getElementById('qrDestination').value = qr.destination_url;
    document.getElementById('qrMsg').textContent   = '';
    document.getElementById('qrForm').classList.remove('hidden');
    document.getElementById('qrForm').scrollIntoView({ behavior: 'smooth' });
  } catch (err) { console.error('Edit QR error:', err); }
}

// ── CANCEL FORM ────────────────────────────────────────
document.getElementById('cancelQrBtn').addEventListener('click', () => {
  document.getElementById('qrForm').classList.add('hidden');
  editingQrId = null;
});

// ── SAVE (CREATE OR UPDATE) ────────────────────────────
document.getElementById('saveQrBtn').addEventListener('click', async () => {
  const msgEl       = document.getElementById('qrMsg');
  const label       = document.getElementById('qrLabel').value.trim();
  const slug        = document.getElementById('qrSlug').value.trim();
  const destination = document.getElementById('qrDestination').value.trim();

  if (!destination || (!editingQrId && !slug)) {
    msgEl.textContent = 'Slug and destination URL are required.';
    msgEl.className   = 'form-msg error';
    return;
  }

  try {
    let res;
    if (editingQrId) {
      res = await fetch(`${API}/api/qr/${editingQrId}`, {
        method:  'PATCH',
        headers: authHeaders(),
        body:    JSON.stringify({ destinationUrl: destination, label })
      });
    } else {
      res = await fetch(`${API}/api/qr`, {
        method:  'POST',
        headers: authHeaders(),
        body:    JSON.stringify({ slug, destinationUrl: destination, label })
      });
    }

    const data = await res.json();
    if (!res.ok) { msgEl.textContent = data.error || 'Failed.'; msgEl.className = 'form-msg error'; return; }

    msgEl.textContent = editingQrId ? 'QR code updated.' : 'QR code created.';
    msgEl.className   = 'form-msg success';
    setTimeout(() => {
      document.getElementById('qrForm').classList.add('hidden');
      editingQrId = null;
      loadQrCodes();
    }, 1000);
  } catch { msgEl.textContent = 'Network error.'; msgEl.className = 'form-msg error'; }
});

// ── DELETE ─────────────────────────────────────────────
async function deleteQrCode(id) {
  if (!confirm('Delete this QR code? Any printed copies will stop working immediately, and all its scan history will be lost.')) return;
  try {
    await fetch(`${API}/api/qr/${id}`, { method: 'DELETE', headers: authHeaders() });
    loadQrCodes();
  } catch (err) { console.error('Delete QR error:', err); }
}

// ── DOWNLOAD QR IMAGE ──────────────────────────────────
async function downloadQrImage(id, slug) {
  try {
    const res = await fetch(`${API}/api/qr/${id}/image`, { headers: authHeaders() });
    if (!res.ok) { alert('Failed to generate QR image.'); return; }

    const blob = await res.blob();
    const url  = URL.createObjectURL(blob);
    const a    = document.createElement('a');
    a.href     = url;
    a.download = `qr-${slug}.png`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  } catch (err) {
    console.error('QR image download error:', err);
    alert('Network error — could not download QR image.');
  }
}

// ── STATS MODAL ────────────────────────────────────────
async function openQrStats(id, title) {
  document.getElementById('qrStatsTitle').textContent = `Scan Stats — ${title}`;
  document.getElementById('qrStatsTotal').innerHTML    = '<span class="skel skel-line" style="width:35%"></span>';
  document.getElementById('qrStatsChart').classList.add('hidden');
  document.getElementById('qrStatsState').innerHTML    = '<span class="skel skel-block chart"></span>';
  document.getElementById('qrStatsModal').classList.remove('hidden');

  try {
    const data = await fetchJson(`${API}/api/qr/${id}/stats`, { headers: authHeaders() });
    if (!Array.isArray(data.dailyScans)) throw new Error('Unexpected response from the server.');
    if (typeof Chart === 'undefined') throw new Error('The chart library could not be loaded.');
    document.getElementById('qrStatsState').innerHTML = '';
    document.getElementById('qrStatsChart').classList.remove('hidden');

    document.getElementById('qrStatsTotal').textContent = `${data.totalScans} total scan${data.totalScans !== 1 ? 's' : ''}`;

    const labels = data.dailyScans.map(d => new Date(d.day).toLocaleDateString('en-US', { month: 'short', day: 'numeric' }));
    const values = data.dailyScans.map(d => d.count);

    const ctx = document.getElementById('qrStatsChart').getContext('2d');
    if (qrStatsChart) qrStatsChart.destroy();

    qrStatsChart = new Chart(ctx, {
      type: 'line',
      data: {
        labels: labels.length ? labels : ['No scans yet'],
        datasets: [{
          label: 'Scans',
          data: values.length ? values : [0],
          borderColor: '#7fe8b8',
          backgroundColor: 'rgba(10, 237, 227, 0.18)',
          fill: true,
          tension: 0.3,
        }]
      },
      options: {
        responsive: true,
        plugins: { legend: { display: false } },
        scales: { y: { beginAtZero: true, ticks: { stepSize: 1 } } }
      }
    });
  } catch (err) {
    console.error('QR stats error:', err);
    document.getElementById('qrStatsTotal').textContent = '';
    showError('qrStatsState', friendlyError(err), () => openQrStats(id, title));
  }
}

document.getElementById('closeQrStatsBtn').addEventListener('click', () => {
  document.getElementById('qrStatsModal').classList.add('hidden');
});

async function savePrintPrice(id) {
  const input = document.querySelector(`.pricing-input[data-id="${id}"]`);
  const price = input?.value;
  if (!price) return;
  try {
    const res = await fetch(`${API}/api/print-pricing/${id}`, {
      method: 'PUT',
      headers: authHeaders(),
      body: JSON.stringify({ price })
    });
    if (res.ok) {
      input.style.borderColor = 'var(--success)';
      setTimeout(() => input.style.borderColor = 'var(--border)', 1500);
    }
  } catch (err) { console.error('Save price error:', err); }
}