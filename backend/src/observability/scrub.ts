/**
 * PHI scrubber for error tracking (Sentry / GlitchTip): ALLOWLIST based.
 *
 * Pure functions, no SDK imports (unit-testable). Events and breadcrumbs are
 * rebuilt from scratch: only fields listed here survive; everything else
 * (extra, request body/cookies/headers/query, user, contexts/tags not listed,
 * frame variables, mechanism data, fingerprints, modules, free-text
 * breadcrumbs, console output) is dropped. Exception messages are redacted
 * unless they are a known static message; URL path segments outside a static
 * route-word list become ':x'.
 * Error tracking must never receive PHI.
 */

export const REDACTED = '[Filtered]';
const ID = ':id';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const CUID = /^c[a-z0-9]{24}$/i;
const DIGITS = /^\d{4,}$/;
const LONG_HEX = /^[0-9a-f]{16,}$/i;

/** Known route words (API endpoints, app routes, probes). Every other URL path segment becomes ':x'. */
const ROUTE_WORDS = new Set<string>(["gg-homedx-json","gg-api","v1","health","ready","api","envelope","store","security","add-identification-photo","add-rapid-test-photo","add-rapid-test-video","add-test","book-appointment","cancel-appointment","capture-paypal-order","confirm-stripe-payment","create-payment","create-paypal-order","create-stripe-payment-intent","export-questionnaire-submissions","finalize-test-submission","get-appointment","get-be-status-flags","get-certificate","get-certificate-pdf","get-doctor-availability","get-doctor-slots","get-doctors","get-last-test","get-legal-page","get-payment","get-payment-amount","get-questionnaire-definition","get-questionnaire-modules","get-questionnaire-submission","get-test-type-list","get-unread-notification-count","get-user-data","get-video-call-token","init-authentication","list-appointments","list-certificates","list-notifications","list-payments","login","mark-all-notifications-read","mark-notification-read","paypal","register-account","register-push-token","request-password-reset","resend-verification-email","reset-password","save-questionnaire-draft","set-doctor-availability","stripe","submit-cube-data","submit-questionnaire","unset-authentication","update-payment","update-user-data","verify-email","about","appointments","call","bluetooth","scan","certificates","doctor","dashboard","availability","questionnaires","doctors","appointment","forgot-password","home","legal","notifications","payments","profile","results","shop","signup","confirmation","tests","bluetooth-check","submission","cart","checkout","detail","done","product","webhooks"]);

/** Exception types whose message is static (no interpolated data) and may be sent verbatim. */
const STATIC_MESSAGES: Record<string, string[]> = {
  ThrottlerException: ['ThrottlerException: Too Many Requests'],
};
const TYPE_NAME = /^[A-Za-z_$][A-Za-z0-9_$.]{0,80}$/;

const ALLOWED_TAGS = new Set(['environment', 'release', 'level', 'handled', 'runtime', 'runtime.name', 'os.name', 'mechanism']);
const ALLOWED_CRUMB_CATEGORIES = new Set(['navigation', 'http']);

function isIdSegment(seg: string): boolean {
  return UUID.test(seg) || CUID.test(seg) || DIGITS.test(seg) || LONG_HEX.test(seg);
}

/** Replaces path segments that look like identifiers with ':id'. */
export function scrubPath(path: string): string {
  return path
    .split('/')
    .map((s) => (s && isIdSegment(decodeSafe(s)) ? ID : s))
    .join('/');
}

function decodeSafe(s: string): string {
  try {
    return decodeURIComponent(s);
  } catch {
    return s;
  }
}

/** URL path: every segment not in the static route-word list becomes ':x' (no IDs, no free text). */
export function scrubUrlPath(path: string): string {
  return path
    .split('/')
    .map((s) => (s === '' || ROUTE_WORDS.has(s) ? s : ':x'))
    .join('/');
}

const HOST_CHARS = /^[A-Za-z0-9.:[\]-]{1,100}$/;
const VALUE_CHARS = /^[A-Za-z0-9._@+:/ -]{1,100}$/;
const SYMBOL_CHARS = /^[A-Za-z0-9_$.<>:@ -]{1,120}$/;
const HTTP_METHODS = new Set(['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS']);

/**
 * URL without query/fragment/userinfo. The host is kept only when a "scheme://" is present; anything else
 * (relative paths, tokens, "tel:...") is treated as a path whose segments must be known route words.
 */
export function scrubUrl(url: unknown): string | undefined {
  if (typeof url !== 'string') return undefined;
  const noQuery = url.split(/[?#]/)[0];
  const m = /^([a-z][a-z0-9+.-]*:\/\/)([^/]*)(\/.*)?$/i.exec(noQuery);
  if (!m) return scrubUrlPath(noQuery);
  const host = (m[2] ?? '').replace(/^.*@/, '');
  return m[1] + (HOST_CHARS.test(host) ? host : REDACTED) + scrubUrlPath(m[3] ?? '');
}

/** The string if it matches the pattern (plain characters, bounded length), else undefined. */
function safeStr(v: unknown, re: RegExp = VALUE_CHARS): string | undefined {
  return typeof v === 'string' && re.test(v) ? v : undefined;
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type Obj = Record<string, any>;
const isObj = (v: unknown): v is Obj => v !== null && typeof v === 'object' && !Array.isArray(v);

function pick(src: unknown, keys: string[]): Obj | undefined {
  if (!isObj(src)) return undefined;
  const out: Obj = {};
  for (const k of keys) {
    const v = src[k];
    if (typeof v === 'string') {
      if (VALUE_CHARS.test(v)) out[k] = v;
    } else if (typeof v === 'number' || typeof v === 'boolean') out[k] = v;
  }
  return Object.keys(out).length ? out : undefined;
}

function scrubFrame(f: unknown): Obj | undefined {
  if (!isObj(f)) return undefined;
  const out = pick(f, ['filename', 'function', 'module', 'lineno', 'colno', 'in_app', 'package', 'platform']) ?? {};
  if (typeof out.filename === 'string') out.filename = scrubPath(out.filename);
  for (const k of ['function', 'module']) {
    if (typeof f[k] === 'string') {
      const ok = safeStr(f[k], SYMBOL_CHARS);
      if (ok) out[k] = ok;
      else delete out[k];
    }
  }
  return out; // vars, context_line, pre/post_context, abs_path dropped
}

function scrubException(ex: unknown): Obj | undefined {
  const values = Array.isArray(ex) ? ex : isObj(ex) ? ex.values : undefined;
  if (!Array.isArray(values)) return undefined;
  return {
    values: values.filter(isObj).map((v) => {
      const out: Obj = {};
      // type: class name only if it looks like one; value: redacted unless the (type, message) pair is a known static message.
      out.type = typeof v.type === 'string' && TYPE_NAME.test(v.type) ? v.type : REDACTED;
      out.value =
        typeof v.type === 'string' && typeof v.value === 'string' && STATIC_MESSAGES[v.type]?.includes(v.value)
          ? v.value
          : REDACTED;
      const mod = safeStr(v.module, SYMBOL_CHARS);
      if (mod) out.module = mod;
      const mech = pick(v.mechanism, ['type', 'handled', 'synthetic']);
      if (mech) out.mechanism = mech; // mechanism.data dropped
      const frames = v.stacktrace?.frames;
      if (Array.isArray(frames)) out.stacktrace = { frames: frames.map(scrubFrame).filter(Boolean) };
      return out;
    }),
  };
}

function scrubContexts(ctx: unknown): Obj | undefined {
  if (!isObj(ctx)) return undefined;
  const out: Obj = {};
  const runtime = pick(ctx.runtime, ['name', 'version']);
  const os = pick(ctx.os, ['name', 'version']);
  const app = pick(ctx.app, ['app_version', 'app_build', 'app_identifier']);
  const device = pick(ctx.device, ['model', 'family', 'simulator']);
  if (runtime) out.runtime = runtime;
  if (os) out.os = os;
  if (app) out.app = app;
  if (device) out.device = device;
  return Object.keys(out).length ? out : undefined;
}

function scrubTags(tags: unknown): Obj | undefined {
  if (!isObj(tags)) return undefined;
  const out: Obj = {};
  for (const [k, v] of Object.entries(tags)) {
    if (ALLOWED_TAGS.has(k)) {
      if (typeof v === 'boolean') out[k] = v;
      else if (safeStr(v)) out[k] = v;
    }
  }
  return Object.keys(out).length ? out : undefined;
}

/** Transaction/route names: path segments that look like IDs replaced. */
export function scrubTransactionName(name: unknown): string | undefined {
  if (typeof name !== 'string') return undefined;
  return name
    .split(/\s+/)
    .map((tok) => (HTTP_METHODS.has(tok) ? tok : scrubUrl(tok) ?? REDACTED))
    .join(' ')
    .slice(0, 200);
}

/** Breadcrumb filter: only allowlisted categories survive, with allowlisted fields. */
export function scrubBreadcrumb<T extends Obj>(crumb: T | null): T | null {
  if (!isObj(crumb) || typeof crumb.category !== 'string' || !ALLOWED_CRUMB_CATEGORIES.has(crumb.category)) return null;
  const out: Obj = {};
  for (const k of ['category', 'level', 'timestamp', 'type']) {
    const v = crumb[k];
    if (typeof v === 'number' || safeStr(v)) out[k] = v;
  }
  const d = isObj(crumb.data) ? crumb.data : {};
  const data: Obj = {};
  if (crumb.category === 'navigation') {
    for (const k of ['from', 'to']) if (typeof d[k] === 'string') data[k] = scrubUrl(d[k]);
  } else {
    if (typeof d.method === 'string') data.method = d.method.slice(0, 10);
    if (typeof d.status_code === 'number') data.status_code = d.status_code;
    if (typeof d.url === 'string') data.url = scrubUrl(d.url); // http.query / http.fragment dropped
  }
  if (Object.keys(data).length) out.data = data;
  return out as T;
}

/** beforeSend: rebuild the event from allowlisted fields only. */
export function scrubEvent<T extends Obj>(event: T): T {
  const out: Obj = {};
  for (const k of ['event_id', 'timestamp', 'platform', 'level', 'environment', 'release', 'dist', 'type']) {
    const v = event[k];
    if (typeof v === 'number' || safeStr(v)) out[k] = v;
  }
  if (isObj(event.sdk)) out.sdk = pick(event.sdk, ['name', 'version']);
  if (isObj(event.debug_meta) && Array.isArray(event.debug_meta.images)) {
    // debug ids only: code/debug file paths and any other field are dropped
    const images = event.debug_meta.images
      .map((i: unknown) => pick(i, ['type', 'debug_id', 'code_id', 'image_addr', 'image_size']))
      .filter(Boolean);
    if (images.length) out.debug_meta = { images };
  }
  const tx = scrubTransactionName(event.transaction);
  if (tx) out.transaction = tx;
  if (isObj(event.request)) {
    const req: Obj = {};
    if (typeof event.request.method === 'string') req.method = event.request.method.slice(0, 10);
    const url = scrubUrl(event.request.url);
    if (url) req.url = url; // data, cookies, headers, query_string, env dropped
    if (Object.keys(req).length) out.request = req;
  }
  const exception = scrubException(event.exception);
  if (exception) out.exception = exception;
  const contexts = scrubContexts(event.contexts);
  if (contexts) out.contexts = contexts;
  const tags = scrubTags(event.tags);
  if (tags) out.tags = tags;
  if (Array.isArray(event.breadcrumbs)) {
    out.breadcrumbs = event.breadcrumbs.map((b: Obj) => scrubBreadcrumb(b)).filter(Boolean);
  }
  // Dropped by omission: message/logentry (never used), user, extra, server_name, fingerprint, modules, threads, spans, measurements, sdk internals.
  return out as T;
}
