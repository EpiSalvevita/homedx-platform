import {
  BadGatewayException,
  BadRequestException,
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { Prisma, Refund, RefundStatus } from '@prisma/client';
import { PrismaService } from './prisma.service';
import { StripeService } from './stripe.service';
import { PayPalService } from './paypal.service';
import { AuditLogService } from './audit-log.service';

/** Payment statuses from which a refund may be requested. */
const REFUNDABLE_STATUSES = ['COMPLETED', 'PARTIALLY_REFUNDED'];
/** Payment statuses whose refund state the server derives from Refund rows. */
const SETTLED_STATUSES = ['COMPLETED', 'PARTIALLY_REFUNDED', 'REFUNDED'];
/** Refunds that count against the captured amount when a new one is requested. */
const RESERVING_STATUSES: RefundStatus[] = ['PENDING', 'SUCCEEDED'];
const TERMINAL_STATUSES: RefundStatus[] = ['SUCCEEDED', 'FAILED', 'CANCELLED'];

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
 * Admin refunds and provider refund webhooks. The server alone decides refund
 * amounts and payment status; Payment.refundedAmountCents and the
 * PARTIALLY_REFUNDED / REFUNDED status are always recomputed from Refund rows,
 * so replays and out-of-order webhooks converge on the same state.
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
    const reason = input.reason?.trim() || null;

    const reservation = await this.reserveRefund(adminUserId, input.paymentId, input.amountCents, reason, idempotencyKey);
    if (reservation.replayed) {
      return this.buildResult(reservation.refund, true);
    }

    let refund = reservation.refund;
    const payment = await this.prisma.payment.findUnique({ where: { id: refund.paymentId } });
    try {
      if (refund.provider === 'STRIPE') {
        if (!payment?.stripePaymentIntentId) {
          throw new Error('No Stripe payment intent on payment');
        }
        const stripeRefund = await this.stripeService.createRefund({
          paymentIntentId: payment.stripePaymentIntentId,
          amountCents: refund.amountCents,
          idempotencyKey: `hdx-refund-${refund.id}`,
          metadata: { refundId: refund.id, paymentId: refund.paymentId },
        });
        refund = await this.applyProviderState(refund, stripeRefund.id, mapStripeRefundStatus(stripeRefund.status));
      } else {
        const captureId = payment?.paypalCaptureId ?? (await this.lookupPayPalCaptureId(payment?.paypalOrderId));
        if (!captureId) {
          throw new Error('No PayPal capture on payment');
        }
        if (!payment?.paypalCaptureId) {
          await this.prisma.payment.update({ where: { id: refund.paymentId }, data: { paypalCaptureId: captureId } });
        }
        const paypalRefund = await this.paypalService.refundCapture({
          captureId,
          amountCents: refund.amountCents,
          currency: refund.currency,
          requestId: `hdx-refund-${refund.id}`,
        });
        refund = await this.applyProviderState(refund, paypalRefund.id ?? null, mapPayPalRefundStatus(paypalRefund.status));
      }
    } catch (error) {
      // Log ids and the error class only; provider messages can echo payer data.
      this.logger.warn(`Refund ${refund.id} failed at provider ${refund.provider}: ${(error as Error)?.name ?? 'Error'}`);
      refund = await this.prisma.refund.update({
        where: { id: refund.id },
        data: { status: 'FAILED', failureReason: 'PROVIDER_ERROR' },
      });
      await this.recomputePayment(refund.paymentId);
      await this.audit(adminUserId, refund, 'REFUND_FAILED');
      throw new BadGatewayException('REFUND_PROVIDER_FAILED');
    }

    await this.recomputePayment(refund.paymentId);
    await this.audit(adminUserId, refund, 'REFUND_REQUESTED');
    return this.buildResult(refund, false);
  }

  /** Stripe refund.created / refund.updated / refund.failed. */
  async syncStripeRefund(stripeRefund: StripeRefundLike): Promise<void> {
    const status = mapStripeRefundStatus(stripeRefund.status);
    let refund = await this.prisma.refund.findUnique({ where: { providerRefundId: stripeRefund.id } });
    const ownId = stripeRefund.metadata?.refundId;
    if (!refund && ownId) {
      refund = await this.prisma.refund.findUnique({ where: { id: ownId } });
    }

    if (refund) {
      await this.applyProviderState(refund, stripeRefund.id, status);
      await this.recomputePayment(refund.paymentId);
      return;
    }

    // Refund created outside the app (Stripe dashboard): record it so the status converges.
    const intentId =
      typeof stripeRefund.payment_intent === 'string'
        ? stripeRefund.payment_intent
        : stripeRefund.payment_intent?.id;
    if (!intentId) return;
    const payment = await this.prisma.payment.findFirst({ where: { stripePaymentIntentId: intentId } });
    if (!payment) return;

    await this.createExternalRefund({
      paymentId: payment.id,
      amountCents: stripeRefund.amount,
      currency: stripeRefund.currency.toUpperCase(),
      provider: 'STRIPE',
      providerRefundId: stripeRefund.id,
      status,
    });
    await this.recomputePayment(payment.id);
  }

  /** Stripe charge.refunded: converge on every refund of the PaymentIntent. */
  async syncStripeChargeRefunded(charge: {
    payment_intent?: string | { id: string } | null;
    refunds?: { data?: StripeRefundLike[] } | null;
  }): Promise<void> {
    const intentId = typeof charge.payment_intent === 'string' ? charge.payment_intent : charge.payment_intent?.id;
    if (!intentId) return;
    const payment = await this.prisma.payment.findFirst({ where: { stripePaymentIntentId: intentId } });
    if (!payment) return;

    // charge.refunds is not expanded by default on current API versions.
    const refunds = charge.refunds?.data?.length
      ? charge.refunds.data
      : await this.stripeService.listRefunds(intentId);
    for (const r of refunds) {
      await this.syncStripeRefund({ ...r, payment_intent: r.payment_intent ?? intentId });
    }
  }

  /** PayPal PAYMENT.CAPTURE.REFUNDED (resource is the refund). */
  async syncPayPalRefund(resource: Record<string, unknown>): Promise<void> {
    const refundId = typeof resource.id === 'string' ? resource.id : undefined;
    if (!refundId) return;
    const status = mapPayPalRefundStatus(resource.status as string | undefined);

    const existing = await this.prisma.refund.findUnique({ where: { providerRefundId: refundId } });
    if (existing) {
      await this.applyProviderState(existing, refundId, status);
      await this.recomputePayment(existing.paymentId);
      return;
    }

    const captureId = RefundService.captureIdFromLinks(resource.links);
    if (!captureId) return;
    const payment = await this.prisma.payment.findFirst({ where: { paypalCaptureId: captureId } });
    if (!payment) return;

    const amount = resource.amount as { value?: string; currency_code?: string } | undefined;
    const amountCents = Math.round(parseFloat(amount?.value ?? '') * 100);
    if (!Number.isFinite(amountCents) || amountCents <= 0) return;

    // Our own refund whose provider id was not stored yet (response lost): match the
    // newest PENDING refund of the same amount without a provider id.
    const pendingOwn = await this.prisma.refund.findFirst({
      where: { paymentId: payment.id, provider: 'PAYPAL', providerRefundId: null, amountCents, status: 'PENDING' },
      orderBy: { createdAt: 'desc' },
    });
    if (pendingOwn) {
      await this.applyProviderState(pendingOwn, refundId, status);
    } else {
      await this.createExternalRefund({
        paymentId: payment.id,
        amountCents,
        currency: (amount?.currency_code ?? payment.currency).toUpperCase(),
        provider: 'PAYPAL',
        providerRefundId: refundId,
        status,
      });
    }
    await this.recomputePayment(payment.id);
  }

  /**
   * Derives refundedAmountCents and the refund status of a payment from its
   * SUCCEEDED refunds. Never touches payments that were not captured.
   */
  async recomputePayment(paymentId: string): Promise<void> {
    await this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM "Payment" WHERE id = ${paymentId} FOR UPDATE`;
      const payment = await tx.payment.findUnique({ where: { id: paymentId } });
      if (!payment || !SETTLED_STATUSES.includes(payment.status)) return;

      const captured = Math.round(payment.amount * 100);
      const agg = await tx.refund.aggregate({
        where: { paymentId, status: 'SUCCEEDED' },
        _sum: { amountCents: true },
      });
      const succeeded = agg._sum.amountCents ?? 0;
      if (succeeded > captured) {
        this.logger.error(`Payment ${paymentId}: succeeded refunds exceed captured amount`);
      }
      const refundedAmountCents = Math.min(succeeded, captured);
      const status =
        refundedAmountCents >= captured && captured > 0
          ? 'REFUNDED'
          : refundedAmountCents > 0
            ? 'PARTIALLY_REFUNDED'
            : 'COMPLETED';

      if (payment.status !== status || payment.refundedAmountCents !== refundedAmountCents) {
        await tx.payment.update({ where: { id: paymentId }, data: { status, refundedAmountCents } });
      }
    });
  }

  private async reserveRefund(
    adminUserId: string,
    paymentId: string,
    amountCents: number | undefined,
    reason: string | null,
    idempotencyKey: string,
  ): Promise<{ refund: Refund; replayed: boolean }> {
    try {
      return await this.prisma.$transaction(async (tx) => {
        // Serialises concurrent refund requests for the same payment.
        await tx.$queryRaw`SELECT id FROM "Payment" WHERE id = ${paymentId} FOR UPDATE`;

        const existing = await tx.refund.findUnique({ where: { idempotencyKey } });
        if (existing) {
          if (existing.paymentId !== paymentId) {
            throw new ConflictException('IDEMPOTENCY_KEY_REUSED');
          }
          if (amountCents !== undefined && existing.amountCents !== amountCents) {
            throw new ConflictException('IDEMPOTENCY_KEY_REUSED');
          }
          return { refund: existing, replayed: true };
        }

        const payment = await tx.payment.findUnique({ where: { id: paymentId } });
        if (!payment) {
          throw new NotFoundException('Payment not found');
        }
        if (!REFUNDABLE_STATUSES.includes(payment.status)) {
          throw new BadRequestException('PAYMENT_NOT_REFUNDABLE');
        }
        const provider =
          payment.method === 'PAYPAL' ? 'PAYPAL' : payment.method === 'CREDIT_CARD' ? 'STRIPE' : null;
        if (!provider) {
          throw new BadRequestException('PROVIDER_NOT_SUPPORTED');
        }

        const captured = Math.round(payment.amount * 100);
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
            reason,
            requestedById: adminUserId,
          },
        });
        return { refund, replayed: false };
      });
    } catch (error) {
      // Two requests with the same new key raced past the lookup: the loser replays.
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
        const existing = await this.prisma.refund.findUnique({ where: { idempotencyKey } });
        if (existing && existing.paymentId === paymentId) {
          return { refund: existing, replayed: true };
        }
        throw new ConflictException('IDEMPOTENCY_KEY_REUSED');
      }
      throw error;
    }
  }

  private async applyProviderState(refund: Refund, providerRefundId: string | null, status: RefundStatus): Promise<Refund> {
    // A late "pending" event must not move a finished refund backwards.
    const nextStatus =
      TERMINAL_STATUSES.includes(refund.status) && status === 'PENDING' ? refund.status : status;
    const nextProviderId = refund.providerRefundId ?? providerRefundId;
    if (nextStatus === refund.status && nextProviderId === refund.providerRefundId) {
      return refund;
    }
    return this.prisma.refund.update({
      where: { id: refund.id },
      data: { status: nextStatus, providerRefundId: nextProviderId },
    });
  }

  private async createExternalRefund(data: {
    paymentId: string;
    amountCents: number;
    currency: string;
    provider: 'STRIPE' | 'PAYPAL';
    providerRefundId: string;
    status: RefundStatus;
  }): Promise<void> {
    try {
      await this.prisma.refund.create({
        data: { ...data, idempotencyKey: `${data.provider.toLowerCase()}:${data.providerRefundId}` },
      });
    } catch (error) {
      // Concurrent delivery of the same event: the other one created the row.
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
        const existing = await this.prisma.refund.findUnique({ where: { providerRefundId: data.providerRefundId } });
        if (existing) await this.applyProviderState(existing, data.providerRefundId, data.status);
        return;
      }
      throw error;
    }
  }

  private async lookupPayPalCaptureId(orderId?: string | null): Promise<string | undefined> {
    if (!orderId) return undefined;
    const order = await this.paypalService.getOrder(orderId);
    return PayPalService.extractCaptureId(order);
  }

  private static captureIdFromLinks(links: unknown): string | undefined {
    if (!Array.isArray(links)) return undefined;
    const up = links.find((l) => l && typeof l === 'object' && (l as { rel?: string }).rel === 'up') as
      | { href?: string }
      | undefined;
    const match = up?.href?.match(/\/captures\/([^/?#]+)/);
    return match?.[1];
  }

  private async audit(adminUserId: string, refund: Refund, description: string): Promise<void> {
    // Metadata only: no reason text, no payer data.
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
  }

  private async buildResult(refund: Refund, replayed: boolean): Promise<RefundResult> {
    const payment = await this.prisma.payment.findUnique({ where: { id: refund.paymentId } });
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
        id: payment!.id,
        status: payment!.status,
        amount: payment!.amount,
        currency: payment!.currency,
        refundedAmountCents: payment!.refundedAmountCents,
      },
      replayed,
    };
  }
}
