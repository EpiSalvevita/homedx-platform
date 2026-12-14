import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { PaymentService } from './payment.service';
import { StripeService } from './stripe.service';
import { PayPalService } from './paypal.service';
import { PrismaService } from './prisma.service';
import { MobileNotificationService } from './mobile-notification.service';
import { withActiveUsers } from '../utils/user-lock';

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
}

@Injectable()
export class MobilePaymentService {
  private static readonly DEFAULT_CURRENCY = 'EUR';
  private readonly logger = new Logger(MobilePaymentService.name);

  constructor(
    private readonly paymentService: PaymentService,
    private readonly stripeService: StripeService,
    private readonly paypalService: PayPalService,
    private readonly prisma: PrismaService,
    private readonly mobileNotificationService: MobileNotificationService,
  ) {}

  getPaymentAmount() {
    return {
      amount: 29.99,
      reducedAmount: 24.99,
      discount: 5.0,
      discountType: 'percentage',
    };
  }

  private getServerChargeAmount(): number {
    const pricing = this.getPaymentAmount();
    return pricing.reducedAmount ?? pricing.amount;
  }

  async createPayment(
    userId: string,
    body: {
      paymentMethod?: string;
      rapidTestId?: string;
      items?: Array<{
        productId: string;
        name: string;
        quantity: number;
        unitPrice: number;
      }>;
    },
  ): Promise<MobilePaymentRecord> {
    const lineItems = this.normalizeLineItems(body.items);
    const amount = lineItems.length
      ? this.amountFromLineItems(lineItems)
      : this.getServerChargeAmount();

    if (amount <= 0) {
      throw new BadRequestException('Ungültiger Betrag');
    }

    const description = lineItems.length
      ? lineItems.map((i) => `${i.quantity}× ${i.name}`).join(', ')
      : undefined;

    // Under the user's lock: no new payment for an account being deleted.
    const payment = await withActiveUsers(this.prisma, userId, (tx) => this.paymentService.create({
      userId,
      amount,
      currency: MobilePaymentService.DEFAULT_CURRENCY,
      paymentMethod: body.paymentMethod ?? 'CREDIT_CARD',
      rapidTestId: body.rapidTestId,
      description,
      lineItems: lineItems.length ? lineItems : undefined,
    }, tx));
    return this.toMobilePayment(payment);
  }

  async getPayment(userId: string, paymentId: string): Promise<MobilePaymentRecord> {
    await this.assertPaymentOwner(paymentId, userId);
    const payment = await this.prisma.payment.findUnique({ where: { id: paymentId } });
    if (!payment) {
      throw new NotFoundException('Payment not found');
    }
    return this.toMobilePayment(payment);
  }

  /**
   * Before any provider call: the payment belongs to the caller, the owner's
   * account is not deleted and the payment is not CANCELLED (account deletion
   * cancels PENDING payments).
   */
  private async assertPayable(paymentId: string, userId: string) {
    const payment = await this.assertPaymentOwner(paymentId, userId);
    const owner = await this.prisma.user.findUnique({
      where: { id: payment.userId },
      select: { deletedAt: true, status: true },
    });
    if (!owner || owner.deletedAt || owner.status !== 'ACTIVE') {
      throw new ForbiddenException('User account is not active');
    }
    if (payment.status === 'CANCELLED') {
      throw new BadRequestException('Payment was cancelled');
    }
    return payment;
  }

  /** Stores a provider reference only while the payment is PENDING and the owner not deleted. */
  private async setProviderReference(
    paymentId: string,
    data: { stripePaymentIntentId?: string; paypalOrderId?: string },
  ): Promise<void> {
    const result = await this.prisma.payment.updateMany({
      where: { id: paymentId, status: 'PENDING', user: { is: { deletedAt: null } } },
      data,
    });
    if (result.count !== 1) {
      this.logger.error(
        `Provider reference not stored, payment no longer PENDING paymentId=${paymentId}; cancel the provider object if it was created`,
      );
      throw new BadRequestException('Payment is no longer payable');
    }
  }

  async createStripePaymentIntent(
    userId: string,
    body: { paymentId: string },
  ): Promise<{ clientSecret: string; paymentIntentId: string }> {
    const payment = await this.assertPayable(body.paymentId, userId);

    const { clientSecret, paymentIntentId } = await this.stripeService.createPaymentIntent(
      payment.amount,
      payment.currency,
      { paymentId: body.paymentId },
    );

    await this.setProviderReference(body.paymentId, { stripePaymentIntentId: paymentIntentId });

    return { clientSecret, paymentIntentId };
  }

  async createPayPalOrder(
    userId: string,
    body: {
      paymentId?: string;
      returnUrl?: string;
      cancelUrl?: string;
    },
  ): Promise<{ orderId: string; approvalUrl: string }> {
    let amount = this.getServerChargeAmount();
    let currency = MobilePaymentService.DEFAULT_CURRENCY;

    if (body.paymentId) {
      const payment = await this.assertPayable(body.paymentId, userId);
      amount = payment.amount;
      currency = payment.currency;
    }

    const order = await this.paypalService.createOrder(
      amount,
      currency,
      body.returnUrl,
      body.cancelUrl,
      body.paymentId ? { paymentId: body.paymentId } : undefined,
    );

    if (body.paymentId) {
      await this.setProviderReference(body.paymentId, { paypalOrderId: order.orderId });
    }

    return order;
  }

  async updatePayment(
    userId: string,
    body: {
      paymentId: string;
      paymentIntentId?: string;
      paypalOrderId?: string;
    },
  ): Promise<MobilePaymentRecord> {
    await this.assertPayable(body.paymentId, userId);

    const refs: { stripePaymentIntentId?: string; paypalOrderId?: string } = {};
    if (body.paymentIntentId !== undefined) refs.stripePaymentIntentId = body.paymentIntentId;
    if (body.paypalOrderId !== undefined) refs.paypalOrderId = body.paypalOrderId;
    if (Object.keys(refs).length > 0) {
      await this.setProviderReference(body.paymentId, refs);
    }
    const payment = await this.paymentService.findOne(body.paymentId);

    return this.toMobilePayment(payment);
  }

  async confirmStripePayment(userId: string, paymentId: string): Promise<MobilePaymentRecord> {
    const payment = await this.assertPaymentOwner(paymentId, userId);

    if (payment.status === 'COMPLETED') {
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

    await this.markPaymentCompleted(payment.id, payment.userId, intentId);
    const updated = await this.prisma.payment.findUnique({ where: { id: paymentId } });
    return this.toMobilePayment(updated!);
  }

  async capturePayPalOrder(
    userId: string,
    paymentId: string,
    paypalOrderId?: string,
  ): Promise<MobilePaymentRecord> {
    const payment = await this.assertPayable(paymentId, userId);

    if (payment.status === 'COMPLETED') {
      return this.toMobilePayment(payment);
    }

    const orderId = paypalOrderId ?? payment.paypalOrderId;
    if (!orderId) {
      throw new BadRequestException('No PayPal order linked to this payment');
    }

    if (payment.paypalOrderId && payment.paypalOrderId !== orderId) {
      throw new BadRequestException('PayPal order does not match this payment');
    }

    await this.paypalService.captureOrder(orderId);
    await this.markPaymentCompleted(payment.id, payment.userId, orderId);

    const updated = await this.prisma.payment.findUnique({ where: { id: paymentId } });
    return this.toMobilePayment(updated!);
  }

  async listByUserId(userId: string): Promise<MobilePaymentRecord[]> {
    const payments = await this.paymentService.findByUserId(userId);
    return payments.map((p) => this.toMobilePayment(p));
  }

  async markPaymentCompletedFromStripeIntent(paymentIntentId: string): Promise<void> {
    const payment = await this.prisma.payment.findFirst({
      where: { stripePaymentIntentId: paymentIntentId },
    });

    if (payment) {
      if (payment.status === 'COMPLETED') {
        return;
      }
      if (this.refuseCancelled(payment, paymentIntentId)) return;
      await this.markPaymentCompleted(payment.id, payment.userId, paymentIntentId);
      return;
    }

    const intent = await this.stripeService.getPaymentIntent(paymentIntentId);
    const paymentId = intent.metadata?.paymentId;
    if (!paymentId) {
      return;
    }

    const linked = await this.prisma.payment.findUnique({ where: { id: paymentId } });
    if (!linked || linked.status === 'COMPLETED') {
      return;
    }
    if (this.refuseCancelled(linked, paymentIntentId)) return;

    // Same conditional completion as every other path (never flips CANCELLED).
    await this.markPaymentCompleted(linked.id, linked.userId, paymentIntentId, {
      stripePaymentIntentId: paymentIntentId,
    });
  }

  async markPaymentCompletedFromPayPalOrder(orderId: string): Promise<void> {
    const payment = await this.prisma.payment.findFirst({
      where: { paypalOrderId: orderId },
    });
    if (!payment || payment.status === 'COMPLETED') {
      return;
    }
    // Do not capture money for a payment cancelled by an account deletion.
    if (this.refuseCancelled(payment, orderId)) return;

    try {
      await this.paypalService.captureOrder(orderId);
    } catch (error) {
      const order = await this.paypalService.getOrder(orderId);
      const captureStatus = order?.purchase_units?.[0]?.payments?.captures?.[0]?.status;
      if (captureStatus !== 'COMPLETED') {
        throw error;
      }
    }

    await this.markPaymentCompleted(payment.id, payment.userId, orderId);
  }

  private async markPaymentCompleted(
    paymentId: string,
    userId: string,
    transactionId: string,
    extra: { stripePaymentIntentId?: string } = {},
  ): Promise<void> {
    // Conditional: a payment cancelled in the meantime (account deletion) is
    // never flipped to COMPLETED.
    const updated = await this.prisma.payment.updateMany({
      where: { id: paymentId, status: { not: 'CANCELLED' } },
      data: {
        status: 'COMPLETED',
        transactionId,
        completedAt: new Date(),
        ...extra,
      },
    });
    if (updated.count !== 1) {
      this.logger.error(
        `Completion refused for CANCELLED payment paymentId=${paymentId} ref=${transactionId}; check provider and refund manually if captured`,
      );
      return;
    }
    const payment = await this.prisma.payment.findUniqueOrThrow({ where: { id: paymentId } });

    await this.mobileNotificationService.notifyUser(userId, {
      type: 'PAYMENT_SUCCESS',
      title: 'Zahlung erfolgreich',
      message: `Ihre Zahlung über ${payment.amount} ${payment.currency} wurde bestätigt.`,
      data: { paymentId: payment.id },
    });
  }

  /**
   * A CANCELLED payment (e.g. cancelled by an account deletion) is never
   * completed by a late webhook. If the provider already took the money this
   * needs a manual refund, so it is logged as an error (ids only).
   */
  private refuseCancelled(
    payment: { id: string; status: string; failureReason: string | null },
    providerRef: string,
  ): boolean {
    if (payment.status !== 'CANCELLED') return false;
    this.logger.error(
      `Late provider confirmation for CANCELLED payment ignored paymentId=${payment.id} reason=${payment.failureReason ?? 'n/a'} ref=${providerRef}; check provider and refund manually if captured`,
    );
    return true;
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

  private amountFromLineItems(items: MobilePaymentLineItem[]): number {
    const total = items.reduce(
      (sum, item) => sum + item.quantity * item.unitPrice,
      0,
    );
    return Math.round(total * 100) / 100;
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
  }): MobilePaymentRecord {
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
    };
  }
}
