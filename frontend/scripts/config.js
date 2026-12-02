/* ================================
   JAIFORE — SHARED CONFIG
   frontend/scripts/config.js

   The one place the backend URL lives. Load this before any other script
   on the page; every script reads window.JAIFORE_API instead of its own copy.
   ================================ */
window.JAIFORE_API = 'https://jai-fore-production.up.railway.app';

// Ad and analytics IDs (see scripts/tracking.js). Leave blank to keep a tool off.
// They load only after the visitor accepts the cookie banner. These are public IDs, not secrets.
window.JAIFORE_TRACKING = {
  metaPixelId: '',   // Meta (Facebook/Instagram) Pixel ID
  ga4Id: ''          // Google Analytics 4 measurement ID, like G-XXXXXXXXXX
};
