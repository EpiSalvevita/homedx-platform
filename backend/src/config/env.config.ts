import { Logger } from '@nestjs/common';
import { createHash, hkdfSync } from 'crypto';
import { isIP } from 'net';
import * as ipaddr from 'ipaddr.js';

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
  validateLegalVersions();
  validateSessionAndMfaConfig();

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
export const MAX_LEGAL_VERSION_LENGTH = 64;

/** Startup check: versions must fit what register-account accepts (MaxLength 64). */
export function validateLegalVersions(): void {
  const current = getCurrentLegalVersions();
  for (const [name, value] of [
    ['TERMS_VERSION', current.terms],
    ['PRIVACY_VERSION', current.privacy],
  ] as const) {
    if (value.length > MAX_LEGAL_VERSION_LENGTH) {
      throw new Error(`${name} must be at most ${MAX_LEGAL_VERSION_LENGTH} characters`);
    }
  }
}

/** One-line description of the email verification gate for the startup log. */
export function describeEmailVerificationGate(): string {
  const cutoff = getEmailVerificationRequiredFrom();
  return cutoff
    ? `Email verification gate ON: unverified accounts created at or after ${cutoff.toISOString()} cannot log in`
    : 'Email verification gate OFF (EMAIL_VERIFICATION_REQUIRED_FROM not set)';
}

export function getCurrentLegalVersions(): LegalVersions {
  return {
    terms: process.env.TERMS_VERSION?.trim() || DEFAULT_TERMS_VERSION,
    privacy: process.env.PRIVACY_VERSION?.trim() || DEFAULT_PRIVACY_VERSION,
  };
}

const TRUST_ALL_SPELLINGS = new Set(['true', '*', 'all', 'any', '0.0.0.0/0', '::/0', '0/0']);
const TRUST_PROXY_NAMES = new Set(['loopback']);
const MAX_TRUST_PROXY_HOPS = 3;

function trustProxyError(detail: string): Error {
  return new Error(
    `TRUST_PROXY is invalid: ${detail}. Use a hop count (1-${MAX_TRUST_PROXY_HOPS}), "loopback", or the proxy address/CIDR (IPv4 /8 or longer, IPv6 /32 or longer). Leave it unset when the backend is reachable without the proxy.`,
  );
}

/** True when an IPv6 address lies in ::ffff:0:0/96 (IPv4-mapped) or ::/96 (IPv4-compatible). */
function isIPv4MappedOrCompatible(addr: ipaddr.IPv6): boolean {
  const p = addr.parts;
  return p.slice(0, 5).every((x) => x === 0) && (p[5] === 0xffff || p[5] === 0);
}

const IPV4_MAPPED_START = ipaddr.IPv6.parse('::ffff:0:0');
const IPV4_COMPATIBLE_START = ipaddr.IPv6.parse('::');

function validateTrustProxyEntry(entry: string): void {
  const lower = entry.toLowerCase();
  if (TRUST_ALL_SPELLINGS.has(lower)) {
    throw trustProxyError(`"${entry}" trusts every client`);
  }
  if (TRUST_PROXY_NAMES.has(lower)) return;
  if (lower === 'linklocal' || lower === 'uniquelocal') {
    throw trustProxyError(`"${entry}" covers whole private ranges (LAN clients could spoof X-Forwarded-For)`);
  }
  const [address, prefixRaw, ...rest] = entry.split('/');
  // net.isIP first: only canonical spellings (no hex/octal IPv4 forms that
  // ipaddr.js would also accept), then ipaddr.js for range semantics.
  const family = isIP(address);
  if (!family || rest.length > 0) {
    throw trustProxyError(`"${entry}" is not an IP address or CIDR`);
  }
  if (prefixRaw !== undefined && !/^\d+$/.test(prefixRaw)) {
    throw trustProxyError(`"${entry}" has an invalid prefix`);
  }
  let parsed: ipaddr.IPv4 | ipaddr.IPv6;
  try {
    parsed = ipaddr.parse(address);
  } catch {
    // e.g. "::172.18.0.3": valid for net.isIP but not for proxy-addr/ipaddr.js.
    throw trustProxyError(`"${entry}" is not an address Express can use`);
  }
  const maxPrefix = family === 4 ? 32 : 128;
  const prefix = prefixRaw === undefined ? maxPrefix : Number.parseInt(prefixRaw, 10);
  if (prefix > maxPrefix) {
    throw trustProxyError(`"${entry}" has an invalid prefix`);
  }
  if (parsed.kind() === 'ipv4') {
    // RFC 1918 ranges (10/8, 172.16/12, 192.168/16) are accepted: see the
    // TRUST_PROXY notes in docs/ENV_SETUP.md for the LAN spoofing risk.
    if (prefix < 8) throw trustProxyError(`"${entry}" is wider than /8`);
    return;
  }
  const v6 = parsed as ipaddr.IPv6;
  // Any spelling of the IPv4-mapped/compatible space (::ffff:0:0/96,
  // 0:0:0:0:0:ffff::/96, 0::ffff:0:0/96, ...) and any wider range that
  // contains it would let IPv4 clients match. Write IPv4 proxies as IPv4.
  const containsMappedSpace =
    prefix <= 96 &&
    (IPV4_MAPPED_START.match(v6, prefix) || IPV4_COMPATIBLE_START.match(v6, prefix));
  if (v6.isIPv4MappedAddress() || isIPv4MappedOrCompatible(v6) || containsMappedSpace) {
    if (!(prefix === 128 && v6.toNormalizedString() === '0:0:0:0:0:0:0:1')) {
      throw trustProxyError(`"${entry}" is or contains IPv4-mapped/compatible addresses; use the IPv4 form`);
    }
  }
  if (prefix < 32) throw trustProxyError(`"${entry}" is wider than /32`);
}

/**
 * Express 'trust proxy' setting from TRUST_PROXY. Default (unset/empty/false):
 * off, req.ip is the socket peer. A number is a hop count (1-3); otherwise a
 * comma list of "loopback", IP addresses or CIDRs. Trust-all spellings, huge
 * ranges and the named private ranges are refused: any client in a trusted
 * range could spoof X-Forwarded-For and evade the per-IP throttler.
 */
export function getTrustProxySetting(): number | string | undefined {
  const raw = process.env.TRUST_PROXY?.trim();
  if (!raw || raw.toLowerCase() === 'false') {
    return undefined;
  }
  if (/^\d+$/.test(raw)) {
    const hops = Number.parseInt(raw, 10);
    if (hops < 1 || hops > MAX_TRUST_PROXY_HOPS) {
      throw trustProxyError(`hop count ${raw} is out of range`);
    }
    return hops;
  }
  const entries = raw.split(',').map((e) => e.trim()).filter(Boolean);
  if (entries.length === 0) {
    throw trustProxyError('no entries');
  }
  entries.forEach(validateTrustProxyEntry);
  return entries.join(', ');
}

/** Mail links (with secrets) are logged only in development/test with MAIL_LOG_LINKS=true. */
export function shouldLogMailLinks(): boolean {
  const nodeEnv = process.env.NODE_ENV;
  return (
    (nodeEnv === 'development' || nodeEnv === 'test') &&
    process.env.MAIL_LOG_LINKS?.trim().toLowerCase() === 'true'
  );
}

/// ---------------------------------------------------------------------------
/// Sessions (access + rotating refresh tokens) and MFA
/// ---------------------------------------------------------------------------

function parseBoundedInt(name: string, fallback: number, min: number, max: number): number {
  const raw = process.env[name]?.trim();
  if (!raw) return fallback;
  if (!/^\d+$/.test(raw)) {
    throw new Error(`${name} must be a whole number between ${min} and ${max}`);
  }
  const value = Number.parseInt(raw, 10);
  if (value < min || value > max) {
    throw new Error(`${name} must be between ${min} and ${max} (got ${raw})`);
  }
  return value;
}

/** Access token lifetime in seconds (ACCESS_TOKEN_TTL_MINUTES, default 15, 1-60). */
export function getAccessTokenTtlSeconds(): number {
  return parseBoundedInt('ACCESS_TOKEN_TTL_MINUTES', 15, 1, 60) * 60;
}

/** Refresh token lifetime in ms, sliding per rotation (REFRESH_TOKEN_TTL_DAYS, default 30, 1-90). */
export function getRefreshTokenTtlMs(): number {
  return parseBoundedInt('REFRESH_TOKEN_TTL_DAYS', 30, 1, 90) * 24 * 60 * 60 * 1000;
}

/** Roles that may enrol a TOTP second factor. */
export const MFA_ELIGIBLE_ROLES = ['ADMIN', 'DOCTOR'] as const;

/**
 * Roles that must use a second factor (MFA_REQUIRED_ROLES, comma list of
 * ADMIN / DOCTOR). Default: ADMIN only. Set to "none" to disable enforcement
 * (enrolment stays available). Unknown roles stop startup.
 */
export function getMfaRequiredRoles(): string[] {
  const raw = process.env.MFA_REQUIRED_ROLES?.trim();
  if (raw === undefined || raw === '') return ['ADMIN'];
  if (raw.toLowerCase() === 'none') return [];
  const roles = raw.split(',').map((r) => r.trim().toUpperCase()).filter(Boolean);
  for (const role of roles) {
    if (!(MFA_ELIGIBLE_ROLES as readonly string[]).includes(role)) {
      throw new Error(
        `MFA_REQUIRED_ROLES contains "${role}"; allowed: ${MFA_ELIGIBLE_ROLES.join(', ')} or "none"`,
      );
    }
  }
  return Array.from(new Set(roles));
}

export type MfaKey = { id: string; key: Buffer };

function parseMfaKey(name: string, raw: string): MfaKey {
  const value = raw.trim();
  let key: Buffer | null = null;
  if (/^[0-9a-fA-F]{64}$/.test(value)) {
    key = Buffer.from(value, 'hex');
  } else if (/^[A-Za-z0-9+/_-]{43}=?$/.test(value)) {
    key = Buffer.from(value.replace(/-/g, '+').replace(/_/g, '/'), 'base64');
  }
  if (!key || key.length !== 32) {
    throw new Error(`${name} must be 32 random bytes, as 64 hex characters or base64 (openssl rand -base64 32)`);
  }
  return { id: createHash('sha256').update(key).digest('hex').slice(0, 8), key };
}

/**
 * AES-256-GCM keys for TOTP secrets. MFA_ENCRYPTION_KEY encrypts new secrets;
 * MFA_ENCRYPTION_KEY_PREVIOUS (optional, comma list) only decrypts, for key
 * rotation: a secret is re-encrypted with the current key on its next use.
 * Required whenever NODE_ENV is not "development" or "test" (production,
 * staging, NAS preview, unset). Only in development and test a key is derived
 * from JWT_SECRET so local runs and CI work without extra setup.
 */
export function getMfaEncryptionKeys(): { current: MfaKey; previous: MfaKey[] } {
  const raw = process.env.MFA_ENCRYPTION_KEY?.trim();
  let current: MfaKey;
  if (raw) {
    current = parseMfaKey('MFA_ENCRYPTION_KEY', raw);
  } else if (!isDevOrTestEnv()) {
    throw new Error(
      'MFA_ENCRYPTION_KEY is required unless NODE_ENV is development or test (openssl rand -base64 32)',
    );
  } else {
    const derived = Buffer.from(
      hkdfSync('sha256', getJwtSecret(), 'homedx-mfa-dev', 'mfa-secret-key', 32),
    );
    current = { id: createHash('sha256').update(derived).digest('hex').slice(0, 8), key: derived };
  }
  const previous = (process.env.MFA_ENCRYPTION_KEY_PREVIOUS ?? '')
    .split(',')
    .map((k) => k.trim())
    .filter(Boolean)
    .map((k) => parseMfaKey('MFA_ENCRYPTION_KEY_PREVIOUS', k));
  return { current, previous };
}

function isDevOrTestEnv(): boolean {
  return process.env.NODE_ENV === 'development' || process.env.NODE_ENV === 'test';
}

/** Default end of the legacy 24 h session path (clients without "client"). */
export const DEFAULT_LEGACY_SESSIONS_UNTIL = '2027-03-31';

/**
 * Until this instant (LEGACY_SESSIONS_UNTIL, YYYY-MM-DD UTC, default
 * 2027-03-31) patients on app builds without refresh support still get the
 * legacy 24 h token, and tokens without "typ" are accepted. Afterwards both
 * are refused. Set to "off" to end the legacy path immediately.
 */
export function getLegacySessionsUntil(): Date | null {
  const raw = process.env.LEGACY_SESSIONS_UNTIL?.trim() || DEFAULT_LEGACY_SESSIONS_UNTIL;
  if (raw.toLowerCase() === 'off') return null;
  const parsed = parseStrictIsoDate(raw);
  if (!parsed) {
    throw new Error('LEGACY_SESSIONS_UNTIL must be YYYY-MM-DD (UTC) or "off"');
  }
  return parsed;
}

export function legacySessionsAllowed(now: Date = new Date()): boolean {
  const until = getLegacySessionsUntil();
  return until !== null && now.getTime() < until.getTime();
}

/**
 * Absolute lifetime of a session family, independent of refreshes
 * (SESSION_MAX_AGE_HOURS, default 720 = 30 days, 1-2160; for ADMIN and DOCTOR
 * SESSION_MAX_AGE_HOURS_PRIVILEGED, default 12, 1-720). After it the user
 * signs in again (with MFA where enabled).
 */
export function getSessionMaxAgeMs(role: string): number {
  const hours = (MFA_ELIGIBLE_ROLES as readonly string[]).includes(role)
    ? parseBoundedInt('SESSION_MAX_AGE_HOURS_PRIVILEGED', 12, 1, 720)
    : parseBoundedInt('SESSION_MAX_AGE_HOURS', 720, 1, 2160);
  return hours * 60 * 60 * 1000;
}

/**
 * Secure flag of the auth cookies (COOKIE_SECURE=true|false). Default true
 * unless NODE_ENV is development or test, so a missing or unusual NODE_ENV
 * never sends session cookies over plain HTTP. Set false only for an HTTP-only
 * LAN preview. SameSite is Strict with Secure, Lax without.
 */
export function getCookieSecure(): boolean {
  const raw = process.env.COOKIE_SECURE?.trim().toLowerCase();
  if (!raw) return !isDevOrTestEnv();
  if (raw === 'true') return true;
  if (raw === 'false') return false;
  throw new Error('COOKIE_SECURE must be "true" or "false"');
}

/** Startup warning text when session cookies would travel over plain HTTP in production. */
export function cookieSecurityWarning(): string | null {
  if (process.env.NODE_ENV === 'production' && !getCookieSecure()) {
    return (
      'COOKIE_SECURE=false with NODE_ENV=production: session cookies are sent without Secure ' +
      '(also over plain HTTP) and with SameSite=Lax. Only acceptable for an HTTP-only LAN preview.'
    );
  }
  return null;
}

export function validateSessionAndMfaConfig(): void {
  getLegacySessionsUntil();
  getSessionMaxAgeMs('USER');
  getSessionMaxAgeMs('ADMIN');
  getCookieSecure();
  const cookieWarning = cookieSecurityWarning();
  if (cookieWarning) new Logger('Config').warn(cookieWarning);
  getAccessTokenTtlSeconds();
  getRefreshTokenTtlMs();
  getMfaRequiredRoles();
  getMfaEncryptionKeys();
}
