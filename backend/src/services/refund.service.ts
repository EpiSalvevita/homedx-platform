import {
  BadGatewayException,
  BadRequestException,
  ConflictException,
  HttpException,
  HttpStatus,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { Payment, Prisma, Refund, RefundProvider, RefundStatus } from '@prisma/client';
import { PrismaService } from './prisma.service';
import { StripeService } from './stripe.service';
import { PayPalService } from './paypal.service';
import { AuditLogService } from './audit-log.service';
import { lockPayment, recomputeRefundState, toCents } from './payment-guards';
import {
  DefinitiveRefundError,
  describeProviderError,
  isDefinitiveProviderRejection,
} from '../utils/provider-error.util';

/** Payment statuses from which a refund may be requested. */
const REFUNDABLE_STATUSES = ['COMPLETED', 'PARTIALLY_REFUNDED'];
/** Refunds that count against the captured amount when a new one is requested. */
const RESERVING_STATUSES: RefundStatus[] = ['PENDING', 'SUCCEEDED'];
/** A PENDING Stripe refund not found at Stripe after this long is treated as never created. */
const RECONCILE_NOT_FOUND_MS = 15 * 60 * 1000;
/**
 * PayPal keeps a PayPal-Request-Id for 45 days. Within that window repeating the
 * refund call with the same id returns the original refund; after it, PayPal
 * would create a new refund, so reconcile never re-issues an older one.
 */
const PAYPAL_REQUEST_ID_RETENTION_MS = 45 * 24 * 60 * 60 * 1000;

/**
 * The provider did not confirm the refund (timeout, 5xx, network). The refund
 * stays PENDING; refundId lets the admin run reconcile-refund on it.
 */
export class RefundPendingReconciliation extends HttpException {
  constructor(readonly refundId: string) {
    super({ message: 'REFUND_PENDING_RECONCILIATION', refundId }, HttpStatus.ACCEPTED);
  }
}

export interface MobileRefundRecord {
  id: string;
  paymentId: string;
  amountCents: number;
  currency: string;
  status: RefundStatus;
  provider: string;
  createdAt: string;
  updatedAt: string;
}

export interface RefundResult {
  refund: MobileRefundRecord;
  payment: {
    id: string;
    status: string;
    amount: number;
    currency: string;
    refundedAmountCents: number;
  };
  /** true when the idempotency key matched an earlier request (no provider call made). */
  replayed: boolean;
}

/** Stripe refund fields used here (subset of Stripe.Refund). */
export interface StripeRefundLike {
  id: string;
  amount: number;
  currency: string;
  status: string | null;
  payment_intent?: string | { id: string } | null;
  metadata?: Record<string, string> | null;
}

interface RefundUpdate {
  status: RefundStatus;
  providerRefundId?: string | null;
  failureReason?: string | null;
  /**
   * Verdicts we derive ourselves (NOT_FOUND_AT_PROVIDER, PROVIDER_REJECTED):
   * applied only while the row is still PENDING without a providerRefundId,
   * checked under the lock. A webhook that settled the refund in the meantime
   * wins; SUCCEEDED never becomes FAILED this way.
   */
  onlyIfUnsettled?: boolean;
}

/** An untrusted source asked to revive a FAILED/CANCELLED refund; re-fetch from the provider first. */
class RefundNeedsRefetch extends Error {}

export function mapStripeRefundStatus(status: string | null | undefined): RefundStatus {
  switch (status) {
    case 'succeeded':
      return 'SUCCEEDED';
    case 'failed':
      return 'FAILED';
    case 'canceled':
      return 'CANCELLED';
    default:
      // pending, requires_action, null
      return 'PENDING';
  }
}

export function mapPayPalRefundStatus(status: string | null | undefined): RefundStatus {
  switch (status) {
    case 'COMPLETED':
      return 'SUCCEEDED';
    case 'FAILED':
      return 'FAILED';
    case 'CANCELLED':
      return 'CANCELLED';
    default:
      return 'PENDING';
  }
}

/**
 * Allowed refund status transitions:
 * - never back to PENDING once finished (late "pending" events are ignored);
 * - FAILED/CANCELLED -> SUCCEEDED only from a trusted source (provider call or
 *   provider re-fetch), never from a webhook payload alone;
 * - SUCCEEDED -> FAILED is allowed (providers report refunds that fail later).
 */
export function nextRefundStatus(current: RefundStatus, requested: RefundStatus, trusted: boolean): RefundStatus {
  if (current === requested) return current;
  if (requested === 'PENDING') return current;
  if ((current === 'FAILED' || current === 'CANCELLED') && requested === 'SUCCEEDED' && !trusted) {
    throw new RefundNeedsRefetch();
  }
  return requested;
}

/**
 * Admin refunds, reconciliation and provider refund webhooks. The server alone
 * decides refund amounts and payment status. Every refund status change runs in
 * a transaction holding the payment row lock and recomputes
 * Payment.refundedAmountCents and PARTIALLY_REFUNDED / REFUNDED from the
 * SUCCEEDED Refund rows, so replays and out-of-order events converge.
 */
@Injectable()
export class RefundService {
  private readonly logger = new Logger(RefundService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly stripeService: StripeService,
    private readonly paypalService: PayPalService,
    private readonly auditLogService: AuditLogService,
  ) {}

  async refundPayment(
    adminUserId: string,
    input: { paymentId: string; amountCents?: number; reason?: string; idempotencyKey: string },
  ): Promise<RefundResult> {
    const idempotencyKey = input.idempotencyKey.trim();
    const fingerprint = `${input.paymentId}:${input.amountCents ?? 'full'}`;
    const reason = input.reason?.trim() || null;

    const prior = await this.prisma.refund.findUnique({ where: { idempotencyKey }, select: { id: true } });
    if (!prior) {
      await this.verifyLegacyPayment(input.paymentId);
    }

    const { refund, payment, replayed } = await this.reserveRefund(
      adminUserId,
      input.paymentId,
      input.amountCents,
      reason,
      idempotencyKey,
      fingerprint,
    );
    if (replayed) {
      if (refund.status === 'FAILED' || refund.status === 'CANCELLED') {
        throw new BadRequestException('REFUND_FAILED');
      }
      return this.buildResult(refund, true);
    }

    let outcome: RefundUpdate;
    try {
      outcome = await this.callProvider(refund, payment);
    } catch (error) {
      if (isDefinitiveProviderRejection(error)) {
        this.logger.warn(`Refund ${refund.id} rejected by ${refund.provider}: ${describeProviderError(error)}`);
        const failed = await this.transition(
          refund.id,
          { status: 'FAILED', failureReason: 'PROVIDER_REJECTED', onlyIfUnsettled: true },
          true,
        );
        await this.safeAudit(adminUserId, failed, 'REFUND_REJECTED');
        throw new BadGatewayException('REFUND_PROVIDER_FAILED');
      }
      // Timeout, 5xx, network: the provider may have refunded. Keep the refund
      // PENDING (it keeps reserving its amount) until a webhook or
      // reconcile-refund settles it.
      this.logger.warn(
        `Refund ${refund.id} unconfirmed at ${refund.provider}: ${describeProviderError(error)}; stays PENDING`,
      );
      await this.safeAudit(adminUserId, refund, 'REFUND_UNCONFIRMED');
      throw new RefundPendingReconciliation(refund.id);
    }

    // Outside the provider try: a DB failure here leaves the refund PENDING
    // (still reserving) and the webhook or reconciliation completes it.
    const updated = await this.transition(refund.id, outcome, true);
    await this.safeAudit(adminUserId, updated, 'REFUND_REQUESTED');
    return this.buildResult(updated, false);
  }

  /**
   * Re-reads a refund's state from the provider and applies it (trusted).
   * Stripe: by refund id, else by metadata.refundId among the intent's refunds.
   * PayPal: by refund id, else among the order's refunds by invoice_id; only if
   * it is not there and the refund is younger than 45 days is the refund call
   * repeated with the same PayPal-Request-Id.
   *
   * A failed read (any status, including 401/403/404) keeps the refund PENDING
   * and answers REFUND_RECONCILE_FAILED. Only a definitive 4xx from the PayPal
   * re-issue counts as a rejection.
   */
  async reconcileRefund(adminUserId: string, refundId: string): Promise<RefundResult> {
    const refund = await this.prisma.refund.findUnique({ where: { id: refundId } });
    if (!refund) {
      throw new NotFoundException('Refund not found');
    }
    const payment = await this.prisma.payment.findUniqueOrThrow({ where: { id: refund.paymentId } });

    const read = async <T>(fn: () => Promise<T>): Promise<T> => {
      try {
        return await fn();
      } catch (error) {
        this.logger.warn(`Reconcile of refund ${refund.id}: provider read failed: ${describeProviderError(error)}`);
        throw new BadGatewayException('REFUND_RECONCILE_FAILED');
      }
    };
    const unsettled = refund.status === 'PENDING' && !refund.providerRefundId;
    const notFound: RefundUpdate = { status: 'FAILED', failureReason: 'NOT_FOUND_AT_PROVIDER', onlyIfUnsettled: true };

    let update: RefundUpdate | null = null;
    if (refund.provider === 'STRIPE') {
      if (refund.providerRefundId) {
        const found = await read(() => this.stripeService.retrieveRefund(refund.providerRefundId!));
        update = { status: mapStripeRefundStatus(found.status), providerRefundId: found.id };
      } else if (payment.stripePaymentIntentId) {
        const all = await read(() => this.stripeService.listRefunds(payment.stripePaymentIntentId!));
        const found = all.find((r) => r.metadata?.refundId === refund.id);
        if (found) {
          update = { status: mapStripeRefundStatus(found.status), providerRefundId: found.id };
        } else if (unsettled && Date.now() - refund.createdAt.getTime() > RECONCILE_NOT_FOUND_MS) {
          update = notFound;
        }
      }
    } else if (refund.providerRefundId) {
      const found = await read(() => this.paypalService.getRefund(refund.providerRefundId!));
      update = { status: mapPayPalRefundStatus(found.status), providerRefundId: refund.providerRefundId };
    } else if (refund.status === 'PENDING') {
      const existing = payment.paypalOrderId
        ? RefundService.findPayPalOrderRefund(
            await read(() => this.paypalService.getOrder(payment.paypalOrderId!)),
            refund.id,
          )
        : undefined;
      if (existing) {
        update = { status: mapPayPalRefundStatus(existing.status), providerRefundId: existing.id };
      } else if (Date.now() - refund.createdAt.getTime() < PAYPAL_REQUEST_ID_RETENTION_MS) {
        // Resolving the capture id may read the order: a read failure keeps the refund PENDING.
        const captureId = await read(() => this.resolvePayPalCaptureId(payment));
        try {
          update = await this.callProvider(refund, payment, captureId);
        } catch (error) {
          if (!isDefinitiveProviderRejection(error)) {
            this.logger.warn(`Reconcile of refund ${refund.id}: re-issue unconfirmed: ${describeProviderError(error)}`);
            throw new BadGatewayException('REFUND_RECONCILE_FAILED');
          }
          this.logger.warn(`Reconcile of refund ${refund.id}: re-issue rejected: ${describeProviderError(error)}`);
          update = { status: 'FAILED', failureReason: 'PROVIDER_REJECTED', onlyIfUnsettled: true };
        }
      } else if (payment.paypalOrderId) {
        // Past the Request-Id window and not among the order's refunds: never created.
        update = notFound;
      }
    }

    const updated = update ? await this.transition(refund.id, update, true) : refund;
    await this.safeAudit(adminUserId, updated, 'REFUND_RECONCILED');
    return this.buildResult(updated, false);
  }

  /** A refund in a PayPal order (purchaseUnits[].payments.refunds) by our refund id. */
  private static findPayPalOrderRefund(
    order: unknown,
    refundId: string,
  ): { id: string; status?: string } | undefined {
    const units = (order as { purchaseUnits?: Array<{ payments?: { refunds?: unknown[] } }> })?.purchaseUnits ?? [];
    for (const unit of units) {
      for (const raw of unit.payments?.refunds ?? []) {
        const r = raw as { id?: string; status?: string; invoiceId?: string; customId?: string };
        if (r.id && (r.invoiceId === refundId || r.customId === refundId)) return { id: r.id, status: r.status };
      }
    }
    return undefined;
  }

  /** Stripe refund.created / refund.updated / refund.failed. */
  async syncStripeRefund(stripeRefund: StripeRefundLike): Promise<void> {
    const status = mapStripeRefundStatus(stripeRefund.status);
    const intentId =
      typeof stripeRefund.payment_intent === 'string' ? stripeRefund.payment_intent : stripeRefund.payment_intent?.id;

    let refund = await this.prisma.refund.findUnique({ where: { providerRefundId: stripeRefund.id } });
    const ownId = stripeRefund.metadata?.refundId;
    if (!refund && ownId) {
      const candidate = await this.prisma.refund.findUnique({ where: { id: ownId }, include: { payment: true } });
      if (candidate?.provider === 'STRIPE' && candidate.payment.stripePaymentIntentId === intentId) {
        if (candidate.providerRefundId && candidate.providerRefundId !== stripeRefund.id) {
          // Our row is already bound to another Stripe refund: never rebind or double count.
          this.logger.error(
            `Stripe refund ${stripeRefund.id} claims refund ${candidate.id}, which is bound to another provider refund; ignored`,
          );
          return;
        }
        refund = candidate;
      }
    }

    if (refund) {
      await this.applyFromWebhook(refund.id, { status, providerRefundId: stripeRefund.id }, async () => {
        const fresh = await this.stripeService.retrieveRefund(stripeRefund.id);
        return { status: mapStripeRefundStatus(fresh.status), providerRefundId: fresh.id };
      });
      return;
    }

    // Refund created outside the app (Stripe dashboard): record it so the status converges.
    if (!intentId) return;
    const payment = await this.prisma.payment.findUnique({ where: { stripePaymentIntentId: intentId } });
    if (!payment) {
      this.logger.warn(`Stripe refund ${stripeRefund.id}: no payment for intent ${intentId}`);
      return;
    }
    await this.recordExternalRefund(payment, {
      amountCents: stripeRefund.amount,
      currency: stripeRefund.currency,
      provider: 'STRIPE',
      providerRefundId: stripeRefund.id,
      status,
    });
  }

  /** Stripe charge.refunded: converge on every refund of the PaymentIntent. */
  async syncStripeChargeRefunded(charge: {
    payment_intent?: string | { id: string } | null;
    refunds?: { data?: StripeRefundLike[] } | null;
  }): Promise<void> {
    const intentId = typeof charge.payment_intent === 'string' ? charge.payment_intent : charge.payment_intent?.id;
    if (!intentId) return;
    const payment = await this.prisma.payment.findUnique({ where: { stripePaymentIntentId: intentId } });
    if (!payment) return;

    // charge.refunds is not expanded by default on current API versions.
    const refunds = charge.refunds?.data?.length ? charge.refunds.data : await this.stripeService.listRefunds(intentId);
    for (const r of refunds) {
      await this.syncStripeRefund({ ...r, payment_intent: r.payment_intent ?? intentId });
    }
  }

  /** PayPal PAYMENT.CAPTURE.REFUNDED (resource is the refund). */
  async syncPayPalRefund(resource: Record<string, unknown>): Promise<void> {
    const refundId = typeof resource.id === 'string' ? resource.id : undefined;
    if (!refundId) return;
    const status = mapPayPalRefundStatus(resource.status as string | undefined);
    const ownId = [resource.custom_id, resource.invoice_id].find((v): v is string => typeof v === 'string');

    let refund = await this.prisma.refund.findUnique({ where: { providerRefundId: refundId } });
    const captureId = PayPalService.captureIdFromLinks(resource.links);
    if (!refund && ownId) {
      const candidate = await this.prisma.refund.findUnique({ where: { id: ownId }, include: { payment: true } });
      if (candidate?.provider === 'PAYPAL') {
        if (candidate.providerRefundId && candidate.providerRefundId !== refundId) {
          this.logger.error(
            `PayPal refund ${refundId} claims refund ${candidate.id}, which is bound to another provider refund; ignored`,
          );
          return;
        }
        if (!captureId || !(await this.captureBelongsTo(captureId, candidate.payment))) {
          this.logger.error(`PayPal refund ${refundId}: capture does not belong to payment ${candidate.paymentId}; ignored`);
          return;
        }
        refund = candidate;
      }
    }

    if (refund) {
      await this.applyFromWebhook(refund.id, { status, providerRefundId: refundId }, async () => {
        const fresh = await this.paypalService.getRefund(refundId);
        return { status: mapPayPalRefundStatus(fresh.status), providerRefundId: refundId };
      });
      return;
    }

    if (!captureId) {
      this.logger.warn(`PayPal refund ${refundId}: no capture link`);
      return;
    }
    const payment = await this.findPaymentForCapture(captureId);
    if (!payment) {
      this.logger.warn(`PayPal refund ${refundId}: no payment for capture ${captureId}`);
      return;
    }

    const amount = resource.amount as { value?: string; currency_code?: string } | undefined;
    const amountCents = Math.round(parseFloat(amount?.value ?? '') * 100);
    if (!Number.isFinite(amountCents) || amountCents <= 0) return;
    await this.recordExternalRefund(payment, {
      amountCents,
      currency: amount?.currency_code ?? '',
      provider: 'PAYPAL',
      providerRefundId: refundId,
      status,
    });
  }

  private async reserveRefund(
    adminUserId: string,
    paymentId: string,
    amountCents: number | undefined,
    reason: string | null,
    idempotencyKey: string,
    fingerprint: string,
  ): Promise<{ refund: Refund; payment: Payment; replayed: boolean }> {
    const replay = async (existing: Refund) => {
      if (existing.paymentId !== paymentId || existing.requestFingerprint !== fingerprint) {
        throw new ConflictException('IDEMPOTENCY_KEY_REUSED');
      }
      const payment = await this.prisma.payment.findUniqueOrThrow({ where: { id: paymentId } });
      return { refund: existing, payment, replayed: true };
    };

    try {
      const reserved = await this.prisma.$transaction(async (tx) => {
        // Serialises concurrent refund requests for the same payment.
        await lockPayment(tx, paymentId);

        const existing = await tx.refund.findUnique({ where: { idempotencyKey } });
        if (existing) return { existing };

        const payment = await tx.payment.findUnique({ where: { id: paymentId } });
        if (!payment) {
          throw new NotFoundException('Payment not found');
        }
        if (!REFUNDABLE_STATUSES.includes(payment.status)) {
          throw new BadRequestException('PAYMENT_NOT_REFUNDABLE');
        }
        const provider = RefundService.providerOf(payment);
        if (!provider) {
          throw new BadRequestException('PROVIDER_UNKNOWN');
        }

        const captured = toCents(payment.amount);
        const agg = await tx.refund.aggregate({
          where: { paymentId, status: { in: RESERVING_STATUSES } },
          _sum: { amountCents: true },
        });
        const remaining = captured - (agg._sum.amountCents ?? 0);
        const amount = amountCents ?? remaining;
        if (remaining <= 0) {
          throw new BadRequestException('NOTHING_TO_REFUND');
        }
        if (!Number.isInteger(amount) || amount <= 0) {
          throw new BadRequestException('INVALID_AMOUNT');
        }
        if (amount > remaining) {
          throw new BadRequestException('REFUND_EXCEEDS_CAPTURED');
        }

        const refund = await tx.refund.create({
          data: {
            paymentId,
            amountCents: amount,
            currency: payment.currency.toUpperCase(),
            provider,
            status: 'PENDING',
            idempotencyKey,
            requestFingerprint: fingerprint,
            reason,
            requestedById: adminUserId,
          },
        });
        return { refund, payment };
      });
      if ('existing' in reserved) return replay(reserved.existing);
      return { refund: reserved.refund, payment: reserved.payment, replayed: false };
    } catch (error) {
      // Two requests with the same new key raced past the lookup: the loser replays.
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
        const existing = await this.prisma.refund.findUnique({ where: { idempotencyKey } });
        if (existing) return replay(existing);
        throw new ConflictException('IDEMPOTENCY_KEY_REUSED');
      }
      throw error;
    }
  }

  /**
   * The provider is taken from the server-stored id that completed the payment
   * (transactionId), never from client input or payment.method.
   */
  private static providerOf(payment: Payment): RefundProvider | null {
    if (!payment.transactionId) return null;
    if (payment.transactionId === payment.stripePaymentIntentId) return 'STRIPE';
    if (payment.transactionId === payment.paypalOrderId) return 'PAYPAL';
    return null;
  }

  private async callProvider(refund: Refund, payment: Payment, paypalCaptureId?: string): Promise<RefundUpdate> {
    const requestKey = `hdx-refund-${refund.id}`;
    if (refund.provider === 'STRIPE') {
      if (!payment.stripePaymentIntentId) throw new DefinitiveRefundError('NO_STRIPE_INTENT');
      const created = await this.stripeService.createRefund({
        paymentIntentId: payment.stripePaymentIntentId,
        amountCents: refund.amountCents,
        idempotencyKey: requestKey,
        metadata: { refundId: refund.id, paymentId: refund.paymentId },
      });
      return { status: mapStripeRefundStatus(created.status), providerRefundId: created.id };
    }

    const captureId = paypalCaptureId ?? (await this.resolvePayPalCaptureId(payment));
    const created = await this.paypalService.refundCapture({
      captureId,
      amountCents: refund.amountCents,
      currency: refund.currency,
      requestId: requestKey,
      refundId: refund.id,
    });
    return { status: mapPayPalRefundStatus(created.status), providerRefundId: created.id ?? null };
  }

  private async resolvePayPalCaptureId(payment: Payment): Promise<string> {
    if (payment.paypalCaptureId) return payment.paypalCaptureId;
    if (!payment.paypalOrderId) throw new DefinitiveRefundError('NO_PAYPAL_ORDER');
    const order = await this.paypalService.getOrder(payment.paypalOrderId);
    const captureId = PayPalService.extractCapture(order)?.id;
    if (!captureId) throw new DefinitiveRefundError('NO_PAYPAL_CAPTURE');
    await this.prisma.payment.updateMany({
      where: { id: payment.id, paypalCaptureId: null },
      data: { paypalCaptureId: captureId },
    });
    return captureId;
  }

  /** true when the capture is the payment's stored capture, or belongs to its stored order. */
  private async captureBelongsTo(captureId: string, payment: Payment): Promise<boolean> {
    if (payment.paypalCaptureId) return payment.paypalCaptureId === captureId;
    if (!payment.paypalOrderId) return false;
    try {
      return (await this.paypalService.getCapture(captureId)).orderId === payment.paypalOrderId;
    } catch (error) {
      this.logger.warn(`PayPal capture ${captureId} lookup failed: ${describeProviderError(error)}`);
      throw error;
    }
  }

  /**
   * Payments completed before providerVerifiedAt existed were not checked
   * against the provider. Before their first refund the provider record must
   * belong to the payment and match its amount and currency.
   */
  private async verifyLegacyPayment(paymentId: string): Promise<void> {
    const payment = await this.prisma.payment.findUnique({ where: { id: paymentId } });
    if (!payment || payment.providerVerifiedAt || !REFUNDABLE_STATUSES.includes(payment.status)) return;
    const provider = RefundService.providerOf(payment);
    if (!provider) return; // reserveRefund rejects with PROVIDER_UNKNOWN

    const cents = toCents(payment.amount);
    let mismatch: string | null = null;
    try {
      if (provider === 'STRIPE') {
        const intent = await this.stripeService.getPaymentIntent(payment.stripePaymentIntentId!);
        if (intent.metadata?.paymentId !== payment.id) mismatch = 'PAYMENT_ID_MISMATCH';
        else if (intent.amount_received !== cents) mismatch = 'AMOUNT_MISMATCH';
        else if ((intent.currency ?? '').toLowerCase() !== payment.currency.toLowerCase()) mismatch = 'CURRENCY_MISMATCH';
      } else {
        const captureId = await this.resolvePayPalCaptureId(payment);
        const capture = await this.paypalService.getCapture(captureId);
        if (capture.orderId !== payment.paypalOrderId) mismatch = 'ORDER_MISMATCH';
        else if (capture.amountCents !== cents) mismatch = 'AMOUNT_MISMATCH';
        else if ((capture.currency ?? '').toUpperCase() !== payment.currency.toUpperCase()) mismatch = 'CURRENCY_MISMATCH';
      }
    } catch (error) {
      if (error instanceof DefinitiveRefundError) {
        mismatch = error.message;
      } else {
        this.logger.warn(`Legacy payment ${payment.id}: provider check failed: ${describeProviderError(error)}`);
        throw new BadGatewayException('LEGACY_VERIFICATION_UNAVAILABLE');
      }
    }
    if (mismatch) {
      this.logger.error(`Legacy payment ${payment.id} does not match its ${provider} record: ${mismatch}; refund refused`);
      throw new BadRequestException('LEGACY_PAYMENT_VERIFICATION_FAILED');
    }
    await this.prisma.payment.update({ where: { id: payment.id }, data: { providerVerifiedAt: new Date() } });
  }

  /** For payments captured before paypalCaptureId was stored: capture -> order -> payment. */
  private async findPaymentForCapture(captureId: string): Promise<Payment | null> {
    const byCapture = await this.prisma.payment.findUnique({ where: { paypalCaptureId: captureId } });
    if (byCapture) return byCapture;

    let orderId: string | undefined;
    try {
      orderId = (await this.paypalService.getCapture(captureId)).orderId;
    } catch (error) {
      this.logger.warn(`PayPal capture ${captureId} lookup failed: ${describeProviderError(error)}`);
      return null;
    }
    if (!orderId) return null;
    const payment = await this.prisma.payment.findUnique({ where: { paypalOrderId: orderId } });
    if (!payment) return null;
    if (!payment.paypalCaptureId) {
      await this.prisma.payment.updateMany({
        where: { id: payment.id, paypalCaptureId: null },
        data: { paypalCaptureId: captureId },
      });
    }
    return this.prisma.payment.findUnique({ where: { id: payment.id } });
  }

  private async applyFromWebhook(
    refundId: string,
    update: RefundUpdate,
    refetch: () => Promise<RefundUpdate>,
  ): Promise<void> {
    try {
      await this.transition(refundId, update, false);
    } catch (error) {
      if (!(error instanceof RefundNeedsRefetch)) throw error;
      await this.transition(refundId, await refetch(), true);
    }
  }

  /** Atomic, ordered refund status change under the payment row lock. */
  private async transition(refundId: string, update: RefundUpdate, trusted: boolean): Promise<Refund> {
    return this.prisma.$transaction(async (tx) => {
      const head = await tx.refund.findUnique({ where: { id: refundId }, select: { paymentId: true } });
      if (!head) throw new NotFoundException('Refund not found');
      await lockPayment(tx, head.paymentId);

      const current = await tx.refund.findUniqueOrThrow({ where: { id: refundId } });
      if (update.onlyIfUnsettled && (current.status !== 'PENDING' || current.providerRefundId)) {
        return current;
      }
      const status = nextRefundStatus(current.status, update.status, trusted);
      const providerRefundId = current.providerRefundId ?? update.providerRefundId ?? null;

      if (providerRefundId && !current.providerRefundId) {
        // A webhook may have recorded this provider refund as an external row
        // before our own row learned its id: merge it into ours.
        const other = await tx.refund.findUnique({ where: { providerRefundId } });
        if (other && other.id !== refundId) {
          const external = other.idempotencyKey === `${other.provider.toLowerCase()}:${providerRefundId}`;
          if (!external || other.paymentId !== current.paymentId) {
            this.logger.error(`Refund ${refundId}: provider refund already bound to refund ${other.id}`);
            throw new ConflictException('PROVIDER_REFUND_ID_CONFLICT');
          }
          await tx.refund.delete({ where: { id: other.id } });
        }
      }
      const failureReason =
        status === 'FAILED' || status === 'CANCELLED'
          ? update.failureReason ?? current.failureReason ?? 'PROVIDER_FAILED'
          : status === 'SUCCEEDED'
            ? null
            : current.failureReason;

      let refund = current;
      if (
        status !== current.status ||
        providerRefundId !== current.providerRefundId ||
        failureReason !== current.failureReason
      ) {
        refund = await tx.refund.update({
          where: { id: refundId },
          data: { status, providerRefundId, failureReason },
        });
      }
      await recomputeRefundState(tx, head.paymentId, this.logger);
      return refund;
    });
  }

  /** Creates a Refund row for a provider-side refund we did not initiate. */
  private async recordExternalRefund(
    payment: Payment,
    data: { amountCents: number; currency: string; provider: RefundProvider; providerRefundId: string; status: RefundStatus },
  ): Promise<void> {
    if (data.currency.toUpperCase() !== payment.currency.toUpperCase()) {
      this.logger.warn(`Refund ${data.providerRefundId}: currency does not match payment ${payment.id}; ignored`);
      return;
    }
    try {
      await this.prisma.$transaction(async (tx) => {
        await lockPayment(tx, payment.id);
        await tx.refund.create({
          data: {
            paymentId: payment.id,
            amountCents: data.amountCents,
            currency: payment.currency.toUpperCase(),
            provider: data.provider,
            providerRefundId: data.providerRefundId,
            status: data.status,
            idempotencyKey: `${data.provider.toLowerCase()}:${data.providerRefundId}`,
          },
        });
        await recomputeRefundState(tx, payment.id, this.logger);
      });
    } catch (error) {
      // Concurrent delivery of the same event: the other one created the row.
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
        const existing = await this.prisma.refund.findUnique({ where: { providerRefundId: data.providerRefundId } });
        if (existing) await this.transition(existing.id, { status: data.status }, false).catch(() => undefined);
        return;
      }
      throw error;
    }
  }

  /** Metadata only (no reason text, no payer data). A failed audit write never fails the refund. */
  private async safeAudit(adminUserId: string, refund: Refund, description: string): Promise<void> {
    try {
      await this.auditLogService.create({
        userId: adminUserId,
        action: 'UPDATE',
        entityType: 'PAYMENT',
        entityId: refund.paymentId,
        description,
        newValues: JSON.stringify({
          refundId: refund.id,
          amountCents: refund.amountCents,
          currency: refund.currency,
          provider: refund.provider,
          status: refund.status,
        }),
      });
    } catch (error) {
      this.logger.error(`Audit write failed for refund ${refund.id}: ${(error as Error)?.name ?? 'Error'}`);
    }
  }

  private async buildResult(refund: Refund, replayed: boolean): Promise<RefundResult> {
    const payment = await this.prisma.payment.findUniqueOrThrow({ where: { id: refund.paymentId } });
    return {
      refund: {
        id: refund.id,
        paymentId: refund.paymentId,
        amountCents: refund.amountCents,
        currency: refund.currency,
        status: refund.status,
        provider: refund.provider,
        createdAt: refund.createdAt.toISOString(),
        updatedAt: refund.updatedAt.toISOString(),
      },
      payment: {
        id: payment.id,
        status: payment.status,
        amount: payment.amount,
        currency: payment.currency,
        refundedAmountCents: payment.refundedAmountCents,
      },
      replayed,
    };
  }
}
