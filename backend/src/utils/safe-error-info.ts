/**
 * Log-safe description of a provider/library error: class name and code only.
 * Provider error objects (Stripe, PayPal) can carry request/response bodies,
 * headers and raw payloads; never log them whole.
 */
export function safeErrorInfo(error: unknown): string {
  if (error === null || typeof error !== 'object') return typeof error;
  const e = error as { constructor?: { name?: string }; code?: unknown; type?: unknown; statusCode?: unknown };
  const name = e.constructor?.name ?? 'Error';
  const code = [e.code, e.type, e.statusCode].find((v) => typeof v === 'string' || typeof v === 'number');
  return code === undefined ? name : `${name} (${String(code).slice(0, 64)})`;
}
