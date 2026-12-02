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
