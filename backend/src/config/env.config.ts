/**
 * Centralized environment validation.
 * Fail fast at startup if required secrets are missing.
 */
export function validateEnvironment(): void {
  if (!process.env.JWT_SECRET?.trim()) {
    throw new Error(
      'JWT_SECRET environment variable is required. Set it in backend/.env or your deployment environment.',
    );
  }

  // Throws on an unparseable value so a typo cannot silently disable the gate.
  getEmailVerificationRequiredFrom();
  getTrustProxySetting();

  const isProd = process.env.NODE_ENV === 'production';
  if (isProd && !process.env.CORS_ORIGINS?.trim()) {
    throw new Error(
      'CORS_ORIGINS is required in production. Set an explicit allowlist of origins.',
    );
  }
}

export function getJwtSecret(): string {
  const secret = process.env.JWT_SECRET?.trim();
  if (!secret) {
    throw new Error('JWT_SECRET environment variable is required');
  }
  return secret;
}

export function getCorsOrigins(): string[] | boolean {
  const raw = process.env.CORS_ORIGINS?.trim();
  if (!raw) {
    // Development default: reflect request origin (same as origin: true)
    return true;
  }
  return raw.split(',').map((o) => o.trim()).filter(Boolean);
}

/** Base URL of the web app (used for password-reset / verification links in email). */
export function getFrontendUrl(): string {
  const raw = process.env.FRONTEND_URL?.trim() || process.env.WEB_APP_URL?.trim();
  if (raw) {
    return raw.replace(/\/$/, '');
  }
  return 'http://localhost:8080';
}

export function isFrontendUrlConfigured(): boolean {
  return Boolean(process.env.FRONTEND_URL?.trim() || process.env.WEB_APP_URL?.trim());
}

export type SmtpConfig = {
  host: string;
  port: number;
  secure: boolean;
  user: string;
  pass: string;
  from: string;
};

/** SMTP settings for transactional mail. Returns null when not fully configured. */
export function getSmtpConfig(): SmtpConfig | null {
  const host = process.env.SMTP_HOST?.trim();
  const user = process.env.SMTP_USER?.trim();
  const pass = process.env.SMTP_PASS?.trim();
  if (!host || !user || !pass) {
    return null;
  }

  const port = Number.parseInt(process.env.SMTP_PORT?.trim() || '587', 10);
  const secure =
    process.env.SMTP_SECURE?.trim().toLowerCase() === 'true' || port === 465;
  const from = process.env.SMTP_FROM?.trim() || user;

  return {
    host,
    port: Number.isFinite(port) ? port : 587,
    secure,
    user,
    pass,
    from,
  };
}

export function isProductionEnv(): boolean {
  return process.env.NODE_ENV === 'production';
}

/**
 * Login is refused for unverified accounts created on or after this instant
 * (EMAIL_VERIFICATION_REQUIRED_FROM, ISO 8601, e.g. "2026-12-15" = UTC midnight).
 * Unset or empty: the gate is OFF and every account can log in as before.
 * Accounts created before the date are never blocked (no lockout of legacy accounts).
 */
export function getEmailVerificationRequiredFrom(): Date | null {
  const raw = process.env.EMAIL_VERIFICATION_REQUIRED_FROM?.trim();
  if (!raw) {
    return null;
  }
  const parsed = parseStrictIsoDate(raw);
  if (!parsed) {
    throw new Error(
      `EMAIL_VERIFICATION_REQUIRED_FROM must be YYYY-MM-DD (UTC midnight) or a full ISO 8601 timestamp with Z or an offset, got "${raw}"`,
    );
  }
  return parsed;
}

const DATE_ONLY = /^(\d{4})-(\d{2})-(\d{2})$/;
const DATE_TIME_WITH_ZONE =
  /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2})(?:\.\d{1,3})?)?(?:Z|[+-]\d{2}:\d{2})$/;

/**
 * Accepts only "YYYY-MM-DD" (UTC midnight) or a full timestamp with an
 * explicit zone ("2026-12-15T08:00:00Z", "...+01:00"). Rejects local-time
 * datetimes, bare numbers and impossible dates (e.g. 2026-02-30).
 */
export function parseStrictIsoDate(raw: string): Date | null {
  const dateOnly = DATE_ONLY.exec(raw);
  if (dateOnly) {
    const [y, m, d] = dateOnly.slice(1).map(Number);
    const date = new Date(Date.UTC(y, m - 1, d));
    if (date.getUTCFullYear() !== y || date.getUTCMonth() !== m - 1 || date.getUTCDate() !== d) {
      return null;
    }
    return date;
  }
  const dateTime = DATE_TIME_WITH_ZONE.exec(raw);
  if (dateTime) {
    const [y, m, d, hh, mm, ss] = dateTime.slice(1).map((v) => (v === undefined ? 0 : Number(v)));
    const calendar = new Date(Date.UTC(y, m - 1, d));
    if (
      calendar.getUTCMonth() !== m - 1 ||
      calendar.getUTCDate() !== d ||
      hh > 23 ||
      mm > 59 ||
      ss > 59
    ) {
      return null;
    }
    const date = new Date(raw);
    return Number.isNaN(date.getTime()) ? null : date;
  }
  return null;
}

/** Defaults for the legal text versions a new user must accept at signup. */
export const DEFAULT_TERMS_VERSION = '2026-12';
export const DEFAULT_PRIVACY_VERSION = '2026-12';

export type LegalVersions = { terms: string; privacy: string };

/**
 * Current terms and privacy versions (TERMS_VERSION / PRIVACY_VERSION).
 * Bump these only together with a legally reviewed change of the published text.
 */
export function getCurrentLegalVersions(): LegalVersions {
  return {
    terms: process.env.TERMS_VERSION?.trim() || DEFAULT_TERMS_VERSION,
    privacy: process.env.PRIVACY_VERSION?.trim() || DEFAULT_PRIVACY_VERSION,
  };
}

/**
 * Express 'trust proxy' setting from TRUST_PROXY. Default (unset/empty/false):
 * off, req.ip is the socket peer. A number is a hop count; any other value is
 * passed to Express as-is (e.g. "loopback", "172.18.0.0/16", comma lists).
 * "true" (trust every hop) is refused because any client could then spoof
 * X-Forwarded-For and evade the per-IP throttler.
 */
export function getTrustProxySetting(): number | string | undefined {
  const raw = process.env.TRUST_PROXY?.trim();
  if (!raw || raw.toLowerCase() === 'false') {
    return undefined;
  }
  if (raw.toLowerCase() === 'true') {
    throw new Error(
      'TRUST_PROXY=true would trust any X-Forwarded-For header. Use a hop count (e.g. 1) or the proxy address/CIDR.',
    );
  }
  if (/^\d+$/.test(raw)) {
    return Number.parseInt(raw, 10);
  }
  return raw;
}

/** Mail links (with secrets) are logged only in development/test with MAIL_LOG_LINKS=true. */
export function shouldLogMailLinks(): boolean {
  const nodeEnv = process.env.NODE_ENV;
  return (
    (nodeEnv === 'development' || nodeEnv === 'test') &&
    process.env.MAIL_LOG_LINKS?.trim().toLowerCase() === 'true'
  );
}
