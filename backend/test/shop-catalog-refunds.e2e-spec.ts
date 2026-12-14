import { Test, TestingModule } from '@nestjs/testing';
import { INestApplication } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import * as bcrypt from 'bcrypt';
import * as request from 'supertest';
import { AppModule } from '../src/app.module';
import { PrismaService } from '../src/services/prisma.service';
import { StripeService } from '../src/services/stripe.service';
import { PayPalService } from '../src/services/paypal.service';
import { seedProducts, PRODUCT_CATALOGUE } from '../src/config/product-catalogue';
import { AuditLogService } from '../src/services/audit-log.service';
import { bootstrapTestApp } from './test-app';

/**
 * Shop catalogue, server-side pricing, admin refunds and refund webhooks
 * against a real Postgres (prisma migrate deploy). Stripe and PayPal are
 * mocked; all data is synthetic.
 */
const TEST_JWT_SECRET = process.env.JWT_SECRET || 'test-jwt-secret-for-e2e';
const API = '/gg-homedx-json/gg-api/v1';

const stripeMock = {
  createPaymentIntent: jest.fn(),
  getPaymentIntent: jest.fn(),
  createRefund: jest.fn(),
  listRefunds: jest.fn(),
  retrieveRefund: jest.fn(),
  constructWebhookEvent: jest.fn((raw: Buffer) => JSON.parse(raw.toString('utf8'))),
};
const paypalMock = {
  createOrder: jest.fn(),
  captureOrder: jest.fn(),
  getOrder: jest.fn(),
  refundCapture: jest.fn(),
  getRefund: jest.fn(),
  getCaptureOrderId: jest.fn(),
  verifyWebhookSignature: jest.fn(async () => true),
};

describe('Shop catalogue and refunds (e2e)', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let userToken: string;
  let adminToken: string;
  let auditLog: AuditLogService;

  const userId = 'shop-e2e-user';
  const adminId = 'shop-e2e-admin';
  const userEmail = 'shop-e2e-user@homedx.local';
  const adminEmail = 'shop-e2e-admin@homedx.local';
  let seq = 0;

  const post = (path: string, token: string | null, body: object) => {
    const req = request(app.getHttpServer()).post(`${API}/${path}`);
    if (token) req.set('Authorization', `Bearer ${token}`);
    return req.send(body);
  };
  const key = () => `e2e-key-${Date.now()}-${++seq}`;

  async function completedPayment(opts: {
    amount: number;
    method?: 'CREDIT_CARD' | 'PAYPAL';
    intentId?: string;
    /** null = captured before paypalCaptureId was stored. */
    captureId?: string | null;
    status?: 'COMPLETED' | 'PENDING';
  }) {
    seq += 1;
    const method = opts.method ?? 'CREDIT_CARD';
    const intentId = method === 'CREDIT_CARD' ? opts.intentId ?? `pi_e2e_${Date.now()}_${seq}` : null;
    const orderId = method === 'PAYPAL' ? `ORDER-E2E-${Date.now()}-${seq}` : null;
    const status = opts.status ?? 'COMPLETED';
    return prisma.payment.create({
      data: {
        userId,
        amount: opts.amount,
        currency: 'EUR',
        method,
        status,
        completedAt: status === 'COMPLETED' ? new Date() : null,
        transactionId: status === 'COMPLETED' ? intentId ?? orderId : null,
        stripePaymentIntentId: intentId,
        paypalOrderId: orderId,
        paypalCaptureId:
          method === 'PAYPAL' && status === 'COMPLETED'
            ? opts.captureId === null
              ? null
              : opts.captureId ?? `CAP-E2E-${Date.now()}-${seq}`
            : null,
      },
    });
  }

  const stripeWebhook = (event: object) =>
    request(app.getHttpServer())
      .post('/webhooks/stripe')
      .set('Content-Type', 'application/json')
      .set('stripe-signature', 't=1,v1=mocked')
      .send(JSON.stringify(event));

  const paypalWebhook = (event: object) =>
    request(app.getHttpServer()).post('/webhooks/paypal').send(event);

  beforeAll(async () => {
    process.env.JWT_SECRET = TEST_JWT_SECRET;
    const moduleFixture: TestingModule = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(StripeService)
      .useValue(stripeMock)
      .overrideProvider(PayPalService)
      .useValue(paypalMock)
      .compile();

    app = moduleFixture.createNestApplication({ rawBody: true });
    bootstrapTestApp(app);
    await app.init();
    prisma = moduleFixture.get(PrismaService);
    auditLog = moduleFixture.get(AuditLogService);

    // Idempotent: the migration already inserted the rows; run twice to prove it.
    await seedProducts(prisma as never);
    await seedProducts(prisma as never);

    const password = await bcrypt.hash('Test123!', 10);
    for (const [id, email, role] of [
      [userId, userEmail, 'USER'],
      [adminId, adminEmail, 'ADMIN'],
    ] as const) {
      await prisma.user.upsert({
        where: { email },
        create: { id, email, password, firstName: 'Synth', lastName: 'Etic', role },
        update: { role },
      });
    }
    const jwt = moduleFixture.get(JwtService);
    userToken = jwt.sign({ sub: userId, email: userEmail });
    adminToken = jwt.sign({ sub: adminId, email: adminEmail });
  });

  beforeEach(() => {
    jest.resetAllMocks();
    stripeMock.constructWebhookEvent.mockImplementation((raw: Buffer) => JSON.parse(raw.toString('utf8')));
    paypalMock.verifyWebhookSignature.mockImplementation(async () => true);
  });

  afterAll(async () => {
    const payments = await prisma.payment.findMany({ where: { userId }, select: { id: true } });
    const ids = payments.map((p) => p.id);
    await prisma.refund.deleteMany({ where: { paymentId: { in: ids } } });
    await prisma.payment.deleteMany({ where: { id: { in: ids } } });
    await prisma.auditLog.deleteMany({ where: { userId: { in: [userId, adminId] } } });
    await prisma.product.deleteMany({ where: { sku: { in: ['e2e-inactive', 'e2e-meta'] } } });
    await app.close();
  });

  describe('catalogue', () => {
    it('seed is idempotent and keeps one row per sku', async () => {
      const skus = PRODUCT_CATALOGUE.map((p) => p.sku);
      expect(await prisma.product.count({ where: { sku: { in: skus } } })).toBe(skus.length);
    });

    it('get-product-list returns active shop products with the former app prices', async () => {
      await prisma.product.upsert({
        where: { sku: 'e2e-inactive' },
        create: { sku: 'e2e-inactive', name: 'Inactive', priceCents: 100, active: false },
        update: { active: false },
      });

      const res = await post('get-product-list', userToken, {}).expect(201);
      expect(res.body.success).toBe(true);
      const products = res.body.products as Array<Record<string, unknown>>;
      const bySku = Object.fromEntries(products.map((p) => [p.sku, p]));
      expect(Object.keys(bySku)).toEqual(
        expect.arrayContaining(['test-strip-1', 'test-strip-2', 'test-strip-3', 'test-device-1', 'test-device-2']),
      );
      expect(bySku['e2e-inactive']).toBeUndefined();
      // The rapid-test fee is purchasable but not listed in the shop.
      expect(bySku['rapid-test-fee']).toBeUndefined();
      expect(bySku['test-strip-1']).toMatchObject({
        id: 'test-strip-1',
        name: 'COVID-19 Schnelltest (5er Pack)',
        price: 24.99,
        priceCents: 2499,
        currency: 'EUR',
        type: 'PHYSICAL',
        category: 'TEST_STRIP',
      });
      expect(bySku['test-device-1']).toMatchObject({ price: 199.99, category: 'TEST_DEVICE' });
    });

    it('get-product-list requires a login', async () => {
      await post('get-product-list', null, {}).expect(401);
    });
  });

  describe('server-side amount', () => {
    it('get-payment-amount keeps the former response values, now from Product', async () => {
      const res = await post('get-payment-amount', userToken, {}).expect(201);
      expect(res.body).toMatchObject({
        success: true,
        amount: 29.99,
        reducedAmount: 24.99,
        discount: 5,
        discountType: 'percentage',
      });
    });

    it('create-payment without items charges the rapid-test fee', async () => {
      const res = await post('create-payment', userToken, { paymentMethod: 'CREDIT_CARD' }).expect(201);
      expect(res.body.success).toBe(true);
      expect(res.body.payment.amount).toBe(24.99);
      expect(res.body.payment.currency).toBe('EUR');
    });

    it('create-payment ignores client-sent unit prices and names', async () => {
      const res = await post('create-payment', userToken, {
        paymentMethod: 'CREDIT_CARD',
        items: [
          { productId: 'test-strip-1', name: 'Tampered', quantity: 2, unitPrice: 0.01 },
          { productId: 'test-strip-2', name: 'x', quantity: 1, unitPrice: 0 },
        ],
      }).expect(201);
      expect(res.body.success).toBe(true);
      // 2 x 24.99 + 49.99
      expect(res.body.payment.amount).toBe(99.97);
      const stored = await prisma.payment.findUnique({ where: { id: res.body.payment.id } });
      expect(stored!.amount).toBe(99.97);
      const items = res.body.payment.lineItems as Array<Record<string, unknown>>;
      expect(items).toEqual([
        { productId: 'test-strip-1', name: 'COVID-19 Schnelltest (5er Pack)', quantity: 2, unitPrice: 24.99 },
        { productId: 'test-strip-2', name: 'RheumaCheck Teststreifen (10er Pack)', quantity: 1, unitPrice: 49.99 },
      ]);
    });

    it('create-payment never accepts a top-level client amount', async () => {
      const res = await post('create-payment', userToken, { paymentMethod: 'CREDIT_CARD', amount: 0.01 }).expect(201);
      expect(res.body.success).toBe(false);
      expect(res.body.validation).toEqual(['property amount should not exist']);
    });

    it('create-payment rejects unknown, inactive and unlisted products', async () => {
      for (const productId of ['does-not-exist', 'e2e-inactive', 'rapid-test-fee']) {
        const res = await post('create-payment', userToken, {
          paymentMethod: 'CREDIT_CARD',
          items: [{ productId, quantity: 1, unitPrice: 1 }],
        }).expect(201);
        expect(res.body.success).toBe(false);
        expect(res.body.validation).toEqual(['PRODUCT_NOT_AVAILABLE']);
      }
    });
  });

  describe('refund-payment', () => {
    it('rejects non-admin users', async () => {
      const payment = await completedPayment({ amount: 24.99 });
      // MobileExceptionFilter maps the RolesGuard 403 to the mobile error envelope.
      const denied = await post('refund-payment', userToken, { paymentId: payment.id, idempotencyKey: key() });
      expect(denied.body).toEqual({ success: false, error: 'Insufficient permissions' });
      expect(stripeMock.createRefund).not.toHaveBeenCalled();
      const after = await prisma.payment.findUnique({ where: { id: payment.id } });
      expect(after!.status).toBe('COMPLETED');
    });

    it('refunds a Stripe payment in full and writes metadata-only audit', async () => {
      const payment = await completedPayment({ amount: 24.99 });
      stripeMock.createRefund.mockResolvedValueOnce({ id: `re_full_${payment.id}`, status: 'succeeded' });

      const res = await post('refund-payment', adminToken, {
        paymentId: payment.id,
        reason: 'Synthetic reason text',
        idempotencyKey: key(),
      }).expect(201);

      expect(res.body.success).toBe(true);
      expect(res.body.refund).toMatchObject({ amountCents: 2499, status: 'SUCCEEDED', provider: 'STRIPE' });
      expect(res.body.payment).toMatchObject({ status: 'REFUNDED', refundedAmountCents: 2499 });
      expect(stripeMock.createRefund).toHaveBeenCalledWith(
        expect.objectContaining({ paymentIntentId: payment.stripePaymentIntentId, amountCents: 2499 }),
      );

      const audit = await prisma.auditLog.findFirst({
        where: { userId: adminId, entityId: payment.id },
        orderBy: { createdAt: 'desc' },
      });
      expect(audit?.description).toBe('REFUND_REQUESTED');
      expect(audit?.newValues).toContain('"amountCents":2499');
      expect(audit?.newValues).not.toContain('Synthetic reason');

      const mobile = await post('get-payment', userToken, { paymentId: payment.id }).expect(201);
      expect(mobile.body.payment).toMatchObject({ status: 'REFUNDED', refundedAmountCents: 2499, refundedAmount: 24.99 });
    });

    it('refunds partially, rejects an over-refund, then refunds the rest', async () => {
      const payment = await completedPayment({ amount: 49.99 });
      stripeMock.createRefund.mockResolvedValueOnce({ id: `re_p1_${payment.id}`, status: 'succeeded' });

      const partial = await post('refund-payment', adminToken, {
        paymentId: payment.id,
        amountCents: 1000,
        idempotencyKey: key(),
      }).expect(201);
      expect(partial.body.payment).toMatchObject({ status: 'PARTIALLY_REFUNDED', refundedAmountCents: 1000 });

      const over = await post('refund-payment', adminToken, {
        paymentId: payment.id,
        amountCents: 4000,
        idempotencyKey: key(),
      }).expect(201);
      expect(over.body.success).toBe(false);
      expect(over.body.validation).toEqual(['REFUND_EXCEEDS_CAPTURED']);
      expect(stripeMock.createRefund).toHaveBeenCalledTimes(1);

      stripeMock.createRefund.mockResolvedValueOnce({ id: `re_p2_${payment.id}`, status: 'succeeded' });
      const rest = await post('refund-payment', adminToken, { paymentId: payment.id, idempotencyKey: key() }).expect(201);
      expect(rest.body.refund.amountCents).toBe(3999);
      expect(rest.body.payment).toMatchObject({ status: 'REFUNDED', refundedAmountCents: 4999 });

      const nothing = await post('refund-payment', adminToken, { paymentId: payment.id, idempotencyKey: key() }).expect(201);
      expect(nothing.body.success).toBe(false);
      expect(nothing.body.validation).toEqual(['PAYMENT_NOT_REFUNDABLE']);
    });

    it('is idempotent per key, including concurrent duplicates', async () => {
      const payment = await completedPayment({ amount: 24.99 });
      stripeMock.createRefund.mockResolvedValue({ id: `re_idem_${payment.id}`, status: 'succeeded' });
      const k = key();

      const [a, b] = await Promise.all(
        [1, 2].map(() =>
          post('refund-payment', adminToken, { paymentId: payment.id, amountCents: 500, idempotencyKey: k }).expect(201),
        ),
      );
      const c = await post('refund-payment', adminToken, {
        paymentId: payment.id,
        amountCents: 500,
        idempotencyKey: k,
      }).expect(201);

      expect([a, b, c].every((r) => r.body.success)).toBe(true);
      expect(new Set([a, b, c].map((r) => r.body.refund.id)).size).toBe(1);
      expect(c.body.replayed).toBe(true);
      expect(stripeMock.createRefund).toHaveBeenCalledTimes(1);
      expect(await prisma.refund.count({ where: { paymentId: payment.id } })).toBe(1);
      const after = await prisma.payment.findUnique({ where: { id: payment.id } });
      expect(after).toMatchObject({ status: 'PARTIALLY_REFUNDED', refundedAmountCents: 500 });

      const reused = await post('refund-payment', adminToken, {
        paymentId: payment.id,
        amountCents: 700,
        idempotencyKey: k,
      }).expect(201);
      expect(reused.body).toMatchObject({ success: false, error: 'IDEMPOTENCY_KEY_REUSED' });
    });

    it('refunds a PayPal capture', async () => {
      const payment = await completedPayment({ amount: 19.99, method: 'PAYPAL' });
      paypalMock.refundCapture.mockResolvedValueOnce({ id: `PPR-${payment.id}`, status: 'COMPLETED' });

      const res = await post('refund-payment', adminToken, {
        paymentId: payment.id,
        amountCents: 999,
        idempotencyKey: key(),
      }).expect(201);
      expect(res.body.refund).toMatchObject({ provider: 'PAYPAL', status: 'SUCCEEDED', amountCents: 999 });
      expect(res.body.payment.status).toBe('PARTIALLY_REFUNDED');
      expect(paypalMock.refundCapture).toHaveBeenCalledWith(
        expect.objectContaining({ captureId: payment.paypalCaptureId, amountCents: 999, currency: 'EUR' }),
      );
      expect(stripeMock.createRefund).not.toHaveBeenCalled();
    });

    it('marks the refund FAILED and leaves the payment unchanged when the provider fails', async () => {
      const payment = await completedPayment({ amount: 24.99 });
      stripeMock.createRefund.mockRejectedValueOnce(
        Object.assign(new Error('declined'), { name: 'StripeInvalidRequestError', statusCode: 400 }),
      );
      const res = await post('refund-payment', adminToken, { paymentId: payment.id, idempotencyKey: key() }).expect(201);
      expect(res.body).toMatchObject({ success: false, error: 'REFUND_PROVIDER_FAILED' });
      const refund = await prisma.refund.findFirst({ where: { paymentId: payment.id } });
      expect(refund!.status).toBe('FAILED');
      const after = await prisma.payment.findUnique({ where: { id: payment.id } });
      expect(after).toMatchObject({ status: 'COMPLETED', refundedAmountCents: 0 });
    });

    it('refuses payments that were never captured', async () => {
      const pending = await prisma.payment.create({
        data: { userId, amount: 24.99, currency: 'EUR', method: 'CREDIT_CARD', status: 'PENDING' },
      });
      const res = await post('refund-payment', adminToken, { paymentId: pending.id, idempotencyKey: key() }).expect(201);
      expect(res.body.validation).toEqual(['PAYMENT_NOT_REFUNDABLE']);
    });
  });

  describe('refund webhooks', () => {
    it('Stripe: a pending refund converges to REFUNDED and a late pending event does not regress it', async () => {
      const payment = await completedPayment({ amount: 24.99 });
      const reId = `re_pend_${payment.id}`;
      stripeMock.createRefund.mockResolvedValueOnce({ id: reId, status: 'pending' });
      const res = await post('refund-payment', adminToken, { paymentId: payment.id, idempotencyKey: key() }).expect(201);
      expect(res.body.refund.status).toBe('PENDING');
      expect(res.body.payment.status).toBe('COMPLETED');

      const refundObject = (status: string) => ({
        id: reId,
        object: 'refund',
        amount: 2499,
        currency: 'eur',
        status,
        payment_intent: payment.stripePaymentIntentId,
        metadata: { refundId: res.body.refund.id, paymentId: payment.id },
      });
      await stripeWebhook({ type: 'refund.updated', data: { object: refundObject('succeeded') } }).expect(200);
      await stripeWebhook({ type: 'refund.updated', data: { object: refundObject('succeeded') } }).expect(200);
      await stripeWebhook({ type: 'refund.created', data: { object: refundObject('pending') } }).expect(200);

      const after = await prisma.payment.findUnique({ where: { id: payment.id } });
      expect(after).toMatchObject({ status: 'REFUNDED', refundedAmountCents: 2499 });
      const refunds = await prisma.refund.findMany({ where: { paymentId: payment.id } });
      expect(refunds).toHaveLength(1);
      expect(refunds[0].status).toBe('SUCCEEDED');
    });

    it('Stripe: charge.refunded records a dashboard refund once (replay-safe)', async () => {
      const payment = await completedPayment({ amount: 24.99 });
      stripeMock.listRefunds.mockResolvedValue([
        { id: `re_dash_${payment.id}`, amount: 1000, currency: 'eur', status: 'succeeded', payment_intent: payment.stripePaymentIntentId },
      ]);
      const event = {
        type: 'charge.refunded',
        data: { object: { id: `ch_${payment.id}`, object: 'charge', payment_intent: payment.stripePaymentIntentId } },
      };
      await stripeWebhook(event).expect(200);
      await stripeWebhook(event).expect(200);

      const after = await prisma.payment.findUnique({ where: { id: payment.id } });
      expect(after).toMatchObject({ status: 'PARTIALLY_REFUNDED', refundedAmountCents: 1000 });
      expect(await prisma.refund.count({ where: { paymentId: payment.id } })).toBe(1);
    });

    it('Stripe: a refund that later fails returns the payment to COMPLETED', async () => {
      const payment = await completedPayment({ amount: 24.99 });
      const obj = (status: string) => ({
        id: `re_fail_${payment.id}`,
        amount: 2499,
        currency: 'eur',
        status,
        payment_intent: payment.stripePaymentIntentId,
      });
      await stripeWebhook({ type: 'refund.created', data: { object: obj('succeeded') } }).expect(200);
      expect((await prisma.payment.findUnique({ where: { id: payment.id } }))!.status).toBe('REFUNDED');
      await stripeWebhook({ type: 'refund.failed', data: { object: obj('failed') } }).expect(200);
      expect(await prisma.payment.findUnique({ where: { id: payment.id } })).toMatchObject({
        status: 'COMPLETED',
        refundedAmountCents: 0,
      });
    });

    it('Stripe: a late payment_intent.succeeded does not reset a refunded payment', async () => {
      const payment = await completedPayment({ amount: 24.99 });
      await prisma.refund.create({
        data: {
          paymentId: payment.id,
          amountCents: 2499,
          currency: 'EUR',
          provider: 'STRIPE',
          status: 'SUCCEEDED',
          idempotencyKey: key(),
        },
      });
      await prisma.payment.update({ where: { id: payment.id }, data: { status: 'REFUNDED', refundedAmountCents: 2499 } });

      await stripeWebhook({
        type: 'payment_intent.succeeded',
        data: { object: { id: payment.stripePaymentIntentId, object: 'payment_intent' } },
      }).expect(200);
      expect((await prisma.payment.findUnique({ where: { id: payment.id } }))!.status).toBe('REFUNDED');
    });

    it('Stripe: rejects an invalid signature without touching data', async () => {
      stripeMock.constructWebhookEvent.mockImplementationOnce(() => {
        throw new Error('bad signature');
      });
      await stripeWebhook({ type: 'refund.updated', data: { object: {} } }).expect(400);
    });

    it('PayPal: PAYMENT.CAPTURE.REFUNDED converges and is replay-safe', async () => {
      const payment = await completedPayment({ amount: 19.99, method: 'PAYPAL' });
      const event = {
        event_type: 'PAYMENT.CAPTURE.REFUNDED',
        resource: {
          id: `PPR-WH-${payment.id}`,
          status: 'COMPLETED',
          amount: { value: '19.99', currency_code: 'EUR' },
          links: [{ rel: 'up', href: `https://api-m.sandbox.paypal.com/v2/payments/captures/${payment.paypalCaptureId}` }],
        },
      };
      await paypalWebhook(event).expect(200);
      await paypalWebhook(event).expect(200);

      const after = await prisma.payment.findUnique({ where: { id: payment.id } });
      expect(after).toMatchObject({ status: 'REFUNDED', refundedAmountCents: 1999 });
      expect(await prisma.refund.count({ where: { paymentId: payment.id } })).toBe(1);
    });

    it('PayPal: rejects an unverified webhook', async () => {
      const payment = await completedPayment({ amount: 19.99, method: 'PAYPAL' });
      paypalMock.verifyWebhookSignature.mockImplementationOnce(async () => false);
      await paypalWebhook({
        event_type: 'PAYMENT.CAPTURE.REFUNDED',
        resource: {
          id: 'PPR-FORGED',
          status: 'COMPLETED',
          amount: { value: '19.99', currency_code: 'EUR' },
          links: [{ rel: 'up', href: `https://x/v2/payments/captures/${payment.paypalCaptureId}` }],
        },
      }).expect(400);
      expect((await prisma.payment.findUnique({ where: { id: payment.id } }))!.status).toBe('COMPLETED');
    });
  });

  const ambiguous = () => Object.assign(new Error('timeout'), { name: 'StripeConnectionError' });
  const paypalCaptureResult = (paymentId: string, captureId: string, value: string) => ({
    purchaseUnits: [
      {
        customId: paymentId,
        payments: { captures: [{ id: captureId, status: 'COMPLETED', amount: { currencyCode: 'EUR', value } }] },
      },
    ],
  });

  describe('payment provider binding', () => {
    it('update-payment cannot attach another payment\'s provider ids', async () => {
      const mine = await completedPayment({ amount: 24.99, status: 'PENDING' });
      const other = await completedPayment({ amount: 199.99, status: 'PENDING' });
      const res = await post('update-payment', userToken, {
        paymentId: mine.id,
        paymentIntentId: other.stripePaymentIntentId,
      }).expect(201);
      expect(res.body.validation).toEqual(['PROVIDER_ID_SERVER_MANAGED']);
      const orderSwap = await post('update-payment', userToken, { paymentId: mine.id, paypalOrderId: 'ORDER-FOREIGN' }).expect(201);
      expect(orderSwap.body.validation).toEqual(['PROVIDER_ID_SERVER_MANAGED']);
      const after = await prisma.payment.findUnique({ where: { id: mine.id } });
      expect(after!.stripePaymentIntentId).toBe(mine.stripePaymentIntentId);
      expect(after!.paypalOrderId).toBeNull();
    });

    it('the same provider id can never be stored on two payments', async () => {
      const first = await completedPayment({ amount: 24.99, status: 'PENDING' });
      await expect(
        prisma.payment.create({
          data: {
            userId,
            amount: 1,
            currency: 'EUR',
            method: 'CREDIT_CARD',
            stripePaymentIntentId: first.stripePaymentIntentId,
          },
        }),
      ).rejects.toMatchObject({ code: 'P2002' });
    });

    it('create-stripe-payment-intent binds the intent to the payment and only while PENDING', async () => {
      const pending = await completedPayment({ amount: 24.99, status: 'PENDING' });
      const newIntent = `pi_new_${pending.id}`;
      stripeMock.createPaymentIntent.mockResolvedValueOnce({ clientSecret: 'cs_test', paymentIntentId: newIntent });
      const ok = await post('create-stripe-payment-intent', userToken, { paymentId: pending.id }).expect(201);
      expect(ok.body.success).toBe(true);
      expect(stripeMock.createPaymentIntent).toHaveBeenCalledWith(24.99, 'EUR', { paymentId: pending.id });
      expect((await prisma.payment.findUnique({ where: { id: pending.id } }))!.stripePaymentIntentId).toBe(newIntent);

      const settled = await completedPayment({ amount: 24.99 });
      const frozen = await post('create-stripe-payment-intent', userToken, { paymentId: settled.id }).expect(201);
      expect(frozen.body.validation).toEqual(['PAYMENT_NOT_PENDING']);
      expect(stripeMock.createPaymentIntent).toHaveBeenCalledTimes(1);
    });

    it('confirm-stripe-payment rejects an intent paid for another payment', async () => {
      const pending = await completedPayment({ amount: 24.99, status: 'PENDING' });
      stripeMock.getPaymentIntent.mockResolvedValueOnce({
        id: pending.stripePaymentIntentId,
        status: 'succeeded',
        amount_received: 2499,
        currency: 'eur',
        metadata: { paymentId: 'some-other-payment' },
      });
      const res = await post('confirm-stripe-payment', userToken, { paymentId: pending.id }).expect(201);
      expect(res.body.validation).toEqual(['PAYMENT_VERIFICATION_FAILED']);
      expect((await prisma.payment.findUnique({ where: { id: pending.id } }))!.status).toBe('PENDING');
    });

    it('confirm-stripe-payment rejects an amount mismatch and accepts the exact amount', async () => {
      const pending = await completedPayment({ amount: 24.99, status: 'PENDING' });
      const intent = (amount_received: number) => ({
        id: pending.stripePaymentIntentId,
        status: 'succeeded',
        amount_received,
        currency: 'eur',
        metadata: { paymentId: pending.id },
      });
      stripeMock.getPaymentIntent.mockResolvedValueOnce(intent(100));
      const bad = await post('confirm-stripe-payment', userToken, { paymentId: pending.id }).expect(201);
      expect(bad.body.validation).toEqual(['PAYMENT_VERIFICATION_FAILED']);
      expect((await prisma.payment.findUnique({ where: { id: pending.id } }))!.status).toBe('PENDING');

      stripeMock.getPaymentIntent.mockResolvedValueOnce(intent(2499));
      const good = await post('confirm-stripe-payment', userToken, { paymentId: pending.id }).expect(201);
      expect(good.body.payment).toMatchObject({ status: 'COMPLETED', transactionId: pending.stripePaymentIntentId });
    });

    it('capture-paypal-order only captures the server-stored order', async () => {
      const pending = await completedPayment({ amount: 24.99, method: 'PAYPAL', status: 'PENDING' });
      const res = await post('capture-paypal-order', userToken, {
        paymentId: pending.id,
        paypalOrderId: 'ORDER-OF-SOMEONE-ELSE',
      }).expect(201);
      expect(res.body.success).toBe(false);
      expect(paypalMock.captureOrder).not.toHaveBeenCalled();
    });

    it('capture-paypal-order rejects a captured amount mismatch and accepts the exact amount', async () => {
      const pending = await completedPayment({ amount: 24.99, method: 'PAYPAL', status: 'PENDING' });
      paypalMock.captureOrder.mockResolvedValueOnce(paypalCaptureResult(pending.id, 'CAP-LOW', '0.01'));
      const bad = await post('capture-paypal-order', userToken, { paymentId: pending.id }).expect(201);
      expect(bad.body.validation).toEqual(['PAYMENT_VERIFICATION_FAILED']);
      expect(await prisma.payment.findUnique({ where: { id: pending.id } })).toMatchObject({
        status: 'PENDING',
        failureReason: 'PROVIDER_AMOUNT_MISMATCH',
      });

      const capId = `CAP-OK-${pending.id}`;
      paypalMock.captureOrder.mockResolvedValueOnce(paypalCaptureResult(pending.id, capId, '24.99'));
      const good = await post('capture-paypal-order', userToken, {
        paymentId: pending.id,
        paypalOrderId: pending.paypalOrderId,
      }).expect(201);
      expect(good.body.payment.status).toBe('COMPLETED');
      expect((await prisma.payment.findUnique({ where: { id: pending.id } }))!.paypalCaptureId).toBe(capId);
    });

    it('create-paypal-order without paymentId binds the order to a new server-priced payment', async () => {
      const orderId = `ORD-NEW-${Date.now()}`;
      paypalMock.createOrder.mockResolvedValueOnce({ orderId, approvalUrl: 'https://paypal.test/approve' });
      const res = await post('create-paypal-order', userToken, {}).expect(201);
      expect(res.body).toMatchObject({ success: true, orderId });
      const bound = await prisma.payment.findUnique({ where: { id: res.body.paymentId } });
      expect(bound).toMatchObject({ userId, amount: 24.99, method: 'PAYPAL', status: 'PENDING', paypalOrderId: orderId });
      expect(paypalMock.createOrder).toHaveBeenCalledWith(24.99, 'EUR', undefined, undefined, {
        paymentId: res.body.paymentId,
      });
    });

    it('Stripe webhook success with a wrong amount does not complete the payment', async () => {
      const pending = await completedPayment({ amount: 24.99, status: 'PENDING' });
      const event = (amount_received: number) => ({
        type: 'payment_intent.succeeded',
        data: {
          object: {
            id: pending.stripePaymentIntentId,
            object: 'payment_intent',
            status: 'succeeded',
            amount_received,
            currency: 'eur',
            metadata: { paymentId: pending.id },
          },
        },
      });
      await stripeWebhook(event(1)).expect(200);
      expect((await prisma.payment.findUnique({ where: { id: pending.id } }))!.status).toBe('PENDING');
      await stripeWebhook(event(2499)).expect(200);
      expect((await prisma.payment.findUnique({ where: { id: pending.id } }))!.status).toBe('COMPLETED');
    });

    it('PayPal order webhook with a wrong captured amount does not complete the payment', async () => {
      const pending = await completedPayment({ amount: 24.99, method: 'PAYPAL', status: 'PENDING' });
      paypalMock.captureOrder.mockResolvedValueOnce(paypalCaptureResult(pending.id, 'CAP-WH-LOW', '1.00'));
      await paypalWebhook({ event_type: 'CHECKOUT.ORDER.APPROVED', resource: { id: pending.paypalOrderId } }).expect(200);
      expect((await prisma.payment.findUnique({ where: { id: pending.id } }))!.status).toBe('PENDING');
    });

    it('create-payment refuses a rapid test of another user', async () => {
      const res = await post('create-payment', userToken, {
        paymentMethod: 'CREDIT_CARD',
        rapidTestId: 'rt-not-mine',
      }).expect(201);
      expect(res.body).toEqual({ success: false, error: 'Rapid test not found' });
    });

    it('get-product-list exposes whitelisted metadata keys only', async () => {
      await prisma.product.upsert({
        where: { sku: 'e2e-meta' },
        create: { sku: 'e2e-meta', name: 'Meta', priceCents: 100, metadata: { packSize: 2, internalNote: 'x' } },
        update: { metadata: { packSize: 2, internalNote: 'x' } },
      });
      const res = await post('get-product-list', userToken, {}).expect(201);
      const meta = (res.body.products as Array<{ sku: string; metadata: unknown }>).find((p) => p.sku === 'e2e-meta');
      expect(meta!.metadata).toEqual({ packSize: 2 });
      await prisma.product.update({ where: { sku: 'e2e-meta' }, data: { active: false } });
    });
  });

  describe('refund hardening', () => {
    it('two concurrent refunds with different keys cannot exceed the captured amount', async () => {
      const payment = await completedPayment({ amount: 24.99 });
      stripeMock.createRefund.mockImplementation(async (p: { idempotencyKey: string }) => ({
        id: `re_cc_${p.idempotencyKey}`,
        status: 'succeeded',
      }));
      const results = await Promise.all(
        [key(), key()].map((k) =>
          post('refund-payment', adminToken, { paymentId: payment.id, amountCents: 1500, idempotencyKey: k }).expect(201),
        ),
      );
      const ok = results.filter((r) => r.body.success);
      const rejected = results.filter((r) => !r.body.success);
      expect(ok).toHaveLength(1);
      expect(rejected[0].body.validation).toEqual(['REFUND_EXCEEDS_CAPTURED']);
      expect(await prisma.payment.findUnique({ where: { id: payment.id } })).toMatchObject({
        status: 'PARTIALLY_REFUNDED',
        refundedAmountCents: 1500,
      });
    });

    it('rejects reuse of a key on another payment and a replay with a different amount form', async () => {
      const a = await completedPayment({ amount: 24.99 });
      const b = await completedPayment({ amount: 24.99 });
      stripeMock.createRefund.mockResolvedValue({ id: `re_reuse_${a.id}`, status: 'succeeded' });
      const k = key();
      await post('refund-payment', adminToken, { paymentId: a.id, amountCents: 500, idempotencyKey: k }).expect(201);
      const other = await post('refund-payment', adminToken, { paymentId: b.id, amountCents: 500, idempotencyKey: k }).expect(201);
      expect(other.body).toMatchObject({ success: false, error: 'IDEMPOTENCY_KEY_REUSED' });
      const noAmount = await post('refund-payment', adminToken, { paymentId: a.id, idempotencyKey: k }).expect(201);
      expect(noAmount.body).toMatchObject({ success: false, error: 'IDEMPOTENCY_KEY_REUSED' });
      expect(stripeMock.createRefund).toHaveBeenCalledTimes(1);
    });

    it('rejects idempotency keys containing a colon (webhook key namespace)', async () => {
      const payment = await completedPayment({ amount: 24.99 });
      const res = await post('refund-payment', adminToken, {
        paymentId: payment.id,
        idempotencyKey: 'stripe:re_123456',
      }).expect(201);
      expect(res.body.success).toBe(false);
      expect(res.body.validation.join(' ')).toMatch(/idempotencyKey/);
    });

    it('replaying a FAILED refund reports failure', async () => {
      const payment = await completedPayment({ amount: 24.99 });
      stripeMock.createRefund.mockRejectedValueOnce(Object.assign(new Error('x'), { statusCode: 400 }));
      const k = key();
      await post('refund-payment', adminToken, { paymentId: payment.id, idempotencyKey: k }).expect(201);
      const replay = await post('refund-payment', adminToken, { paymentId: payment.id, idempotencyKey: k }).expect(201);
      expect(replay.body).toMatchObject({ success: false, validation: ['REFUND_FAILED'] });
      expect(stripeMock.createRefund).toHaveBeenCalledTimes(1);
    });

    it('an ambiguous provider error keeps the refund PENDING and reserving; reconcile settles it', async () => {
      const payment = await completedPayment({ amount: 24.99 });
      stripeMock.createRefund.mockRejectedValueOnce(ambiguous());
      const res = await post('refund-payment', adminToken, {
        paymentId: payment.id,
        amountCents: 1000,
        idempotencyKey: key(),
      }).expect(201);
      expect(res.body).toEqual({ success: false, error: 'REFUND_PENDING_RECONCILIATION' });
      const refund = await prisma.refund.findFirstOrThrow({ where: { paymentId: payment.id } });
      expect(refund.status).toBe('PENDING');

      const tooMuch = await post('refund-payment', adminToken, {
        paymentId: payment.id,
        amountCents: 2000,
        idempotencyKey: key(),
      }).expect(201);
      expect(tooMuch.body.validation).toEqual(['REFUND_EXCEEDS_CAPTURED']);

      const nonAdmin = await post('reconcile-refund', userToken, { refundId: refund.id }).expect(201);
      expect(nonAdmin.body).toEqual({ success: false, error: 'Insufficient permissions' });

      stripeMock.listRefunds.mockResolvedValueOnce([
        { id: `re_rec_${refund.id}`, amount: 1000, currency: 'eur', status: 'succeeded', metadata: { refundId: refund.id } },
      ]);
      const rec = await post('reconcile-refund', adminToken, { refundId: refund.id }).expect(201);
      expect(rec.body.refund).toMatchObject({ status: 'SUCCEEDED' });
      expect(rec.body.payment).toMatchObject({ status: 'PARTIALLY_REFUNDED', refundedAmountCents: 1000 });
      expect((await prisma.refund.findUnique({ where: { id: refund.id } }))!.providerRefundId).toBe(`re_rec_${refund.id}`);
    });

    it('a webhook cannot revive a FAILED refund without a provider re-fetch', async () => {
      const payment = await completedPayment({ amount: 24.99 });
      const reId = `re_fs_${payment.id}`;
      stripeMock.createRefund.mockResolvedValueOnce({ id: reId, status: 'pending' });
      const res = await post('refund-payment', adminToken, { paymentId: payment.id, idempotencyKey: key() }).expect(201);
      const obj = (status: string) => ({
        id: reId,
        amount: 2499,
        currency: 'eur',
        status,
        payment_intent: payment.stripePaymentIntentId,
        metadata: { refundId: res.body.refund.id },
      });
      await stripeWebhook({ type: 'refund.failed', data: { object: obj('failed') } }).expect(200);
      expect((await prisma.refund.findUnique({ where: { id: res.body.refund.id } }))!.status).toBe('FAILED');

      stripeMock.retrieveRefund.mockResolvedValueOnce({ id: reId, status: 'failed' });
      await stripeWebhook({ type: 'refund.updated', data: { object: obj('succeeded') } }).expect(200);
      expect(stripeMock.retrieveRefund).toHaveBeenCalledWith(reId);
      expect((await prisma.refund.findUnique({ where: { id: res.body.refund.id } }))!.status).toBe('FAILED');
      expect((await prisma.payment.findUnique({ where: { id: payment.id } }))!.status).toBe('COMPLETED');

      stripeMock.retrieveRefund.mockResolvedValueOnce({ id: reId, status: 'succeeded' });
      await stripeWebhook({ type: 'refund.updated', data: { object: obj('succeeded') } }).expect(200);
      expect((await prisma.payment.findUnique({ where: { id: payment.id } }))!.status).toBe('REFUNDED');
    });

    it('a webhook racing the refund request converges on one SUCCEEDED refund', async () => {
      const payment = await completedPayment({ amount: 24.99 });
      const reId = `re_race_${payment.id}`;
      stripeMock.createRefund.mockImplementationOnce(async (p: { metadata: { refundId: string } }) => {
        await stripeWebhook({
          type: 'refund.updated',
          data: {
            object: {
              id: reId,
              amount: 2499,
              currency: 'eur',
              status: 'succeeded',
              payment_intent: payment.stripePaymentIntentId,
              metadata: { refundId: p.metadata.refundId },
            },
          },
        }).expect(200);
        return { id: reId, status: 'pending' };
      });
      const res = await post('refund-payment', adminToken, { paymentId: payment.id, idempotencyKey: key() }).expect(201);
      expect(res.body.refund.status).toBe('SUCCEEDED');
      expect(res.body.payment).toMatchObject({ status: 'REFUNDED', refundedAmountCents: 2499 });
      expect(await prisma.refund.count({ where: { paymentId: payment.id } })).toBe(1);
    });

    it('PayPal: a refund webhook for a payment captured before paypalCaptureId existed resolves via the order', async () => {
      const payment = await completedPayment({ amount: 19.99, method: 'PAYPAL', captureId: null });
      const capId = `CAP-OLD-${payment.id}`;
      paypalMock.getCaptureOrderId.mockResolvedValueOnce(payment.paypalOrderId);
      await paypalWebhook({
        event_type: 'PAYMENT.CAPTURE.REFUNDED',
        resource: {
          id: `PPR-OLD-${payment.id}`,
          status: 'COMPLETED',
          amount: { value: '19.99', currency_code: 'EUR' },
          links: [{ rel: 'up', href: `https://api-m.sandbox.paypal.com/v2/payments/captures/${capId}` }],
        },
      }).expect(200);
      expect(paypalMock.getCaptureOrderId).toHaveBeenCalledWith(capId);
      expect(await prisma.payment.findUnique({ where: { id: payment.id } })).toMatchObject({
        status: 'REFUNDED',
        paypalCaptureId: capId,
      });
    });

    it('PayPal: an unmatched refund webhook changes nothing', async () => {
      paypalMock.getCaptureOrderId.mockResolvedValueOnce('ORDER-NOT-OURS');
      const refundId = `PPR-NONE-${Date.now()}`;
      await paypalWebhook({
        event_type: 'PAYMENT.CAPTURE.REFUNDED',
        resource: {
          id: refundId,
          status: 'COMPLETED',
          amount: { value: '5.00', currency_code: 'EUR' },
          links: [{ rel: 'up', href: 'https://x/v2/payments/captures/CAP-NOT-OURS' }],
        },
      }).expect(200);
      expect(await prisma.refund.count({ where: { providerRefundId: refundId } })).toBe(0);
    });

    it('PayPal: our unconfirmed refund is matched by custom_id', async () => {
      const payment = await completedPayment({ amount: 19.99, method: 'PAYPAL' });
      paypalMock.refundCapture.mockRejectedValueOnce(Object.assign(new Error('timeout'), { name: 'TimeoutError' }));
      await post('refund-payment', adminToken, { paymentId: payment.id, idempotencyKey: key() }).expect(201);
      const pending = await prisma.refund.findFirstOrThrow({ where: { paymentId: payment.id } });
      expect(pending.status).toBe('PENDING');
      expect(paypalMock.refundCapture).toHaveBeenCalledWith(expect.objectContaining({ refundId: pending.id }));

      await paypalWebhook({
        event_type: 'PAYMENT.CAPTURE.REFUNDED',
        resource: {
          id: `PPR-C-${payment.id}`,
          status: 'COMPLETED',
          custom_id: pending.id,
          amount: { value: '19.99', currency_code: 'EUR' },
          links: [{ rel: 'up', href: `https://x/v2/payments/captures/${payment.paypalCaptureId}` }],
        },
      }).expect(200);
      expect(await prisma.refund.findMany({ where: { paymentId: payment.id } })).toEqual([
        expect.objectContaining({ id: pending.id, status: 'SUCCEEDED', providerRefundId: `PPR-C-${payment.id}` }),
      ]);
      expect((await prisma.payment.findUnique({ where: { id: payment.id } }))!.status).toBe('REFUNDED');
    });

    it('ignores a refund webhook in another currency', async () => {
      const payment = await completedPayment({ amount: 24.99 });
      await stripeWebhook({
        type: 'refund.created',
        data: {
          object: { id: `re_usd_${payment.id}`, amount: 100, currency: 'usd', status: 'succeeded', payment_intent: payment.stripePaymentIntentId },
        },
      }).expect(200);
      expect(await prisma.refund.count({ where: { paymentId: payment.id } })).toBe(0);
    });

    it('routes the refund by the server-stored provider id, not payment.method', async () => {
      const payment = await completedPayment({ amount: 19.99, method: 'PAYPAL' });
      await prisma.payment.update({ where: { id: payment.id }, data: { method: 'CREDIT_CARD' } });
      paypalMock.refundCapture.mockResolvedValueOnce({ id: `PPR-R-${payment.id}`, status: 'COMPLETED' });
      const res = await post('refund-payment', adminToken, { paymentId: payment.id, idempotencyKey: key() }).expect(201);
      expect(res.body.refund.provider).toBe('PAYPAL');
      expect(stripeMock.createRefund).not.toHaveBeenCalled();
    });

    it('a failing audit write does not turn a successful refund into an error', async () => {
      const payment = await completedPayment({ amount: 24.99 });
      stripeMock.createRefund.mockResolvedValueOnce({ id: `re_audit_${payment.id}`, status: 'succeeded' });
      const spy = jest.spyOn(auditLog, 'create').mockRejectedValueOnce(new Error('audit db down'));
      const res = await post('refund-payment', adminToken, { paymentId: payment.id, idempotencyKey: key() }).expect(201);
      spy.mockRestore();
      expect(res.body.success).toBe(true);
      expect(res.body.payment.status).toBe('REFUNDED');
    });
  });
});
