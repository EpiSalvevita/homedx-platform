import { UnauthorizedException } from '@nestjs/common';

/** Machine-readable codes for the session and MFA flows (mobile API). */
export const TOKEN_EXPIRED = 'TOKEN_EXPIRED';
export const TOKEN_INVALID = 'TOKEN_INVALID';
export const REFRESH_INVALID = 'REFRESH_INVALID';
export const MFA_REQUIRED = 'MFA_REQUIRED';
export const MFA_ENROLMENT_REQUIRED = 'MFA_ENROLMENT_REQUIRED';
export const MFA_INVALID_CODE = 'MFA_INVALID_CODE';
export const MFA_LOCKED = 'MFA_LOCKED';
export const MFA_CHALLENGE_INVALID = 'MFA_CHALLENGE_INVALID';
export const MFA_ALREADY_ENABLED = 'MFA_ALREADY_ENABLED';
export const MFA_NOT_ELIGIBLE = 'MFA_NOT_ELIGIBLE';
export const MFA_ENROLMENT_EXPIRED = 'MFA_ENROLMENT_EXPIRED';
export const MFA_PASSWORD_INVALID = 'MFA_PASSWORD_INVALID';
export const MFA_EMAIL_UNVERIFIED = 'MFA_EMAIL_UNVERIFIED';
/** Login without "client" for an MFA-eligible role, or after LEGACY_SESSIONS_UNTIL. */
export const APP_UPDATE_REQUIRED = 'APP_UPDATE_REQUIRED';

export const MFA_ERROR_CODES = [
  MFA_PASSWORD_INVALID,
  MFA_EMAIL_UNVERIFIED,
  MFA_INVALID_CODE,
  MFA_LOCKED,
  MFA_CHALLENGE_INVALID,
  MFA_ALREADY_ENABLED,
  MFA_NOT_ELIGIBLE,
  MFA_ENROLMENT_EXPIRED,
];

/** 401 with a machine-readable code; the mobile exception filter passes it through. */
export function unauthorized(code: string, message: string): UnauthorizedException {
  return new UnauthorizedException({ statusCode: 401, error: 'Unauthorized', message, code });
}

/** Thrown by MfaService; the controller answers { success: false, error: code }. */
export class MfaError extends Error {
  constructor(public readonly code: string) {
    super(code);
    this.name = 'MfaError';
  }
}
