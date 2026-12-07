/* ================================
   JAIFORE MAILER — Resend
   backend/mailer.js
   ================================ */
const crypto = require('crypto');
const { Resend } = require('resend');

const { formatDateTime, formatDate, formatDateOnly } = require('./businessTime');

const resend = new Resend(process.env.RESEND_API_KEY);

// Resend's onboarding@resend.dev test sender only delivers to the Resend
// account owner. Set MAIL_FROM_ADDRESS to an address on a verified domain so
// customers actually receive mail.
const MAIL_FROM_ADDRESS = process.env.MAIL_FROM_ADDRESS || 'onboarding@resend.dev';
const MAIL_FROM = `Jai'fore Studio <${MAIL_FROM_ADDRESS}>`;
const MAIL_REPLY_TO = 'hello@jaifore.org';

// The Resend SDK does not throw on failure: it resolves { data, error }.
// Every caller expects a failed send to reject (they log it and report it to
// Sentry), so turn an error result into a thrown one here.
async function deliver(payload) {
  const { data, error } = await resend.emails.send({ replyTo: MAIL_REPLY_TO, ...payload });
  if (error) {
    const err = new Error(`Resend ${error.name || 'error'}: ${error.message}`);
    err.resend = error;
    throw err;
  }
  return data;
}

// 6 digits (leading zeros allowed) to match the sign-up form; crypto, not Math.random, so codes can't be predicted.
function generateOTP() { return crypto.randomInt(0, 1000000).toString().padStart(6, '0'); }

/* ── helpers ── */
function formatCurrency(amount, currency = 'USD') {
  const symbols = { NGN: '₦', USD: '$', GBP: '£', EUR: '€' };
  const sym = symbols[currency] || currency + ' ';
  return `${sym}${parseFloat(amount).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

function escapeMailHtml(value) {
  return String(value ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

// "Lion — Medium" under an ordered garment, one line per design (each design has its own print size)
function formatDesignLines(item) {
  if (!Array.isArray(item.designs) || !item.designs.length) return '';
  return item.designs.map(d => {
    const size = (d.printSize || item.printSize)?.size_label;
    return `<br><span style="color:#888;font-size:12px;">${escapeMailHtml(d.name || 'Design')}${size ? ` — ${escapeMailHtml(size)}` : ''}</span>`;
  }).join('');
}

function formatItems(items, currency) {
  if (!Array.isArray(items)) return '';
  return items.map(item => `
    <tr>
      <td style="padding:10px 0;border-bottom:1px solid #e8e2d6;font-size:14px;color:#333;">
        ${escapeMailHtml(item.name || 'Item')}${item.size ? ` <span style="color:#888;font-size:12px;">(${escapeMailHtml(item.size)})</span>` : ''}${formatDesignLines(item)}
      </td>
      <td style="padding:10px 0;border-bottom:1px solid #e8e2d6;font-size:14px;color:#333;text-align:center;">
        ${Number(item.qty) || 1}
      </td>
      <td style="padding:10px 0;border-bottom:1px solid #e8e2d6;font-size:14px;color:#333;text-align:right;">
        ${item.price ? formatCurrency(item.price * (Number(item.qty) || 1), currency) : '—'}
      </td>
    </tr>
  `).join('');
}

/* ── 1. OTP EMAIL ── */
async function sendOTPEmail(toEmail, name, otp) {
  await deliver({
    from: MAIL_FROM,
    to: toEmail,
    subject: `Your Jai'fore verification code: ${otp}`,
    html: `<!DOCTYPE html><html><body style="margin:0;padding:0;background:#f5f0e8;font-family:'Helvetica Neue',Arial,sans-serif;">
    <table width="100%" cellpadding="0" cellspacing="0"><tr><td align="center" style="padding:40px 20px;">
    <table width="480" cellpadding="0" cellspacing="0" style="background:#fff;border:1px solid #d8d0c4;">
    <tr><td style="padding:32px 40px 24px;border-bottom:2px solid #111;">
      <div style="font-family:Georgia,serif;font-size:24px;font-weight:900;color:#111;">Jai'fore</div>
      <div style="font-size:11px;letter-spacing:0.2em;text-transform:uppercase;color:#7b5ea7;margin-top:4px;">Global Creative Studio</div>
    </td></tr>
    <tr><td style="padding:32px 40px;">
      <p style="font-size:15px;color:#555;margin:0 0 8px;">Hi ${escapeMailHtml(name)},</p>
      <p style="font-size:15px;color:#555;margin:0 0 32px;line-height:1.6;">Welcome to Jai'fore. Use the code below to verify your account. Expires in <strong>10 minutes</strong>.</p>
      <div style="text-align:center;margin:0 0 32px;">
        <div style="display:inline-block;background:#f5f0e8;border:2px solid #111;padding:20px 40px;">
          <span style="font-family:Georgia,serif;font-size:42px;font-weight:900;letter-spacing:0.15em;color:#4a2d7a;">${otp}</span>
        </div>
      </div>
      <p style="font-size:13px;color:#aaa;margin:0;line-height:1.6;">If you did not create an account, ignore this email.</p>
    </td></tr>
    <tr><td style="padding:20px 40px;border-top:1px solid #d8d0c4;">
      <p style="font-size:12px;color:#aaa;margin:0;">© 2026 Jai'fore Creative Studio. Worldwide. By Design.</p>
    </td></tr>
    </table></td></tr></table></body></html>`
  });
}

/* ── 2. ADMIN NEW USER NOTIFICATION ── */
async function sendAdminNotification(newUser) {
  await deliver({
    from: MAIL_FROM,
    to: process.env.ADMIN_EMAIL,
    subject: `New Registration — ${newUser.name}`,
    html: `<!DOCTYPE html><html><body style="margin:0;padding:0;background:#0a0a0f;font-family:'Helvetica Neue',Arial,sans-serif;">
    <table width="100%" cellpadding="0" cellspacing="0"><tr><td align="center" style="padding:40px 20px;">
    <table width="480" cellpadding="0" cellspacing="0" style="background:#16161f;border:1px solid rgba(237,233,224,0.07);">
    <tr><td style="padding:28px 36px 20px;border-bottom:1px solid rgba(237,233,224,0.07);">
      <div style="font-family:Georgia,serif;font-size:20px;font-weight:900;color:#ede9e0;">Jai'fore Admin</div>
      <div style="font-size:11px;letter-spacing:0.2em;text-transform:uppercase;color:#9b7ec8;margin-top:4px;">New User Alert</div>
    </td></tr>
    <tr><td style="padding:28px 36px;">
      <p style="color:#888;font-size:13px;margin:0 0 20px;">A new user just registered:</p>
      <table width="100%" cellpadding="0" cellspacing="0">
        <tr><td style="padding:10px 0;border-bottom:1px solid rgba(237,233,224,0.07);"><span style="font-size:11px;letter-spacing:0.15em;text-transform:uppercase;color:#555;">Name</span><div style="font-size:15px;color:#ede9e0;font-weight:600;margin-top:4px;">${escapeMailHtml(newUser.name)}</div></td></tr>
        <tr><td style="padding:10px 0;border-bottom:1px solid rgba(237,233,224,0.07);"><span style="font-size:11px;letter-spacing:0.15em;text-transform:uppercase;color:#555;">Email</span><div style="font-size:15px;color:#ede9e0;margin-top:4px;">${escapeMailHtml(newUser.email)}</div></td></tr>
        <tr><td style="padding:10px 0;"><span style="font-size:11px;letter-spacing:0.15em;text-transform:uppercase;color:#555;">Joined</span><div style="font-size:15px;color:#ede9e0;margin-top:4px;">${formatDateTime()}</div></td></tr>
      </table>
    </td></tr>
    <tr><td style="padding:16px 36px;border-top:1px solid rgba(237,233,224,0.07);"><p style="font-size:12px;color:#444;margin:0;">Jai'fore Admin Panel</p></td></tr>
    </table></td></tr></table></body></html>`
  });
}

const DELIVERY_LABELS = { express: 'Express', standard: 'Standard', no_rush: 'No-Rush' };

// The delivery window a customer was promised, as an email row. Orders from before
// delivery options existed have no dates, so they get no row.
function deliveryRowHtml(order) {
  if (!order.est_delivery_min || !order.est_delivery_max) return '';
  const from = formatDateOnly(order.est_delivery_min);
  const to = formatDateOnly(order.est_delivery_max);
  const range = from === to ? from : `${from} – ${to}`;
  const method = DELIVERY_LABELS[order.shipping_method];
  return `
      <tr><td style="padding:0 40px 24px;">
        <div style="background:#f5f0e8;border:1px solid #d8d0c4;padding:16px 20px;">
          <div style="font-size:11px;letter-spacing:0.15em;text-transform:uppercase;color:#888;margin-bottom:4px;">Estimated delivery${method ? ` · ${escapeMailHtml(method)}` : ''}</div>
          <div style="font-size:15px;font-weight:700;color:#111;">${escapeMailHtml(range)}</div>
          ${order.backordered ? '<div style="font-size:13px;color:#555;margin-top:6px;">Part of your order is being restocked first, so this estimate is a little later than usual. We will email you as soon as it ships.</div>' : ''}
        </div>
      </td></tr>`;
}

/* ── 3. ORDER CONFIRMATION (customer) ── */
async function sendOrderConfirmation(toEmail, name, order) {
  const items   = typeof order.items === 'string' ? JSON.parse(order.items) : order.items;
  const shipping = typeof order.shipping === 'string' ? JSON.parse(order.shipping) : order.shipping;
  const currency = order.currency || 'USD';
  const orderId  = String(order.id).padStart(5, '0');

  await deliver({
    from: MAIL_FROM,
    to: toEmail,
    subject: `Order Confirmed — #JF${orderId}`,
    html: `<!DOCTYPE html><html><body style="margin:0;padding:0;background:#f5f0e8;font-family:'Helvetica Neue',Arial,sans-serif;">
    <table width="100%" cellpadding="0" cellspacing="0"><tr><td align="center" style="padding:40px 20px;">
    <table width="520" cellpadding="0" cellspacing="0" style="background:#fff;border:1px solid #d8d0c4;">

      <!-- HEADER -->
      <tr><td style="padding:32px 40px 24px;border-bottom:2px solid #111;">
        <div style="font-family:Georgia,serif;font-size:24px;font-weight:900;color:#111;">Jai'fore</div>
        <div style="font-size:11px;letter-spacing:0.2em;text-transform:uppercase;color:#7b5ea7;margin-top:4px;">Global Creative Studio</div>
      </td></tr>

      <!-- HERO -->
      <tr><td style="padding:32px 40px 20px;">
        <div style="font-family:Georgia,serif;font-size:22px;font-weight:900;color:#111;margin-bottom:8px;">Order Confirmed ✓</div>
        <p style="font-size:15px;color:#555;margin:0 0 4px;line-height:1.6;">Hi ${escapeMailHtml(name)},</p>
        <p style="font-size:15px;color:#555;margin:0;line-height:1.6;">
          Thank you for your order. We've received your payment and your order is now being processed.
        </p>
      </td></tr>

      <!-- ORDER META -->
      <tr><td style="padding:0 40px 24px;">
        <table width="100%" cellpadding="0" cellspacing="0" style="background:#f5f0e8;border:1px solid #d8d0c4;">
          <tr>
            <td style="padding:16px 20px;border-right:1px solid #d8d0c4;">
              <div style="font-size:11px;letter-spacing:0.15em;text-transform:uppercase;color:#888;margin-bottom:4px;">Order ID</div>
              <div style="font-size:15px;font-weight:700;color:#111;">#JF${orderId}</div>
            </td>
            <td style="padding:16px 20px;border-right:1px solid #d8d0c4;">
              <div style="font-size:11px;letter-spacing:0.15em;text-transform:uppercase;color:#888;margin-bottom:4px;">Date</div>
              <div style="font-size:15px;color:#111;">${formatDate()}</div>
            </td>
            <td style="padding:16px 20px;">
              <div style="font-size:11px;letter-spacing:0.15em;text-transform:uppercase;color:#888;margin-bottom:4px;">Status</div>
              <div style="font-size:13px;font-weight:700;color:#4a2d7a;text-transform:uppercase;letter-spacing:0.1em;">Processing</div>
            </td>
          </tr>
        </table>
      </td></tr>

      ${deliveryRowHtml(order)}

      <!-- ITEMS TABLE -->
      <tr><td style="padding:0 40px 24px;">
        <div style="font-size:11px;letter-spacing:0.2em;text-transform:uppercase;color:#888;margin-bottom:12px;">Items Ordered</div>
        <table width="100%" cellpadding="0" cellspacing="0">
          <tr>
            <th style="font-size:11px;letter-spacing:0.1em;text-transform:uppercase;color:#aaa;text-align:left;padding-bottom:8px;border-bottom:2px solid #111;">Product</th>
            <th style="font-size:11px;letter-spacing:0.1em;text-transform:uppercase;color:#aaa;text-align:center;padding-bottom:8px;border-bottom:2px solid #111;">Qty</th>
            <th style="font-size:11px;letter-spacing:0.1em;text-transform:uppercase;color:#aaa;text-align:right;padding-bottom:8px;border-bottom:2px solid #111;">Price</th>
          </tr>
          ${formatItems(items, currency)}
        </table>
      </td></tr>

      <!-- TOTAL -->
      <tr><td style="padding:0 40px 24px;">
        <table width="100%" cellpadding="0" cellspacing="0">
          ${shipping?.cost ? `
          <tr>
            <td style="font-size:14px;color:#888;padding:6px 0;">Shipping</td>
            <td style="font-size:14px;color:#888;padding:6px 0;text-align:right;">${formatCurrency(shipping.cost, currency)}</td>
          </tr>` : ''}
          <tr>
            <td style="font-size:16px;font-weight:900;color:#111;padding:12px 0 0;border-top:2px solid #111;">Total Paid</td>
            <td style="font-size:16px;font-weight:900;color:#4a2d7a;padding:12px 0 0;border-top:2px solid #111;text-align:right;">${formatCurrency(order.total, currency)}</td>
          </tr>
        </table>
      </td></tr>

      <!-- SHIPPING ADDRESS -->
      ${shipping?.address ? `
      <tr><td style="padding:0 40px 28px;">
        <div style="font-size:11px;letter-spacing:0.2em;text-transform:uppercase;color:#888;margin-bottom:8px;">Shipping To</div>
        <div style="font-size:14px;color:#555;line-height:1.8;">
          ${escapeMailHtml(shipping.name || name)}<br>
          ${escapeMailHtml(shipping.address)}<br>
          ${shipping.city ? escapeMailHtml(shipping.city + (shipping.state ? ', ' + shipping.state : '')) : ''}
          ${shipping.phone ? `<br>${escapeMailHtml(shipping.phone)}` : ''}
        </div>
      </td></tr>` : ''}

      <!-- FOOTER NOTE -->
      <tr><td style="padding:20px 40px;background:#f5f0e8;border-top:1px solid #d8d0c4;">
        <p style="font-size:13px;color:#888;margin:0 0 8px;line-height:1.6;">
          We'll send you another email when your order ships. Questions? Reply to this email or contact us at
          <a href="mailto:hello@jaifore.org" style="color:#4a2d7a;text-decoration:none;">hello@jaifore.org</a>.
        </p>
        <p style="font-size:12px;color:#aaa;margin:0;">© 2026 Jai'fore Creative Studio. Worldwide. By Design.</p>
      </td></tr>

    </table></td></tr></table></body></html>`
  });
}

/* ── 4. ADMIN NEW ORDER ALERT ── */
async function sendAdminOrderAlert(order, customerName, customerEmail) {
  const items    = typeof order.items === 'string' ? JSON.parse(order.items) : order.items;
  const shipping = typeof order.shipping === 'string' ? JSON.parse(order.shipping) : order.shipping;
  const currency = order.currency || 'USD';
  const orderId  = String(order.id).padStart(5, '0');

  const itemSummary = Array.isArray(items)
    ? items.map(i => `${Number(i.qty) || 1}× ${escapeMailHtml(i.name || 'Item')}${i.size ? ` (${escapeMailHtml(i.size)})` : ''}${formatDesignLines(i)}`).join('<br>')
    : '—';

  await deliver({
    from: MAIL_FROM,
    to: process.env.ADMIN_EMAIL,
    subject: `New Order #JF${orderId} — ${formatCurrency(order.total, currency)}`,
    html: `<!DOCTYPE html><html><body style="margin:0;padding:0;background:#0a0a0f;font-family:'Helvetica Neue',Arial,sans-serif;">
    <table width="100%" cellpadding="0" cellspacing="0"><tr><td align="center" style="padding:40px 20px;">
    <table width="520" cellpadding="0" cellspacing="0" style="background:#16161f;border:1px solid rgba(237,233,224,0.07);">

      <!-- HEADER -->
      <tr><td style="padding:28px 36px 20px;border-bottom:1px solid rgba(237,233,224,0.07);">
        <div style="font-family:Georgia,serif;font-size:20px;font-weight:900;color:#ede9e0;">Jai'fore Admin</div>
        <div style="font-size:11px;letter-spacing:0.2em;text-transform:uppercase;color:#9b7ec8;margin-top:4px;">New Order Alert</div>
      </td></tr>

      <!-- HERO -->
      <tr><td style="padding:28px 36px 20px;">
        <div style="font-family:Georgia,serif;font-size:28px;font-weight:900;color:#9b7ec8;">${formatCurrency(order.total, currency)}</div>
        <div style="font-size:13px;color:#555;margin-top:4px;">Order #JF${orderId} · ${formatDateTime()}</div>
        ${order.shipping_method ? `<div style="font-size:13px;color:#9b7ec8;margin-top:8px;">${escapeMailHtml(DELIVERY_LABELS[order.shipping_method] || order.shipping_method)} delivery${order.est_delivery_min && order.est_delivery_max ? ` · promised ${escapeMailHtml(formatDateOnly(order.est_delivery_min))} – ${escapeMailHtml(formatDateOnly(order.est_delivery_max))}` : ''}</div>` : ''}
        ${order.backordered ? '<div style="font-size:13px;font-weight:700;color:#e0a030;margin-top:6px;">BACKORDER: an item in this order must be restocked before it can ship.</div>' : ''}
      </td></tr>

      <!-- DETAILS -->
      <tr><td style="padding:0 36px 24px;">
        <table width="100%" cellpadding="0" cellspacing="0">

          <tr><td style="padding:12px 0;border-bottom:1px solid rgba(237,233,224,0.07);">
            <span style="font-size:11px;letter-spacing:0.15em;text-transform:uppercase;color:#555;">Customer</span>
            <div style="font-size:15px;color:#ede9e0;font-weight:600;margin-top:4px;">${escapeMailHtml(customerName)}</div>
            <div style="font-size:13px;color:#777;margin-top:2px;">${escapeMailHtml(customerEmail)}</div>
          </td></tr>

          <tr><td style="padding:12px 0;border-bottom:1px solid rgba(237,233,224,0.07);">
            <span style="font-size:11px;letter-spacing:0.15em;text-transform:uppercase;color:#555;">Items</span>
            <div style="font-size:14px;color:#ede9e0;margin-top:4px;line-height:1.8;">${itemSummary}</div>
          </td></tr>

          <tr><td style="padding:12px 0;border-bottom:1px solid rgba(237,233,224,0.07);">
            <span style="font-size:11px;letter-spacing:0.15em;text-transform:uppercase;color:#555;">Payment</span>
            <div style="font-size:15px;color:#ede9e0;margin-top:4px;">${escapeMailHtml(order.payment_method || 'card')} · Ref: ${escapeMailHtml(order.payment_ref || '—')}</div>
          </td></tr>

          ${shipping?.address ? `
          <tr><td style="padding:12px 0;">
            <span style="font-size:11px;letter-spacing:0.15em;text-transform:uppercase;color:#555;">Ship To</span>
            <div style="font-size:14px;color:#ede9e0;margin-top:4px;line-height:1.8;">
              ${escapeMailHtml(shipping.address)}${shipping.city ? ', ' + escapeMailHtml(shipping.city) : ''}${shipping.state ? ', ' + escapeMailHtml(shipping.state) : ''}
            </div>
          </td></tr>` : ''}

        </table>
      </td></tr>

      <!-- FOOTER -->
      <tr><td style="padding:16px 36px;border-top:1px solid rgba(237,233,224,0.07);">
        <p style="font-size:12px;color:#444;margin:0;">Jai'fore Admin Panel · Review this order in your dashboard.</p>
      </td></tr>

    </table></td></tr></table></body></html>`
  });
}

/* ── 5. WELCOME EMAIL (post-verification) ── */
async function sendWelcomeEmail(toEmail, name) {
  await deliver({
    from: MAIL_FROM,
    to: toEmail,
    subject: `Welcome to Jai'fore, ${name.split(' ')[0]}`,
    html: `<!DOCTYPE html><html><body style="margin:0;padding:0;background:#f5f0e8;font-family:'Helvetica Neue',Arial,sans-serif;">
    <table width="100%" cellpadding="0" cellspacing="0"><tr><td align="center" style="padding:40px 20px;">
    <table width="480" cellpadding="0" cellspacing="0" style="background:#fff;border:1px solid #d8d0c4;">

      <!-- HEADER -->
      <tr><td style="padding:32px 40px 24px;border-bottom:2px solid #111;">
        <div style="font-family:Georgia,serif;font-size:24px;font-weight:900;color:#111;">Jai'fore</div>
        <div style="font-size:11px;letter-spacing:0.2em;text-transform:uppercase;color:#7b5ea7;margin-top:4px;">Global Creative Studio</div>
      </td></tr>

      <!-- HERO -->
      <tr><td style="padding:36px 40px 28px;">
        <div style="font-family:Georgia,serif;font-size:24px;font-weight:900;color:#111;margin-bottom:12px;">Welcome aboard, ${escapeMailHtml(name.split(' ')[0])}.</div>
        <p style="font-size:15px;color:#555;margin:0 0 16px;line-height:1.7;">
          Your account is verified and ready. Jai'fore brings custom apparel, graphic design, and web development together under one studio — built for creators who want their ideas made real, wherever they are in the world.
        </p>
        <p style="font-size:15px;color:#555;margin:0;line-height:1.7;">
          Here's where to start:
        </p>
      </td></tr>

      <!-- FEATURE LIST -->
      <tr><td style="padding:0 40px 32px;">
        <table width="100%" cellpadding="0" cellspacing="0">
          <tr><td style="padding:14px 0;border-bottom:1px solid #e8e2d6;">
            <div style="font-size:11px;letter-spacing:0.15em;text-transform:uppercase;color:#7b5ea7;margin-bottom:4px;">Design</div>
            <div style="font-size:14px;color:#333;">Use the configurator to design custom apparel — pick a garment, place your art, preview front and back.</div>
          </td></tr>
          <tr><td style="padding:14px 0;border-bottom:1px solid #e8e2d6;">
            <div style="font-size:11px;letter-spacing:0.15em;text-transform:uppercase;color:#7b5ea7;margin-bottom:4px;">Order</div>
            <div style="font-size:14px;color:#333;">Checkout securely and track every order from your dashboard.</div>
          </td></tr>
          <tr><td style="padding:14px 0;">
            <div style="font-size:11px;letter-spacing:0.15em;text-transform:uppercase;color:#7b5ea7;margin-bottom:4px;">Collaborate</div>
            <div style="font-size:14px;color:#333;">Need a full brand identity or a website? Reach out and our studio team will scope it with you.</div>
          </td></tr>
        </table>
      </td></tr>

      <!-- FOOTER -->
      <tr><td style="padding:20px 40px;border-top:1px solid #d8d0c4;background:#f5f0e8;">
        <p style="font-size:13px;color:#888;margin:0 0 8px;line-height:1.6;">
          Questions any time — reply to this email or write to
          <a href="mailto:hello@jaifore.org" style="color:#4a2d7a;text-decoration:none;">hello@jaifore.org</a>.
        </p>
        <p style="font-size:12px;color:#aaa;margin:0;">© 2026 Jai'fore Creative Studio. Worldwide. By Design.</p>
      </td></tr>

    </table></td></tr></table></body></html>`
  });
}

/* ── PASSWORD RESET EMAIL ── */
async function sendPasswordResetEmail(toEmail, name, resetLink) {
  await deliver({
    from: MAIL_FROM,
    to: toEmail,
    subject: `Reset your Jai'fore password`,
    html: `<!DOCTYPE html><html><body style="margin:0;padding:0;background:#f5f0e8;font-family:'Helvetica Neue',Arial,sans-serif;">
    <table width="100%" cellpadding="0" cellspacing="0"><tr><td align="center" style="padding:40px 20px;">
    <table width="480" cellpadding="0" cellspacing="0" style="background:#fff;border:1px solid #d8d0c4;">
    <tr><td style="padding:32px 40px 24px;border-bottom:2px solid #111;">
      <div style="font-family:Georgia,serif;font-size:24px;font-weight:900;color:#111;">Jai'fore</div>
      <div style="font-size:11px;letter-spacing:0.2em;text-transform:uppercase;color:#7b5ea7;margin-top:4px;">Global Creative Studio</div>
    </td></tr>
    <tr><td style="padding:32px 40px;">
      <p style="font-size:15px;color:#555;margin:0 0 8px;">Hi ${escapeMailHtml(name)},</p>
      <p style="font-size:15px;color:#555;margin:0 0 32px;line-height:1.6;">We received a request to reset your password. Click the button below to choose a new one. This link expires in <strong>30 minutes</strong>.</p>
      <div style="text-align:center;margin:0 0 32px;">
        <a href="${resetLink}" style="display:inline-block;background:#111;color:#fff;text-decoration:none;padding:14px 36px;font-size:14px;font-weight:700;letter-spacing:0.05em;text-transform:uppercase;">Reset Password</a>
      </div>
      <p style="font-size:13px;color:#aaa;margin:0 0 8px;line-height:1.6;">If the button doesn't work, copy and paste this link into your browser:</p>
      <p style="font-size:12px;color:#7b5ea7;margin:0 0 24px;line-height:1.6;word-break:break-all;">${resetLink}</p>
      <p style="font-size:13px;color:#aaa;margin:0;line-height:1.6;">If you did not request this, you can safely ignore this email — your password will not be changed.</p>
    </td></tr>
    <tr><td style="padding:20px 40px;border-top:1px solid #d8d0c4;">
      <p style="font-size:12px;color:#aaa;margin:0;">© 2026 Jai'fore Creative Studio. Worldwide. By Design.</p>
    </td></tr>
    </table></td></tr></table></body></html>`
  });
}

/* ── 6. ORDER STATUS UPDATE (customer) ── */
const STATUS_CONFIG = {
  processing: { label: 'Processing', color: '#4a2d7a', message: 'Your order has been received and is now being prepared.' },
  shipped:    { label: 'Shipped',    color: '#1a7a4a', message: 'Your order is on its way.' },
  delivered:  { label: 'Delivered',  color: '#1a7a4a', message: 'Your order has been delivered. We hope you love it.' },
  cancelled:  { label: 'Cancelled',  color: '#a13a3a', message: 'Your order has been cancelled. If you have questions, just reply to this email.' },
};

async function sendOrderStatusUpdate(toEmail, name, order, newStatus) {
  const orderId = String(order.id).padStart(5, '0');
  const cfg = STATUS_CONFIG[newStatus] || { label: newStatus, color: '#4a2d7a', message: `Your order status has been updated to "${newStatus}".` };

  await deliver({
    from: MAIL_FROM,
    to: toEmail,
    subject: `Order #JF${orderId} — ${cfg.label}`,
    html: `<!DOCTYPE html><html><body style="margin:0;padding:0;background:#f5f0e8;font-family:'Helvetica Neue',Arial,sans-serif;">
    <table width="100%" cellpadding="0" cellspacing="0"><tr><td align="center" style="padding:40px 20px;">
    <table width="480" cellpadding="0" cellspacing="0" style="background:#fff;border:1px solid #d8d0c4;">

      <!-- HEADER -->
      <tr><td style="padding:32px 40px 24px;border-bottom:2px solid #111;">
        <div style="font-family:Georgia,serif;font-size:24px;font-weight:900;color:#111;">Jai'fore</div>
        <div style="font-size:11px;letter-spacing:0.2em;text-transform:uppercase;color:#7b5ea7;margin-top:4px;">Global Creative Studio</div>
      </td></tr>

      <!-- STATUS BADGE -->
      <tr><td style="padding:36px 40px 24px;">
        <div style="display:inline-block;background:${cfg.color};padding:6px 16px;margin-bottom:16px;">
          <span style="font-size:11px;letter-spacing:0.15em;text-transform:uppercase;color:#fff;font-weight:700;">${cfg.label}</span>
        </div>
        <p style="font-size:15px;color:#555;margin:0 0 4px;line-height:1.6;">Hi ${escapeMailHtml(name)},</p>
        <p style="font-size:15px;color:#555;margin:0;line-height:1.6;">${cfg.message}</p>
      </td></tr>

      <!-- ORDER META -->
      <tr><td style="padding:0 40px 32px;">
        <table width="100%" cellpadding="0" cellspacing="0" style="background:#f5f0e8;border:1px solid #d8d0c4;">
          <tr>
            <td style="padding:16px 20px;border-right:1px solid #d8d0c4;">
              <div style="font-size:11px;letter-spacing:0.15em;text-transform:uppercase;color:#888;margin-bottom:4px;">Order ID</div>
              <div style="font-size:15px;font-weight:700;color:#111;">#JF${orderId}</div>
            </td>
            <td style="padding:16px 20px;">
              <div style="font-size:11px;letter-spacing:0.15em;text-transform:uppercase;color:#888;margin-bottom:4px;">Updated</div>
              <div style="font-size:15px;color:#111;">${formatDate()}</div>
            </td>
          </tr>
        </table>
      </td></tr>

      <!-- FOOTER -->
      <tr><td style="padding:20px 40px;border-top:1px solid #d8d0c4;background:#f5f0e8;">
        <p style="font-size:13px;color:#888;margin:0 0 8px;line-height:1.6;">
          Track this order any time from your dashboard, or reply to this email with questions.
        </p>
        <p style="font-size:12px;color:#aaa;margin:0;">© 2026 Jai'fore Creative Studio. Worldwide. By Design.</p>
      </td></tr>

    </table></td></tr></table></body></html>`
  });
}

/* ── 7. REFUND NOTIFICATION (customer) ── */
async function sendRefundNotification(toEmail, name, order, refundAmount) {
  const orderId  = String(order.id).padStart(5, '0');
  const currency = order.currency || 'USD';
  const amount   = refundAmount != null ? refundAmount : order.total;

  await deliver({
    from: MAIL_FROM,
    to: toEmail,
    subject: `Refund Issued — #JF${orderId}`,
    html: `<!DOCTYPE html><html><body style="margin:0;padding:0;background:#f5f0e8;font-family:'Helvetica Neue',Arial,sans-serif;">
    <table width="100%" cellpadding="0" cellspacing="0"><tr><td align="center" style="padding:40px 20px;">
    <table width="480" cellpadding="0" cellspacing="0" style="background:#fff;border:1px solid #d8d0c4;">

      <!-- HEADER -->
      <tr><td style="padding:32px 40px 24px;border-bottom:2px solid #111;">
        <div style="font-family:Georgia,serif;font-size:24px;font-weight:900;color:#111;">Jai'fore</div>
        <div style="font-size:11px;letter-spacing:0.2em;text-transform:uppercase;color:#7b5ea7;margin-top:4px;">Global Creative Studio</div>
      </td></tr>

      <!-- STATUS BADGE -->
      <tr><td style="padding:36px 40px 24px;">
        <div style="display:inline-block;background:#a13a3a;padding:6px 16px;margin-bottom:16px;">
          <span style="font-size:11px;letter-spacing:0.15em;text-transform:uppercase;color:#fff;font-weight:700;">Refunded</span>
        </div>
        <p style="font-size:15px;color:#555;margin:0 0 4px;line-height:1.6;">Hi ${escapeMailHtml(name)},</p>
        <p style="font-size:15px;color:#555;margin:0;line-height:1.6;">
          A refund of <strong>${formatCurrency(amount, currency)}</strong> has been issued for your order. It should reflect on your original payment method within 5–10 business days, depending on your bank or card provider.
        </p>
      </td></tr>

      <!-- ORDER META -->
      <tr><td style="padding:0 40px 32px;">
        <table width="100%" cellpadding="0" cellspacing="0" style="background:#f5f0e8;border:1px solid #d8d0c4;">
          <tr>
            <td style="padding:16px 20px;border-right:1px solid #d8d0c4;">
              <div style="font-size:11px;letter-spacing:0.15em;text-transform:uppercase;color:#888;margin-bottom:4px;">Order ID</div>
              <div style="font-size:15px;font-weight:700;color:#111;">#JF${orderId}</div>
            </td>
            <td style="padding:16px 20px;border-right:1px solid #d8d0c4;">
              <div style="font-size:11px;letter-spacing:0.15em;text-transform:uppercase;color:#888;margin-bottom:4px;">Refund Amount</div>
              <div style="font-size:15px;font-weight:700;color:#a13a3a;">${formatCurrency(amount, currency)}</div>
            </td>
            <td style="padding:16px 20px;">
              <div style="font-size:11px;letter-spacing:0.15em;text-transform:uppercase;color:#888;margin-bottom:4px;">Date</div>
              <div style="font-size:15px;color:#111;">${formatDate()}</div>
            </td>
          </tr>
        </table>
      </td></tr>

      <!-- FOOTER -->
      <tr><td style="padding:20px 40px;border-top:1px solid #d8d0c4;background:#f5f0e8;">
        <p style="font-size:13px;color:#888;margin:0 0 8px;line-height:1.6;">
          If you don't see this reflected after 10 business days, or have any questions, reply to this email or contact us at
          <a href="mailto:hello@jaifore.org" style="color:#4a2d7a;text-decoration:none;">hello@jaifore.org</a>.
        </p>
        <p style="font-size:12px;color:#aaa;margin:0;">© 2026 Jai'fore Creative Studio. Worldwide. By Design.</p>
      </td></tr>

    </table></td></tr></table></body></html>`
  });
}

/* ── 8. ADMIN REFUND ALERT (admin) ── */
async function sendAdminRefundAlert(order, customerName, customerEmail, refundAmount) {
  const orderId  = String(order.id).padStart(5, '0');
  const currency = order.currency || 'USD';
  const amount   = refundAmount != null ? refundAmount : order.total;

  await deliver({
    from: MAIL_FROM,
    to: process.env.ADMIN_EMAIL,
    subject: `Refund Processed — #JF${orderId} — ${formatCurrency(amount, currency)}`,
    html: `<!DOCTYPE html><html><body style="margin:0;padding:0;background:#0a0a0f;font-family:'Helvetica Neue',Arial,sans-serif;">
    <table width="100%" cellpadding="0" cellspacing="0"><tr><td align="center" style="padding:40px 20px;">
    <table width="520" cellpadding="0" cellspacing="0" style="background:#16161f;border:1px solid rgba(237,233,224,0.07);">

      <!-- HEADER -->
      <tr><td style="padding:28px 36px 20px;border-bottom:1px solid rgba(237,233,224,0.07);">
        <div style="font-family:Georgia,serif;font-size:20px;font-weight:900;color:#ede9e0;">Jai'fore Admin</div>
        <div style="font-size:11px;letter-spacing:0.2em;text-transform:uppercase;color:#e08a8a;margin-top:4px;">Refund Alert</div>
      </td></tr>

      <!-- HERO -->
      <tr><td style="padding:28px 36px 20px;">
        <div style="font-family:Georgia,serif;font-size:28px;font-weight:900;color:#e08a8a;">−${formatCurrency(amount, currency)}</div>
        <div style="font-size:13px;color:#555;margin-top:4px;">Order #JF${orderId} · ${formatDateTime()}</div>
      </td></tr>

      <!-- DETAILS -->
      <tr><td style="padding:0 36px 24px;">
        <table width="100%" cellpadding="0" cellspacing="0">

          <tr><td style="padding:12px 0;border-bottom:1px solid rgba(237,233,224,0.07);">
            <span style="font-size:11px;letter-spacing:0.15em;text-transform:uppercase;color:#555;">Customer</span>
            <div style="font-size:15px;color:#ede9e0;font-weight:600;margin-top:4px;">${escapeMailHtml(customerName)}</div>
            <div style="font-size:13px;color:#777;margin-top:2px;">${escapeMailHtml(customerEmail)}</div>
          </td></tr>

          <tr><td style="padding:12px 0;border-bottom:1px solid rgba(237,233,224,0.07);">
            <span style="font-size:11px;letter-spacing:0.15em;text-transform:uppercase;color:#555;">Original Total</span>
            <div style="font-size:15px;color:#ede9e0;margin-top:4px;">${formatCurrency(order.total, currency)}</div>
          </td></tr>

          <tr><td style="padding:12px 0;">
            <span style="font-size:11px;letter-spacing:0.15em;text-transform:uppercase;color:#555;">Payment Ref</span>
            <div style="font-size:15px;color:#ede9e0;margin-top:4px;">${escapeMailHtml(order.payment_ref || '—')}</div>
          </td></tr>

        </table>
      </td></tr>

      <!-- FOOTER -->
      <tr><td style="padding:16px 36px;border-top:1px solid rgba(237,233,224,0.07);">
        <p style="font-size:12px;color:#444;margin:0;">Jai'fore Admin Panel · Refund initiated from the Orders tab.</p>
      </td></tr>

    </table></td></tr></table></body></html>`
  });
}

/* ── 9. LOW STOCK ALERT (admin) — item 14 ── */
async function sendLowStockAlert(product) {
  const stockLabel = (product.stock === 0) ? 'OUT OF STOCK' : `${product.stock} remaining`;
  const badgeColor = (product.stock === 0) ? '#a13a3a' : '#c98a2e';

  await deliver({
    from: MAIL_FROM,
    to: process.env.ADMIN_EMAIL,
    subject: `Low Stock — ${product.name} (${stockLabel})`,
    html: `<!DOCTYPE html><html><body style="margin:0;padding:0;background:#0a0a0f;font-family:'Helvetica Neue',Arial,sans-serif;">
    <table width="100%" cellpadding="0" cellspacing="0"><tr><td align="center" style="padding:40px 20px;">
    <table width="480" cellpadding="0" cellspacing="0" style="background:#16161f;border:1px solid rgba(237,233,224,0.07);">

      <!-- HEADER -->
      <tr><td style="padding:28px 36px 20px;border-bottom:1px solid rgba(237,233,224,0.07);">
        <div style="font-family:Georgia,serif;font-size:20px;font-weight:900;color:#ede9e0;">Jai'fore Admin</div>
        <div style="font-size:11px;letter-spacing:0.2em;text-transform:uppercase;color:#e0a84a;margin-top:4px;">Low Stock Alert</div>
      </td></tr>

      <!-- HERO -->
      <tr><td style="padding:28px 36px 20px;">
        <div style="display:inline-block;background:${badgeColor};padding:6px 16px;margin-bottom:16px;">
          <span style="font-size:11px;letter-spacing:0.15em;text-transform:uppercase;color:#fff;font-weight:700;">${stockLabel}</span>
        </div>
        <div style="font-family:Georgia,serif;font-size:22px;font-weight:900;color:#ede9e0;">${escapeMailHtml(product.name)}</div>
        <div style="font-size:13px;color:#555;margin-top:4px;">Product ID #${product.id} · ${formatDateTime()}</div>
      </td></tr>

      <!-- DETAILS -->
      <tr><td style="padding:0 36px 24px;">
        <p style="font-size:14px;color:#888;margin:0;line-height:1.6;">
          This product has dropped to or below the low-stock threshold (5 units). Consider restocking soon, or update its stock count from the Products tab.
        </p>
      </td></tr>

      <!-- FOOTER -->
      <tr><td style="padding:16px 36px;border-top:1px solid rgba(237,233,224,0.07);">
        <p style="font-size:12px;color:#444;margin:0;">Jai'fore Admin Panel · Manage this product from the Products tab.</p>
      </td></tr>

    </table></td></tr></table></body></html>`
  });
}

/* ── DISPUTE ALERT (admin) ── */
async function sendAdminDisputeAlert(dispute, order) {
  const ref = order ? `#JF${String(order.id).padStart(5, '0')}` : 'no matching order';
  const amount = formatCurrency(dispute.amount / 100);
  const due = dispute.evidence_details?.due_by;

  await deliver({
    from: MAIL_FROM,
    to: process.env.ADMIN_EMAIL,
    subject: `Payment disputed — ${ref} — ${amount}`,
    html: `<p>A customer's bank has opened a dispute.</p>
      <p>Order: ${ref}<br>Amount: ${amount}<br>Reason: ${escapeMailHtml(dispute.reason || 'not given')}<br>
      Reply by: ${due ? formatDate(new Date(due * 1000)) : 'see Stripe'}</p>
      <p>Answer it in the Stripe dashboard, under Disputes. A dispute with no reply is lost.</p>`
  });
}

module.exports = { sendAdminDisputeAlert, generateOTP, sendOTPEmail, sendAdminNotification, sendOrderConfirmation, sendAdminOrderAlert, sendWelcomeEmail, sendOrderStatusUpdate, sendRefundNotification, sendAdminRefundAlert, sendLowStockAlert, sendPasswordResetEmail};