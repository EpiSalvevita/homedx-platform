import { BadRequestException, ForbiddenException, Injectable, Logger } from '@nestjs/common';
import { PaymentService } from './payment.service';
import { StripeService } from './stripe.service';
import { PayPalService } from './paypal.service';
import { PrismaService } from './prisma.service';
import { MobileNotificationService } from './mobile-notification.service';
import { ProductService } from './product.service';
import { describeProviderError } from '../utils/provider-error.util';
import {
  lockPayment,
  paypalCaptureFieldsMismatch,
  paypalCaptureMismatch,
  recomputeRefundState,
  SETTLED_PAYMENT_STATUSES,
  stripeIntentMismatch,
} from './payment-guards';

/** failureReason values that block new charge attempts until finance resolves them. */
const BLOCKING_FAILURE_REASONS = ['PROVIDER_REFUNDED_WHILE_PENDING', 'PROVIDER_DISPUTED'];
/** Distinct alerts kept in Payment.providerAlert (older ones remain in the error log). */
const PROVIDER_ALERT_LIMIT = 10;
/** Bind condition matching assertChargeable, re-checked atomically at write time. */
const CHARGEABLE_WHERE = (id: string) => ({
  id,
  status: 'PENDING' as const,
  paypalCaptureId: null,
  providerAlert: null,
  OR: [{ failureReason: null }, { failureReason: { notIn: BLOCKING_FAILURE_REASONS } }],
});

/** Redirect targets accepted for PayPal orders when PAYPAL_REDIRECT_URL_ALLOWLIST is unset. */
const DEFAULT_PAYPAL_REDIRECT_ALLOWLIST = ['https://homedx.app/paypal/'];

/** Outcome of a completion attempt. BLOCKED: refunded or disputed at the provider, left unsettled. */
type CompletionOutcome = 'COMPLETED' | 'ALREADY_SETTLED' | 'BLOCKED';

/** Stripe intent fields read on completion (subset of Stripe.PaymentIntent). */
interface StripeIntentLike {
  id: string;
  status?: string | null;
  amount_received?: number | null;
  currency?: string | null;
  metadata?: Record<string, string> | null;
  latest_charge?: string | { id: string; amount_refunded?: number | null; disputed?: boolean | null } | null;
}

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
    this.assertChargeable(payment);

    const { clientSecret, paymentIntentId } = await this.stripeService.createPaymentIntent(
      payment.amount,
      payment.currency,
      { paymentId: payment.id },
    );

    const bound = await this.prisma.payment.updateMany({
      where: CHARGEABLE_WHERE(payment.id),
      data: { stripePaymentIntentId: paymentIntentId },
    });
    if (bound.count !== 1) {
      throw new BadRequestException('PAYMENT_NOT_PENDING');
    }

    // The payment now points at the new intent; the previous one must not be
    // payable any more. If it already succeeded, cancel fails and its
    // payment_intent.succeeded webhook still completes the payment (matched by
    // metadata.paymentId).
    const previous = payment.stripePaymentIntentId;
    if (previous && previous !== paymentIntentId) {
      try {
        await this.stripeService.cancelPaymentIntent(previous);
      } catch (error) {
        this.logger.warn(`Previous Stripe intent ${previous} of payment ${payment.id} not cancelled: ${describeProviderError(error)}`);
      }
    }

    return { clientSecret, paymentIntentId };
  }

  /**
   * Creates a PayPal order bound to a payment (custom_id = payment id). Without
   * paymentId the user's latest unbound rapid-test-fee PayPal payment is reused,
   * or a new one is created (and deleted again if PayPal rejects the order), so
   * no order is ever unbound and failed attempts leave no PENDING orphans.
   */
  async createPayPalOrder(
    userId: string,
    body: {
      paymentId?: string;
      returnUrl?: string;
      cancelUrl?: string;
    },
  ): Promise<{ orderId: string; approvalUrl: string; paymentId: string }> {
    const returnUrl = this.assertRedirectUrl(body.returnUrl);
    const cancelUrl = this.assertRedirectUrl(body.cancelUrl);

    let createdHere = false;
    let payment = body.paymentId ? await this.assertPaymentOwner(body.paymentId, userId) : null;
    if (!payment) {
      payment = await this.findReusableFeePayment(userId);
      if (!payment) {
        const created = await this.createPayment(userId, { paymentMethod: 'PAYPAL' });
        payment = await this.prisma.payment.findUniqueOrThrow({ where: { id: created.id } });
        createdHere = true;
      }
    }
    this.assertChargeable(payment);

    let order: { orderId: string; approvalUrl: string };
    try {
      order = await this.paypalService.createOrder(
        payment.amount,
        payment.currency,
        returnUrl,
        cancelUrl,
        { paymentId: payment.id },
      );
    } catch (error) {
      if (createdHere) {
        await this.prisma.payment.deleteMany({
          where: { id: payment.id, status: 'PENDING', paypalOrderId: null, stripePaymentIntentId: null },
        });
      }
      throw error;
    }

    const bound = await this.prisma.payment.updateMany({
      where: CHARGEABLE_WHERE(payment.id),
      // createOrder always sets custom_id = payment id, so captures must carry it.
      data: { paypalOrderId: order.orderId, paypalCustomIdSet: true },
    });
    if (bound.count !== 1) {
      throw new BadRequestException('PAYMENT_NOT_PENDING');
    }

    return { ...order, paymentId: payment.id };
  }

  /** Latest PENDING rapid-test-fee PayPal payment of the user that has no provider id yet. */
  private async findReusableFeePayment(userId: string) {
    const { amount, currency } = await this.getServerCharge();
    const candidates = await this.prisma.payment.findMany({
      where: {
        userId,
        status: 'PENDING',
        method: 'PAYPAL',
        rapidTestId: null,
        paypalOrderId: null,
        stripePaymentIntentId: null,
        amount,
        currency,
      },
      orderBy: { createdAt: 'desc' },
      take: 5,
    });
    return candidates.find((p) => !p.lineItems) ?? null;
  }

  /**
   * returnUrl / cancelUrl must match PAYPAL_REDIRECT_URL_ALLOWLIST (comma
   * separated; an entry ending in "/" is a prefix, otherwise an exact URL).
   * Stops the API from being used to send payers to arbitrary sites.
   */
  private assertRedirectUrl(url: string | undefined): string | undefined {
    if (url === undefined) return undefined;
    const configured = (process.env.PAYPAL_REDIRECT_URL_ALLOWLIST ?? '')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    const allowlist = configured.length ? configured : DEFAULT_PAYPAL_REDIRECT_ALLOWLIST;
    let href: string;
    try {
      href = new URL(url).href;
    } catch {
      throw new BadRequestException('REDIRECT_URL_NOT_ALLOWED');
    }
    if (!allowlist.some((entry) => href === entry || (entry.endsWith('/') && href.startsWith(entry)))) {
      throw new BadRequestException('REDIRECT_URL_NOT_ALLOWED');
    }
    // Forward the normalised URL that was checked, not the raw input.
    return href;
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

    const charge = await this.stripeChargeState(intent);
    const outcome = await this.markPaymentCompleted(payment.id, intentId, undefined, charge);
    if (outcome === 'BLOCKED') {
      throw new BadRequestException('PAYMENT_VERIFICATION_FAILED');
    }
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

    const order = await this.captureOrFetchOrder(orderId);
    const outcome = await this.applyPayPalOrder(payment, orderId, order);
    if (outcome === 'MISMATCH' || outcome === 'BLOCKED') {
      throw new BadRequestException('PAYMENT_VERIFICATION_FAILED');
    }
    // CAPTURE_PENDING: the payment stays PENDING until PAYMENT.CAPTURE.COMPLETED.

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
  async markPaymentCompletedFromStripeIntent(intent: StripeIntentLike): Promise<void> {
    const payment =
      (await this.prisma.payment.findUnique({ where: { stripePaymentIntentId: intent.id } })) ??
      (intent.metadata?.paymentId
        ? await this.prisma.payment.findUnique({ where: { id: intent.metadata.paymentId } })
        : null);
    if (!payment) {
      return;
    }
    if (SETTLED_PAYMENT_STATUSES.includes(payment.status)) {
      if (intent.status === 'succeeded' && payment.transactionId && payment.transactionId !== intent.id) {
        // Two intents of one payment both succeeded: the payer was charged twice.
        await this.recordProviderAlert(payment.id, `DUPLICATE_CAPTURE:${intent.id}`);
      }
      return;
    }

    const mismatch = stripeIntentMismatch(intent, payment);
    if (mismatch) {
      await this.flagVerificationFailure(payment.id, `Stripe intent ${intent.id}`, mismatch);
      return;
    }

    const charge = await this.stripeChargeState(intent);
    await this.markPaymentCompleted(payment.id, intent.id, { stripePaymentIntentId: intent.id }, charge);
  }

  /** PayPal CHECKOUT.ORDER.APPROVED (signature-verified). */
  async markPaymentCompletedFromPayPalOrder(orderId: string): Promise<void> {
    const payment = await this.prisma.payment.findUnique({
      where: { paypalOrderId: orderId },
    });
    if (!payment || SETTLED_PAYMENT_STATUSES.includes(payment.status)) {
      return;
    }
    const order = await this.captureOrFetchOrder(orderId);
    await this.applyPayPalOrder(payment, orderId, order);
  }

  /**
   * PayPal PAYMENT.CAPTURE.COMPLETED (signature-verified; resource is the
   * capture). Completes a payment whose capture was PENDING at capture time.
   * The capture must belong to the payment's stored order and carry its
   * custom_id, amount and currency.
   */
  async completeFromPayPalCapture(resource: Record<string, unknown>): Promise<void> {
    let capture = PayPalService.captureFromResource(resource);
    if (!capture.id) return;
    if (!capture.orderId) {
      // No order link in the payload: read the capture from PayPal (trusted).
      capture = await this.paypalService.getCapture(capture.id);
    }
    const payment =
      (await this.prisma.payment.findUnique({ where: { paypalCaptureId: capture.id! } })) ??
      (capture.orderId ? await this.prisma.payment.findUnique({ where: { paypalOrderId: capture.orderId } }) : null);
    if (!payment) {
      // A completed capture we cannot bind (e.g. an order replaced before it
      // was paid): the payer was charged. Alert on the payment it names.
      const owner = capture.customId
        ? await this.prisma.payment.findUnique({ where: { id: capture.customId } })
        : null;
      if (owner) {
        await this.recordProviderAlert(owner.id, `DUPLICATE_CAPTURE:${capture.id}`);
      } else {
        this.logger.error(`PayPal capture ${capture.id}: completed but matches no payment; finance review required`);
      }
      return;
    }
    if (SETTLED_PAYMENT_STATUSES.includes(payment.status)) {
      if (payment.paypalCaptureId !== capture.id || payment.transactionId !== capture.orderId) {
        // Settled by another capture or another provider: a second charge.
        await this.recordProviderAlert(payment.id, `DUPLICATE_CAPTURE:${capture.id}`);
      }
      return;
    }

    const source = `PayPal capture ${capture.id}`;
    if (!payment.paypalOrderId || payment.paypalOrderId !== capture.orderId) {
      await this.flagVerificationFailure(payment.id, source, 'ORDER_MISMATCH');
      return;
    }
    if (payment.paypalCaptureId && payment.paypalCaptureId !== capture.id) {
      await this.flagVerificationFailure(payment.id, source, 'CAPTURE_MISMATCH');
      return;
    }
    const mismatch = paypalCaptureFieldsMismatch(capture, payment);
    if (mismatch) {
      await this.flagVerificationFailure(payment.id, source, mismatch);
      return;
    }
    await this.markPaymentCompleted(payment.id, payment.paypalOrderId, { paypalCaptureId: capture.id });
  }

  /**
   * PayPal PAYMENT.CAPTURE.DENIED (resource: capture) and
   * PAYMENT.CAPTURE.REVERSED (resource: the reversal, linked to the capture).
   * Record and alert only: the payment status is not changed automatically;
   * finance decides (see PAYMENT_INTEGRATION.md).
   */
  async flagPayPalCaptureEvent(resource: Record<string, unknown>, event: 'DENIED' | 'REVERSED'): Promise<void> {
    const parsed = PayPalService.captureFromResource(resource);
    const captureId = event === 'REVERSED' ? (PayPalService.captureIdFromLinks(resource.links) ?? parsed.id) : parsed.id;
    const payment =
      (captureId ? await this.prisma.payment.findUnique({ where: { paypalCaptureId: captureId } }) : null) ??
      (parsed.orderId ? await this.prisma.payment.findUnique({ where: { paypalOrderId: parsed.orderId } }) : null);
    if (!payment) {
      this.logger.warn(`PayPal capture ${captureId ?? 'unknown'} ${event}: no payment`);
      return;
    }
    await this.recordProviderAlert(payment.id, `PAYPAL_CAPTURE_${event}`);
  }

  /**
   * Stripe charge.dispute.created / charge.dispute.closed. Record and alert
   * only (providerAlert = STRIPE_DISPUTE_<status>); no automatic status change.
   */
  async recordStripeDispute(dispute: {
    id: string;
    status?: string | null;
    payment_intent?: string | { id: string } | null;
  }): Promise<void> {
    const intentId = typeof dispute.payment_intent === 'string' ? dispute.payment_intent : dispute.payment_intent?.id;
    const payment = intentId
      ? await this.prisma.payment.findUnique({ where: { stripePaymentIntentId: intentId } })
      : null;
    if (!payment) {
      this.logger.warn(`Stripe dispute ${dispute.id}: no payment`);
      return;
    }
    const status = (dispute.status ?? 'unknown').replace(/[^a-z_]/gi, '').toUpperCase();
    await this.recordProviderAlert(payment.id, `STRIPE_DISPUTE_${status}`);
  }

  /**
   * Captures the stored order. If that fails (e.g. 422 ORDER_ALREADY_CAPTURED
   * because the webhook or a second tap captured it first), the order is read
   * back and used when it carries a capture.
   */
  private async captureOrFetchOrder(orderId: string): Promise<unknown> {
    try {
      return await this.paypalService.captureOrder(orderId);
    } catch (error) {
      const order = await this.paypalService.getOrder(orderId);
      if (!PayPalService.extractCapture(order)) {
        throw error;
      }
      return order;
    }
  }

  /**
   * Applies a captured or fetched PayPal order to the payment. A PENDING
   * capture (e.g. eCheck, review) keeps the payment PENDING and stores the
   * capture id so PAYMENT.CAPTURE.COMPLETED can complete it later.
   */
  private async applyPayPalOrder(
    payment: { id: string; amount: number; currency: string; paypalCustomIdSet?: boolean },
    orderId: string,
    order: unknown,
  ): Promise<CompletionOutcome | 'CAPTURE_PENDING' | 'MISMATCH'> {
    const capture = PayPalService.extractCapture(order);
    if (capture?.status === 'PENDING') {
      if (capture.id) {
        await this.prisma.payment.updateMany({
          where: { id: payment.id, paypalCaptureId: null, status: { notIn: SETTLED_PAYMENT_STATUSES } },
          data: { paypalCaptureId: capture.id },
        });
      }
      this.logger.log(`PayPal order ${orderId}: capture pending; payment ${payment.id} stays PENDING`);
      return 'CAPTURE_PENDING';
    }
    const mismatch = paypalCaptureMismatch(order, payment);
    if (mismatch) {
      await this.flagVerificationFailure(payment.id, `PayPal order ${orderId}`, mismatch);
      return 'MISMATCH';
    }
    return this.markPaymentCompleted(payment.id, orderId, { paypalCaptureId: capture?.id });
  }

  /** amount_refunded / disputed of the intent's latest charge (fetched when not expanded). */
  private async stripeChargeState(intent: StripeIntentLike): Promise<{ refundedCents: number; disputed: boolean }> {
    const latest = intent.latest_charge;
    if (!latest) return { refundedCents: 0, disputed: false };
    const charge = typeof latest === 'string' ? await this.stripeService.getCharge(latest) : latest;
    return { refundedCents: charge.amount_refunded ?? 0, disputed: !!charge.disputed };
  }

  /**
   * Transition to COMPLETED under the payment row lock, only from a
   * non-settled status, so a late or duplicate success event never resets a
   * refunded payment and the user is notified once.
   *
   * Completion is refused (payment left unsettled, failureReason set, alert
   * logged) when the payment was refunded before its success event arrived:
   * a PENDING or SUCCEEDED Refund row exists, or the Stripe charge reports
   * amount_refunded > 0. Stripe keeps intent.status and amount_received
   * unchanged after a refund, so the intent alone cannot show this.
   */
  private async markPaymentCompleted(
    paymentId: string,
    transactionId: string,
    extra?: { paypalCaptureId?: string; stripePaymentIntentId?: string },
    provider?: { refundedCents: number; disputed: boolean },
  ): Promise<CompletionOutcome> {
    const outcome = await this.prisma.$transaction(async (tx): Promise<CompletionOutcome> => {
      await lockPayment(tx, paymentId);
      const current = await tx.payment.findUniqueOrThrow({ where: { id: paymentId } });
      if (SETTLED_PAYMENT_STATUSES.includes(current.status)) return 'ALREADY_SETTLED';

      const refunds = await tx.refund.count({
        where: { paymentId, status: { in: ['PENDING', 'SUCCEEDED'] } },
      });
      const blocked =
        refunds > 0 || (provider?.refundedCents ?? 0) > 0
          ? 'REFUNDED_WHILE_PENDING'
          : provider?.disputed
            ? 'DISPUTED'
            : null;
      if (blocked) {
        this.logger.error(`Payment ${paymentId}: ${blocked} at the provider; not completed`);
        await tx.payment.update({ where: { id: paymentId }, data: { failureReason: `PROVIDER_${blocked}` } });
        return 'BLOCKED';
      }

      await tx.payment.update({
        where: { id: paymentId },
        data: {
          status: 'COMPLETED',
          transactionId,
          completedAt: new Date(),
          providerVerifiedAt: new Date(),
          failureReason: null,
          ...(extra?.paypalCaptureId ? { paypalCaptureId: extra.paypalCaptureId } : {}),
          ...(extra?.stripePaymentIntentId ? { stripePaymentIntentId: extra.stripePaymentIntentId } : {}),
        },
      });
      await recomputeRefundState(tx, paymentId, this.logger);
      return 'COMPLETED';
    });
    if (outcome !== 'COMPLETED') return outcome;

    const payment = await this.prisma.payment.findUniqueOrThrow({ where: { id: paymentId } });
    await this.mobileNotificationService.notifyUser(payment.userId, {
      type: 'PAYMENT_SUCCESS',
      title: 'Zahlung erfolgreich',
      message: `Ihre Zahlung über ${payment.amount} ${payment.currency} wurde bestätigt.`,
      data: { paymentId: payment.id },
    });
    return outcome;
  }

  /**
   * Stores a provider alert for finance review and logs ids only. Never
   * changes the status. providerAlert keeps the last PROVIDER_ALERT_LIMIT
   * distinct alerts, ";"-separated, under the payment lock; the error log
   * holds the full history.
   */
  private async recordProviderAlert(paymentId: string, alert: string): Promise<void> {
    this.logger.error(`Payment ${paymentId}: provider alert ${alert}; finance review required`);
    await this.prisma.$transaction(async (tx) => {
      await lockPayment(tx, paymentId);
      const current = await tx.payment.findUnique({ where: { id: paymentId }, select: { providerAlert: true } });
      const alerts = (current?.providerAlert ?? '').split(';').filter((a) => a && a !== alert);
      alerts.push(alert);
      await tx.payment.update({
        where: { id: paymentId },
        data: { providerAlert: alerts.slice(-PROVIDER_ALERT_LIMIT).join(';') },
      });
    });
  }

  /**
   * A new intent or order may be created only for a PENDING payment that has
   * no capture in flight and is not blocked: a payment refunded or disputed
   * before completion, or carrying a provider alert, must not be charged again
   * until finance has resolved it.
   */
  private assertChargeable(payment: {
    status: string;
    paypalCaptureId?: string | null;
    failureReason?: string | null;
    providerAlert?: string | null;
  }): void {
    this.assertPending(payment.status);
    if (payment.paypalCaptureId) {
      throw new BadRequestException('PAYMENT_CAPTURE_PENDING');
    }
    if (payment.providerAlert || BLOCKING_FAILURE_REASONS.includes(payment.failureReason ?? '')) {
      throw new BadRequestException('PAYMENT_BLOCKED');
    }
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
