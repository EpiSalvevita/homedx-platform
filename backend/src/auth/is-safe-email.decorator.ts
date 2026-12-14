import { applyDecorators } from '@nestjs/common';
import { IsEmail, Matches, MaxLength } from 'class-validator';

/**
 * Printable ASCII without the characters that mail libraries may read as
 * address syntax (quoted local parts, comments, groups, display names,
 * address lists): space, " ( ) , : ; < > [ ] \.
 * `"a@evil.com, b"@example.com` passes IsEmail() and nodemailer's address
 * parser would deliver to a@evil.com. The apostrophe stays allowed
 * (o'brien@example.com is common and not list syntax). Non-ASCII (homoglyph
 * domains, UTF-8 local parts) is rejected; IDN domains must be punycode
 * (xn--...).
 */
const SAFE_EMAIL_CHARS = /^[\x21\x23-\x27\x2A\x2B\x2D-\x39\x3D\x3F-\x5A\x5E-\x7E]+$/;

/**
 * IsEmail() plus the character rule above and RFC 5321 length.
 * Used by RegisterDto.email, RequestPasswordResetDto.email and
 * ResendVerificationEmailDto.email (every DTO email that can receive mail).
 * Combine with NormalizeEmail() so the value is trimmed and lower-cased first.
 */
export function IsSafeEmail(): PropertyDecorator {
  return applyDecorators(
    IsEmail(),
    MaxLength(254),
    Matches(SAFE_EMAIL_CHARS, { message: 'email contains unsupported characters' }),
  );
}
