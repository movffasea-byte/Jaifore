/* ================================
   JAIFORE — UPLOADS ROUTE TESTS
   backend/test/uploads.test.js

   Mocked Supabase Storage (axios). Run with: npx jest test/uploads.test.js
   ================================ */
process.env.JWT_SECRET = 'test-secret';
process.env.SUPABASE_URL = 'https://proj.supabase.co/';
process.env.SUPABASE_SERVICE_ROLE_KEY = 'service-key';
process.env.SUPABASE_BUCKET = 'artwork';

jest.mock('axios', () => ({ post: jest.fn(), head: jest.fn() }));
jest.mock('@sentry/node', () => ({ captureException: jest.fn() }));
jest.mock('../redis', () => ({ cacheIncr: jest.fn() }));
const { cacheIncr } = require('../redis');

const express = require('express');
const request = require('supertest');
// Token DB check is covered in auth.test.js; here a valid signature is enough.
jest.mock('../authUser', () => ({ verifyUserToken: async (t) => require('jsonwebtoken').verify(t, process.env.JWT_SECRET) }));
const jwt = require('jsonwebtoken');
const axios = require('axios');
const uploadsRouter = require('../routes/uploads');

const app = express();
app.use(express.json({ limit: '8mb' }));
app.use('/api/uploads', uploadsRouter);

const token = jwt.sign({ id: 42, role: 'user' }, process.env.JWT_SECRET);
const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(32)]);
const dataUrl = (mime, buf) => `data:${mime};base64,${buf.toString('base64')}`;
const upload = (body, tok = token) => {
  const r = request(app).post('/api/uploads');
  return (tok ? r.set('Authorization', `Bearer ${tok}`) : r).send(body);
};

beforeEach(() => {
  cacheIncr.mockReset().mockResolvedValue(1);
  axios.post.mockReset().mockResolvedValue({ status: 200 });
  axios.head.mockReset().mockResolvedValue({ status: 404 });
  jest.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => jest.restoreAllMocks());

describe('per-user upload quota', () => {
  afterEach(() => { delete process.env.UPLOAD_USER_DAILY_CAP; });

  it('counts each valid upload against the user and stops at the cap', async () => {
    process.env.UPLOAD_USER_DAILY_CAP = '2';
    cacheIncr.mockResolvedValueOnce(2).mockResolvedValueOnce(3);
    expect((await upload({ dataUrl: dataUrl('image/png', PNG) })).status).toBe(201);
    const over = await upload({ dataUrl: dataUrl('image/png', PNG) });
    expect(over.status).toBe(429);
    expect(cacheIncr).toHaveBeenCalledWith('uploads:42', 86400);
    expect(axios.post).toHaveBeenCalledTimes(1); // nothing stored for the blocked one
  });

  it('counts design previews on their own counter, not the artwork one', async () => {
    process.env.UPLOAD_USER_DAILY_CAP = '1';
    cacheIncr.mockResolvedValueOnce(50); // would be over the artwork cap of 1
    const res = await upload({ dataUrl: dataUrl('image/png', PNG), kind: 'preview' });
    expect(res.status).toBe(201);
    expect(cacheIncr).toHaveBeenCalledWith('uploads:preview:42', 86400);
  });

  it('still bounds design previews', async () => {
    process.env.UPLOAD_PREVIEW_DAILY_CAP = '3';
    cacheIncr.mockResolvedValueOnce(4);
    const res = await upload({ dataUrl: dataUrl('image/png', PNG), kind: 'preview' });
    delete process.env.UPLOAD_PREVIEW_DAILY_CAP;
    expect(res.status).toBe(429);
  });

  it('does not count a file that is not a valid image', async () => {
    const res = await upload({ dataUrl: dataUrl('image/png', Buffer.from('not a png')) });
    expect(res.status).toBeGreaterThanOrEqual(400);
    expect(cacheIncr).not.toHaveBeenCalled();
  });

  it('lets the upload through when Redis cannot count', async () => {
    cacheIncr.mockResolvedValueOnce(null);
    expect((await upload({ dataUrl: dataUrl('image/png', PNG) })).status).toBe(201);
  });
});

describe('private originals', () => {
  const adminToken = jwt.sign({ id: 1, role: 'admin' }, process.env.JWT_SECRET);
  const PATH = '42/123e4567-e89b-12d3-a456-426614174000.png';
  const original = (path, tok) => {
    const r = request(app).get('/api/uploads/original').query({ path });
    return tok ? r.set('Authorization', `Bearer ${tok}`) : r;
  };
  beforeEach(() => { process.env.SUPABASE_PRIVATE_BUCKET = 'print-originals'; });
  afterEach(() => { delete process.env.SUPABASE_PRIVATE_BUCKET; });

  it('also stores a copy in the private bucket, same path', async () => {
    const res = await upload({ dataUrl: dataUrl('image/png', PNG) });
    expect(res.status).toBe(201);
    expect(axios.post).toHaveBeenCalledTimes(2);
    expect(axios.post.mock.calls[1][0]).toMatch(/\/storage\/v1\/object\/print-originals\/42\/.+\.png$/);
  });

  it('still succeeds when the private copy fails, and reports it', async () => {
    const Sentry = require('@sentry/node');
    axios.post.mockResolvedValueOnce({ status: 200 }).mockRejectedValueOnce(new Error('boom'));
    const res = await upload({ dataUrl: dataUrl('image/png', PNG) });
    expect(res.status).toBe(201);
    expect(Sentry.captureException).toHaveBeenCalled();
  });

  it('does not touch a private bucket when none is configured', async () => {
    delete process.env.SUPABASE_PRIVATE_BUCKET;
    await upload({ dataUrl: dataUrl('image/png', PNG) });
    expect(axios.post).toHaveBeenCalledTimes(1);
  });

  it('refuses guests and non-admins', async () => {
    expect((await original(PATH)).status).toBe(401);
    expect((await original(PATH, token)).status).toBe(403);
    expect(axios.post).not.toHaveBeenCalled();
  });

  it.each([['../etc/passwd'], ['42/x.png'], [''], ['42/123e4567-e89b-12d3-a456-426614174000.svg']])('rejects a bad path (%s)', async (p) => {
    expect((await original(p, adminToken)).status).toBe(400);
    expect(axios.post).not.toHaveBeenCalled();
  });

  it('returns a signed URL valid for 5 minutes', async () => {
    axios.post.mockResolvedValueOnce({ data: { signedURL: '/object/sign/print-originals/' + PATH + '?token=abc' } });
    const res = await original(PATH, adminToken);
    expect(res.status).toBe(200);
    expect(res.body.url).toBe('https://proj.supabase.co/storage/v1/object/sign/print-originals/' + PATH + '?token=abc');
    expect(axios.post.mock.calls[0][1]).toEqual({ expiresIn: 300 });
  });

  it('returns 404 for an upload that predates the private bucket', async () => {
    axios.post.mockRejectedValueOnce(Object.assign(new Error('nf'), { response: { status: 400 } }));
    expect((await original(PATH, adminToken)).status).toBe(404);
  });

  it('returns 503 when the private bucket is not configured', async () => {
    delete process.env.SUPABASE_PRIVATE_BUCKET;
    expect((await original(PATH, adminToken)).status).toBe(503);
  });
});

it('requires login (guests cannot upload)', async () => {
  const res = await upload({ dataUrl: dataUrl('image/png', PNG) }, null);
  expect(res.status).toBe(401);
  expect(axios.post).not.toHaveBeenCalled();
});

it('stores a valid PNG under the user folder and returns its public URL', async () => {
  const res = await upload({ dataUrl: dataUrl('image/png', PNG) });
  expect(res.status).toBe(201);
  expect(res.body.url).toMatch(/^https:\/\/proj\.supabase\.co\/storage\/v1\/object\/public\/artwork\/42\/[0-9a-f-]+\.png$/);

  const [url, body, opts] = axios.post.mock.calls[0];
  expect(url).toMatch(/\/storage\/v1\/object\/artwork\/42\/.+\.png$/);
  expect(Buffer.isBuffer(body)).toBe(true);
  expect(opts.headers.Authorization).toBe('Bearer service-key');
  expect(opts.headers['Content-Type']).toBe('image/png');
});

it('rejects SVG', async () => {
  const svg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>');
  const res = await upload({ dataUrl: dataUrl('image/svg+xml', svg) });
  expect(res.status).toBe(400);
  expect(axios.post).not.toHaveBeenCalled();
});

it('rejects a file whose bytes do not match its claimed type', async () => {
  const res = await upload({ dataUrl: dataUrl('image/png', Buffer.from('<html>not a png</html>')) });
  expect(res.status).toBe(400);
  expect(axios.post).not.toHaveBeenCalled();
});

it('rejects files over 5MB with 413', async () => {
  const big = Buffer.concat([PNG, Buffer.alloc(5 * 1024 * 1024)]);
  const res = await upload({ dataUrl: dataUrl('image/png', big) });
  expect(res.status).toBe(413);
  expect(axios.post).not.toHaveBeenCalled();
});

it.each([[undefined], ['hello'], ['data:image/png;base64,']])('rejects a missing or malformed dataUrl (%s)', async (value) => {
  const res = await upload({ dataUrl: value });
  expect(res.status).toBe(400);
});

it('returns 503 when storage is not configured', async () => {
  const saved = process.env.SUPABASE_BUCKET;
  delete process.env.SUPABASE_BUCKET;
  const res = await upload({ dataUrl: dataUrl('image/png', PNG) });
  process.env.SUPABASE_BUCKET = saved;
  expect(res.status).toBe(503);
});

it('returns 502 and reports to Sentry when Supabase rejects the upload', async () => {
  const Sentry = require('@sentry/node');
  axios.post.mockRejectedValueOnce(Object.assign(new Error('boom'), { response: { data: { message: 'Bucket not found' } } }));
  const res = await upload({ dataUrl: dataUrl('image/png', PNG) });
  expect(res.status).toBe(502);
  expect(Sentry.captureException).toHaveBeenCalled();
  expect(JSON.stringify(res.body)).not.toContain('Bucket not found');
});

describe('admin product images', () => {
  const adminToken = jwt.sign({ id: 1, role: 'admin' }, process.env.JWT_SECRET);
  const JPG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(32)]);
  const GIF = Buffer.concat([Buffer.from('GIF89a', 'ascii'), Buffer.alloc(32)]);
  const send = (body, tok = adminToken) => {
    const r = request(app).post('/api/uploads/product-image');
    return (tok ? r.set('Authorization', `Bearer ${tok}`) : r).send(body);
  };
  const listing = (...names) => ({ data: names.map(name => ({ name })) });

  it('needs an admin', async () => {
    expect((await send({ dataUrl: dataUrl('image/jpeg', JPG) }, null)).status).toBe(401);
    expect((await send({ dataUrl: dataUrl('image/jpeg', JPG) }, token)).status).toBe(403);
    expect(axios.post).not.toHaveBeenCalled();
  });

  it('stores the photo as the next free number and returns the site link', async () => {
    axios.post.mockResolvedValueOnce(listing('002.png', '150.jpg', '157.jpg', 'cap.jpg', 'tshirt-front-m.jpg'));
    const res = await send({ dataUrl: dataUrl('image/jpeg', JPG) });
    expect(res.status).toBe(201);
    expect(res.body).toEqual({ name: '158.jpg', url: 'https://jaifore.org/images/158.jpg' });
    const [url, , opts] = axios.post.mock.calls[1];
    expect(url).toBe('https://proj.supabase.co/storage/v1/object/product-images/158.jpg');
    expect(opts.headers['x-upsert']).toBe('false');
  });

  it('skips numbers the site already has a web copy for', async () => {
    axios.post.mockResolvedValueOnce(listing('150.jpg'));
    axios.head.mockImplementation(async (url) => ({ status: /\/(151|152)\.webp$/.test(url) ? 200 : 404 }));
    const res = await send({ dataUrl: dataUrl('image/jpeg', JPG) });
    expect(res.status).toBe(201);
    expect(res.body.name).toBe('153.jpg');
  });

  it('moves to the next number if one was taken meanwhile', async () => {
    axios.post
      .mockResolvedValueOnce(listing('10.jpg'))
      .mockRejectedValueOnce({ response: { status: 409, data: { message: 'The resource already exists' } } })
      .mockResolvedValueOnce({ status: 200 });
    const res = await send({ dataUrl: dataUrl('image/jpeg', JPG) });
    expect(res.status).toBe(201);
    expect(res.body.name).toBe('12.jpg');
  });

  it('refuses GIFs and files that are not images', async () => {
    expect((await send({ dataUrl: dataUrl('image/gif', GIF) })).status).toBe(400);
    expect((await send({ dataUrl: dataUrl('image/jpeg', PNG) })).status).toBe(400);
    expect(axios.post).not.toHaveBeenCalled();
  });

  it('reports a storage failure without leaking its message', async () => {
    axios.post.mockRejectedValueOnce({ response: { status: 404, data: { message: 'Bucket not found' } } });
    const res = await send({ dataUrl: dataUrl('image/jpeg', JPG) });
    expect(res.status).toBe(502);
    expect(JSON.stringify(res.body)).not.toContain('Bucket not found');
  });
});

describe('SUPABASE_URL without a scheme', () => {
  afterEach(() => { process.env.SUPABASE_URL = 'https://proj.supabase.co/'; });

  it('adds https:// instead of failing with Invalid URL', async () => {
    process.env.SUPABASE_URL = 'proj.supabase.co';
    const res = await upload({ dataUrl: dataUrl('image/png', PNG) });
    expect(res.status).toBe(201);
    expect(axios.post.mock.calls[0][0]).toMatch(/^https:\/\/proj\.supabase\.co\/storage\/v1\/object\/artwork\//);
    expect(res.body.url).toMatch(/^https:\/\/proj\.supabase\.co\/storage\//);
  });
});
