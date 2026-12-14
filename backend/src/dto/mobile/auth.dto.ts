import {
  IsIn,
  IsOptional,
  IsString,
  MaxLength,
  MinLength,
  ValidateIf,
} from 'class-validator';
import { IsStrongPassword } from '../../auth/is-strong-password.decorator';
import { IsSafeEmail } from '../../auth/is-safe-email.decorator';
import { PASSWORD_MIN_LENGTH } from '../../auth/password-policy';
import { MEDICAL_SPECIALIZATIONS } from '../../utils/medical-specializations';
import { LangBodyDto } from './common.dto';
import { NormalizeEmail } from '../../utils/email-normalization';

/** "web": tokens in HttpOnly cookies; "mobile": refresh token in the body. */
export const SESSION_CLIENTS = ['web', 'mobile'] as const;
export type SessionClient = (typeof SESSION_CLIENTS)[number];

export class LoginDto extends LangBodyDto {
  @NormalizeEmail()
  @IsString()
  @MaxLength(254)
  user: string;

  @IsString()
  @MinLength(1)
  pw: string;

  /**
   * Session type. Omitted by app builds before the refresh rollout: they get
   * the legacy 24 h token (deprecated, removed in the next release).
   */
  @IsOptional()
  @IsIn(SESSION_CLIENTS as unknown as string[])
  client?: SessionClient;
}

export class RefreshSessionDto extends LangBodyDto {
  /** Mobile only; the web client sends the refresh cookie instead. */
  @IsOptional()
  @IsString()
  @MaxLength(256)
  refreshToken?: string;
}

export class LogoutDto extends LangBodyDto {
  @IsOptional()
  @IsString()
  @MaxLength(256)
  refreshToken?: string;
}

export class VerifyMfaDto extends LangBodyDto {
  @IsString()
  @MinLength(1)
  @MaxLength(2048)
  mfaToken: string;

  @IsOptional()
  @IsString()
  @MaxLength(16)
  code?: string;

  @IsOptional()
  @IsString()
  @MaxLength(32)
  recoveryCode?: string;

  @IsOptional()
  @IsIn(SESSION_CLIENTS as unknown as string[])
  client?: SessionClient;
}

export class MfaChallengeDto extends LangBodyDto {
  @IsString()
  @MinLength(1)
  @MaxLength(2048)
  mfaToken: string;
}

export class MfaEnrolStartDto extends LangBodyDto {
  /** Current password, re-entered (step-up) before a factor can be bound. */
  @IsString()
  @MinLength(1)
  @MaxLength(256)
  password: string;
}

export class MfaRegenerateRecoveryCodesDto extends LangBodyDto {
  @IsString()
  @MinLength(1)
  @MaxLength(256)
  password: string;

  @IsString()
  @MinLength(1)
  @MaxLength(16)
  code: string;
}

export class MfaEnrolConfirmDto extends LangBodyDto {
  @IsString()
  @MinLength(1)
  @MaxLength(16)
  code: string;
}

export class MfaLoginEnrolConfirmDto extends LangBodyDto {
  @IsString()
  @MinLength(1)
  @MaxLength(2048)
  mfaToken: string;

  @IsString()
  @MinLength(1)
  @MaxLength(16)
  code: string;

  @IsOptional()
  @IsIn(SESSION_CLIENTS as unknown as string[])
  client?: SessionClient;
}

export class RegisterDto extends LangBodyDto {
  @IsString()
  @MinLength(1)
  firstname: string;

  @IsString()
  @MinLength(1)
  lastname: string;

  @NormalizeEmail()
  @IsSafeEmail()
  email: string;

  @IsString()
  @MinLength(PASSWORD_MIN_LENGTH)
  @IsStrongPassword()
  password: string;

  @IsOptional()
  @IsIn(['DOCTOR'])
  role?: 'DOCTOR';

  @ValidateIf((body) => body.role === 'DOCTOR')
  @IsString()
  @IsIn(MEDICAL_SPECIALIZATIONS as unknown as string[])
  specialization?: string;

  @ValidateIf((body) => body.role === 'DOCTOR')
  @IsString()
  @MinLength(1)
  clinic_address?: string;

  /**
   * Version of the terms the user accepted. Required: a missing value is
   * answered with LEGAL_ACCEPTANCE_REQUIRED, a stale one with
   * LEGAL_VERSION_MISMATCH (checked in the controller, not here, so the
   * client gets a specific code instead of a generic validation error).
   */
  @IsOptional()
  @IsString()
  @MaxLength(64)
  acceptedTermsVersion?: string;

  /** Version of the privacy policy the user accepted. See acceptedTermsVersion. */
  @IsOptional()
  @IsString()
  @MaxLength(64)
  acceptedPrivacyVersion?: string;
}

export class UpdateUserDataDto extends LangBodyDto {
  @IsOptional()
  @IsString()
  first_name?: string;

  @IsOptional()
  @IsString()
  last_name?: string;

  @IsOptional()
  dob?: number;

  @IsOptional()
  @IsString()
  city?: string;

  @IsOptional()
  @IsString()
  country?: string;

  @IsOptional()
  @IsString()
  phone?: string;

  @IsOptional()
  @IsString()
  address1?: string;

  @IsOptional()
  @IsString()
  postcode?: string;

  @IsOptional()
  @IsIn(['MALE', 'FEMALE', 'DIVERS'])
  gender?: 'MALE' | 'FEMALE' | 'DIVERS';
}

export class RequestPasswordResetDto extends LangBodyDto {
  @NormalizeEmail()
  @IsSafeEmail()
  email: string;
}

export class ResetPasswordDto extends LangBodyDto {
  @IsString()
  @MinLength(1)
  @MaxLength(128)
  token: string;

  @IsString()
  @MinLength(PASSWORD_MIN_LENGTH)
  @IsStrongPassword()
  password: string;
}

export class VerifyEmailDto extends LangBodyDto {
  @IsString()
  @MinLength(1)
  @MaxLength(128)
  token: string;
}

export class ResendVerificationEmailDto extends LangBodyDto {
  @NormalizeEmail()
  @IsSafeEmail()
  email: string;
}
