import {
  Injectable,
  UnauthorizedException,
  BadRequestException,
  ForbiddenException,
  Logger,
} from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { PrismaService } from './prisma.service';
import * as bcrypt from 'bcrypt';
import { createHash, randomBytes } from 'crypto';
import {
  getEmailVerificationRequiredFrom,
  getJwtSecret,
  isProductionEnv,
  LegalVersions,
} from '../config/env.config';
import {
  EMAIL_NOT_VERIFIED,
  loginInvalidCredentialsMessage,
  passwordResetInvalidMessage,
  passwordResetSentMessage,
  passwordResetSuccessMessage,
} from '../utils/login-messages';
import { registrationEmailExistsMessage } from '../utils/registration-messages';
import { isStrongPassword } from '../auth/password-policy';
import { assertCurrentLegalAcceptance } from '../utils/legal-acceptance';
import { AuditLogService } from './audit-log.service';
import { EmailService } from './email.service';
import {
  emailVerificationInvalidMessage,
  emailVerificationSentMessage,
  emailVerificationSuccessMessage,
} from '../utils/email-messages';

@Injectable()
export class AuthService {
  private readonly logger = new Logger(AuthService.name);

  /// Resend throttle for verification mails, per account. Within the cooldown
  /// or above the hourly cap the request is answered with the same neutral
  /// message but the token is neither rotated nor re-sent, so nobody can keep
  /// invalidating another person's link.
  static readonly VERIFICATION_RESEND_COOLDOWN_MS = 60 * 1000;
  static readonly VERIFICATION_RESEND_WINDOW_MS = 60 * 60 * 1000;
  static readonly VERIFICATION_RESEND_MAX_PER_WINDOW = 5;

  /// Dummy bcrypt hash so non-existent accounts still incur a compare (constant-time login).
  private static readonly DUMMY_PASSWORD_HASH =
    '$2b$12$yks6owW0p0GmHXshuNXrzepXqI87jlLrTd9ZOJ/pu4PNjgXpgq8qa';

  constructor(
    private prisma: PrismaService,
    private jwtService: JwtService,
    private auditLogService: AuditLogService,
    private emailService: EmailService,
  ) {}

  private signAccessToken(user: {
    id: string;
    email: string;
    role: string;
    tokenVersion: number;
  }): string {
    return this.jwtService.sign({
      email: user.email,
      sub: user.id,
      role: user.role,
      tv: user.tokenVersion,
    });
  }

  private hashSecretToken(rawToken: string): string {
    return createHash('sha256').update(rawToken).digest('hex');
  }

  private createSecretToken(): { rawToken: string; tokenHash: string } {
    const rawToken = randomBytes(32).toString('hex');
    return { rawToken, tokenHash: this.hashSecretToken(rawToken) };
  }

  async validateUser(email: string, password: string): Promise<any> {
    const user = await this.prisma.user.findUnique({ where: { email } });
    if (user && await bcrypt.compare(password, user.password)) {
      const { password, ...result } = user;
      return result;
    }
    return null;
  }

  async login(email: string, password: string, lang?: string) {
    const user = await this.prisma.user.findUnique({ where: { email } });

    // Always run a bcrypt compare (even when the user is missing) so response
    // timing does not reveal whether an account exists (user enumeration).
    const hashToCompare = user?.password ?? AuthService.DUMMY_PASSWORD_HASH;
    const passwordMatches = await bcrypt.compare(password, hashToCompare);

    if (!user || !passwordMatches) {
      throw new UnauthorizedException(loginInvalidCredentialsMessage(lang));
    }

    // Email verification gate. Runs only after the password matched, so the
    // code tells nothing to someone who does not already know the password.
    // Accounts created before the cut-off keep logging in (no legacy lockout).
    const verificationRequiredFrom = getEmailVerificationRequiredFrom();
    if (
      verificationRequiredFrom &&
      !user.emailVerified &&
      user.createdAt.getTime() >= verificationRequiredFrom.getTime()
    ) {
      this.logger.log(`Login refused, email not verified: userId=${user.id}`);
      try {
        // Metadata only: no email, password or token in the audit row.
        await this.auditLogService.create({
          userId: user.id,
          action: 'LOGIN_REFUSED',
          entityType: 'USER',
          entityId: user.id,
          description: EMAIL_NOT_VERIFIED,
        });
      } catch (error) {
        this.logger.warn(
          `Audit log write failed for refused login userId=${user.id}: ${error?.message ?? error}`,
        );
      }
      throw new ForbiddenException(EMAIL_NOT_VERIFIED);
    }

    try {
      await this.auditLogService.create({
        userId: user.id,
        action: 'LOGIN',
        entityType: 'USER',
        entityId: user.id,
      });
    } catch (error) {
      // Audit logging must never block a successful login.
      this.logger.warn(`Audit log write failed for login userId=${user.id}: ${error?.message ?? error}`);
    }

    const { password: _, ...result } = user;
    return {
      access_token: this.signAccessToken({
        id: user.id,
        email: user.email,
        role: user.role,
        tokenVersion: user.tokenVersion,
      }),
      user: result,
    };
  }

  async requestPasswordReset(email: string, lang?: string): Promise<{ message: string }> {
    const user = await this.prisma.user.findUnique({ where: { email } });
    const message = passwordResetSentMessage(lang);

    if (!user) {
      return { message };
    }

    const { rawToken, tokenHash } = this.createSecretToken();
    const expiresAt = new Date(Date.now() + 60 * 60 * 1000);

    await this.prisma.user.update({
      where: { id: user.id },
      data: {
        passwordResetTokenHash: tokenHash,
        passwordResetExpiresAt: expiresAt,
      },
    });

    const sent = await this.emailService.sendPasswordResetEmail({
      to: user.email,
      firstName: user.firstName,
      token: rawToken,
      lang,
    });
    if (!sent && isProductionEnv()) {
      this.logger.error(`Password reset email was not delivered for userId=${user.id}`);
    }

    return { message };
  }

  async resetPassword(token: string, newPassword: string, lang?: string): Promise<{ message: string }> {
    if (!isStrongPassword(newPassword)) {
      throw new BadRequestException(
        lang?.toLowerCase().startsWith('en')
          ? 'Password does not meet security requirements'
          : 'Das Passwort erfüllt nicht die Sicherheitsanforderungen',
      );
    }

    const tokenHash = this.hashSecretToken(token);
    const user = await this.prisma.user.findFirst({
      where: {
        passwordResetTokenHash: tokenHash,
        passwordResetExpiresAt: { gt: new Date() },
      },
    });

    if (!user) {
      throw new BadRequestException(passwordResetInvalidMessage(lang));
    }

    const hashedPassword = await bcrypt.hash(newPassword, 12);
    await this.prisma.user.update({
      where: { id: user.id },
      data: {
        password: hashedPassword,
        passwordResetTokenHash: null,
        passwordResetExpiresAt: null,
        tokenVersion: user.tokenVersion + 1,
        // The reset link arrived in this mailbox, so ownership is proven.
        emailVerified: true,
        emailVerificationTokenHash: null,
        emailVerificationExpiresAt: null,
      },
    });

    return { message: passwordResetSuccessMessage(lang) };
  }

  async signup(
    email: string,
    password: string,
    firstName: string,
    lastName: string,
    options: {
      asDoctor?: boolean;
      specialization?: string;
      clinicAddress?: string;
      lang?: string;
      /** Terms / privacy versions the user accepted; must equal the current ones. */
      legalAcceptance: LegalVersions;
    },
  ) {
    const legal = assertCurrentLegalAcceptance(
      options.legalAcceptance?.terms,
      options.legalAcceptance?.privacy,
    );
    const acceptedAt = new Date();
    const existingUser = await this.prisma.user.findUnique({ where: { email } });
    if (existingUser) {
      throw new BadRequestException(registrationEmailExistsMessage(options?.lang));
    }

    const hashedPassword = await bcrypt.hash(password, 12);
    const asDoctor = options?.asDoctor === true;
    const { rawToken, tokenHash } = this.createSecretToken();
    const verificationExpiresAt = new Date(Date.now() + 24 * 60 * 60 * 1000);

    const user = await this.prisma.user.create({
      data: {
        email,
        password: hashedPassword,
        firstName,
        lastName,
        role: asDoctor ? 'DOCTOR' : 'USER',
        address: asDoctor ? options?.clinicAddress : undefined,
        emailVerified: false,
        emailVerificationTokenHash: tokenHash,
        emailVerificationExpiresAt: verificationExpiresAt,
        emailVerificationLastSentAt: acceptedAt,
        emailVerificationSendWindowStart: acceptedAt,
        emailVerificationSendCount: 1,
        termsAcceptedVersion: legal.terms,
        termsAcceptedAt: acceptedAt,
        privacyAcceptedVersion: legal.privacy,
        privacyAcceptedAt: acceptedAt,
      },
    });

    if (asDoctor && options?.specialization) {
      await this.prisma.doctorProfile.create({
        data: {
          userId: user.id,
          specialization: options.specialization,
          languages: ['Deutsch'],
        },
      });
    }

    const sent = await this.emailService.sendVerificationEmail({
      to: user.email,
      firstName: user.firstName,
      token: rawToken,
      lang: options?.lang,
    });
    if (!sent && isProductionEnv()) {
      this.logger.error(`Verification email was not delivered for userId=${user.id}`);
    }

    const { password: _, ...result } = user;

    return {
      access_token: this.signAccessToken({
        id: user.id,
        email: user.email,
        role: user.role,
        tokenVersion: user.tokenVersion,
      }),
      user: result,
    };
  }

  async verifyEmail(token: string, lang?: string): Promise<{ message: string }> {
    const tokenHash = this.hashSecretToken(token);
    const user = await this.prisma.user.findFirst({
      where: {
        emailVerificationTokenHash: tokenHash,
        emailVerificationExpiresAt: { gt: new Date() },
      },
    });

    if (!user) {
      throw new BadRequestException(emailVerificationInvalidMessage(lang));
    }

    await this.prisma.user.update({
      where: { id: user.id },
      data: {
        emailVerified: true,
        emailVerificationTokenHash: null,
        emailVerificationExpiresAt: null,
      },
    });

    return { message: emailVerificationSuccessMessage(lang) };
  }

  async resendVerificationEmail(email: string, lang?: string): Promise<{ message: string }> {
    const message = emailVerificationSentMessage(lang);
    const user = await this.prisma.user.findUnique({ where: { email } });

    if (!user || user.emailVerified) {
      return { message };
    }

    const now = Date.now();
    const lastSent = user.emailVerificationLastSentAt?.getTime();
    if (lastSent !== undefined && now - lastSent < AuthService.VERIFICATION_RESEND_COOLDOWN_MS) {
      return { message };
    }
    const windowStart = user.emailVerificationSendWindowStart?.getTime();
    const windowOpen =
      windowStart !== undefined && now - windowStart < AuthService.VERIFICATION_RESEND_WINDOW_MS;
    const sendCount = windowOpen ? user.emailVerificationSendCount : 0;
    if (sendCount >= AuthService.VERIFICATION_RESEND_MAX_PER_WINDOW) {
      return { message };
    }

    const { rawToken, tokenHash } = this.createSecretToken();
    const expiresAt = new Date(now + 24 * 60 * 60 * 1000);

    await this.prisma.user.update({
      where: { id: user.id },
      data: {
        emailVerificationTokenHash: tokenHash,
        emailVerificationExpiresAt: expiresAt,
        emailVerificationLastSentAt: new Date(now),
        emailVerificationSendWindowStart: windowOpen ? user.emailVerificationSendWindowStart : new Date(now),
        emailVerificationSendCount: sendCount + 1,
      },
    });

    const sent = await this.emailService.sendVerificationEmail({
      to: user.email,
      firstName: user.firstName,
      token: rawToken,
      lang,
    });
    if (!sent && isProductionEnv()) {
      this.logger.error(`Verification email resend was not delivered for userId=${user.id}`);
    }

    return { message };
  }

  async validateToken(token: string): Promise<any> {
    try {
      const payload = this.jwtService.verify(token, {
        secret: getJwtSecret(),
      });
      return payload;
    } catch {
      return null;
    }
  }
}
