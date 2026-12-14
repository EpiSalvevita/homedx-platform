import { BadRequestException } from '@nestjs/common';
import { getCurrentLegalVersions, LegalVersions } from '../config/env.config';

/** Returned when acceptedTermsVersion or acceptedPrivacyVersion is missing or empty. */
export const LEGAL_ACCEPTANCE_REQUIRED = 'LEGAL_ACCEPTANCE_REQUIRED';
/** Returned when an accepted version differs from the server's current version. */
export const LEGAL_VERSION_MISMATCH = 'LEGAL_VERSION_MISMATCH';

export const LEGAL_ACCEPTANCE_CODES = [LEGAL_ACCEPTANCE_REQUIRED, LEGAL_VERSION_MISMATCH];

/**
 * Checks that the client accepted exactly the current terms and privacy
 * versions. Throws a BadRequestException carrying one of the codes above.
 */
export function assertCurrentLegalAcceptance(
  acceptedTermsVersion: string | undefined | null,
  acceptedPrivacyVersion: string | undefined | null,
): LegalVersions {
  const terms = acceptedTermsVersion?.trim();
  const privacy = acceptedPrivacyVersion?.trim();
  if (!terms || !privacy) {
    throw new BadRequestException(LEGAL_ACCEPTANCE_REQUIRED);
  }
  const current = getCurrentLegalVersions();
  if (terms !== current.terms || privacy !== current.privacy) {
    throw new BadRequestException(LEGAL_VERSION_MISMATCH);
  }
  return current;
}
