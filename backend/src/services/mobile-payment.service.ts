import { BadRequestException, ForbiddenException, Injectable, Logger } from '@nestjs/common';
import { PaymentService } from './payment.service';
import { StripeService } from './stripe.service';
import { PayPalService } from './paypal.service';
import { PrismaService } from './prisma.service';
import { MobileNotificationService } from './mobile-notification.service';
import { ProductService } from './product.service';
import {
  paypalCaptureMismatch,
  SETTLED_PAYMENT_STATUSES,
  stripeIntentMismatch,
} from './payment-guards';

export interface MobilePaymentLineItem {
  productId: string;
  name: string;
  quantity: number;
  unitPrice: number;
}

export interface MobilePaymentRecord {
  id: string;
  userId: string;
  amount: number;
  currency: string;
  method: string;
  status: string;
  description?: string | null;
  lineItems?: MobilePaymentLineItem[] | null;
  transactionId?: string | null;
  rapidTestId?: string | null;
  stripePaymentIntentId?: string | null;
  paypalOrderId?: string | null;
  createdAt: string;
  updatedAt: string;
  completedAt?: string | null;
  failureReason?: string | null;
  refundedAmountCents: number;
  /** Major units, derived from refundedAmountCents (display only). */
  refundedAmount: number;
}

@Injectable()
export class MobilePaymentService {
  private readonly logger = new Logger(MobilePaymentService.name);

  constructor(
    private readonly paymentService: PaymentService,
    private readonly stripeService: StripeService,
    private readonly paypalService: PayPalService,
    private readonly prisma: PrismaService,
    private readonly mobileNotificationService: MobileNotificationService,
    private readonly productService: ProductService,
  ) {}

  /**
   * Rapid-test fee from the catalogue (sku rapid-test-fee). Response shape is
   * unchanged from the former hard-coded values (29.99 / 24.99 / 5.0).
   * discountType stays 'percentage' for backwards compatibility although the
   * discount is an absolute amount; no client reads it.
   */
  async getPaymentAmount() {
    const fee = await this.productService.getRapidTestFee();
    const listCents = fee.listPriceCents ?? fee.priceCents;
    return {
      amount: listCents / 100,
      reducedAmount: fee.priceCents / 100,
      discount: Math.max(0, listCents - fee.priceCents) / 100,
      discountType: 'percentage',
      currency: fee.currency,
    };
  }

  private async getServerCharge(): Promise<{ amount: number; currency: string }> {
    const fee = await this.productService.getRapidTestFee();
    return { amount: fee.priceCents / 100, currency: fee.currency };
  }

  async createPayment(
    userId: string,
    body: {
      paymentMethod?: string;
      rapidTestId?: string;
      /** Only productId and quantity are used; any client price is ignored. */
      items?: Array<{ productId: string; quantity: number }>;
    },
  ): Promise<MobilePaymentRecord> {
    if (body.rapidTestId) {
      const rapidTest = await this.prisma.rapidTest.findUnique({
        where: { id: body.rapidTestId },
        select: { userId: true },
      });
      if (!rapidTest || rapidTest.userId !== userId) {
        throw new ForbiddenException('Rapid test not found');
      }
    }

    // Server-authoritative: only productId and quantity are read from the
    // client; client-sent name and unitPrice are ignored.
    let amount: number;
    let currency: string;
    let lineItems: Array<Record<string, unknown>> = [];
    if (body.items?.length) {
      const pricing = await this.productService.priceLineItems(body.items);
      amount = pricing.amountCents / 100;
      currency = pricing.currency;
      lineItems = pricing.lineItems.map((li) => ({ ...li }));
    } else {
      ({ amount, currency } = await this.getServerCharge());
    }

    if (amount <= 0) {
      throw new BadRequestException('Ungültiger Betrag');
    }

    const description = lineItems.length
      ? lineItems.map((i) => `${i.quantity}× ${i.name}`).join(', ')
      : undefined;

    const payment = await this.paymentService.create({
      userId,
      amount,
      currency,
      paymentMethod: body.paymentMethod ?? 'CREDIT_CARD',
      rapidTestId: body.rapidTestId,
      description,
      lineItems: lineItems.length ? (lineItems as unknown as MobilePaymentLineItem[]) : undefined,
    });
    return this.toMobilePayment(payment);
  }

  async getPayment(userId: string, paymentId: string): Promise<MobilePaymentRecord> {
    const payment = await this.assertPaymentOwner(paymentId, userId);
    return this.toMobilePayment(payment);
  }

  /**
   * Creates a PaymentIntent bound to the payment (metadata.paymentId) and stores
   * its id. Only while the payment is PENDING; provider ids are frozen afterwards.
   */
  async createStripePaymentIntent(
    userId: string,
    body: { paymentId: string },
  ): Promise<{ clientSecret: string; paymentIntentId: string }> {
    const payment = await this.assertPaymentOwner(body.paymentId, userId);
    this.assertPending(payment.status);

    const { clientSecret, paymentIntentId } = await this.stripeService.createPaymentIntent(
      payment.amount,
      payment.currency,
      { paymentId: payment.id },
    );

    const bound = await this.prisma.payment.updateMany({
      where: { id: payment.id, status: 'PENDING' },
      data: { stripePaymentIntentId: paymentIntentId },
    });
    if (bound.count !== 1) {
      throw new BadRequestException('PAYMENT_NOT_PENDING');
    }

    return { clientSecret, paymentIntentId };
  }

  /**
   * Creates a PayPal order bound to a payment (custom_id = payment id). Without
   * paymentId a rapid-test-fee payment is created first, so no order is ever
   * unbound.
   */
  async createPayPalOrder(
    userId: string,
    body: {
      paymentId?: string;
      returnUrl?: string;
      cancelUrl?: string;
    },
  ): Promise<{ orderId: string; approvalUrl: string; paymentId: string }> {
    const payment = body.paymentId
      ? await this.assertPaymentOwner(body.paymentId, userId)
      : await this.prisma.payment.findUniqueOrThrow({
          where: { id: (await this.createPayment(userId, { paymentMethod: 'PAYPAL' })).id },
        });
    this.assertPending(payment.status);

    const order = await this.paypalService.createOrder(
      payment.amount,
      payment.currency,
      body.returnUrl,
      body.cancelUrl,
      { paymentId: payment.id },
    );

    const bound = await this.prisma.payment.updateMany({
      where: { id: payment.id, status: 'PENDING' },
      data: { paypalOrderId: order.orderId },
    });
    if (bound.count !== 1) {
      throw new BadRequestException('PAYMENT_NOT_PENDING');
    }

    return { ...order, paymentId: payment.id };
  }

  /**
   * Kept for older app builds. Provider ids are server-managed: a value that
   * differs from the stored one is rejected, nothing is ever written here.
   */
  async updatePayment(
    userId: string,
    body: {
      paymentId: string;
      paymentIntentId?: string;
      paypalOrderId?: string;
    },
  ): Promise<MobilePaymentRecord> {
    const payment = await this.assertPaymentOwner(body.paymentId, userId);
    if (
      (body.paymentIntentId !== undefined && body.paymentIntentId !== payment.stripePaymentIntentId) ||
      (body.paypalOrderId !== undefined && body.paypalOrderId !== payment.paypalOrderId)
    ) {
      throw new BadRequestException('PROVIDER_ID_SERVER_MANAGED');
    }
    return this.toMobilePayment(payment);
  }

  async confirmStripePayment(userId: string, paymentId: string): Promise<MobilePaymentRecord> {
    const payment = await this.assertPaymentOwner(paymentId, userId);

    if (SETTLED_PAYMENT_STATUSES.includes(payment.status)) {
      return this.toMobilePayment(payment);
    }

    const intentId = payment.stripePaymentIntentId;
    if (!intentId) {
      throw new BadRequestException('No Stripe payment intent linked to this payment');
    }

    const intent = await this.stripeService.getPaymentIntent(intentId);
    if (intent.status !== 'succeeded') {
      throw new BadRequestException(`Payment not completed (status: ${intent.status})`);
    }
    const mismatch = stripeIntentMismatch(intent, payment);
    if (mismatch) {
      this.logger.warn(`Stripe intent ${intentId} rejected for payment ${payment.id}: ${mismatch}`);
      throw new BadRequestException('PAYMENT_VERIFICATION_FAILED');
    }

    await this.markPaymentCompleted(payment.id, intentId);
    const updated = await this.prisma.payment.findUnique({ where: { id: paymentId } });
    return this.toMobilePayment(updated!);
  }

  /** Captures only the server-stored order and checks the captured amount. */
  async capturePayPalOrder(
    userId: string,
    paymentId: string,
    paypalOrderId?: string,
  ): Promise<MobilePaymentRecord> {
    const payment = await this.assertPaymentOwner(paymentId, userId);

    if (SETTLED_PAYMENT_STATUSES.includes(payment.status)) {
      return this.toMobilePayment(payment);
    }

    const orderId = payment.paypalOrderId;
    if (!orderId) {
      throw new BadRequestException('No PayPal order linked to this payment');
    }
    if (paypalOrderId !== undefined && paypalOrderId !== orderId) {
      throw new BadRequestException('PayPal order does not match this payment');
    }

    const captured = await this.paypalService.captureOrder(orderId);
    const mismatch = paypalCaptureMismatch(captured, payment);
    if (mismatch) {
      await this.flagVerificationFailure(payment.id, `PayPal order ${orderId}`, mismatch);
      throw new BadRequestException('PAYMENT_VERIFICATION_FAILED');
    }

    await this.markPaymentCompleted(payment.id, orderId, {
      paypalCaptureId: PayPalService.extractCapture(captured)?.id,
    });

    const updated = await this.prisma.payment.findUnique({ where: { id: paymentId } });
    return this.toMobilePayment(updated!);
  }

  async listByUserId(userId: string): Promise<MobilePaymentRecord[]> {
    const payments = await this.paymentService.findByUserId(userId);
    return payments.map((p) => this.toMobilePayment(p));
  }

  /**
   * Stripe payment_intent.succeeded (signature-verified payload). The intent
   * is matched by its unique id, or by metadata.paymentId for an intent the
   * payment no longer references (a newer intent was created before this one
   * was paid). Amount, currency and metadata must match the payment.
   */
  async markPaymentCompletedFromStripeIntent(intent: {
    id: string;
    status?: string | null;
    amount_received?: number | null;
    currency?: string | null;
    metadata?: Record<string, string> | null;
  }): Promise<void> {
    const payment =
      (await this.prisma.payment.findUnique({ where: { stripePaymentIntentId: intent.id } })) ??
      (intent.metadata?.paymentId
        ? await this.prisma.payment.findUnique({ where: { id: intent.metadata.paymentId } })
        : null);
    if (!payment || SETTLED_PAYMENT_STATUSES.includes(payment.status)) {
      return;
    }

    const mismatch = stripeIntentMismatch(intent, payment);
    if (mismatch) {
      await this.flagVerificationFailure(payment.id, `Stripe intent ${intent.id}`, mismatch);
      return;
    }

    await this.markPaymentCompleted(payment.id, intent.id, { stripePaymentIntentId: intent.id });
  }

  /** PayPal CHECKOUT.ORDER.APPROVED (signature-verified). */
  async markPaymentCompletedFromPayPalOrder(orderId: string): Promise<void> {
    const payment = await this.prisma.payment.findUnique({
      where: { paypalOrderId: orderId },
    });
    if (!payment || SETTLED_PAYMENT_STATUSES.includes(payment.status)) {
      return;
    }

    let order: unknown;
    try {
      order = await this.paypalService.captureOrder(orderId);
    } catch (error) {
      order = await this.paypalService.getOrder(orderId);
      if (PayPalService.extractCapture(order)?.status !== 'COMPLETED') {
        throw error;
      }
    }

    const mismatch = paypalCaptureMismatch(order, payment);
    if (mismatch) {
      await this.flagVerificationFailure(payment.id, `PayPal order ${orderId}`, mismatch);
      return;
    }

    await this.markPaymentCompleted(payment.id, orderId, {
      paypalCaptureId: PayPalService.extractCapture(order)?.id,
    });
  }

  /**
   * Conditional transition to COMPLETED: only from a non-settled status, so a
   * late or duplicate success event never resets a refunded payment and the
   * user is notified once.
   */
  private async markPaymentCompleted(
    paymentId: string,
    transactionId: string,
    extra?: { paypalCaptureId?: string; stripePaymentIntentId?: string },
  ): Promise<void> {
    const result = await this.prisma.payment.updateMany({
      where: { id: paymentId, status: { notIn: SETTLED_PAYMENT_STATUSES } },
      data: {
        status: 'COMPLETED',
        transactionId,
        completedAt: new Date(),
        failureReason: null,
        ...(extra?.paypalCaptureId ? { paypalCaptureId: extra.paypalCaptureId } : {}),
        ...(extra?.stripePaymentIntentId ? { stripePaymentIntentId: extra.stripePaymentIntentId } : {}),
      },
    });
    if (result.count !== 1) return;

    const payment = await this.prisma.payment.findUniqueOrThrow({ where: { id: paymentId } });
    await this.mobileNotificationService.notifyUser(payment.userId, {
      type: 'PAYMENT_SUCCESS',
      title: 'Zahlung erfolgreich',
      message: `Ihre Zahlung über ${payment.amount} ${payment.currency} wurde bestätigt.`,
      data: { paymentId: payment.id },
    });
  }

  /** Leaves the payment PENDING, records why, and logs ids only (escalate to finance). */
  private async flagVerificationFailure(paymentId: string, source: string, reason: string): Promise<void> {
    this.logger.error(`${source} does not match payment ${paymentId}: ${reason}; not completed`);
    await this.prisma.payment.updateMany({
      where: { id: paymentId, status: { notIn: SETTLED_PAYMENT_STATUSES } },
      data: { failureReason: `PROVIDER_${reason}` },
    });
  }

  private assertPending(status: string): void {
    if (status !== 'PENDING') {
      throw new BadRequestException('PAYMENT_NOT_PENDING');
    }
  }

  private async assertPaymentOwner(paymentId: string, userId: string) {
    const payment = await this.prisma.payment.findUnique({ where: { id: paymentId } });
    if (!payment || payment.userId !== userId) {
      throw new ForbiddenException('Payment not found');
    }
    return payment;
  }

  private normalizeLineItems(
    items?: Array<{
      productId: string;
      name: string;
      quantity: number;
      unitPrice: number;
    }>,
  ): MobilePaymentLineItem[] {
    if (!items?.length) return [];
    return items
      .map((item) => ({
        productId: String(item.productId ?? '').trim(),
        name: String(item.name ?? '').trim(),
        quantity: Math.max(1, Math.floor(Number(item.quantity) || 0)),
        unitPrice: Math.round((Number(item.unitPrice) || 0) * 100) / 100,
      }))
      .filter((item) => item.productId && item.name && item.unitPrice >= 0);
  }

  private parseLineItems(raw: unknown): MobilePaymentLineItem[] | null {
    if (!Array.isArray(raw)) return null;
    const items = this.normalizeLineItems(
      raw as Array<{
        productId: string;
        name: string;
        quantity: number;
        unitPrice: number;
      }>,
    );
    return items.length ? items : null;
  }

  private toMobilePayment(payment: {
    id: string;
    userId: string;
    amount: number;
    currency: string;
    method: string;
    status: string;
    description?: string | null;
    lineItems?: unknown;
    transactionId?: string | null;
    rapidTestId?: string | null;
    stripePaymentIntentId?: string | null;
    paypalOrderId?: string | null;
    createdAt: Date;
    updatedAt: Date;
    completedAt?: Date | null;
    failureReason?: string | null;
    refundedAmountCents?: number | null;
  }): MobilePaymentRecord {
    const refundedAmountCents = payment.refundedAmountCents ?? 0;
    return {
      id: payment.id,
      userId: payment.userId,
      amount: payment.amount,
      currency: payment.currency,
      method: payment.method,
      status: payment.status,
      description: payment.description,
      lineItems: this.parseLineItems(payment.lineItems),
      transactionId: payment.transactionId,
      rapidTestId: payment.rapidTestId,
      stripePaymentIntentId: payment.stripePaymentIntentId,
      paypalOrderId: payment.paypalOrderId,
      createdAt: payment.createdAt.toISOString(),
      updatedAt: payment.updatedAt.toISOString(),
      completedAt: payment.completedAt?.toISOString() ?? null,
      failureReason: payment.failureReason,
      refundedAmountCents,
      refundedAmount: refundedAmountCents / 100,
    };
  }
}
