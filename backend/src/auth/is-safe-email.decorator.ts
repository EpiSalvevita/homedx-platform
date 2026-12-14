import { applyDecorators } from '@nestjs/common';
import { IsEmail, Matches, MaxLength } from 'class-validator';

/**
 * Characters that are legal in RFC 5322 addresses (quoted local parts,
 * comments, groups, display names, address lists) but that mail libraries may
 * interpret as address syntax: `"a@evil.com, b"@example.com` passes IsEmail()
 * and nodemailer's address parser would send to a@evil.com. homeDX never needs
 * them, so quotes, commas, semicolons, colons, angle and square brackets,
 * parentheses, backslashes and whitespace are rejected.
 */
const SAFE_EMAIL_CHARS = /^[^\s"'(),:;<>[\]\\]+$/;

/** IsEmail() plus the character ban above; use for every DTO email that may receive mail. */
export function IsSafeEmail(): PropertyDecorator {
  return applyDecorators(
    IsEmail(),
    MaxLength(254),
    Matches(SAFE_EMAIL_CHARS, { message: 'email contains unsupported characters' }),
  );
}
