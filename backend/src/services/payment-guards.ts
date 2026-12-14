import { Logger } from '@nestjs/common';
import { PaymentStatus, Prisma } from '@prisma/client';
import { PayPalService } from './paypal.service';

/** Statuses after a successful capture. A late success event must never reset these. */
export const SETTLED_PAYMENT_STATUSES: PaymentStatus[] = ['COMPLETED', 'PARTIALLY_REFUNDED', 'REFUNDED'];

export function toCents(amount: number): number {
  return Math.round(amount * 100);
}

interface PaymentAmountRef {
  id: string;
  amount: number;
  currency: string;
}

/**
 * Checks a succeeded Stripe PaymentIntent against the payment it should pay.
 * Returns a reason code, or null when it matches.
 */
export function stripeIntentMismatch(
  intent: {
    status?: string | null;
    amount_received?: number | null;
    currency?: string | null;
    metadata?: Record<string, string> | null;
  },
  payment: PaymentAmountRef,
): string | null {
  if (intent.status !== 'succeeded') return 'NOT_SUCCEEDED';
  if (intent.metadata?.paymentId !== payment.id) return 'PAYMENT_ID_MISMATCH';
  if (intent.amount_received !== toCents(payment.amount)) return 'AMOUNT_MISMATCH';
  if ((intent.currency ?? '').toLowerCase() !== payment.currency.toLowerCase()) return 'CURRENCY_MISMATCH';
  return null;
}

/**
 * Checks a captured PayPal order against the payment. Orders created before
 * custom_id was set have none; when present it must be the payment id.
 */
export function paypalCaptureMismatch(
  order: unknown,
  payment: PaymentAmountRef & { paypalCustomIdSet?: boolean },
): string | null {
  return paypalCaptureFieldsMismatch(PayPalService.extractCapture(order), payment);
}

/**
 * Same checks on an already extracted capture (order capture or a
 * PAYMENT.CAPTURE.* webhook resource). custom_id is required when the order
 * was created with it (paypalCustomIdSet), optional for legacy orders.
 */
export function paypalCaptureFieldsMismatch(
  capture: { status?: string; amountCents?: number; currency?: string; customId?: string } | undefined,
  payment: PaymentAmountRef & { paypalCustomIdSet?: boolean },
): string | null {
  if (!capture || capture.status !== 'COMPLETED') return 'NOT_COMPLETED';
  if (payment.paypalCustomIdSet && !capture.customId) return 'PAYMENT_ID_MISSING';
  if (capture.customId && capture.customId !== payment.id) return 'PAYMENT_ID_MISMATCH';
  if (capture.amountCents !== toCents(payment.amount)) return 'AMOUNT_MISMATCH';
  if ((capture.currency ?? '').toUpperCase() !== payment.currency.toUpperCase()) return 'CURRENCY_MISMATCH';
  return null;
}

/**
 * Derives Payment.refundedAmountCents and PARTIALLY_REFUNDED / REFUNDED from
 * the SUCCEEDED Refund rows. The caller must hold the payment row lock
 * (SELECT ... FOR UPDATE) in the same transaction.
 *
 * A refund on a payment that is not settled yet (refund before the success
 * event) never completes it: the payment stays as it is, failureReason is set
 * to PROVIDER_REFUNDED_WHILE_PENDING and an alert is logged.
 */
export async function recomputeRefundState(
  tx: Prisma.TransactionClient,
  paymentId: string,
  logger: Logger,
): Promise<void> {
  const payment = await tx.payment.findUnique({ where: { id: paymentId } });
  if (!payment) return;

  const agg = await tx.refund.aggregate({
    where: { paymentId, status: 'SUCCEEDED' },
    _sum: { amountCents: true },
  });
  const succeeded = agg._sum.amountCents ?? 0;

  if (!SETTLED_PAYMENT_STATUSES.includes(payment.status)) {
    if (succeeded > 0 && payment.failureReason !== 'PROVIDER_REFUNDED_WHILE_PENDING') {
      logger.error(`Payment ${paymentId}: refunded at the provider while ${payment.status}; not completed`);
      await tx.payment.update({
        where: { id: paymentId },
        data: { failureReason: 'PROVIDER_REFUNDED_WHILE_PENDING' },
      });
    }
    return;
  }

  const captured = toCents(payment.amount);
  if (succeeded > captured) {
    logger.error(`Payment ${paymentId}: succeeded refunds exceed captured amount`);
  }
  const refundedAmountCents = Math.min(succeeded, captured);
  const status: PaymentStatus =
    refundedAmountCents >= captured && captured > 0
      ? 'REFUNDED'
      : refundedAmountCents > 0
        ? 'PARTIALLY_REFUNDED'
        : 'COMPLETED';

  if (payment.status !== status || payment.refundedAmountCents !== refundedAmountCents) {
    await tx.payment.update({ where: { id: paymentId }, data: { status, refundedAmountCents } });
  }
}

/** Locks the payment row for the rest of the transaction. */
export async function lockPayment(tx: Prisma.TransactionClient, paymentId: string): Promise<void> {
  await tx.$queryRaw`SELECT id FROM "Payment" WHERE id = ${paymentId} FOR UPDATE`;
}
