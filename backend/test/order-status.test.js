/* ================================
   JAIFORE — ORDER STATUS / CANCEL TESTS
   backend/test/order-status.test.js

   Fully mocked. Run with: npx jest test/order-status.test.js
   ================================ */

process.env.JWT_SECRET = 'test-secret';

const mockClient = { query: jest.fn(), release: jest.fn() };
const mockPool = { query: jest.fn(), connect: jest.fn(async () => mockClient) };

jest.mock('../database', () => ({ pool: mockPool }));
jest.mock('../stripeClient', () => ({}));
jest.mock('../redis', () => ({ cacheInvalidate: jest.fn().mockResolvedValue() }));
jest.mock('@sentry/node', () => ({ captureException: jest.fn(), withScope: (fn) => fn({ setTag: jest.fn(), setContext: jest.fn() }) }));
jest.mock('../mailer', () => ({
  sendOrderStatusUpdate: jest.fn().mockResolvedValue(),
  sendRefundNotification: jest.fn().mockResolvedValue(),
  sendAdminRefundAlert: jest.fn().mockResolvedValue(),
}));
jest.mock('../authUser', () => ({ verifyUserToken: async (t) => require('jsonwebtoken').verify(t, process.env.JWT_SECRET) }));

const express = require('express');
const request = require('supertest');
const jwt = require('jsonwebtoken');
const { cacheInvalidate } = require('../redis');
const ordersRouter = require('../routes/orders');

const app = express();
app.use(express.json());
app.use('/api/orders', ordersRouter);
const adminToken = jwt.sign({ id: 1, role: 'admin' }, process.env.JWT_SECRET);
const put = (status) => request(app).put('/api/orders/10/status').set('Authorization', `Bearer ${adminToken}`).send({ status });

let current; // the order row the mock database holds
function wireDb() {
  mockClient.query.mockImplementation(async (sql, params) => {
    const text = String(sql);
    if (text.includes('FROM orders WHERE id=$1 FOR UPDATE')) return { rows: current ? [current] : [] };
    if (text.includes('UPDATE orders SET status')) { current = { ...current, status: params[0] }; return { rows: [current] }; }
    if (text.includes('UPDATE products')) return { rows: [{ id: params[1] }] };
    return { rows: [] };
  });
  mockPool.query.mockResolvedValue({ rows: [{ name: 'Ada', email: 'ada@test.dev' }] });
}
const productUpdates = () => mockClient.query.mock.calls.filter(([s]) => String(s).includes('UPDATE products'));

beforeEach(() => {
  jest.clearAllMocks();
  current = { id: 10, user_id: 2, status: 'processing', stock_taken: { 7: 2, 5: 1 } };
  wireDb();
  jest.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => jest.restoreAllMocks());

describe('PUT /api/orders/:id/status', () => {
  it('rejects a status that is not one of the four', async () => {
    const res = await put('banana');
    expect(res.status).toBe(400);
    expect(mockPool.connect).not.toHaveBeenCalled();
  });

  it('changes status without touching stock for non-cancel updates', async () => {
    const res = await put('shipped');
    expect(res.status).toBe(200);
    expect(res.body.status).toBe('shipped');
    expect(productUpdates()).toHaveLength(0);
  });

  it('cancelling puts back exactly what the order took, in one transaction', async () => {
    const res = await put('cancelled');
    expect(res.status).toBe(200);
    const updates = productUpdates();
    expect(updates.map(([, p]) => p)).toEqual([[1, 5], [2, 7]]); // [qty, id], ids in order
    const sqls = mockClient.query.mock.calls.map(([s]) => String(s));
    expect(sqls[0]).toBe('BEGIN');
    expect(sqls[sqls.length - 1]).toBe('COMMIT');
    expect(cacheInvalidate).toHaveBeenCalledWith('products:list:*');
  });

  it('cancelling an order that took no stock (old or backordered) restocks nothing', async () => {
    current.stock_taken = null;
    const res = await put('cancelled');
    expect(res.status).toBe(200);
    expect(productUpdates()).toHaveLength(0);
  });

  it('cancelling twice does not restock twice', async () => {
    current.status = 'cancelled';
    const res = await put('cancelled');
    expect(res.status).toBe(200);
    expect(productUpdates()).toHaveLength(0);
    expect(mockClient.query.mock.calls.map(([s]) => String(s))).toContain('ROLLBACK');
  });

  it('refuses to reopen a cancelled order', async () => {
    current.status = 'cancelled';
    const res = await put('shipped');
    expect(res.status).toBe(409);
    expect(productUpdates()).toHaveLength(0);
  });

  it('returns 404 for an unknown order', async () => {
    current = null;
    const res = await put('shipped');
    expect(res.status).toBe(404);
  });
});
