/* ================================
   JAIFORE — AUTH + MIDDLEWARE TESTS
   backend/test/auth.test.js

   Fully mocked (no real DB, Redis or email). Run with:
   npx jest test/auth.test.js
   ================================ */

process.env.JWT_SECRET = 'test-secret';

const mockPool = { query: jest.fn() };

// authenticate() looks the user up (role + token_version). Answer that lookup
// here so per-test mockResolvedValueOnce queues only see the route's own queries.
let mockDbUser = (id) => ({ role: id === 1 ? 'admin' : 'user', token_version: 0 });
const mockAuthLookup = (sql, p) => (/SELECT role, token_version FROM users/.test(sql)
  ? Promise.resolve({ rows: mockDbUser(p[0]) ? [mockDbUser(p[0])] : [] })
  : null);
jest.mock('../database', () => ({ pool: { query: (sql, p) => mockAuthLookup(sql, p) || mockPool.query(sql, p) } }));
jest.mock('../redis', () => ({ cacheGet: jest.fn(), cacheSet: jest.fn(), cacheInvalidate: jest.fn(), cacheIncr: jest.fn() }));
jest.mock('../mailer', () => ({
  generateOTP: jest.fn(() => '123456'),
  sendOTPEmail: jest.fn().mockResolvedValue(),
  sendAdminNotification: jest.fn().mockResolvedValue(),
  sendWelcomeEmail: jest.fn().mockResolvedValue(),
  sendPasswordResetEmail: jest.fn().mockResolvedValue(),
}));

const express = require('express');
const request = require('supertest');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const { authenticate, requireAdmin } = require('../middleware');
const { router: authRouter } = require('../auth');

const app = express();
app.use(express.json());
app.use('/api/auth', authRouter);
app.get('/protected', authenticate, (req, res) => res.json({ user: req.user }));
app.get('/admin-only', authenticate, requireAdmin, (req, res) => res.json({ ok: true }));

const sign = (payload, opts = { expiresIn: '1h' }) => jwt.sign(payload, process.env.JWT_SECRET, opts);

beforeEach(() => {
  mockPool.query.mockReset();
  mockDbUser = (id) => ({ role: id === 1 ? 'admin' : 'user', token_version: 0 });
  jest.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => jest.restoreAllMocks());

describe('authenticate middleware', () => {
  it('rejects a request with no Authorization header', async () => {
    const res = await request(app).get('/protected');
    expect(res.status).toBe(401);
  });

  it('rejects a header that is not a Bearer token', async () => {
    const res = await request(app).get('/protected').set('Authorization', 'Basic abc');
    expect(res.status).toBe(401);
  });

  it('rejects a token signed with the wrong secret', async () => {
    const bad = jwt.sign({ id: 1 }, 'some-other-secret');
    const res = await request(app).get('/protected').set('Authorization', `Bearer ${bad}`);
    expect(res.status).toBe(401);
  });

  it('rejects an expired token', async () => {
    const expired = sign({ id: 1 }, { expiresIn: -10 });
    const res = await request(app).get('/protected').set('Authorization', `Bearer ${expired}`);
    expect(res.status).toBe(401);
  });

  it('accepts a valid token and exposes the user', async () => {
    const res = await request(app).get('/protected').set('Authorization', `Bearer ${sign({ id: 5, role: 'user' })}`);
    expect(res.status).toBe(200);
    expect(res.body.user.id).toBe(5);
  });
});

describe('token version and live role', () => {
  const get = (t) => request(app).get('/protected').set('Authorization', `Bearer ${t}`);

  it('rejects a token issued before the password changed', async () => {
    mockDbUser = () => ({ role: 'user', token_version: 1 });
    expect((await get(sign({ id: 5, tv: 0 }))).status).toBe(401);
  });

  it('treats a token with no version as version 0 (old logins keep working)', async () => {
    expect((await get(sign({ id: 5 }))).status).toBe(200);
  });

  it('accepts a token whose version matches the database', async () => {
    mockDbUser = () => ({ role: 'user', token_version: 2 });
    expect((await get(sign({ id: 5, tv: 2 }))).status).toBe(200);
  });

  it('rejects a token for a user that no longer exists', async () => {
    mockDbUser = () => null;
    expect((await get(sign({ id: 5 }))).status).toBe(401);
  });

  it('takes the role from the database, not the token', async () => {
    mockDbUser = () => ({ role: 'user', token_version: 0 });
    const res = await request(app).get('/admin-only').set('Authorization', `Bearer ${sign({ id: 9, role: 'admin' })}`);
    expect(res.status).toBe(403);
  });
});

describe('password changes revoke old tokens', () => {
  it('reset-password bumps token_version', async () => {
    require('../redis').cacheGet.mockResolvedValueOnce({ userId: 3 });
    mockPool.query.mockResolvedValueOnce({ rows: [] });
    const res = await request(app).post('/api/auth/reset-password').send({ token: 'abc', newPassword: 'longenough1' });
    expect(res.status).toBe(200);
    expect(mockPool.query.mock.calls[0][0]).toMatch(/token_version = token_version \+ 1/);
  });

  it('update-profile with a new password bumps the version and returns a fresh token', async () => {
    const hash = await bcrypt.hash('oldpassword1', 4);
    mockPool.query
      .mockResolvedValueOnce({ rows: [{ id: 3, password: hash }] })
      .mockResolvedValueOnce({ rows: [{ id: 3, name: 'Ada', email: 'a@test.dev', role: 'user', token_version: 1 }] })
      .mockResolvedValueOnce({ rows: [{ id: 3, name: 'Ada', email: 'a@test.dev', role: 'user' }] });
    const res = await request(app).put('/api/auth/update-profile')
      .set('Authorization', `Bearer ${sign({ id: 3 })}`)
      .send({ name: 'Ada', currentPassword: 'oldpassword1', newPassword: 'newpassword1' });
    expect(res.status).toBe(200);
    expect(mockPool.query.mock.calls[1][0]).toMatch(/token_version = token_version \+ 1/);
    expect(jwt.verify(res.body.token, process.env.JWT_SECRET).tv).toBe(1);
  });

  it('login signs the current token_version into the token', async () => {
    const hash = await bcrypt.hash('longenough1', 4);
    mockPool.query.mockResolvedValueOnce({ rows: [{ id: 3, name: 'A', email: 'a@test.dev', role: 'user', verified: true, password: hash, token_version: 4 }] });
    const res = await request(app).post('/api/auth/login').send({ email: 'a@test.dev', password: 'longenough1' });
    expect(res.status).toBe(200);
    expect(jwt.verify(res.body.token, process.env.JWT_SECRET).tv).toBe(4);
  });
});

describe('requireAdmin middleware', () => {
  it('returns 403 for a normal user', async () => {
    const res = await request(app).get('/admin-only').set('Authorization', `Bearer ${sign({ id: 5, role: 'user' })}`);
    expect(res.status).toBe(403);
  });

  it('lets an admin through', async () => {
    const res = await request(app).get('/admin-only').set('Authorization', `Bearer ${sign({ id: 1, role: 'admin' })}`);
    expect(res.status).toBe(200);
  });
});

describe('POST /api/auth/check-email', () => {
  it('says an existing account exists, matching case-insensitively', async () => {
    mockPool.query.mockResolvedValueOnce({ rows: [{ '?column?': 1 }] });
    const res = await request(app).post('/api/auth/check-email').send({ email: ' ADA@test.dev ' });
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ exists: true });
    expect(mockPool.query.mock.calls[0][1]).toEqual(['ada@test.dev']);
  });

  it('says an unknown email has no account', async () => {
    mockPool.query.mockResolvedValueOnce({ rows: [] });
    const res = await request(app).post('/api/auth/check-email').send({ email: 'nobody@test.dev' });
    expect(res.body).toEqual({ exists: false });
  });

  it('rejects a malformed email without touching the database', async () => {
    const res = await request(app).post('/api/auth/check-email').send({ email: 'not-an-email' });
    expect(res.status).toBe(400);
    expect(mockPool.query).not.toHaveBeenCalled();
  });
});

describe('POST /api/auth/login', () => {
  let hash;
  beforeAll(async () => { hash = await bcrypt.hash('correct-horse', 4); });

  const user = (over = {}) => ({ id: 3, name: 'Ada', email: 'ada@test.dev', password: hash, role: 'user', verified: true, ...over });

  it('returns 400 when email or password is missing', async () => {
    const res = await request(app).post('/api/auth/login').send({ email: 'ada@test.dev' });
    expect(res.status).toBe(400);
  });

  it('returns 401 for an unknown email', async () => {
    mockPool.query.mockResolvedValueOnce({ rows: [] });
    const res = await request(app).post('/api/auth/login').send({ email: 'nobody@test.dev', password: 'x' });
    expect(res.status).toBe(401);
  });

  it('returns 401 for a wrong password, with the same message as an unknown email', async () => {
    mockPool.query.mockResolvedValueOnce({ rows: [user()] });
    const res = await request(app).post('/api/auth/login').send({ email: 'ada@test.dev', password: 'wrong' });
    expect(res.status).toBe(401);
    expect(res.body.error).toBe('Invalid email or password.');
  });

  it('returns 403 and needsVerification for an unverified account', async () => {
    mockPool.query.mockResolvedValueOnce({ rows: [user({ verified: false })] });
    const res = await request(app).post('/api/auth/login').send({ email: 'ada@test.dev', password: 'correct-horse' });
    expect(res.status).toBe(403);
    expect(res.body.needsVerification).toBe(true);
  });

  it('returns a token carrying id and role on success, never the password hash', async () => {
    mockPool.query.mockResolvedValueOnce({ rows: [user({ role: 'admin' })] });
    const res = await request(app).post('/api/auth/login').send({ email: ' ADA@test.dev ', password: 'correct-horse' });
    expect(res.status).toBe(200);
    expect(mockPool.query.mock.calls[0][1]).toEqual(['ada@test.dev']); // normalised
    const decoded = jwt.verify(res.body.token, process.env.JWT_SECRET);
    expect(decoded).toMatchObject({ id: 3, role: 'admin' });
    expect(JSON.stringify(res.body)).not.toContain(hash);
  });
});

describe('registration and OTP', () => {
  // Fake Redis: the pending registration must live there, not in process memory.
  const redisMock = require('../redis');
  let store;
  beforeEach(() => {
    store = new Map();
    redisMock.cacheGet.mockImplementation(async (k) => (store.has(k) ? JSON.parse(store.get(k)) : null));
    redisMock.cacheSet.mockImplementation(async (k, v) => { store.set(k, JSON.stringify(v)); });
    redisMock.cacheInvalidate.mockImplementation(async (k) => { store.delete(k); });
    redisMock.cacheIncr.mockImplementation(async (k) => { const n = (Number(store.get(k)) || 0) + 1; store.set(k, String(n)); return n; });
  });
  afterEach(() => {
    redisMock.cacheGet.mockReset(); redisMock.cacheSet.mockReset(); redisMock.cacheInvalidate.mockReset(); redisMock.cacheIncr.mockReset();
  });

  it('rejects a password shorter than 8 characters', async () => {
    const res = await request(app).post('/api/auth/register').send({ name: 'A', email: 'a@test.dev', password: 'short' });
    expect(res.status).toBe(400);
  });

  it.each([
    ['contains markup', '<script>x</script>'],
    ['is longer than 100 characters', 'a'.repeat(101)],
    ['is not a string', ['Ada']],
  ])('rejects a name that %s without touching the database', async (_label, name) => {
    const res = await request(app).post('/api/auth/register').send({ name, email: 'a@test.dev', password: 'longenough1' });
    expect(res.status).toBe(400);
    expect(mockPool.query).not.toHaveBeenCalled();
    expect(redisMock.cacheSet).not.toHaveBeenCalled();
  });

  it('returns 409 when a verified account already exists', async () => {
    mockPool.query.mockResolvedValueOnce({ rows: [{ id: 1, verified: true }] });
    const res = await request(app).post('/api/auth/register').send({ name: 'A', email: 'a@test.dev', password: 'longenough1' });
    expect(res.status).toBe(409);
  });

  it('rejects a wrong OTP, then accepts the right one and issues a token', async () => {
    mockPool.query.mockResolvedValueOnce({ rows: [] }); // no existing user
    const email = 'otp@test.dev';
    const reg = await request(app).post('/api/auth/register').send({ name: 'Otp', email, password: 'longenough1' });
    expect(reg.status).toBe(200);

    const wrong = await request(app).post('/api/auth/verify-otp').send({ email, otp: '000000' });
    expect(wrong.status).toBe(400);

    mockPool.query.mockResolvedValueOnce({ rows: [{ id: 9, name: 'Otp', email, role: 'user', created_at: new Date() }] });
    const ok = await request(app).post('/api/auth/verify-otp').send({ email, otp: '123456' });
    expect(ok.status).toBe(201);
    expect(jwt.verify(ok.body.token, process.env.JWT_SECRET).id).toBe(9);
  });

  it('keeps the pending registration in Redis with a 10 minute TTL and clears it once verified', async () => {
    mockPool.query.mockResolvedValueOnce({ rows: [] });
    const email = 'store@test.dev';
    await request(app).post('/api/auth/register').send({ name: 'S', email, password: 'longenough1' });
    expect(redisMock.cacheSet).toHaveBeenCalledWith('otp:store@test.dev', expect.objectContaining({ otp: '123456' }), 600);
    expect(store.has('otp:store@test.dev')).toBe(true);

    mockPool.query.mockResolvedValueOnce({ rows: [{ id: 3, name: 'S', email, role: 'user', created_at: new Date() }] });
    await request(app).post('/api/auth/verify-otp').send({ email, otp: '123456' });
    expect(store.has('otp:store@test.dev')).toBe(false);
  });

  it('resend-otp refreshes the stored code', async () => {
    mockPool.query.mockResolvedValueOnce({ rows: [] });
    const email = 'resend@test.dev';
    await request(app).post('/api/auth/register').send({ name: 'R', email, password: 'longenough1' });
    const res = await request(app).post('/api/auth/resend-otp').send({ email });
    expect(res.status).toBe(200);
    expect(redisMock.cacheSet).toHaveBeenCalledTimes(2);
  });

  it('returns 400 for resend-otp with no pending registration', async () => {
    const res = await request(app).post('/api/auth/resend-otp').send({ email: 'ghost@test.dev' });
    expect(res.status).toBe(400);
  });

  it('returns 400 for verify-otp with no pending registration', async () => {
    const res = await request(app).post('/api/auth/verify-otp').send({ email: 'ghost@test.dev', otp: '123456' });
    expect(res.status).toBe(400);
  });

  it('throws the pending registration away after 5 wrong codes, so the right code then fails', async () => {
    mockPool.query.mockResolvedValueOnce({ rows: [] });
    const email = 'brute@test.dev';
    await request(app).post('/api/auth/register').send({ name: 'B', email, password: 'longenough1' });

    for (let i = 1; i <= 4; i++) {
      const res = await request(app).post('/api/auth/verify-otp').send({ email, otp: '000000' });
      expect(res.status).toBe(400);
      expect(res.body.error).toMatch(new RegExp(`${5 - i} tr(y|ies) left`));
    }
    const fifth = await request(app).post('/api/auth/verify-otp').send({ email, otp: '000000' });
    expect(fifth.status).toBe(429);
    expect(store.has('otp:brute@test.dev')).toBe(false);

    const late = await request(app).post('/api/auth/verify-otp').send({ email, otp: '123456' });
    expect(late.status).toBe(400);
  });

  it('resend-otp does not reset the wrong-code count', async () => {
    mockPool.query.mockResolvedValueOnce({ rows: [] });
    const email = 'reset@test.dev';
    await request(app).post('/api/auth/register').send({ name: 'R', email, password: 'longenough1' });
    for (let i = 0; i < 4; i++) await request(app).post('/api/auth/verify-otp').send({ email, otp: '000000' });
    await request(app).post('/api/auth/resend-otp').send({ email });

    const res = await request(app).post('/api/auth/verify-otp').send({ email, otp: '000000' });
    expect(res.status).toBe(429);
  });
});

describe('6-digit OTP and attempt limit', () => {
  const redisMock = require('../redis');
  let store;
  beforeEach(() => {
    store = new Map();
    redisMock.cacheGet.mockImplementation(async (k) => (store.has(k) && k.startsWith('otp:') ? JSON.parse(store.get(k)) : null));
    redisMock.cacheSet.mockImplementation(async (k, v) => { store.set(k, JSON.stringify(v)); });
    redisMock.cacheInvalidate.mockImplementation(async (k) => { store.delete(k); });
    redisMock.cacheIncr.mockImplementation(async (k) => { const n = (Number(store.get(k)) || 0) + 1; store.set(k, String(n)); return n; });
  });
  afterEach(() => {
    redisMock.cacheGet.mockReset(); redisMock.cacheSet.mockReset(); redisMock.cacheInvalidate.mockReset(); redisMock.cacheIncr.mockReset();
  });
  const reg = (email) => request(app).post('/api/auth/register').send({ name: 'R', email, password: 'longenough1' });
  const verify = (email, otp) => request(app).post('/api/auth/verify-otp').send({ email, otp });

  it('rejects a code that is not exactly 6 digits without counting it', async () => {
    mockPool.query.mockResolvedValueOnce({ rows: [] });
    await reg('len@test.dev');
    for (const bad of ['1234', '1234567', 'abcdef']) expect((await verify('len@test.dev', bad)).status).toBe(400);
    expect(redisMock.cacheIncr).not.toHaveBeenCalled();
  });

  it('registering again does not reset the wrong-code count', async () => {
    const email = 'again@test.dev';
    mockPool.query.mockResolvedValue({ rows: [] });
    await reg(email);
    for (let i = 0; i < 4; i++) await verify(email, '000000');
    await reg(email); // attacker asks for a fresh code to get fresh guesses
    const fifth = await verify(email, '000000');
    expect(fifth.status).toBe(429);
    const right = await verify(email, '123456');
    expect(right.status).toBe(400); // pending registration was discarded
  });

  it('a successful verify clears the counter', async () => {
    const email = 'clear@test.dev';
    mockPool.query.mockResolvedValueOnce({ rows: [] }).mockResolvedValueOnce({ rows: [{ id: 9, name: 'R', email, role: 'user', token_version: 0 }] });
    await reg(email);
    await verify(email, '000000');
    expect((await verify(email, '123456')).status).toBe(201);
    expect(store.has(`otp-attempts:${email}`)).toBe(false);
  });
});

describe('server errors are not leaked to the client', () => {
  const boom = () => mockPool.query.mockRejectedValueOnce(new Error('connect ECONNREFUSED 10.0.0.5:5432'));

  it('login', async () => {
    boom();
    const res = await request(app).post('/api/auth/login').send({ email: 'a@test.dev', password: 'x' });
    expect(res.status).toBe(500);
    expect(JSON.stringify(res.body)).not.toMatch(/ECONNREFUSED|10\.0\.0\.5/);
  });

  it('register', async () => {
    boom();
    const res = await request(app).post('/api/auth/register').send({ name: 'A', email: 'a@test.dev', password: 'longenough1' });
    expect(res.status).toBe(500);
    expect(JSON.stringify(res.body)).not.toMatch(/ECONNREFUSED|10\.0\.0\.5/);
  });

  it('update-profile', async () => {
    boom();
    const res = await request(app).put('/api/auth/update-profile')
      .set('Authorization', `Bearer ${sign({ id: 3 })}`).send({ name: 'Ada' });
    expect(res.status).toBe(500);
    expect(JSON.stringify(res.body)).not.toMatch(/ECONNREFUSED|10\.0\.0\.5/);
  });
});

describe('POST /api/auth/forgot-password', () => {
  const mailer = require('../mailer');
  const redisMock = require('../redis');

  it('still answers with the generic message when the email fails to send', async () => {
    mockPool.query.mockResolvedValueOnce({ rows: [{ id: 3, name: 'Ada', email: 'ada@test.dev' }] });
    mailer.sendPasswordResetEmail.mockRejectedValueOnce(new Error('Resend validation_error: domain not verified'));
    const res = await request(app).post('/api/auth/forgot-password').send({ email: 'ada@test.dev' });
    expect(res.status).toBe(200);
    expect(res.body.message).toMatch(/If an account exists/);
    expect(JSON.stringify(res.body)).not.toMatch(/Resend|verified/);
    expect(console.error).toHaveBeenCalledWith('Forgot password error:', expect.stringMatching(/Resend/));
    expect(redisMock.cacheSet).toHaveBeenCalled();
  });
});

describe('PUT /api/auth/update-profile', () => {
  it('rejects a new password shorter than 8 characters before touching the old one', async () => {
    mockPool.query.mockResolvedValueOnce({ rows: [{ id: 3, password: 'hash' }] });
    const res = await request(app).put('/api/auth/update-profile')
      .set('Authorization', `Bearer ${sign({ id: 3 })}`)
      .send({ name: 'Ada', currentPassword: 'whatever', newPassword: 'short' });
    expect(res.status).toBe(400);
    expect(mockPool.query).toHaveBeenCalledTimes(1); // no UPDATE ran
  });

  it.each([
    ['contains markup', '<img src=x onerror=alert(1)>'],
    ['is longer than 100 characters', 'a'.repeat(101)],
    ['is not a string', { first: 'Ada' }],
  ])('rejects a name that %s without touching the database', async (_label, name) => {
    const res = await request(app).put('/api/auth/update-profile')
      .set('Authorization', `Bearer ${sign({ id: 3 })}`)
      .send({ name });
    expect(res.status).toBe(400);
    expect(mockPool.query).not.toHaveBeenCalled();
  });

  it('stores the trimmed name', async () => {
    mockPool.query
      .mockResolvedValueOnce({ rows: [{ id: 3, password: 'hash' }] })
      .mockResolvedValueOnce({ rows: [] })
      .mockResolvedValueOnce({ rows: [{ id: 3, name: 'Ada Obi', email: 'a@test.dev', role: 'user' }] });
    const res = await request(app).put('/api/auth/update-profile')
      .set('Authorization', `Bearer ${sign({ id: 3 })}`)
      .send({ name: '  Ada Obi  ' });
    expect(res.status).toBe(200);
    expect(mockPool.query.mock.calls[1][1]).toEqual(['Ada Obi', 3]);
  });
});


describe('when Redis is down', () => {
  const redisModule = require('../redis');
  beforeEach(() => { redisModule.redis = { status: 'reconnecting' }; });
  afterEach(() => { delete redisModule.redis; });

  it.each([
    ['post', '/register'],
    ['post', '/verify-otp'],
    ['post', '/resend-otp'],
    ['post', '/forgot-password'],
    ['get', '/verify-reset-token/abc'],
    ['post', '/reset-password'],
  ])('%s %s says so instead of failing confusingly', async (method, path) => {
    const res = await request(app)[method](`/api/auth${path}`).send({ email: 'a@b.com' });
    expect(res.status).toBe(503);
    expect(res.body.error).toMatch(/try again in a few minutes/);
  });
});
