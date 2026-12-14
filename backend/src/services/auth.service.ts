import {
  Injectable,
  UnauthorizedException,
  BadRequestException,
  ForbiddenException,
  Logger,
} from '@nestjs/common';
import { PrismaService } from './prisma.service';
import * as bcrypt from 'bcrypt';
import { createHash, randomBytes } from 'crypto';
import {
  getEmailVerificationRequiredFrom,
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
import { findUserByEmailInsensitive, normalizeEmail } from '../utils/email-normalization';
import { Prisma } from '@prisma/client';
import { AuditLogService } from './audit-log.service';
import { EmailService } from './email.service';
import { SessionService, SessionUser } from './session.service';
import { MfaService } from './mfa.service';
import { MFA_ENROLMENT_REQUIRED, MFA_REQUIRED, MfaError, MFA_INVALID_CODE } from '../utils/session-codes';
import {
  emailVerificationInvalidMessage,
  emailVerificationSentMessage,
  emailVerificationSuccessMessage,
} from '../utils/email-messages';

@Injectable()
export class AuthService {
  private readonly logger = new Logger(AuthService.name);

  /// Per-account throttle for verification and password reset mails. Within
  /// the cooldown or above the hourly cap the request gets the same neutral
  /// message but the token is neither rotated nor sent, so nobody can keep
  /// invalidating another person's link or flood their mailbox.
  static readonly MAIL_COOLDOWN_MS = 60 * 1000;
  static readonly MAIL_WINDOW_MS = 60 * 60 * 1000;
  static readonly MAIL_MAX_PER_WINDOW = 5;

  /// Dummy bcrypt hash so non-existent accounts still incur a compare (constant-time login).
  private static readonly DUMMY_PASSWORD_HASH =
    '$2b$12$yks6owW0p0GmHXshuNXrzepXqI87jlLrTd9ZOJ/pu4PNjgXpgq8qa';

  constructor(
    private prisma: PrismaService,
    private auditLogService: AuditLogService,
    private emailService: EmailService,
    private sessionService: SessionService,
    private mfaService: MfaService,
  ) {}

  private hashSecretToken(rawToken: string): string {
    return createHash('sha256').update(rawToken).digest('hex');
  }

  private createSecretToken(): { rawToken: string; tokenHash: string } {
    const rawToken = randomBytes(32).toString('hex');
    return { rawToken, tokenHash: this.hashSecretToken(rawToken) };
  }

  /**
   * Atomically claims a mail slot for one account and applies `data` (the new
   * token) in the same statement. Two conditional UPDATEs: first "window
   * expired" (start a new window, count = 1), else "window open and below the
   * cap" (increment). Both require the cooldown to have passed, and set the
   * last-sent time, so concurrent requests cannot all pass: PostgreSQL
   * re-checks the WHERE clause on the locked row. Returns true when this
   * request won the slot and must send the mail.
   */
  private async claimMailSlot(
    userId: string,
    kind: 'verification' | 'reset',
    extraWhere: Prisma.UserWhereInput,
    data: Prisma.UserUpdateManyMutationInput,
  ): Promise<boolean> {
    const f =
      kind === 'verification'
        ? {
            last: 'emailVerificationLastSentAt',
            window: 'emailVerificationSendWindowStart',
            count: 'emailVerificationSendCount',
          }
        : {
            last: 'passwordResetLastSentAt',
            window: 'passwordResetSendWindowStart',
            count: 'passwordResetSendCount',
          };
    const now = new Date();
    const cooldownPassed: Prisma.UserWhereInput = {
      OR: [
        { [f.last]: null },
        { [f.last]: { lt: new Date(now.getTime() - AuthService.MAIL_COOLDOWN_MS) } },
      ],
    };
    const windowCutoff = new Date(now.getTime() - AuthService.MAIL_WINDOW_MS);

    const fresh = await this.prisma.user.updateMany({
      where: {
        id: userId,
        ...extraWhere,
        AND: [
          cooldownPassed,
          { OR: [{ [f.window]: null }, { [f.window]: { lte: windowCutoff } }] },
        ],
      },
      data: { ...data, [f.last]: now, [f.window]: now, [f.count]: 1 },
    });
    if (fresh.count === 1) return true;

    const open = await this.prisma.user.updateMany({
      where: {
        id: userId,
        ...extraWhere,
        AND: [
          cooldownPassed,
          { [f.window]: { gt: windowCutoff } },
          { [f.count]: { lt: AuthService.MAIL_MAX_PER_WINDOW } },
        ],
      },
      data: { ...data, [f.last]: now, [f.count]: { increment: 1 } },
    });
    return open.count === 1;
  }

  /** Mail is sent off the request path; failures are logged without PHI. */
  private sendInBackground(send: Promise<boolean>, what: string, userId: string): void {
    send
      .then((sent) => {
        if (!sent && isProductionEnv()) {
          this.logger.error(`${what} email was not delivered for userId=${userId}`);
        }
      })
      .catch((error: unknown) => {
        const code = (error as { code?: string })?.code ?? (error as Error)?.name ?? 'unknown';
        this.logger.error(`${what} email failed for userId=${userId} (${code})`);
      });
  }

  async validateUser(email: string, password: string): Promise<any> {
    const user = await findUserByEmailInsensitive(this.prisma, email);
    if (user && await bcrypt.compare(password, user.password)) {
      const { password, ...result } = user;
      return result;
    }
    return null;
  }

  async login(email: string, password: string, lang?: string) {
    const user = await findUserByEmailInsensitive(this.prisma, email);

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
          `Audit log write failed for refused login userId=${user.id}: (${(error as Error)?.name ?? 'unknown'})`,
        );
      }
      throw new ForbiddenException(EMAIL_NOT_VERIFIED);
    }

    // Second factor. Runs only after the password (and email gate) passed.
    // Accounts with MFA enabled must verify a code; roles in
    // MFA_REQUIRED_ROLES without MFA must enrol before they get a session.
    if (user.mfaEnabled) {
      return {
        status: 'mfa' as const,
        code: MFA_REQUIRED,
        mfaToken: this.mfaService.signChallenge(user, 'verify'),
      };
    }
    if (this.mfaService.isRequired(user.role)) {
      // Enrolment mails (and later recovery notices) must reach the owner.
      if (!user.emailVerified) {
        throw new ForbiddenException(EMAIL_NOT_VERIFIED);
      }
      return {
        status: 'mfa' as const,
        code: MFA_ENROLMENT_REQUIRED,
        mfaToken: this.mfaService.signChallenge(user, 'enrol'),
      };
    }

    await this.recordLogin(user.id);
    return { status: 'ok' as const, user: this.toSessionUser(user) };
  }

  private toSessionUser(user: SessionUser): SessionUser {
    return { id: user.id, email: user.email, role: user.role, tokenVersion: user.tokenVersion };
  }

  private async recordLogin(userId: string): Promise<void> {
    try {
      await this.auditLogService.create({
        userId,
        action: 'LOGIN',
        entityType: 'USER',
        entityId: userId,
      });
    } catch (error) {
      // Audit logging must never block a successful login.
      this.logger.warn(`Audit log write failed for login userId=${userId}: (${(error as Error)?.name ?? 'unknown'})`);
    }
  }

  /** Second login step: challenge from login plus a TOTP or recovery code. */
  async verifyMfaLogin(
    mfaToken: string,
    input: { code?: string; recoveryCode?: string },
    lang?: string,
  ): Promise<SessionUser> {
    if (!input.code && !input.recoveryCode) throw new MfaError(MFA_INVALID_CODE);
    const user = await this.mfaService.resolveChallenge(mfaToken, 'verify');
    await this.mfaService.verifySecondFactor(user.id, input, lang);
    // The returned tokenVersion is the one the challenge was bound to;
    // createSession refuses if it moved on before the session is created.
    await this.recordLogin(user.id);
    return this.toSessionUser(user);
  }

  /** Enrolment forced at login (role in MFA_REQUIRED_ROLES, no MFA yet). */
  async startMfaEnrolmentAtLogin(mfaToken: string) {
    const user = await this.mfaService.resolveChallenge(mfaToken, 'enrol');
    // The challenge was issued after the password check.
    return this.mfaService.startEnrolment(user.id, { requirePassword: false });
  }

  async confirmMfaEnrolmentAtLogin(
    mfaToken: string,
    code: string,
    lang?: string,
  ): Promise<{ user: SessionUser; recoveryCodes: string[] }> {
    const user = await this.mfaService.resolveChallenge(mfaToken, 'enrol');
    // No session exists yet, so every family is revoked and tokenVersion
    // bumped; the session is then created against the new tokenVersion.
    // Known edge case: if the credentials change again before the session is
    // created (password reset or admin reset in that instant), createSession
    // refuses and the recovery codes in this response are never shown. MFA is
    // enabled by then; the user signs in with the authenticator and
    // regenerates the codes from the profile.
    const { recoveryCodes, tokenVersion } = await this.mfaService.confirmEnrolment(user.id, code, null, lang);
    await this.recordLogin(user.id);
    return { user: { ...this.toSessionUser(user), tokenVersion }, recoveryCodes };
  }

  async requestPasswordReset(email: string, lang?: string): Promise<{ message: string }> {
    const user = await findUserByEmailInsensitive(this.prisma, email);
    const message = passwordResetSentMessage(lang);

    if (!user) {
      return { message };
    }

    const { rawToken, tokenHash } = this.createSecretToken();
    const expiresAt = new Date(Date.now() + 60 * 60 * 1000);

    const claimed = await this.claimMailSlot(user.id, 'reset', {}, {
      passwordResetTokenHash: tokenHash,
      passwordResetExpiresAt: expiresAt,
    });
    if (!claimed) {
      return { message };
    }

    this.sendInBackground(
      this.emailService.sendPasswordResetEmail({
        to: user.email,
        firstName: user.firstName,
        token: rawToken,
        lang,
      }),
      'Password reset',
      user.id,
    );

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
    const hashedPassword = await bcrypt.hash(newPassword, 12);
    // One transaction: consume the token, bump tokenVersion (ends access
    // tokens) and revoke every refresh token family under the user lock, so
    // no refresh in flight can outlive the reset.
    const consumed = await this.prisma.$transaction(async (tx) => {
      const target = await tx.user.findFirst({
        where: { passwordResetTokenHash: tokenHash, passwordResetExpiresAt: { gt: new Date() } },
        select: { id: true },
      });
      if (!target) return false;
      await this.sessionService.lockUser(tx, target.id);
      // Conditional consumption: with concurrent requests only one can match
      // the hash, so a link works exactly once.
      const updated = await tx.user.updateMany({
        where: {
          id: target.id,
          passwordResetTokenHash: tokenHash,
          passwordResetExpiresAt: { gt: new Date() },
        },
        data: {
          password: hashedPassword,
          passwordResetTokenHash: null,
          passwordResetExpiresAt: null,
          tokenVersion: { increment: 1 },
          // The reset link arrived in this mailbox, so ownership is proven.
          emailVerified: true,
          emailVerificationTokenHash: null,
          emailVerificationExpiresAt: null,
        },
      });
      if (updated.count !== 1) return false;
      await this.sessionService.revokeAllForUser(target.id, 'CREDENTIALS', tx);
      return true;
    });
    if (!consumed) {
      throw new BadRequestException(passwordResetInvalidMessage(lang));
    }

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
    email = normalizeEmail(email);
    // Case-insensitive: "Foo@x.de" must not register next to "foo@x.de".
    const existingUser = await findUserByEmailInsensitive(this.prisma, email);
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

    this.sendInBackground(
      this.emailService.sendVerificationEmail({
        to: user.email,
        firstName: user.firstName,
        token: rawToken,
        lang: options?.lang,
      }),
      'Verification',
      user.id,
    );

    const { password: _, ...result } = user;
    // No token: the app signs in through login (email verification, MFA).
    return { user: result };
  }

  async verifyEmail(token: string, lang?: string): Promise<{ message: string }> {
    const tokenHash = this.hashSecretToken(token);
    // Single conditional statement: the token is consumed at most once.
    const consumed = await this.prisma.user.updateMany({
      where: {
        emailVerificationTokenHash: tokenHash,
        emailVerificationExpiresAt: { gt: new Date() },
      },
      data: {
        emailVerified: true,
        emailVerificationTokenHash: null,
        emailVerificationExpiresAt: null,
      },
    });

    if (consumed.count !== 1) {
      throw new BadRequestException(emailVerificationInvalidMessage(lang));
    }

    return { message: emailVerificationSuccessMessage(lang) };
  }

  async resendVerificationEmail(email: string, lang?: string): Promise<{ message: string }> {
    const message = emailVerificationSentMessage(lang);
    const user = await findUserByEmailInsensitive(this.prisma, email);

    if (!user || user.emailVerified) {
      return { message };
    }

    const { rawToken, tokenHash } = this.createSecretToken();
    const expiresAt = new Date(Date.now() + 24 * 60 * 60 * 1000);

    const claimed = await this.claimMailSlot(
      user.id,
      'verification',
      { emailVerified: false },
      { emailVerificationTokenHash: tokenHash, emailVerificationExpiresAt: expiresAt },
    );
    if (!claimed) {
      return { message };
    }

    this.sendInBackground(
      this.emailService.sendVerificationEmail({
        to: user.email,
        firstName: user.firstName,
        token: rawToken,
        lang,
      }),
      'Verification resend',
      user.id,
    );

    return { message };
  }

}
