import type { CookieOptions } from 'express';
import { getCookieSecure, getRefreshTokenTtlMs } from './env.config';

export const AUTH_COOKIE_NAME = 'homedx_auth';
/** Web refresh token cookie, sent only to the refresh endpoint (path-scoped). */
export const REFRESH_COOKIE_NAME = 'homedx_refresh';
export const REFRESH_COOKIE_PATH = '/gg-homedx-json/gg-api/v1/refresh-session';

/** Secure + SameSite=Strict unless COOKIE_SECURE=false (see env.config). */
function baseOptions(): CookieOptions {
  const secure = getCookieSecure();
  return {
    httpOnly: true,
    secure,
    sameSite: secure ? 'strict' : 'lax',
  };
}

/** Legacy (pre-refresh) access cookie: 24 h, matching the legacy token. */
export function getAuthCookieOptions(): CookieOptions {
  return { ...baseOptions(), maxAge: 24 * 60 * 60 * 1000, path: '/' };
}

/**
 * Short-lived access token cookie. The cookie outlives the JWT on purpose
 * (refresh lifetime): an expired JWT is still sent, so the server can answer
 * TOKEN_EXPIRED and the client refreshes instead of looking logged out.
 */
export function getAccessCookieOptions(familyExpiresAt?: Date): CookieOptions {
  return { ...baseOptions(), maxAge: cookieMaxAge(familyExpiresAt), path: '/' };
}

export function getRefreshCookieOptions(familyExpiresAt?: Date): CookieOptions {
  return { ...baseOptions(), maxAge: cookieMaxAge(familyExpiresAt), path: REFRESH_COOKIE_PATH };
}

/** Refresh lifetime, capped to the session family's absolute end when known. */
function cookieMaxAge(familyExpiresAt?: Date): number {
  const ttl = getRefreshTokenTtlMs();
  if (!familyExpiresAt) return ttl;
  return Math.max(0, Math.min(ttl, familyExpiresAt.getTime() - Date.now()));
}

export function getAuthCookieClearOptions(): CookieOptions {
  return { ...baseOptions(), path: '/' };
}

export function getRefreshCookieClearOptions(): CookieOptions {
  return { ...baseOptions(), path: REFRESH_COOKIE_PATH };
}
