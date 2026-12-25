/* ================================
   JAIFORE — COOKIE CONSENT BANNER
   scripts/cookie-consent.js
   ================================ */

(function () {
  const KEY = 'jaifore_cookie_consent_v2';

  // Meta and Google leave these on the visitor's browser; take them off when consent is withdrawn
  function clearTrackerCookies() {
    const host = location.hostname.split('.');
    const domains = ['', location.hostname];
    for (let i = 1; i < host.length - 1; i++) domains.push('.' + host.slice(i).join('.'));
    domains.push('.' + location.hostname);
    document.cookie.split(';').forEach((c) => {
      const name = c.split('=')[0].trim();
      if (!/^(_fbp|_fbc|_ga|_gid|_gat)/.test(name)) return;
      domains.forEach((d) => {
        document.cookie = name + '=; expires=Thu, 01 Jan 1970 00:00:00 GMT; path=/' + (d ? '; domain=' + d : '');
      });
    });
  }

  // Opens the banner. Runs on first visit, and again from the footer "Cookie settings" link.
  function show() {
  if (document.getElementById('cookieBanner')) return;
  const before = localStorage.getItem(KEY);

  const banner = document.createElement('div');
  banner.id = 'cookieBanner';
  banner.style.cssText = `
    position: fixed;
    bottom: 0; left: 0; right: 0;
    background: #1a1a2e;
    color: #f5f0e8;
    padding: 1.2rem 2rem;
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 1.5rem;
    flex-wrap: wrap;
    z-index: 99999;
    box-shadow: 0 -4px 24px rgba(0,0,0,0.3);
    font-family: 'Karla', sans-serif;
    font-size: 0.85rem;
    line-height: 1.6;
    transform: translateY(100%);
    transition: transform 0.4s cubic-bezier(0.34, 1.56, 0.64, 1);
  `;

  banner.innerHTML = `
    <div style="flex:1;min-width:240px;">
      🍪 We use essential cookies and localStorage to keep you logged in and maintain your cart.
      If you accept, we also use advertising and analytics tools (Meta and Google) to measure our ads and improve the site.
      Decline and they stay off.
      <a href="privacy-policy.html" style="color:#c4a8f0;text-decoration:underline;margin-left:4px;">Learn more</a>
    </div>
    <div style="display:flex;gap:0.6rem;flex-shrink:0;">
      <button id="cookieDecline" style="
        background: transparent;
        border: 1px solid rgba(255,255,255,0.3);
        color: #f5f0e8;
        padding: 0.5rem 1.2rem;
        border-radius: 8px;
        font-family: 'Karla', sans-serif;
        font-size: 0.82rem;
        cursor: pointer;
        transition: all 0.2s;
      ">Decline</button>
      <button id="cookieAccept" style="
        background: #8932bb;
        border: none;
        color: #fff;
        padding: 0.5rem 1.4rem;
        border-radius: 8px;
        font-family: 'Karla', sans-serif;
        font-size: 0.82rem;
        font-weight: 700;
        cursor: pointer;
        transition: all 0.2s;
      ">Accept</button>
    </div>
  `;

  document.body.appendChild(banner);

  // Slide in after a short delay
  setTimeout(() => {
    banner.style.transform = 'translateY(0)';
  }, 800);

  function dismiss(choice) {
    localStorage.setItem(KEY, choice);
    window.dispatchEvent(new CustomEvent('jaifore:consent', { detail: choice }));
    banner.style.transform = 'translateY(100%)';
    setTimeout(() => banner.remove(), 400);
    if (before === 'accepted' && choice === 'declined') {
      // Scripts that already loaded cannot be unloaded: clear their cookies and reload without them
      clearTrackerCookies();
      setTimeout(() => location.reload(), 450);
    }
  }

  document.getElementById('cookieAccept').addEventListener('click', () => dismiss('accepted'));
  document.getElementById('cookieDecline').addEventListener('click', () => dismiss('declined'));
  }

  if (!localStorage.getItem(KEY)) show();

  document.addEventListener('click', (e) => {
    const link = e.target.closest && e.target.closest('[data-cookie-settings]');
    if (!link) return;
    e.preventDefault();
    show();
  });
})();
