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
  constructWebhookEvent: jest.fn((raw: Buffer) => JSON.parse(raw.toString('utf8'))),
};
const paypalMock = {
  createOrder: jest.fn(),
  captureOrder: jest.fn(),
  getOrder: jest.fn(),
  refundCapture: jest.fn(),
  verifyWebhookSignature: jest.fn(async () => true),
};

describe('Shop catalogue and refunds (e2e)', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let userToken: string;
  let adminToken: string;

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
    captureId?: string;
  }) {
    seq += 1;
    return prisma.payment.create({
      data: {
        userId,
        amount: opts.amount,
        currency: 'EUR',
        method: opts.method ?? 'CREDIT_CARD',
        status: 'COMPLETED',
        completedAt: new Date(),
        stripePaymentIntentId:
          (opts.method ?? 'CREDIT_CARD') === 'CREDIT_CARD' ? opts.intentId ?? `pi_e2e_${Date.now()}_${seq}` : null,
        paypalOrderId: opts.method === 'PAYPAL' ? `ORDER-E2E-${seq}` : null,
        paypalCaptureId: opts.method === 'PAYPAL' ? opts.captureId ?? `CAP-E2E-${Date.now()}-${seq}` : null,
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
    jest.clearAllMocks();
    stripeMock.constructWebhookEvent.mockImplementation((raw: Buffer) => JSON.parse(raw.toString('utf8')));
    paypalMock.verifyWebhookSignature.mockImplementation(async () => true);
  });

  afterAll(async () => {
    const payments = await prisma.payment.findMany({ where: { userId }, select: { id: true } });
    const ids = payments.map((p) => p.id);
    await prisma.refund.deleteMany({ where: { paymentId: { in: ids } } });
    await prisma.payment.deleteMany({ where: { id: { in: ids } } });
    await prisma.auditLog.deleteMany({ where: { userId: { in: [userId, adminId] } } });
    await prisma.product.deleteMany({ where: { sku: 'e2e-inactive' } });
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
      stripeMock.createRefund.mockRejectedValueOnce(new Error('card_declined'));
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
});
