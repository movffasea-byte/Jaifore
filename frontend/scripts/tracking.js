/* ================================
   JAIFORE — AD & ANALYTICS TRACKING
   frontend/scripts/tracking.js

   Meta Pixel and Google Analytics 4, switched on only when BOTH are true:
     1. an ID is set in window.JAIFORE_TRACKING (scripts/config.js), and
     2. the visitor pressed Accept on the cookie banner.
   With no IDs or no consent nothing is loaded and every call below does nothing.

   Pages call window.JFTrack.* and never touch fbq/gtag directly. Every call is
   wrapped so a tracking problem can never break the cart or a payment.
   Load after scripts/config.js. Prices are USD (the store charges USD only).
   ================================ */
(function () {
  'use strict';

  var CFG = window.JAIFORE_TRACKING || {};
  var CONSENT_KEY = 'jaifore_cookie_consent_v2';
  var ATTR_KEY = 'jaifore_attribution';
  var ATTR_PARAMS = ['utm_source', 'utm_medium', 'utm_campaign', 'utm_content', 'utm_term', 'fbclid', 'ttclid', 'gclid'];
  var CURRENCY = 'USD';
  var started = false;

  // ── Campaign attribution (kept for the browser session only; never put in
  //    checkout or payment URLs) ──
  function captureAttribution() {
    try {
      var q = new URLSearchParams(window.location.search);
      var found = {};
      ATTR_PARAMS.forEach(function (k) {
        var v = q.get(k);
        if (v) found[k] = String(v).slice(0, 150);
      });
      if (Object.keys(found).length) sessionStorage.setItem(ATTR_KEY, JSON.stringify(found));
    } catch (e) { /* storage blocked: fine */ }
  }

  function attribution() {
    try { return JSON.parse(sessionStorage.getItem(ATTR_KEY)) || {}; } catch (e) { return {}; }
  }

  function hasConsent() {
    try { return localStorage.getItem(CONSENT_KEY) === 'accepted'; } catch (e) { return false; }
  }

  function live() { return started && (!!CFG.metaPixelId || !!CFG.ga4Id); }

  // ── Loaders ──
  function loadMeta(id) {
    if (window.fbq) return;
    var n = window.fbq = function () { n.callMethod ? n.callMethod.apply(n, arguments) : n.queue.push(arguments); };
    if (!window._fbq) window._fbq = n;
    n.push = n; n.loaded = true; n.version = '2.0'; n.queue = [];
    var s = document.createElement('script');
    s.async = true;
    s.src = 'https://connect.facebook.net/en_US/fbevents.js';
    document.head.appendChild(s);
    window.fbq('init', String(id));
  }

  function loadGA(id) {
    window.dataLayer = window.dataLayer || [];
    window.gtag = window.gtag || function () { window.dataLayer.push(arguments); };
    var s = document.createElement('script');
    s.async = true;
    s.src = 'https://www.googletagmanager.com/gtag/js?id=' + encodeURIComponent(id);
    document.head.appendChild(s);
    window.gtag('js', new Date());
    window.gtag('config', String(id));   // sends the page view
  }

  function start() {
    if (started || !hasConsent()) return;
    if (!CFG.metaPixelId && !CFG.ga4Id) return;
    started = true;
    try {
      if (CFG.metaPixelId) { loadMeta(CFG.metaPixelId); window.fbq('track', 'PageView'); }
      if (CFG.ga4Id) loadGA(CFG.ga4Id);
    } catch (e) { /* never break the page */ }
  }

  // ── Event helpers ──
  function money(n) { var v = Number(n); return isFinite(v) ? Math.round(v * 100) / 100 : 0; }
  function safe(fn) { return function () { try { if (live()) fn.apply(null, arguments); } catch (e) { /* ignore */ } }; }

  function fb() { if (window.fbq) window.fbq.apply(null, arguments); }
  function ga() { if (window.gtag) window.gtag.apply(null, arguments); }

  // p: { id, name, price, category }
  var viewContent = safe(function (p) {
    var id = String(p.id);
    fb('track', 'ViewContent', { content_ids: [id], content_name: p.name, content_type: 'product', content_category: p.category, value: money(p.price), currency: CURRENCY });
    ga('event', 'view_item', { currency: CURRENCY, value: money(p.price), items: [{ item_id: id, item_name: p.name, price: money(p.price) }] });
  });

  // p: { id, name, price, category }, qty: number added
  var addToCart = safe(function (p, qty) {
    var id = String(p.id), q = Math.max(1, parseInt(qty, 10) || 1), value = money(Number(p.price) * q);
    fb('track', 'AddToCart', { content_ids: [id], content_name: p.name, content_type: 'product', contents: [{ id: id, quantity: q }], value: value, currency: CURRENCY });
    ga('event', 'add_to_cart', { currency: CURRENCY, value: value, items: [{ item_id: id, item_name: p.name, price: money(p.price), quantity: q }] });
  });

  // cart: [{ id, name, price, qty }]
  var initiateCheckout = safe(function (cart) {
    var lines = (cart || []).map(function (i) { return { id: String(i.id), name: i.name, price: money(i.price), qty: Math.max(1, parseInt(i.qty, 10) || 1) }; });
    var value = money(lines.reduce(function (t, i) { return t + i.price * i.qty; }, 0));
    fb('track', 'InitiateCheckout', { content_ids: lines.map(function (i) { return i.id; }), contents: lines.map(function (i) { return { id: i.id, quantity: i.qty }; }), num_items: lines.length, value: value, currency: CURRENCY });
    ga('event', 'begin_checkout', { currency: CURRENCY, value: value, items: lines.map(function (i) { return { item_id: i.id, item_name: i.name, price: i.price, quantity: i.qty }; }) });
  });

  // order: { orderId, value, currency, items: [{ id, qty, price }] } — the server's
  // figures for a PAID order. Fires once per order, even across reloads.
  var purchase = safe(function (order) {
    if (!order || order.orderId == null || !(Number(order.value) >= 0)) return;
    var key = 'jaifore_purchase_tracked_' + order.orderId;
    try { if (localStorage.getItem(key)) return; localStorage.setItem(key, '1'); } catch (e) { /* if storage is blocked, the event id still lets Meta/GA de-duplicate */ }
    var items = order.items || [];
    var cur = order.currency || CURRENCY;
    fb('track', 'Purchase',
      { content_ids: items.map(function (i) { return String(i.id); }), contents: items.map(function (i) { return { id: String(i.id), quantity: i.qty }; }), content_type: 'product', value: money(order.value), currency: cur },
      { eventID: 'purchase_' + order.orderId });
    ga('event', 'purchase', { transaction_id: String(order.orderId), currency: cur, value: money(order.value),
      items: items.map(function (i) { return { item_id: String(i.id), price: money(i.price), quantity: i.qty }; }) });
  });

  captureAttribution();
  start();
  window.addEventListener('jaifore:consent', function (e) {
    if (e && e.detail === 'accepted') start();
  });

  window.JFTrack = {
    viewContent: viewContent,
    addToCart: addToCart,
    initiateCheckout: initiateCheckout,
    purchase: purchase,
    attribution: attribution,
  };
})();
