import { PaymentStatus } from '@prisma/client';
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
export function paypalCaptureMismatch(order: unknown, payment: PaymentAmountRef): string | null {
  const capture = PayPalService.extractCapture(order);
  if (!capture || capture.status !== 'COMPLETED') return 'NOT_COMPLETED';
  if (capture.customId && capture.customId !== payment.id) return 'PAYMENT_ID_MISMATCH';
  if (capture.amountCents !== toCents(payment.amount)) return 'AMOUNT_MISMATCH';
  if ((capture.currency ?? '').toUpperCase() !== payment.currency.toUpperCase()) return 'CURRENCY_MISMATCH';
  return null;
}
