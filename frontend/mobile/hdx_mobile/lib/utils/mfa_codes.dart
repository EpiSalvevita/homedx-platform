import '../l10n/app_localizations.dart';

/// Server codes of the second-factor (TOTP) flow.
const String kMfaRequiredCode = 'MFA_REQUIRED';
const String kMfaEnrolmentRequiredCode = 'MFA_ENROLMENT_REQUIRED';
const String kMfaInvalidCode = 'MFA_INVALID_CODE';
const String kMfaLockedCode = 'MFA_LOCKED';
const String kMfaChallengeInvalidCode = 'MFA_CHALLENGE_INVALID';
const String kMfaAlreadyEnabledCode = 'MFA_ALREADY_ENABLED';
const String kMfaNotEligibleCode = 'MFA_NOT_ELIGIBLE';
const String kMfaEnrolmentExpiredCode = 'MFA_ENROLMENT_EXPIRED';
const String kMfaPasswordInvalidCode = 'MFA_PASSWORD_INVALID';
const String kMfaEmailUnverifiedCode = 'MFA_EMAIL_UNVERIFIED';
const String kMfaUnavailableCode = 'MFA_UNAVAILABLE';
/// Client-side: HTTP 429 from the rate limiter.
const String kMfaRateLimitedCode = 'MFA_RATE_LIMITED';

bool isMfaLoginCode(String code) =>
    code == kMfaRequiredCode || code == kMfaEnrolmentRequiredCode;

/// Localized message for an MFA error code (unknown codes: generic message).
String localizeMfaError(String? code, AppLocalizations l10n) {
  switch (code) {
    case kMfaInvalidCode:
      return l10n.mfaErrorInvalidCode;
    case kMfaLockedCode:
      return l10n.mfaErrorLocked;
    case kMfaChallengeInvalidCode:
      return l10n.mfaErrorChallengeExpired;
    case kMfaEnrolmentExpiredCode:
      return l10n.mfaErrorEnrolmentExpired;
    case kMfaAlreadyEnabledCode:
      return l10n.mfaErrorAlreadyEnabled;
    case kMfaNotEligibleCode:
      return l10n.mfaErrorNotEligible;
    case kMfaRateLimitedCode:
      return l10n.mfaErrorRateLimited;
    case kMfaPasswordInvalidCode:
      return l10n.mfaErrorPasswordInvalid;
    case kMfaEmailUnverifiedCode:
      return l10n.mfaErrorEmailUnverified;
    case kMfaUnavailableCode:
      return l10n.mfaErrorUnavailable;
    default:
      return l10n.mfaErrorGeneric;
  }
}
