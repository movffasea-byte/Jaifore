/* ================================
   JAIFORE STRIPE ROUTE
   backend/routes/stripe.js

   How a purchase works:
   1. The checkout page sends the cart to POST /api/stripe/quote to show
      the customer the REAL prices. Every price is recomputed here from the
      database — the browser's prices are never trusted.
   2. POST /api/stripe/create-checkout-session prices the cart again,
      saves it as a "pending checkout", and returns a Stripe Checkout URL.
      The customer pays on Stripe's page (which also collects the delivery
      address and, when enabled, calculates tax for their country).
   3. Stripe calls POST /api/stripe/webhook when payment succeeds. THAT is
      what creates the order, records the transaction, clears the server
      cart and reduces stock — so an order is never lost if the customer
      closes the tab right after paying.

   All amounts are USD. Money is handled in whole cents on the server.

   The webhook handler is exported separately (module.exports.webhookHandler)
   because it needs the RAW request body to verify Stripe's signature — it
   must be registered with express.raw() BEFORE the global express.json().
   ================================ */
const express = require('express');
const Sentry  = require('@sentry/node');
const { pool } = require('../database');
const { authenticate } = require('../middleware');
const { cacheInvalidate, redis } = require('../redis');
const stripe = require('../stripeClient');
const { sendOrderConfirmation, sendAdminOrderAlert, sendLowStockAlert, sendAdminDisputeAlert } = require('../mailer');
const { sendAdminPush } = require('../push');
const {
  FREE_SHIPPING_THRESHOLD_CENTS, SHIPPING_FEE_CENTS, DEFAULT_OPTION_ID,
  buildOptions, findOption, deliveryDays, priceCents: shippingPriceCents,
} = require('../shippingRules'); // Express / Standard / No-Rush; Standard is free from $60
const { addBusinessDays } = require('../businessTime');
const { PricingError, priceApparelDesigns, toCents, cleanText } = require('../pricing');
const { hasInlineArtwork, REUPLOAD_MESSAGE } = require('../inlineArtwork');

const router = express.Router();

// ── CONFIG ───────────────────────────────────────────
const APPAREL_CATEGORY = 'Apparels & Merchandise';
const DESIGN_CATEGORY  = 'Graphic Design';

const MAX_LINES              = 50;
const MAX_LINE_QTY           = 99;
const LOW_STOCK_THRESHOLD    = 5;

const FRONTEND_URL  = (process.env.FRONTEND_URL || 'https://jaifore.org').replace(/\/$/, '');

// Set STRIPE_AUTOMATIC_TAX=true in Railway ONLY after the account owner has
// switched on Stripe Tax and added the registrations. Until then checkout
// works without tax (turning it on early makes Stripe reject the session).
const AUTOMATIC_TAX = process.env.STRIPE_AUTOMATIC_TAX === 'true';

// Countries we deliver to. Override with STRIPE_SHIPPING_COUNTRIES
// (comma-separated ISO codes, e.g. "US,CA,GB,NG") — must be codes Stripe supports.
const DEFAULT_SHIPPING_COUNTRIES =
  'US,CA,GB,IE,DE,FR,ES,IT,NL,BE,AT,PT,SE,NO,DK,FI,CH,AU,NZ,NG,GH,KE,ZA,EG,TZ,UG,AE,SA,IN,SG,MY,JP,BR,MX';
const SHIPPING_COUNTRIES = (process.env.STRIPE_SHIPPING_COUNTRIES || DEFAULT_SHIPPING_COUNTRIES)
  .split(',').map(c => c.trim().toUpperCase()).filter(Boolean);

// ── HELPERS ──────────────────────────────────────────
// Pricing errors from backend/pricing.js are customer-facing cart errors too
const CartError = PricingError;

function isHttpsUrl(value) {
  return typeof value === 'string' && /^https:\/\//i.test(value) && value.length <= 2000;
}


// ── SERVER-SIDE PRICING ──────────────────────────────
// Turns whatever cart the browser sent into trusted priced lines. Product
// names, base prices, print-size prices, stock and print-size eligibility
// all come from the database.
async function priceCart(rawItems) {
  if (!Array.isArray(rawItems) || !rawItems.length) {
    throw new CartError('Your cart is empty.');
  }
  if (rawItems.length > MAX_LINES) {
    throw new CartError('Your cart has too many different items. Please split it into smaller orders.');
  }
  if (hasInlineArtwork(rawItems)) throw new CartError(REUPLOAD_MESSAGE);

  const productIds = [...new Set(rawItems.map(i => Number(i.id)).filter(Number.isInteger))];
  if (!productIds.length) throw new CartError('Your cart contains an invalid item.');

  const [productRes, printRes, catalogRes] = await Promise.all([
    pool.query(
      `SELECT id, name, price, category, in_stock, stock, image_url, front_male, print_size_ids, second_view, one_size, ready_made, allow_backorder
       FROM products WHERE id = ANY($1::int[])`,
      [productIds]
    ),
    pool.query('SELECT id, size_label, dimensions, price FROM print_pricing'),
    pool.query('SELECT image_url, price FROM products WHERE category = $1', [DESIGN_CATEGORY]),
  ]);

  const products = new Map(productRes.rows.map(p => [p.id, p]));
  const prints   = new Map(printRes.rows.map(p => [p.id, { ...p, cents: toCents(p.price) }]));

  // Catalog designs (the free artwork) can be looked up by their image; any
  // other artwork on a shirt is treated as a customer upload and pays the
  // upload fee, which is half the cheapest print size (same as the studio).
  const catalogDesigns = new Map(catalogRes.rows.filter(r => r.image_url).map(r => [r.image_url, toCents(r.price)]));
  const printCents     = [...prints.values()].map(p => p.cents);
  const uploadFeeCents = printCents.length ? Math.round(Math.min(...printCents) / 2) : 0;

  const lines = [];
  const stockNeeded = new Map(); // productId -> total quantity across lines
  const backorderedNames = new Set(); // products that must be restocked before they ship

  for (const raw of rawItems) {
    const product = products.get(Number(raw.id));
    if (!product) throw new CartError('An item in your cart is no longer available. Please remove it and try again.');

    const qty = parseInt(raw.qty, 10);
    if (!Number.isInteger(qty) || qty < 1 || qty > MAX_LINE_QTY) {
      throw new CartError(`Please choose a quantity between 1 and ${MAX_LINE_QTY} for "${product.name}".`);
    }

    let unitCents;
    let categoryKey;
    let size = null;
    let gender = null;
    let printSize = null;
    let designs = [];
    const detailParts = [];

    if (product.category === APPAREL_CATEGORY) {
      categoryKey = 'apparel';

      size = product.one_size ? 'One Size' : cleanText(raw.size, 12);
      if (!size) throw new CartError(`Please choose a size for "${product.name}".`);
      detailParts.push(`Size ${size}`);

      const baseCents = toCents(product.price);
      if (!baseCents) throw new CartError(`"${product.name}" can't be purchased right now.`);

      // Each design carries its own print size (a legacy line-level size is
      // still honoured for designs that don't have one) — see pricing.js.
      const priced = priceApparelDesigns({
        productName:    product.name,
        baseCents,
        rawDesigns:     raw.designs,
        allowedPrintIds: product.print_size_ids,
        lineLevelPrint: raw.printSize,
        prints,
        catalogDesigns,
        uploadFeeCents,
      });
      unitCents = priced.unitCents;
      designs   = priced.designs;

      // Ready-made shirts are sold exactly as shown.
      if (product.ready_made && designs.length) {
        throw new CartError(`"${product.name}" is a ready-made Jai'fore piece and can't carry extra designs. Please remove it and add it again.`);
      }

      if (designs.length) {
        const g = String(raw.gender || '').toLowerCase();
        gender = (g === 'male' || g === 'female') ? g : null;
        if (gender) detailParts.push(gender === 'male' ? 'Male' : 'Female');
        // Say where each design goes; a cap's second view is its side.
        const where = d => (/_back$/.test(d.viewKey)
          ? (product.second_view === 'side' ? 'Side' : 'Back')
          : 'Front');
        detailParts.push(designs.map(d => `${d.name || 'Design'} (${d.printSize.size_label}, ${where(d)})`).join(', '));
      }

      // Stock only exists for apparel. NULL stock = not tracked.
      if (product.stock !== null && product.stock !== undefined) {
        stockNeeded.set(product.id, (stockNeeded.get(product.id) || 0) + qty);
      } else if (product.in_stock === false) {
        // Untracked count but marked out of stock: only orderable as a backorder.
        if (!product.allow_backorder) throw new CartError(`"${product.name}" is out of stock.`);
        backorderedNames.add(product.name);
      }

    } else if (product.category === DESIGN_CATEGORY) {
      categoryKey = 'design';

      const print = prints.get(Number(raw.printSize?.id));
      const offered = Array.isArray(product.print_size_ids) ? product.print_size_ids : [];
      if (!print || !offered.includes(print.id)) {
        throw new CartError(`Please choose a print size for "${product.name}".`);
      }
      printSize = { id: print.id, size_label: print.size_label, dimensions: print.dimensions, price: print.cents / 100 };

      const baseCents = toCents(product.price); // free artwork → normally 0
      unitCents = baseCents + print.cents;
      designs = [{ name: product.name, src: product.image_url || '', price: baseCents / 100, viewKey: '', x: 0, y: 0, w: 0, h: 0 }];
      detailParts.push(`Print ${print.size_label} (${print.dimensions})`);

    } else {
      throw new CartError(`"${product.name}" can't be bought online — please use the Enquire button.`);
    }

    if (!unitCents) throw new CartError(`"${product.name}" can't be purchased right now.`);

    lines.push({
      productId:   product.id,
      name:        product.name,
      category:    categoryKey,
      size,
      qty,
      unitCents,
      gender,
      printSize,
      designs,
      notes:       cleanText(raw.notes, 500),
      snapshot:    isHttpsUrl(raw.snapshot) ? raw.snapshot : null,
      imageUrl:    isHttpsUrl(product.front_male) ? product.front_male : (isHttpsUrl(product.image_url) ? product.image_url : null),
      description: detailParts.join(' · '),
    });
  }

  // Not enough stock for what's in the cart?
  for (const [productId, needed] of stockNeeded) {
    const product = products.get(productId);
    if (needed > product.stock) {
      // A product that accepts backorders is still orderable; it ships after a restock.
      if (product.allow_backorder) { backorderedNames.add(product.name); continue; }
      throw new CartError(
        product.stock > 0
          ? `Only ${product.stock} of "${product.name}" left in stock.`
          : `"${product.name}" is out of stock.`
      );
    }
  }

  const subtotalCents = lines.reduce((sum, l) => sum + l.unitCents * l.qty, 0);
  return { lines, subtotalCents, backordered: backorderedNames.size > 0, backorderedNames: [...backorderedNames] };
}

// The delivery option the customer picked, checked against this cart. Every
// purchasable line is a physical product, so the whole subtotal counts toward
// free Standard shipping. Express is refused for backordered carts.
function chooseShipping(priced, requestedId) {
  const id = requestedId === undefined || requestedId === null || requestedId === '' ? DEFAULT_OPTION_ID : requestedId;
  const option = findOption(id, priced.backordered);
  if (!option) {
    throw new CartError(priced.backordered && id === 'express'
      ? 'Express delivery is not available while an item in your cart is being restocked. Please choose Standard or No-Rush.'
      : 'Please choose a delivery option.');
  }
  return { option, shippingCents: shippingPriceCents(option.id, priced.subtotalCents) };
}

function sendCartError(res, err, context) {
  if (err instanceof CartError) {
    return res.status(err.status).json({ error: err.message });
  }
  console.error(`[stripe] ${context} failed:`, err.message);
  Sentry.captureException(err, { tags: { area: 'stripe-checkout' }, extra: { context } });
  return res.status(500).json({ error: 'Something went wrong. Please try again.' });
}

// ── POST /api/stripe/quote — real prices for the checkout page ─────────
router.post('/quote', authenticate, async (req, res) => {
  try {
    const priced = await priceCart(req.body.items);
    const { option, shippingCents } = chooseShipping(priced, req.body.shipping_method);
    res.json({
      currency: 'USD',
      lines: priced.lines.map(l => ({
        id:         l.productId,
        size:       l.size,
        qty:        l.qty,
        unit_price: l.unitCents / 100,
        line_total: (l.unitCents * l.qty) / 100,
      })),
      subtotal:               priced.subtotalCents / 100,
      shipping_fee:           shippingCents / 100,
      free_shipping_threshold: FREE_SHIPPING_THRESHOLD_CENTS / 100,
      flat_shipping_fee:      SHIPPING_FEE_CENTS / 100,
      total_before_tax:       (priced.subtotalCents + shippingCents) / 100,
      shipping_method:        option.id,
      backordered:            priced.backordered,
      backordered_items:      priced.backorderedNames,
      shipping_options: buildOptions({ subtotalCents: priced.subtotalCents, backordered: priced.backordered }).map(o => ({
        id: o.id, label: o.label, price: o.price_cents / 100,
        min_days: o.min_days, max_days: o.max_days, earliest: o.earliest, latest: o.latest,
      })),
      tax_enabled:            AUTOMATIC_TAX,
    });
  } catch (err) { sendCartError(res, err, 'quote'); }
});

// ── POST /api/stripe/create-checkout-session ───────────────────────────
router.post('/create-checkout-session', authenticate, async (req, res) => {
  if (!stripe) return res.status(503).json({ error: 'Online payments are not available yet. Please try again later.' });

  // One checkout being prepared per customer at a time: a double click (or two tabs) would
  // otherwise create two Stripe sessions and two saved carts. The lock expires on its own
  // after 20s and is released as soon as this request finishes. If Redis is down the lock is
  // skipped (a rare double session is better than blocking every payment).
  const lockKey = `checkout-lock:${req.user.id}`;
  let hasLock = false;
  try {
    if (redis) {
      if ((await redis.set(lockKey, '1', 'EX', 20, 'NX')) !== 'OK') {
        return res.status(409).json({ error: 'Your checkout is already being prepared. Please wait a moment.' });
      }
      hasLock = true;
    }
  } catch (lockErr) {
    console.error('[stripe] Checkout lock unavailable:', lockErr.message);
  }

  try {
    const contact = {
      name:  cleanText(req.body.contact?.name, 120),
      email: cleanText(req.body.contact?.email, 200),
      phone: cleanText(req.body.contact?.phone, 40),
      notes: cleanText(req.body.contact?.notes, 500),
    };
    if (!contact.name || !contact.phone || !/^\S+@\S+\.\S+$/.test(contact.email)) {
      throw new CartError('Please fill in your name, a valid email and your phone number.');
    }

    const priced = await priceCart(req.body.items);
    const { option, shippingCents } = chooseShipping(priced, req.body.shipping_method);
    const { minDays, maxDays } = deliveryDays(option, priced.backordered);
    // The mobile app sends source:'mobile' so Stripe returns to its deep link.
    const isMobile = req.body.source === 'mobile';

    const lineItems = priced.lines.map(l => ({
      quantity: l.qty,
      price_data: {
        currency:    'usd',
        unit_amount: l.unitCents,
        ...(AUTOMATIC_TAX ? { tax_behavior: 'exclusive' } : {}),
        product_data: {
          name: l.size ? `${l.name} (${l.size})` : l.name,
          ...(l.description ? { description: l.description.slice(0, 500) } : {}),
          ...(l.imageUrl ? { images: [l.imageUrl] } : {}),
        },
      },
    }));

    const session = await stripe.checkout.sessions.create({
      mode: 'payment',
      line_items: lineItems,
      shipping_address_collection: { allowed_countries: SHIPPING_COUNTRIES },
      shipping_options: [{
        shipping_rate_data: {
          type: 'fixed_amount',
          fixed_amount: { amount: shippingCents, currency: 'usd' },
          display_name: `${option.label} delivery${shippingCents === 0 ? ' (free)' : ''}`,
          delivery_estimate: {
            minimum: { unit: 'business_day', value: minDays },
            maximum: { unit: 'business_day', value: maxDays },
          },
          ...(AUTOMATIC_TAX ? { tax_behavior: 'exclusive' } : {}),
        },
      }],
      ...(AUTOMATIC_TAX ? { automatic_tax: { enabled: true } } : {}),
      customer_email:      contact.email,
      client_reference_id: String(req.user.id),
      metadata:            { user_id: String(req.user.id) },
      expires_at:          Math.floor(Date.now() / 1000) + 60 * 60, // 1 hour
      success_url: isMobile
        ? 'jaifore://order/{CHECKOUT_SESSION_ID}'
        : `${FRONTEND_URL}/checkout.html?payment=success&session_id={CHECKOUT_SESSION_ID}`,
      cancel_url:  isMobile
        ? 'jaifore://cart'
        : `${FRONTEND_URL}/checkout.html?payment=cancelled`,
    });

    // Keep the exact priced cart so the webhook can build the order from it
    // (it can be large — uploaded artwork — so it can't go in Stripe metadata).
    const orderItems = priced.lines.map(l => ({
      id: l.productId, name: l.name, category: l.category, size: l.size, qty: l.qty,
      price: l.unitCents / 100, gender: l.gender, printSize: l.printSize,
      designs: l.designs, notes: l.notes, snapshot: l.snapshot,
    }));

    await pool.query(
      `INSERT INTO pending_checkouts (session_id, user_id, items, contact, subtotal_cents, shipping_cents, shipping_method, backordered)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
      [session.id, req.user.id, JSON.stringify(orderItems), JSON.stringify(contact), priced.subtotalCents, shippingCents, option.id, priced.backordered]
    );

    res.json({ url: session.url });
  } catch (err) { sendCartError(res, err, 'create-checkout-session'); }
  finally {
    if (hasLock) redis.del(lockKey).catch(() => { /* it expires by itself */ });
  }
});

// ── GET /api/stripe/session-status — has the order been created yet? ───
router.get('/session-status', authenticate, async (req, res) => {
  const sessionId = req.query.session_id;
  if (typeof sessionId !== 'string' || !sessionId) {
    return res.status(400).json({ error: 'session_id is required.' });
  }
  try {
    const result = await pool.query(
      'SELECT id, total, currency, items FROM orders WHERE stripe_session_id = $1 AND user_id = $2',
      [sessionId, req.user.id]
    );
    if (!result.rows.length) return res.json({ status: 'pending' });
    const o = result.rows[0];
    // The paid order's own figures, so the browser's Purchase event reports what was
    // really charged (never numbers the page made up).
    res.json({
      status: 'paid',
      orderId: o.id,
      value: Number(o.total),
      currency: o.currency || 'USD',
      items: (Array.isArray(o.items) ? o.items : []).map(i => ({ id: i.id, qty: Number(i.qty) || 1, price: Number(i.price) || 0 })),
    });
  } catch (err) {
    console.error('[stripe] session-status failed:', err.message);
    res.status(500).json({ error: 'Could not check the payment status.' });
  }
});

// ── FULFILMENT ───────────────────────────────────────
function mapShipping(session, contact) {
  const collected = session.collected_information?.shipping_details || session.shipping_details || null;
  const addr = collected?.address || session.customer_details?.address || {};
  return {
    name:    collected?.name || contact.name || session.customer_details?.name || '',
    email:   contact.email   || session.customer_details?.email || '',
    phone:   contact.phone   || session.customer_details?.phone || '',
    address: [addr.line1, addr.line2].filter(Boolean).join(', '),
    city:    addr.city        || '',
    state:   addr.state       || '',
    country: addr.country     || '',
    postal:  addr.postal_code || '',
    notes:   contact.notes    || '',
  };
}

// Reduces stock for apparel (the only category with a stock count). Runs on the
// order's transaction client, so a failure here rolls the order back and Stripe
// retries the webhook. Returns the products that just crossed the low-stock
// threshold, and what was really taken per product ({ id: qty }, capped at the
// stock that existed) so a cancelled order can put back exactly that.
async function decrementStock(client, items) {
  const lowStock = [];
  const taken = {};
  for (const item of items) {
    const productId = item.id;
    const qty = Number(item.qty) || 1;
    if (!productId) continue;

    // FOR UPDATE: two orders for the same product read and write the count in turn.
    const before = await client.query('SELECT stock FROM products WHERE id = $1 FOR UPDATE', [productId]);
    const oldStock = before.rows.length ? before.rows[0].stock : null;

    const updated = await client.query(
      `UPDATE products
         SET stock = GREATEST(COALESCE(stock, 0) - $1, 0),
             in_stock = (GREATEST(COALESCE(stock, 0) - $1, 0) > 0)
       WHERE id = $2 AND stock IS NOT NULL AND category = $3
       RETURNING *`,
      [qty, productId, APPAREL_CATEGORY]
    );

    if (updated.rows.length) {
      const product = updated.rows[0];
      const crossed = oldStock !== null && oldStock !== undefined &&
        oldStock > LOW_STOCK_THRESHOLD && product.stock <= LOW_STOCK_THRESHOLD;
      if (crossed) lowStock.push(product);
      const took = (Number(oldStock) || 0) - (Number(product.stock) || 0);
      if (took > 0) taken[productId] = (taken[productId] || 0) + took;
    }
  }
  return { lowStock, taken };
}

// After COMMIT: drop cached product data and send any low-stock alerts.
async function afterStockChange(items, lowStock, orderId) {
  try {
    for (const item of items) {
      if (item.id) await cacheInvalidate(`products:single:${item.id}`);
    }
    await cacheInvalidate('products:list:*');
  } catch (err) {
    console.error('[stock] Cache invalidation failed:', err.message);
    Sentry.captureException(err, { tags: { area: 'inventory' }, extra: { orderId } });
  }
  for (const product of lowStock) {
    sendLowStockAlert(product).catch(e => {
      console.error('[mailer] Low stock alert failed:', e.message);
      Sentry.captureException(e, { tags: { area: 'transactional-email' }, extra: { productId: product.id } });
    });
  }
}

// Creates the order for a paid Checkout Session. Safe to run more than once
// for the same session (Stripe retries webhooks): the unique index on
// orders.stripe_session_id makes the second attempt a no-op.
async function fulfillSession(session) {
  const client = await pool.connect();
  let order;
  let pending;
  let lowStock = [];

  try {
    await client.query('BEGIN');

    const pendingRes = await client.query('SELECT * FROM pending_checkouts WHERE session_id = $1', [session.id]);
    if (!pendingRes.rows.length) {
      const existing = await client.query('SELECT id FROM orders WHERE stripe_session_id = $1', [session.id]);
      await client.query('ROLLBACK');
      if (existing.rows.length) return; // already fulfilled earlier
      throw new Error(`Paid checkout session ${session.id} has no saved cart — create the order by hand.`);
    }
    pending = pendingRes.rows[0];

    // Integrity check: what Stripe charged for the items must match what we priced.
    if (Number.isFinite(session.amount_subtotal) && session.amount_subtotal !== pending.subtotal_cents) {
      Sentry.captureMessage('Stripe subtotal differs from the server-priced cart', {
        level: 'error',
        tags: { area: 'stripe-checkout' },
        extra: { sessionId: session.id, stripe: session.amount_subtotal, priced: pending.subtotal_cents },
      });
    }

    const subtotal    = (session.amount_subtotal ?? pending.subtotal_cents) / 100;
    const shippingFee = (session.total_details?.amount_shipping ?? pending.shipping_cents) / 100;
    const tax         = (session.total_details?.amount_tax ?? 0) / 100;
    const total       = (session.amount_total ?? (pending.subtotal_cents + pending.shipping_cents)) / 100;
    const paymentIntentId = typeof session.payment_intent === 'string'
      ? session.payment_intent
      : session.payment_intent?.id || null;

    // The delivery window is counted from the moment of payment.
    const shippingMethod = pending.shipping_method || DEFAULT_OPTION_ID;
    const chosen = findOption(shippingMethod, false); // not null: only valid ids are ever saved
    const days = deliveryDays(chosen, pending.backordered);
    const paidAt = new Date();

    const insert = await client.query(
      `INSERT INTO orders
         (user_id, items, total, shipping, payment_ref, payment_status, payment_method, currency,
          subtotal, shipping_fee, tax_amount, stripe_session_id, stripe_payment_intent_id,
          shipping_method, backordered, est_delivery_min, est_delivery_max)
       VALUES ($1, $2, $3, $4, $5, 'paid', $6, 'USD', $7, $8, $9, $10, $11, $12, $13, $14, $15)
       ON CONFLICT (stripe_session_id) WHERE stripe_session_id IS NOT NULL DO NOTHING
       RETURNING *`,
      [
        pending.user_id,
        JSON.stringify(pending.items),
        total,
        JSON.stringify(mapShipping(session, pending.contact || {})),
        session.id,
        session.payment_method_types?.[0] || 'card',
        subtotal, shippingFee, tax,
        session.id, paymentIntentId,
        shippingMethod, !!pending.backordered,
        addBusinessDays(paidAt, days.minDays), addBusinessDays(paidAt, days.maxDays),
      ]
    );

    if (!insert.rows.length) { // another webhook delivery got here first
      await client.query('ROLLBACK');
      return;
    }
    order = insert.rows[0];

    // The payment record and the stock change commit with the order or not at all.
    await client.query(
      `INSERT INTO transactions (order_id, user_id, amount, reference, status, payment_method)
       VALUES ($1, $2, $3, $4, 'success', 'stripe')`,
      [order.id, order.user_id, order.total, order.stripe_payment_intent_id || session.id]
    );
    const decremented = await decrementStock(client, pending.items || []);
    lowStock = decremented.lowStock;
    await client.query('UPDATE orders SET stock_taken = $1 WHERE id = $2', [JSON.stringify(decremented.taken), order.id]);

    await client.query('DELETE FROM cart_items WHERE user_id = $1', [pending.user_id]);
    await client.query('DELETE FROM pending_checkouts WHERE session_id = $1', [session.id]);
    await client.query('COMMIT');
  } catch (err) {
    try { await client.query('ROLLBACK'); } catch { /* already rolled back */ }
    throw err;
  } finally {
    client.release();
  }

  // ── The order exists. Everything below is best-effort: a hiccup here must
  // never make Stripe retry the webhook or look like a failed payment.
  try {
    await pool.query('INSERT INTO order_status_history (order_id, status) VALUES ($1, $2)', [order.id, order.status]);
  } catch (err) {
    console.error('[timeline] Failed to seed history:', err.message);
    Sentry.captureException(err, { tags: { area: 'order-timeline' }, extra: { orderId: order.id } });
  }

  await afterStockChange(pending.items || [], lowStock, order.id);

  try {
    const customer = await pool.query('SELECT name, email FROM users WHERE id = $1', [order.user_id]);
    const customerName  = customer.rows[0]?.name  || pending.contact?.name  || 'Customer';
    const customerEmail = customer.rows[0]?.email || pending.contact?.email || '';

    sendAdminPush({
      title: "Jai'fore — new order",
      body: `New order #${order.id} — $${Number(order.total).toFixed(2)} — ${customerName}`,
      orderId: order.id,
    }); // fire-and-forget; never throws

    Promise.allSettled([
      sendOrderConfirmation(customerEmail, customerName, order),
      sendAdminOrderAlert(order, customerName, customerEmail),
    ]).then(results => {
      results.forEach((r, i) => {
        if (r.status === 'rejected') {
          console.error(`[mailer] ${i === 0 ? 'Order confirmation' : 'Admin order alert'} failed:`, r.reason?.message || r.reason);
          Sentry.captureException(r.reason, {
            tags: { area: 'transactional-email' },
            extra: { orderId: order.id, recipient: i === 0 ? 'customer' : 'admin' },
          });
        }
      });
    });
  } catch (err) {
    console.error('[mailer] Could not prepare order emails:', err.message);
  }
}

// Refunds made in Stripe's dashboard. amount_refunded is the charge's running
// total, and it only ever raises ours, so repeated or late events are harmless.
async function recordRefund(charge) {
  if (!charge.payment_intent) return;
  await pool.query(
    `UPDATE orders SET refunded_amount = $1,
            payment_status = CASE WHEN $1 >= total THEN 'refunded' ELSE 'partially_refunded' END
      WHERE stripe_payment_intent_id = $2 AND refunded_amount < $1`,
    [(charge.amount_refunded / 100).toFixed(2), charge.payment_intent]
  );
}

async function alertDispute(dispute) {
  const { rows } = await pool.query('SELECT * FROM orders WHERE stripe_payment_intent_id = $1', [dispute.payment_intent]);
  await sendAdminDisputeAlert(dispute, rows[0]);
}

// ── WEBHOOK ──────────────────────────────────────────
// Registered separately in expressApp.js with express.raw() — see the note at the top.
async function webhookHandler(req, res) {
  if (!stripe || !process.env.STRIPE_WEBHOOK_SECRET) {
    return res.status(503).send('Stripe webhook is not configured.');
  }

  let event;
  try {
    event = stripe.webhooks.constructEvent(req.body, req.headers['stripe-signature'], process.env.STRIPE_WEBHOOK_SECRET);
  } catch (err) {
    console.error('[stripe] Webhook signature check failed:', err.message);
    return res.status(400).send(`Webhook Error: ${err.message}`);
  }

  try {
    if (event.type === 'checkout.session.completed' || event.type === 'checkout.session.async_payment_succeeded') {
      const session = event.data.object;
      if (session.payment_status === 'paid') {
        await fulfillSession(session);
      }
    } else if (event.type === 'charge.refunded') {
      await recordRefund(event.data.object);
    } else if (event.type === 'charge.dispute.created') {
      await alertDispute(event.data.object);
    }
    res.json({ received: true });
  } catch (err) {
    console.error('[stripe] Webhook handling failed:', err.message);
    Sentry.captureException(err, { tags: { area: 'stripe-webhook' }, extra: { eventId: event.id, type: event.type } });
    res.status(500).json({ error: 'Webhook handler failed.' }); // Stripe will retry
  }
}

module.exports = router;
module.exports.webhookHandler = webhookHandler;