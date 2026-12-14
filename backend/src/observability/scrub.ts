/**
 * PHI scrubber for error tracking (Sentry / GlitchTip).
 *
 * Pure functions, no SDK imports, so they are unit-testable. Error tracking
 * must never receive PHI: result payloads, patient identifiers, certificate
 * contents, credentials. Everything not provably safe is removed.
 */

/** Keys whose values are always replaced (matched case-insensitively, recursively). */
export const SENSITIVE_KEY_PATTERN =
  /result|value|class|patient|name|email|phone|birth|certificate|token|password/i;

export const REDACTED = '[Filtered]';

const MAX_DEPTH = 8;

/** Removes the query string and fragment from a URL or path. */
export function stripQuery(url: unknown): unknown {
  if (typeof url !== 'string') return url;
  return url.split(/[?#]/)[0];
}

/** Recursively replaces values of sensitive keys. Never mutates the input. */
export function scrubValue(input: unknown, depth = 0): unknown {
  if (input === null || typeof input !== 'object') return input;
  if (depth >= MAX_DEPTH) return REDACTED;
  if (Array.isArray(input)) return input.map((v) => scrubValue(v, depth + 1));
  const out: Record<string, unknown> = {};
  for (const [key, val] of Object.entries(input as Record<string, unknown>)) {
    out[key] = SENSITIVE_KEY_PATTERN.test(key) ? REDACTED : scrubValue(val, depth + 1);
  }
  return out;
}

/** Breadcrumb filter: http bodies/headers removed, URLs stripped of query, data scrubbed. */
export function scrubBreadcrumb<T extends Record<string, any>>(crumb: T | null): T | null {
  if (!crumb) return crumb;
  const out: Record<string, any> = { ...crumb };
  if (out.data && typeof out.data === 'object') {
    const data = scrubValue(out.data) as Record<string, any>;
    for (const k of ['body', 'request_body', 'response_body', 'headers', 'cookies']) {
      delete data[k];
    }
    if ('url' in data) data.url = stripQuery(data.url);
    if ('to' in data) data.to = stripQuery(data.to);
    if ('from' in data) data.from = stripQuery(data.from);
    out.data = data;
  }
  // Console breadcrumbs carry free text that may embed payloads.
  if (out.category === 'console') out.message = REDACTED;
  return out as T;
}

/**
 * Event filter (beforeSend). Removes request bodies, cookies, headers, query
 * strings, user data, free-text messages and exception messages; scrubs
 * extra/contexts/tags/breadcrumbs recursively. Stack frames are kept.
 */
export function scrubEvent<T extends Record<string, any>>(event: T): T {
  const out: Record<string, any> = { ...event };

  if (out.request && typeof out.request === 'object') {
    out.request = {
      method: out.request.method,
      url: stripQuery(out.request.url),
    };
  }

  delete out.user; // email, username, ip_address, id
  delete out.server_name;

  if (typeof out.message === 'string') out.message = REDACTED;
  if (out.logentry) out.logentry = { message: REDACTED };

  if (out.exception?.values) {
    out.exception = {
      ...out.exception,
      values: out.exception.values.map((v: Record<string, any>) => ({
        ...v,
        value: v.value === undefined ? v.value : REDACTED,
      })),
    };
  }

  for (const key of ['extra', 'contexts', 'tags']) {
    if (out[key]) out[key] = scrubValue(out[key]);
  }
  if (Array.isArray(out.breadcrumbs)) {
    out.breadcrumbs = out.breadcrumbs.map((b: Record<string, any>) => scrubBreadcrumb(b));
  }
  return out as T;
}
