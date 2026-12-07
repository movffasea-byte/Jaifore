/* ================================
   JAIFORE — MAILER TESTS
   backend/test/mailer.test.js

   Resend is mocked; each test reads the email that would have been sent.
   Run with: npx jest test/mailer.test.js
   ================================ */
process.env.MAIL_FROM_ADDRESS = 'orders@jaifore.test';

const mockSend = jest.fn().mockResolvedValue({ id: 'em_1' });
jest.mock('resend', () => ({ Resend: jest.fn(() => ({ emails: { send: mockSend } })) }));

const { sendOrderConfirmation, sendAdminOrderAlert, sendOTPEmail, generateOTP, sendAdminNotification, sendWelcomeEmail, sendPasswordResetEmail, sendOrderStatusUpdate, sendRefundNotification, sendAdminRefundAlert, sendAdminDisputeAlert } = require('../mailer');
const { formatDateTime, formatDate } = require('../businessTime');

const order = (extra = {}) => ({
  id: 42,
  currency: 'USD',
  total: 35,
  shipping: { cost: 15 },
  items: [{ name: 'Cups', size: 'L', qty: 2, price: 10 }],
  ...extra,
});
const lastEmail = () => mockSend.mock.calls.at(-1)[0];

beforeEach(() => mockSend.mockClear());

describe('sender', () => {
  test('uses MAIL_FROM_ADDRESS, not the Resend test address', async () => {
    await sendOTPEmail('a@b.com', 'Ada', '1234');
    expect(lastEmail().from).toBe("Jai'fore Studio <orders@jaifore.test>");
  });

  test('every kind of email has the same sender name and replies go to hello@', async () => {
    await sendOTPEmail('a@b.com', 'Ada', '1234');
    await sendAdminNotification({ name: 'Ada', email: 'a@b.com' });
    await sendOrderConfirmation('a@b.com', 'Ada', order());
    await sendAdminOrderAlert(order(), 'Ada', 'a@b.com');

    for (const [email] of mockSend.mock.calls) {
      expect(email.from).toBe("Jai'fore Studio <orders@jaifore.test>");
      expect(email.replyTo).toBe('hello@jaifore.org');
    }
  });
});

describe('delivery failures', () => {
  // Resend resolves { data, error } instead of throwing; callers rely on a rejection.
  test('a Resend error result rejects, with the reason in the message', async () => {
    mockSend.mockResolvedValueOnce({
      data: null,
      error: { name: 'validation_error', message: 'The jaifore.org domain is not verified.' },
    });
    await expect(sendOTPEmail('a@b.com', 'Ada', '1234')).rejects.toThrow(/validation_error: The jaifore.org domain is not verified/);
  });

  test('a successful result resolves', async () => {
    mockSend.mockResolvedValueOnce({ data: { id: 'em_2' }, error: null });
    await expect(sendOTPEmail('a@b.com', 'Ada', '1234')).resolves.toBeUndefined();
  });
});

describe('delivery window in order emails', () => {
  const dated = { shipping_method: 'standard', est_delivery_min: '2026-11-27', est_delivery_max: '2026-12-02' };

  test('the confirmation shows the promised window and the chosen option', async () => {
    await sendOrderConfirmation('a@b.com', 'Ada', order(dated));
    const { html } = lastEmail();
    expect(html).toContain('Estimated delivery');
    expect(html).toContain('Standard');
    expect(html).toContain('Fri, Nov 27 – Wed, Dec 2');
    expect(html).not.toContain('restocked first');
  });

  test('a backordered order says part of it is being restocked', async () => {
    await sendOrderConfirmation('a@b.com', 'Ada', order({ ...dated, backordered: true }));
    expect(lastEmail().html).toContain('restocked first');
  });

  test('orders from before delivery options have no delivery row', async () => {
    await sendOrderConfirmation('a@b.com', 'Ada', order());
    expect(lastEmail().html).not.toContain('Estimated delivery');
  });

  test('a delivery date that arrives as a Date from the DATE column does not shift a day', async () => {
    await sendOrderConfirmation('a@b.com', 'Ada', order({ ...dated, est_delivery_min: new Date('2026-11-27T00:00:00Z'), est_delivery_max: new Date('2026-12-02T00:00:00Z') }));
    expect(lastEmail().html).toContain('Fri, Nov 27 – Wed, Dec 2');
  });

  test('the admin alert flags a backorder and the promised window', async () => {
    await sendAdminOrderAlert(order({ ...dated, backordered: true }), 'Ada', 'a@b.com');
    const { html } = lastEmail();
    expect(html).toContain('BACKORDER');
    expect(html).toContain('promised Fri, Nov 27');
  });
});

describe('order emails', () => {
  test('item prices use the order currency', async () => {
    await sendOrderConfirmation('a@b.com', 'Ada', order());
    const { html } = lastEmail();
    expect(html).toContain('$20.00'); // 2 x $10 line
    expect(html).not.toContain('₦');
  });

  test('an order with no currency recorded is shown in USD', async () => {
    await sendOrderConfirmation('a@b.com', 'Ada', order({ currency: null }));
    expect(lastEmail().html).toContain('$35.00');
    expect(lastEmail().html).not.toContain('₦');
  });

  test('customer-supplied item text is escaped', async () => {
    await sendOrderConfirmation('a@b.com', 'Ada', order({
      items: [{ name: '<b>Cups</b>', size: '<img src=x onerror=alert(1)>', qty: 1, price: 10 }],
    }));
    const { html } = lastEmail();
    expect(html).not.toContain('<img');
    expect(html).toContain('&lt;img src=x onerror=alert(1)&gt;');
    expect(html).toContain('&lt;b&gt;Cups&lt;/b&gt;');
  });

  test('admin alert is stamped in business (US Central) time, not WAT', async () => {
    await sendAdminOrderAlert(order(), 'Ada', 'a@b.com');
    const { html } = lastEmail();
    expect(html).toMatch(/\d{1,2}:\d{2} (AM|PM) C[SD]T/);
    expect(html).not.toContain('WAT');
  });
});

describe('generateOTP', () => {
  test('produces 6-digit codes (leading zeros kept) from crypto, not Math.random', () => {
    const spy = jest.spyOn(Math, 'random');
    const codes = Array.from({ length: 2000 }, generateOTP);
    expect(codes.every((c) => /^\d{6}$/.test(c))).toBe(true);
    expect(spy).not.toHaveBeenCalled();
    spy.mockRestore();
  });
});

describe('businessTime', () => {
  test('formats in US Central, following daylight saving', () => {
    expect(formatDateTime(new Date('2026-07-01T17:30:00Z'))).toBe('Jul 1, 2026, 12:30 PM CDT');
    expect(formatDateTime(new Date('2026-12-01T17:30:00Z'))).toBe('Dec 1, 2026, 11:30 AM CST');
  });

  test('the date is the Texas date, not the UTC date', () => {
    // 03:00 UTC on Nov 1 is still the evening of Oct 31 in Texas.
    expect(formatDate(new Date('2026-11-01T03:00:00Z'))).toBe('October 31, 2026');
  });
});

describe('customer text is escaped in every email', () => {
  const evil = '<img src=x onerror=alert(1)>';
  const shipping = { cost: 15, name: evil, address: evil, city: evil, state: evil, phone: evil };
  const badOrder = order({ shipping, items: [{ name: evil, size: evil, qty: 1, price: 10 }], payment_ref: evil, payment_method: evil });

  test.each([
    ['OTP', () => sendOTPEmail('a@b.com', evil, '1234')],
    ['admin registration', () => sendAdminNotification({ name: evil, email: evil })],
    ['order confirmation', () => sendOrderConfirmation('a@b.com', evil, badOrder)],
    ['admin order alert', () => sendAdminOrderAlert(badOrder, evil, evil)],
    ['welcome', () => sendWelcomeEmail('a@b.com', evil)],
    ['password reset', () => sendPasswordResetEmail('a@b.com', evil, 'https://jaifore.org/reset')],
    ['status update', () => sendOrderStatusUpdate('a@b.com', evil, badOrder, 'shipped')],
    ['refund', () => sendRefundNotification('a@b.com', evil, badOrder, 10)],
    ['admin refund alert', () => sendAdminRefundAlert(badOrder, evil, evil, 10)],
  ])('%s', async (_label, send) => {
    await send();
    const { html } = lastEmail();
    expect(html).not.toContain('<img');
    expect(html).toContain('&lt;img'); // welcome uses only the first word
  });
});

describe('dispute alert', () => {
  test('names the order, amount and reply deadline', async () => {
    const due = Date.UTC(2026, 11, 20, 18) / 1000;
    await sendAdminDisputeAlert({ amount: 5500, reason: 'fraudulent', evidence_details: { due_by: due } }, order());
    expect(lastEmail().subject).toContain('#JF00042');
    expect(lastEmail().subject).toContain('$55.00');
    expect(lastEmail().html).toContain('December 20, 2026');
  });
});
