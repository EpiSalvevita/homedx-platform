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
  const parsed = new Date(raw);
  if (Number.isNaN(parsed.getTime())) {
    throw new Error(
      `EMAIL_VERIFICATION_REQUIRED_FROM must be an ISO 8601 date (e.g. 2026-12-15), got "${raw}"`,
    );
  }
  return parsed;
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
