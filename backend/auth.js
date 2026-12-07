/* ================================
   JAIFORE AUTH ROUTES
   backend/auth.js
   ================================ */
const express = require('express');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const crypto = require('crypto');
const Sentry = require('@sentry/node');
const { pool } = require('./database');
const { authenticate } = require('./middleware');
const redisStore = require('./redis');
const { cacheGet, cacheSet, cacheInvalidate, cacheIncr } = redisStore;
const { generateOTP, sendOTPEmail, sendAdminNotification, sendWelcomeEmail, sendPasswordResetEmail } = require('./mailer');

const router = express.Router();
const JWT_SECRET = process.env.JWT_SECRET;

// `tv` is the user's token_version; authUser.js rejects tokens whose tv is stale.
function signToken(user, expiresIn) {
  return jwt.sign(
    { id: user.id, name: user.name, email: user.email, role: user.role, tv: user.token_version || 0 },
    JWT_SECRET,
    { expiresIn }
  );
}
// Pending registrations live in Redis as otp:<email> -> { otp, userData } so a
// Railway restart between "OTP sent" and "OTP entered" doesn't lose them.
const OTP_TTL_SECONDS = 10 * 60;
const otpKey = (email) => `otp:${email}`;
// Wrong-code counter, kept apart from the pending registration so registering
// again (which rewrites that) can't reset it.
const attemptsKey = (email) => `otp-attempts:${email}`;
// Wrong codes allowed per pending registration before it is thrown away.
// The count survives resend-otp, so asking for a new code buys no extra guesses.
const MAX_OTP_ATTEMPTS = 5;
const MIN_PASSWORD_LENGTH = 8;
// users.name is VARCHAR(100). Names show up in emails and the admin dashboard.
const MAX_NAME_LENGTH = 100;

// Returns the trimmed name, or null when it isn't a usable string.
function cleanName(name) {
  if (typeof name !== 'string') return null;
  const trimmed = name.trim();
  if (!trimmed || trimmed.length > MAX_NAME_LENGTH || /[\u0000-\u001f<>]/.test(trimmed)) return null;
  return trimmed;
}

// Logs the real error and reports it; the client only ever sees a generic message.
function serverError(res, err, what) {
  console.error(`${what} error:`, err.message);
  Sentry.captureException(err);
  return res.status(500).json({ error: 'Something went wrong. Please try again.' });
}

// Reset links are valid for 30 minutes — long enough for someone to check
// their email and act, short enough that a stale/leaked link doesn't stay
// exploitable indefinitely. Kept in Redis (not otpStore's plain object) so
// a reset link survives a Railway redeploy between "email sent" and
// "link clicked" — otpStore is fine for OTP since that's a same-session,
// few-minutes flow, but password reset can legitimately span longer.
const RESET_TOKEN_TTL_SECONDS = 30 * 60;

// The URL the reset link points to. Frontend is a static site (Vercel),
// so this points at a plain HTML page there, not a backend route — the
// backend only ever handles the API calls that page makes.
const FRONTEND_RESET_URL = process.env.FRONTEND_URL
  ? `${process.env.FRONTEND_URL}/reset-password.html`
  : 'https://jaifore.org/reset-password.html';

// Sign-up codes and reset links live in Redis. Without it, a code would be
// emailed that can never be verified, so say so up front.
function needsRedis(req, res, next) {
  if (redisStore.redis && redisStore.redis.status !== 'ready') {
    return res.status(503).json({ error: 'This is temporarily unavailable. Please try again in a few minutes.' });
  }
  next();
}

// REGISTER — Step 1
router.post('/register', needsRedis, async (req, res) => {
  const { email, password } = req.body;
  if (!req.body.name || !email || !password) return res.status(400).json({ error: 'Name, email and password are required.' });
  const name = cleanName(req.body.name);
  if (!name) return res.status(400).json({ error: `Name must be up to ${MAX_NAME_LENGTH} characters, without < or >.` });
  if (password.length < MIN_PASSWORD_LENGTH) return res.status(400).json({ error: `Password must be at least ${MIN_PASSWORD_LENGTH} characters.` });
  try {
    const existing = await pool.query('SELECT id, verified FROM users WHERE email = $1', [email.toLowerCase().trim()]);
    if (existing.rows.length > 0 && existing.rows[0].verified) return res.status(409).json({ error: 'An account with this email already exists.' });
    const hashed = await bcrypt.hash(password, 12);
    const otp = generateOTP();
    const key = email.toLowerCase().trim();
    await cacheSet(otpKey(key), { otp, userData: { name, email: key, password: hashed } }, OTP_TTL_SECONDS);
    await sendOTPEmail(email, name, otp);
    return res.status(200).json({ message: 'OTP sent to your email.' });
  } catch (err) { return serverError(res, err, 'Register'); }
});

// Constant-time compare so response timing doesn't hint at correct digits.
function otpMatches(expected, given) {
  const a = Buffer.from(String(expected));
  const b = Buffer.from(String(given));
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

// VERIFY OTP — Step 2
router.post('/verify-otp', needsRedis, async (req, res) => {
  const { email, otp } = req.body;
  if (!email || !otp) return res.status(400).json({ error: 'Email and OTP are required.' });
  const key = email.toLowerCase().trim();
  const pending = await cacheGet(otpKey(key));
  if (!pending) return res.status(400).json({ error: 'No pending registration or OTP expired. Please register again.' });
  if (!/^\d{6}$/.test(String(otp))) return res.status(400).json({ error: 'Enter the 6-digit code.' });
  // Every attempt is counted atomically first, so parallel guesses can't slip past the limit.
  // If Redis can't count, fall back to the count stored on the pending registration.
  const counted = await cacheIncr(attemptsKey(key), OTP_TTL_SECONDS);
  const attempts = counted ?? (pending.attempts || 0) + 1;
  if (attempts > MAX_OTP_ATTEMPTS) {
    await cacheInvalidate(otpKey(key));
    return res.status(429).json({ error: 'Too many incorrect codes. Please wait 10 minutes, then register again.' });
  }
  if (!otpMatches(pending.otp, otp)) {
    if (attempts >= MAX_OTP_ATTEMPTS) {
      await cacheInvalidate(otpKey(key));
      return res.status(429).json({ error: 'Too many incorrect codes. Please wait 10 minutes, then register again.' });
    }
    if (counted === null) await cacheSet(otpKey(key), { ...pending, attempts }, OTP_TTL_SECONDS);
    const left = MAX_OTP_ATTEMPTS - attempts;
    return res.status(400).json({ error: `Invalid OTP. ${left} ${left === 1 ? 'try' : 'tries'} left.` });
  }
  try {
    const { name, email: userEmail, password } = pending.userData;
    const result = await pool.query(
      `INSERT INTO users (name, email, password, verified) VALUES ($1,$2,$3,true)
       ON CONFLICT (email) DO UPDATE SET name=$1, password=$3, verified=true,
         token_version = users.token_version + 1
       RETURNING id, name, email, role, token_version, created_at`,
      [name, userEmail, password]
    );
    const user = result.rows[0];
    await cacheInvalidate(otpKey(key));
    await cacheInvalidate(attemptsKey(key));
    const token = signToken(user, '7d');
    try { await sendAdminNotification(user); } catch (e) { console.error('Admin notify error:', e.message); }
    sendWelcomeEmail(user.email, user.name).catch(e => console.error('Welcome email error:', e.message));
    return res.status(201).json({ message: 'Account verified.', token, user: { id: user.id, name: user.name, email: user.email, role: user.role } });
  } catch (err) { console.error('Verify OTP error:', err.message); return res.status(500).json({ error: 'Server error.' }); }
});

// RESEND OTP
router.post('/resend-otp', needsRedis, async (req, res) => {
  const key = req.body.email?.toLowerCase().trim();
  const pending = key ? await cacheGet(otpKey(key)) : null;
  if (!pending) return res.status(400).json({ error: 'No pending registration. Please register again.' });
  const otp = generateOTP();
  pending.otp = otp;
  await cacheSet(otpKey(key), pending, OTP_TTL_SECONDS);
  try { await sendOTPEmail(key, pending.userData.name, otp); return res.json({ message: 'New OTP sent.' }); }
  catch (err) { return res.status(500).json({ error: 'Failed to send OTP.' }); }
});

// LOGIN
// CHECK EMAIL — step one of the email-first sign-in. Says whether an account
// exists so the page can ask for a password or offer registration. This does
// reveal registered emails, so it has its own tight limiter in expressApp.js.
router.post('/check-email', async (req, res) => {
  const email = typeof req.body.email === 'string' ? req.body.email.toLowerCase().trim() : '';
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 254) {
    return res.status(400).json({ error: 'Enter a valid email address.' });
  }
  try {
    const result = await pool.query('SELECT 1 FROM users WHERE email = $1', [email]);
    return res.status(200).json({ exists: result.rows.length > 0 });
  } catch (err) { return serverError(res, err, 'Check email'); }
});

router.post('/login', async (req, res) => {
  const { email, password } = req.body;
  if (!email || !password) return res.status(400).json({ error: 'Email and password are required.' });
  try {
    const result = await pool.query('SELECT * FROM users WHERE email = $1', [email.toLowerCase().trim()]);
    if (!result.rows.length) return res.status(401).json({ error: 'Invalid email or password.' });
    const user = result.rows[0];
    if (!user.verified) return res.status(403).json({ error: 'Please verify your email first.', needsVerification: true, email: user.email });
    const match = await bcrypt.compare(password, user.password);
    if (!match) return res.status(401).json({ error: 'Invalid email or password.' });
    const token = signToken(user, '30d');
    return res.status(200).json({ message: 'Login successful.', token, user: { id: user.id, name: user.name, email: user.email, role: user.role } });
  } catch (err) { return serverError(res, err, 'Login'); }
});

// GET CURRENT USER
router.get('/me', authenticate, async (req, res) => {
  try {
    const result = await pool.query('SELECT id, name, email, role, created_at FROM users WHERE id = $1', [req.user.id]);
    if (!result.rows.length) return res.status(404).json({ error: 'User not found.' });
    return res.json({ user: result.rows[0] });
  } catch (err) { return res.status(500).json({ error: 'Server error.' }); }
});

// UPDATE PROFILE
router.put('/update-profile', authenticate, async (req, res) => {
  const { currentPassword, newPassword } = req.body;
  if (!req.body.name) return res.status(400).json({ error: 'Name is required.' });
  const name = cleanName(req.body.name);
  if (!name) return res.status(400).json({ error: `Name must be up to ${MAX_NAME_LENGTH} characters, without < or >.` });
  try {
    const result = await pool.query('SELECT * FROM users WHERE id = $1', [req.user.id]);
    const user   = result.rows[0];
    if (!user) return res.status(404).json({ error: 'User not found.' });

    let newToken = null;
    if (newPassword) {
      if (String(newPassword).length < MIN_PASSWORD_LENGTH) {
        return res.status(400).json({ error: `New password must be at least ${MIN_PASSWORD_LENGTH} characters.` });
      }
      const match = await bcrypt.compare(currentPassword, user.password);
      if (!match) return res.status(401).json({ error: 'Current password is incorrect.' });
      const hashed = await bcrypt.hash(newPassword, 12);
      const bumped = await pool.query(
        'UPDATE users SET name=$1, password=$2, token_version = token_version + 1 WHERE id=$3 RETURNING id, name, email, role, token_version',
        [name, hashed, req.user.id]
      );
      // Every older token just died; hand back a fresh one so this session survives.
      newToken = signToken(bumped.rows[0], '30d');
    } else {
      await pool.query('UPDATE users SET name=$1 WHERE id=$2', [name, req.user.id]);
    }

    const updated = await pool.query('SELECT id, name, email, role FROM users WHERE id=$1', [req.user.id]);
    res.json({ message: 'Profile updated.', user: updated.rows[0], ...(newToken && { token: newToken }) });
  } catch (err) { return serverError(res, err, 'Update profile'); }
});

// ── FORGOT PASSWORD — request a reset link ────────────────────────────
// Works for BOTH customers and admins, since they share the same users
// table — the admin panel's "Forgot Password?" modal and the customer
// login page's link both call this exact same route.
//
// Deliberately returns the same success message whether or not the email
// exists — this prevents the endpoint from being usable to check which
// emails have accounts (a common account-enumeration issue with reset
// flows that reply differently for "not found" vs "sent").
router.post('/forgot-password', needsRedis, async (req, res) => {
  const email = req.body.email?.toLowerCase().trim();
  if (!email) return res.status(400).json({ error: 'Email is required.' });

  try {
    const result = await pool.query('SELECT id, name, email FROM users WHERE email = $1', [email]);

    if (result.rows.length) {
      const user  = result.rows[0];
      const token = crypto.randomBytes(32).toString('hex'); // 64 hex chars — not guessable

      await cacheSet(`reset:${token}`, { userId: user.id }, RESET_TOKEN_TTL_SECONDS);

      const resetLink = `${FRONTEND_RESET_URL}?token=${token}`;
      await sendPasswordResetEmail(user.email, user.name, resetLink);
    }

    // Same response regardless of whether the account exists — see comment above.
    return res.json({ message: 'If an account exists with that email, a reset link has been sent.' });
  } catch (err) {
    console.error('Forgot password error:', err.message);
    Sentry.captureException(err, { tags: { area: 'transactional-email' } });
    // Still return the generic success message even on a server error —
    // the alternative (leaking a 500) tells an attacker something went
    // wrong server-side, which is more information than this endpoint
    // should ever reveal either way.
    return res.json({ message: 'If an account exists with that email, a reset link has been sent.' });
  }
});

// ── VERIFY RESET TOKEN — lets the frontend check before showing the form ──
// So reset-password.html can immediately show "this link is invalid or
// expired" instead of only finding out after the user fills in a new
// password and submits.
router.get('/verify-reset-token/:token', needsRedis, async (req, res) => {
  try {
    const data = await cacheGet(`reset:${req.params.token}`);
    if (!data) return res.status(400).json({ valid: false, error: 'This reset link is invalid or has expired.' });
    return res.json({ valid: true });
  } catch (err) {
    console.error('Verify reset token error:', err.message);
    return res.status(500).json({ valid: false, error: 'Server error.' });
  }
});

// ── RESET PASSWORD — actually set the new password ────────────────────
router.post('/reset-password', needsRedis, async (req, res) => {
  const { token, newPassword } = req.body;
  if (!token || !newPassword) return res.status(400).json({ error: 'Token and new password are required.' });
  if (newPassword.length < 8) return res.status(400).json({ error: 'Password must be at least 8 characters.' });

  try {
    const data = await cacheGet(`reset:${token}`);
    if (!data) return res.status(400).json({ error: 'This reset link is invalid or has expired.' });

    const hashed = await bcrypt.hash(newPassword, 12);
    await pool.query('UPDATE users SET password = $1, token_version = token_version + 1 WHERE id = $2', [hashed, data.userId]);

    // One-time use — invalidate immediately so the same link can't be
    // replayed to set the password again later.
    await cacheInvalidate(`reset:${token}`);

    return res.json({ message: 'Password reset successfully. You can now log in.' });
  } catch (err) {
    console.error('Reset password error:', err.message);
    return res.status(500).json({ error: 'Server error.' });
  }
});

module.exports = { router, authenticate };
