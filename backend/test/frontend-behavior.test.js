/* ================================
   JAIFORE — FRONTEND BEHAVIOUR GUARDS
   backend/test/frontend-behavior.test.js

   Pins fixes for bugs that only showed up in a browser:
   - checkout showed a bag icon for catalogue items (relative image paths)
   - the + / - quantity buttons and card hearts did nothing, because an inline
     onclick="event.stopPropagation()" stopped the click before the page-level
     listener that handles it
   Run with: npx jest test/frontend-behavior.test.js
   ================================ */
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const FRONTEND = path.join(__dirname, '..', '..', 'frontend');
const read = (f) => fs.readFileSync(path.join(FRONTEND, f), 'utf8');

// The real function out of checkout.js (the rest of that file needs a browser).
function loadFunction(file, name) {
  const m = read(file).match(new RegExp(`function ${name}\\([^)]*\\) \\{[\\s\\S]*?\\n\\}`));
  if (!m) throw new Error(`${name} not found in ${file}`);
  return vm.runInNewContext(`(${m[0]})`);
}

describe('dashboard refunds (refundInfo)', () => {
  const refundInfo = loadFunction('scripts/dashboard.js', 'refundInfo');

  it('labels a full refund with its amount', () => {
    expect(refundInfo({ payment_status: 'refunded', refunded_amount: '25.00' }))
      .toMatchObject({ label: 'Refunded', full: true, amount: 25 });
  });

  it('labels a partial refund', () => {
    expect(refundInfo({ payment_status: 'partially_refunded', refunded_amount: '5.50' }))
      .toMatchObject({ label: 'Partially refunded', full: false, amount: 5.5 });
  });

  it('says nothing on a paid order', () => {
    expect(refundInfo({ payment_status: 'paid', refunded_amount: '0.00' })).toBeNull();
  });
});

describe('checkout item pictures (isImageSrc)', () => {
  const isImageSrc = loadFunction('scripts/checkout.js', 'isImageSrc');

  it.each([
    'images/148.png',                       // how catalogue products are stored
    'images/thumb/148.webp',
    '/images/148.png',
    'https://jaifore.org/images/148.png',
    'https://x.supabase.co/storage/v1/object/public/artwork/1/a.png',
    'data:image/png;base64,AAAA',
    'blob:https://jaifore.org/1234',
  ])('shows %s', (src) => expect(isImageSrc(src)).toBe(true));

  it.each([
    [''], [null], [undefined], [42], ['🛍'], ['no image here'],
    ['javascript:alert(1)'], ['javascript:alert(1)//x/'], ['data:text/html,<script>'],
  ])('falls back to the bag icon for %p', (src) => expect(isImageSrc(src)).toBe(false));

  it('accepts everything the cart drawer accepts, so the two never disagree again', () => {
    const drawer = read('scripts/mobile-app.js').match(/const isImage = \(src\) => ([^\n]+);/)[1];
    const drawerFn = vm.runInNewContext(`(src) => ${drawer}`);
    for (const src of ['images/1.png', '/a.png', 'https://a/b.png', 'data:image/png;base64,A', 'blob:x', '', null, 'nope', 'javascript:alert(1)']) {
      expect(isImageSrc(src)).toBe(!!drawerFn(src));
    }
  });
});

describe('controls handled by a page-level click listener must not stop the click', () => {
  // renderQtyStepper() and renderWishlistHeart() build buttons that services.js and
  // category.js handle with document.addEventListener('click', ...). A stopPropagation()
  // on them means that listener never runs and the button silently does nothing.
  const templateOf = (file, fn) => read(file).match(new RegExp(`function ${fn}\\([^)]*\\) \\{[\\s\\S]*?\\n\\}`))[0];

  it.each(['scripts/services.js', 'scripts/category.js'])('%s: the quantity stepper and card heart bubble their clicks', (file) => {
    expect(templateOf(file, 'renderQtyStepper')).not.toMatch(/stopPropagation/);
    expect(templateOf(file, 'renderWishlistHeart')).not.toMatch(/stopPropagation/);
  });

  it('the card still ignores clicks from the stepper and the heart, so it does not open the modal', () => {
    const card = read('scripts/product-card.js');
    expect(card).toMatch(/closest\('\.qty-stepper'\)/);
    expect(card).toMatch(/closest\('\.wishlist-heart-btn'\)/);
  });

  it('no markup anywhere blocks propagation with an inline onclick', () => {
    const offenders = [];
    for (const dir of ['', 'scripts', 'admin']) {
      for (const f of fs.readdirSync(path.join(FRONTEND, dir)).filter(n => /\.(js|html)$/.test(n))) {
        if (/onclick="[^"]*stopPropagation\(\)/.test(read(path.join(dir, f)))) offenders.push(path.join(dir, f));
      }
    }
    expect(offenders).toEqual([]);
  });
});

describe('cart drawer layering', () => {
  // The cookie banner is a full-width bar at the bottom of the screen, where the drawer's
  // Checkout button is. The drawer must sit above it or the button cannot be clicked.
  const zOf = (source, selectorStart) => {
    const block = source.slice(source.indexOf(selectorStart)).match(/\{[^}]*\}/)[0];
    return Number(block.match(/z-index:\s*(\d+)/)[1]);
  };

  it('the drawer and its backdrop are above the cookie banner', () => {
    const banner = Number(read('scripts/cookie-consent.js').match(/z-index:\s*(\d+)/)[1]);
    const css = read('styles/mobile.css');
    expect(zOf(css, '.cd-backdrop {')).toBeGreaterThan(banner);
    expect(zOf(css, '.cd-drawer {')).toBeGreaterThan(zOf(css, '.cd-backdrop {'));
  });
});

describe('design preview for the cart thumbnail (designedSnapshot)', () => {
  const src = read('scripts/configurator.js');
  const body = src.match(/async function designedSnapshot\([^)]*\) \{[\s\S]*?\n\}/)[0];
  const FALLBACK = 'images/blank.png';

  // Runs the real function against a small fake page.
  function run({ token = 't', width = 300, fetchRes, drawThrows = false } = {}) {
    const calls = { draws: [], fetch: null };
    const ctx = { fillRect() {}, fillStyle: '', drawImage: (...a) => { if (drawThrows) throw new Error('tainted'); calls.draws.push(a); } };
    const sandbox = {
      localStorage: { getItem: () => token },
      document: {
        getElementById: () => ({ offsetWidth: width, offsetHeight: width * 1.25 }),
        createElement: () => ({ getContext: () => ctx, toDataURL: () => 'data:image/jpeg;base64,AAAA' }),
      },
      currentGender: 'male',
      designsByView: { male_front: [{ src: 'a.png', x: 30, y: 60, w: 90, h: 90 }] },
      MOCKUPS: { male: { front: 'm.png' } },
      API: 'https://api',
      jfWeb: (u) => u,
      loadCorsImage: async () => ({}),
      fetch: async (url, opt) => { calls.fetch = { url, body: JSON.parse(opt.body) }; return fetchRes; },
    };
    const fn = vm.runInNewContext(`(${body})`, sandbox);
    return fn(FALLBACK).then((url) => ({ url, calls }));
  }

  it('uploads the garment with the designs on it and returns the short URL', async () => {
    const { url, calls } = await run({ fetchRes: { ok: true, json: async () => ({ url: 'https://s/p.jpg' }) } });
    expect(url).toBe('https://s/p.jpg');
    expect(calls.fetch.body.kind).toBe('preview');
    expect(calls.draws).toHaveLength(2);                 // garment + one design
    expect(calls.draws[1].slice(1)).toEqual([60, 120, 180, 180]); // positions scaled 300px -> 600px
  });

  it.each([
    ['not logged in', { token: null }],
    ['the upload is refused', { fetchRes: { ok: false, json: async () => ({}) } }],
    ['the canvas is tainted', { drawThrows: true, fetchRes: { ok: true, json: async () => ({ url: 'x' }) } }],
    ['the editor is not visible', { width: 0 }],
  ])('keeps the blank mockup when %s', async (_n, opts) => {
    expect((await run(opts)).url).toBe(FALLBACK);
  });
});

describe('ad tracking (tracking.js) respects consent and never double counts', () => {
  const code = read('scripts/tracking.js');

  function boot({ ids = { metaPixelId: '123', ga4Id: 'G-TEST' }, consent = 'accepted', search = '' } = {}) {
    const calls = { fbq: [], gtag: [], scripts: [] };
    const store = (init) => { const m = new Map(Object.entries(init)); return { getItem: k => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)) }; };
    const win = {
      JAIFORE_TRACKING: ids,
      location: { search },
      addEventListener: (n, f) => { win._l = win._l || {}; win._l[n] = f; },
    };
    win.fbq = undefined;
    const doc = { head: { appendChild: (s) => calls.scripts.push(s.src) }, createElement: () => ({}) };
    const local = store(consent ? { jaifore_cookie_consent_v2: consent } : {});
    const sess = store({});
    // fbq/gtag are created by the script itself; record their calls through the queues it keeps.
    vm.runInNewContext(code, { window: win, document: doc, localStorage: local, sessionStorage: sess, URLSearchParams, Date, encodeURIComponent, String, Number, Math, JSON, Object, isFinite, parseInt, Array, arguments: undefined });
    return { win, calls, local, sess, fbq: () => (win.fbq && win.fbq.queue ? win.fbq.queue.map(a => Array.from(a)) : []), ga: () => (win.dataLayer || []).map(a => Array.from(a)) };
  }

  it('loads nothing without consent, and its calls do nothing', () => {
    const t = boot({ consent: null });
    expect(t.calls.scripts).toEqual([]);
    t.win.JFTrack.addToCart({ id: 1, name: 'Tee', price: 20 }, 1);
    expect(t.fbq()).toEqual([]);
  });

  it('loads nothing when the visitor declined', () => {
    expect(boot({ consent: 'declined' }).calls.scripts).toEqual([]);
  });

  it('loads nothing when no IDs are configured, even with consent', () => {
    expect(boot({ ids: {} }).calls.scripts).toEqual([]);
  });

  it('starts after consent is given later on the same page', () => {
    const t = boot({ consent: null });
    t.local.setItem('jaifore_cookie_consent_v2', 'accepted');
    t.win._l['jaifore:consent']({ detail: 'accepted' });
    expect(t.calls.scripts.length).toBe(2);
  });

  it('sends real product ids, prices and USD for the shop events', () => {
    const t = boot();
    t.win.JFTrack.addToCart({ id: 12, name: 'Tee', price: '25.00' }, 2);
    const add = t.fbq().find(a => a[1] === 'AddToCart');
    expect(add[2]).toMatchObject({ content_ids: ['12'], value: 50, currency: 'USD' });
    const chk = (t.win.JFTrack.initiateCheckout([{ id: 12, name: 'Tee', price: 25, qty: 2 }]), t.fbq().find(a => a[1] === 'InitiateCheckout'));
    expect(chk[2]).toMatchObject({ value: 50, currency: 'USD', num_items: 1 });
  });

  it('fires Purchase once per order, with an event id for de-duplication', () => {
    const t = boot();
    const order = { orderId: 99, value: 55, currency: 'USD', items: [{ id: 12, qty: 2, price: 25 }] };
    t.win.JFTrack.purchase(order);
    t.win.JFTrack.purchase(order); // page reloaded / polled twice
    const buys = t.fbq().filter(a => a[1] === 'Purchase');
    expect(buys).toHaveLength(1);
    expect(buys[0][2]).toMatchObject({ value: 55, currency: 'USD' });
    expect(buys[0][3]).toEqual({ eventID: 'purchase_99' });
  });

  it('ignores a Purchase with no order id (nothing is made up)', () => {
    const t = boot();
    t.win.JFTrack.purchase({ value: 55 });
    expect(t.fbq().filter(a => a[1] === 'Purchase')).toHaveLength(0);
  });

  it('keeps campaign parameters for the session only', () => {
    const t = boot({ search: '?utm_source=instagram&utm_campaign=launch&fbclid=abc&other=1' });
    expect(t.win.JFTrack.attribution()).toEqual({ utm_source: 'instagram', utm_campaign: 'launch', fbclid: 'abc' });
  });

  it('is wired into the cart, checkout and every page that uses the API', () => {
    expect(read('data/cart.js')).toMatch(/JFTrack\.addToCart\(candidate, addQty\)/);
    expect(read('scripts/checkout.js')).toMatch(/JFTrack\.initiateCheckout\(cart\)/);
    expect(read('scripts/checkout.js')).toMatch(/data\.status === 'paid'\) \{\s*try \{ window\.JFTrack && window\.JFTrack\.purchase\(data\)/);
    for (const f of ['index', 'services', 'category', 'configurator', 'checkout']) {
      const html = read(`${f}.html`);
      expect(html.indexOf('scripts/config.js')).toBeLessThan(html.indexOf('scripts/tracking.js'));
      expect(html).toMatch(/scripts\/tracking\.js/);
    }
  });
});

describe('Studio garment rail and graphics wheel', () => {
  const html = read('configurator.html');
  const configurator = read('scripts/configurator.js');
  const rail = read('scripts/studio-rail.js');

  it('studio-rail.js is valid JavaScript', () => {
    expect(() => new vm.Script(rail)).not.toThrow();
  });

  it('touch screens get the swipe row at any width, and a tap does not freeze the spin', () => {
    expect(rail).toMatch(/matchMedia\('[^']*\(hover: none\) and \(pointer: coarse\)/);
    expect(rail).toMatch(/pointerenter', \(e\) => \{ if \(e\.pointerType === 'mouse'\)/);
  });

  it('the swipe row turns off preserve-3d so a finger can scroll it in WebKit', () => {
    const css = read('styles/studio-rail.css');
    const flatRing = css.match(/\.rail-flat \.rail-ring \{[^}]*\}/)[0];
    expect(flatRing).toMatch(/transform-style:\s*flat/);
  });

  it('in the swipe row a long name wraps inside its own tile instead of running under the next one', () => {
    expect(read('styles/studio-rail.css').match(/\.rail-flat \.rail-tag \{[^}]*\}/)[0]).toMatch(/white-space:\s*normal/);
  });

  it('on phones the bottom sheet can be hidden down to its handle and brought back', () => {
    const css = read('styles/configurator.css');
    expect(html).toContain('id="sheetHide"');
    expect(css).toMatch(/\.studio-panel\.sheet-hidden \.cta-row/);
    expect(css).toMatch(/body\.sheet-is-hidden \.studio ~ \.footer/);
    expect(configurator).toMatch(/sheetHide/);
    expect(configurator).toMatch(/classList\.contains\('sheet-hidden'\)\) \{ setHidden\(false\)/);
  });

  it('on phones the Studio drops its header offset while the rail is showing, so there is no dead gap', () => {
    expect(read('styles/studio-rail.css')).toMatch(/max-width: 768px\) \{\s*\.rail-band:not\(\[hidden\]\) \+ \.studio \{ padding-top:/);
  });

  it('the page loads the rail script after configurator.js, plus its styles and containers', () => {
    expect(html.indexOf('src="scripts/studio-rail.js"')).toBeGreaterThan(html.indexOf('src="scripts/configurator.js"'));
    expect(html).toContain('styles/studio-rail.css');
    expect(html).toContain('id="studioRail"');
    expect(html).toContain('id="railRing"');
    expect(html).toContain('id="gdDrum"');
    expect(html).toContain('id="graphicGrid"'); // the old grid stays as the fallback
  });

  it('configurator.js skips the gender popup when the rail passes ?gender=', () => {
    expect(configurator).toMatch(/params\.get\('gender'\)/);
    expect(configurator).toMatch(/selectGender\(wanted\)/);
  });

  it('configurator.js tells the wheel when the graphics list changes', () => {
    expect((configurator.match(/jaifore:designs/g) || []).length).toBeGreaterThanOrEqual(2);
    expect(rail).toContain("'jaifore:designs'");
  });

  it('switching garment carries gender and asks before dropping designs', () => {
    expect(rail).toMatch(/configurator\.html\?product=.*&gender=/);
    expect(rail).toMatch(/allDesigns\(\)\.length[\s\S]*confirm\(/);
  });

  it('the wheel does not capture the pointer on press, which would swallow the click on a graphic', () => {
    const down = rail.match(/addEventListener\('pointerdown'[\s\S]*?\}\);/)[0];
    expect(down).not.toContain('setPointerCapture');
    expect(rail).toContain('downSlot');
  });

  it('adding from the wheel goes through the existing addDesign()', () => {
    expect(rail).toMatch(/addDesign\(g\.image_url/);
  });
});

describe('admin push alerts (subscribePush)', () => {
  // The real functions out of order-alerts.js (indented inside its wrapper), run with stubbed browser parts.
  const src = read('admin/order-alerts.js');
  const grab = (name) => {
    const m = src.match(new RegExp(`  (?:async )?function ${name}\\([^)]*\\) \\{[\\s\\S]*?\\n  \\}`));
    if (!m) throw new Error(`${name} not found`);
    return m[0];
  };
  const bytes = (...n) => new Uint8Array(n).buffer;
  const NEW_KEY = 'AQID'; // base64 of bytes 1,2,3

  function run(existing) {
    const posted = [];
    const created = { toJSON: () => ({ endpoint: 'new' }), options: { applicationServerKey: bytes(1, 2, 3) } };
    const pushManager = {
      getSubscription: async () => existing,
      subscribe: jest.fn(async () => created),
    };
    const ctx = {
      navigator: { serviceWorker: { ready: Promise.resolve({ pushManager }) } },
      window: { PushManager: {} },
      Notification: { permission: 'granted' },
      token: 't', API: '', authHeaders: () => ({}),
      fetchJson: async () => ({ publicKey: NEW_KEY }),
      fetch: async (url, opts) => { posted.push(JSON.parse(opts.body)); },
      atob: (s) => Buffer.from(s, 'base64').toString('binary'),
      Uint8Array,
    };
    const code = `${grab('b64ToBytes')}\n${grab('keyChanged')}\n${grab('subscribePush')}\nsubscribePush;`;
    const subscribePush = vm.runInNewContext(`with (ctx) { ${code} }`, { ctx });
    return { subscribePush, pushManager, posted };
  }

  it('replaces a subscription made with an older key', async () => {
    const old = { unsubscribe: jest.fn(async () => true), options: { applicationServerKey: bytes(9, 9, 9) } };
    const { subscribePush, pushManager, posted } = run(old);
    await subscribePush();
    expect(old.unsubscribe).toHaveBeenCalled();
    expect(pushManager.subscribe).toHaveBeenCalled();
    expect(posted).toEqual([{ endpoint: 'new' }]);
  });

  it('keeps a subscription that already uses the current key', async () => {
    const same = { unsubscribe: jest.fn(), toJSON: () => ({ endpoint: 'same' }), options: { applicationServerKey: bytes(1, 2, 3) } };
    const { subscribePush, pushManager, posted } = run(same);
    await subscribePush();
    expect(same.unsubscribe).not.toHaveBeenCalled();
    expect(pushManager.subscribe).not.toHaveBeenCalled();
    expect(posted).toEqual([{ endpoint: 'same' }]);
  });
});

describe('admin alerts button (paintControls)', () => {
  const src = read('admin/order-alerts.js');
  const body = src.match(/  function paintControls\(\) \{[\s\S]*?\n  \}/)[0];
  function paint(permission, audioCtx) {
    const enable = { hidden: false };
    const mute = { setAttribute() {}, getAttribute: () => '' };
    const ctx = {
      document: { getElementById: (id) => (id === 'alertEnable' ? enable : mute) },
      window: { Notification: {} }, Notification: { permission }, audioCtx, muted: () => false,
    };
    vm.runInNewContext(`with (ctx) { ${body}\n paintControls(); }`, { ctx });
    return enable;
  }

  it('stays hidden after a page reload once alerts are allowed (sound unlocks on the first tap)', () => {
    expect(paint('granted', null).hidden).toBe(true);
  });
  it('shows the button before alerts are allowed', () => {
    expect(paint('default', null).hidden).toBe(false);
  });
});

describe('Cookie settings link', () => {
  const pages = fs.readdirSync(FRONTEND).filter((f) => f.endsWith('.html') && read(f).includes('footer-legal'));

  it('every page with a footer has the link and loads the consent script', () => {
    expect(pages.length).toBeGreaterThanOrEqual(13);
    pages.forEach((f) => {
      const html = read(f);
      expect(html).toContain('data-cookie-settings');
      expect(html).toContain('scripts/cookie-consent.js');
    });
  });

  it('the consent script reopens the banner from the link and drops tracking when consent is withdrawn', () => {
    const js = read('scripts/cookie-consent.js');
    expect(() => new vm.Script(js)).not.toThrow();
    expect(js).toContain('[data-cookie-settings]');
    expect(js).toMatch(/before === 'accepted' && choice === 'declined'/);
    expect(js).toContain('location.reload()');
  });
});
