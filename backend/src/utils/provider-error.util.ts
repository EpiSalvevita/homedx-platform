/**
 * Payment-provider error helpers. Provider error objects can echo payer data
 * (names, emails, card details), so only the class, type, code and HTTP status
 * are ever logged.
 */
interface ProviderErrorLike {
  name?: unknown;
  type?: unknown;
  code?: unknown;
  statusCode?: unknown;
  status?: unknown;
}

export function providerStatusCode(error: unknown): number | undefined {
  const e = error as ProviderErrorLike | null | undefined;
  const status = e?.statusCode ?? e?.status;
  return typeof status === 'number' ? status : undefined;
}

export function describeProviderError(error: unknown): string {
  const e = error as ProviderErrorLike | null | undefined;
  const parts = [typeof e?.name === 'string' ? e.name : 'Error'];
  if (typeof e?.type === 'string') parts.push(`type=${e.type}`);
  if (typeof e?.code === 'string') parts.push(`code=${e.code}`);
  const status = providerStatusCode(error);
  if (status !== undefined) parts.push(`status=${status}`);
  return parts.join(' ');
}

/**
 * true only for a definitive rejection by the provider (4xx other than
 * timeout/conflict/rate limit). Timeouts, 5xx, network and unknown errors are
 * ambiguous: the provider may have acted, so callers must not assume failure.
 */
export function isDefinitiveProviderRejection(error: unknown): boolean {
  if (error instanceof DefinitiveRefundError) return true;
  const status = providerStatusCode(error);
  return status !== undefined && status >= 400 && status < 500 && ![408, 409, 425, 429].includes(status);
}

/** Raised before any provider call when a refund cannot be attempted at all. */
export class DefinitiveRefundError extends Error {
  constructor(code: string) {
    super(code);
    this.name = 'DefinitiveRefundError';
  }
}
