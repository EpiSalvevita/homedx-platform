import { Injectable, Logger } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import * as bcrypt from 'bcrypt';
import { createHash, randomBytes, randomInt } from 'crypto';
import { AuditAction, AuditEntityType } from '@prisma/client';
import { PrismaService } from './prisma.service';
import { AuditLogService } from './audit-log.service';
import { EmailService } from './email.service';
import { SessionService } from './session.service';
import { getJwtSecret, getMfaRequiredRoles, MFA_ELIGIBLE_ROLES } from '../config/env.config';
import { base32Encode, otpauthUri, verifyTotp } from '../auth/totp';
import { decryptSecret, encryptSecret } from '../auth/secret-box';
import type { SecurityNoticeKind } from '../utils/security-email-messages';
import {
  MFA_ALREADY_ENABLED,
  MFA_CHALLENGE_INVALID,
  MFA_EMAIL_UNVERIFIED,
  MFA_ENROLMENT_EXPIRED,
  MFA_INVALID_CODE,
  MFA_LOCKED,
  MFA_NOT_ELIGIBLE,
  MFA_PASSWORD_INVALID,
  MFA_UNAVAILABLE,
  MfaError,
} from '../utils/session-codes';

export type MfaPurpose = 'verify' | 'enrol';

export type MfaUser = {
  id: string;
  email: string;
  role: string;
  tokenVersion: number;
  status: string;
  mfaEnabled: boolean;
  emailVerified: boolean;
};

const MFA_USER_SELECT = {
  id: true,
  email: true,
  role: true,
  tokenVersion: true,
  status: true,
  mfaEnabled: true,
  emailVerified: true,
} as const;

/** Unambiguous alphabet for recovery codes (no 0/O, 1/I/L). */
const RECOVERY_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
const RECOVERY_CODE_LENGTH = 16;

/**
 * TOTP second factor for ADMIN and DOCTOR accounts.
 *
 * - Secrets are encrypted at rest (secret-box, bound to the user id) and never logged.
 * - Codes are accepted within +-1 step (30 s); each step at most once (replay).
 * - Attempts are reserved atomically before a code is checked (one
 *   conditional UPDATE), so parallel requests cannot exceed the limit:
 *   at most 5 wrong codes, then a lock of 15 min that doubles with every
 *   further lock (max 24 h). Success resets both counters; a replayed step
 *   gives its reservation back (not counted as a failure).
 * - The user gets an email on enrolment, recovery-code use, regeneration,
 *   lock and admin reset.
 */
@Injectable()
export class MfaService {
  private readonly logger = new Logger(MfaService.name);

  static readonly MAX_FAILED_ATTEMPTS = 5;
  static readonly LOCK_MS = 15 * 60 * 1000;
  static readonly MAX_LOCK_MS = 24 * 60 * 60 * 1000;
  static readonly PENDING_TTL_MS = 15 * 60 * 1000;
  static readonly CHALLENGE_TTL_SECONDS = 5 * 60;
  static readonly RECOVERY_CODE_COUNT = 10;

  constructor(
    private readonly prisma: PrismaService,
    private readonly jwtService: JwtService,
    private readonly auditLogService: AuditLogService,
    private readonly emailService: EmailService,
    private readonly sessionService: SessionService,
  ) {}

  isEligible(role: string): boolean {
    return (MFA_ELIGIBLE_ROLES as readonly string[]).includes(role);
  }

  isRequired(role: string): boolean {
    return getMfaRequiredRoles().includes(role);
  }

  /** Short-lived signed challenge issued after the password check. */
  signChallenge(user: { id: string; tokenVersion: number }, purpose: MfaPurpose): string {
    return this.jwtService.sign(
      { sub: user.id, tv: user.tokenVersion, typ: 'mfa_challenge', purpose },
      { expiresIn: MfaService.CHALLENGE_TTL_SECONDS },
    );
  }

  async resolveChallenge(token: string, purpose: MfaPurpose): Promise<MfaUser> {
    let payload: { sub?: string; tv?: number; typ?: string; purpose?: string };
    try {
      payload = await this.jwtService.verifyAsync(token, {
        secret: getJwtSecret(),
        algorithms: ['HS256'],
      });
    } catch {
      throw new MfaError(MFA_CHALLENGE_INVALID);
    }
    if (payload.typ !== 'mfa_challenge' || payload.purpose !== purpose || !payload.sub) {
      throw new MfaError(MFA_CHALLENGE_INVALID);
    }
    const user = await this.prisma.user.findUnique({
      where: { id: payload.sub },
      select: MFA_USER_SELECT,
    });
    // TODO(#46): also refuse soft-deleted accounts (User.deletedAt) once the
    // account deletion PR has added that column.
    if (!user || user.status !== 'ACTIVE' || user.tokenVersion !== payload.tv) {
      throw new MfaError(MFA_CHALLENGE_INVALID);
    }
    if (purpose === 'verify' && !user.mfaEnabled) throw new MfaError(MFA_CHALLENGE_INVALID);
    if (purpose === 'enrol') {
      if (user.mfaEnabled) throw new MfaError(MFA_ALREADY_ENABLED);
      // The enrolment mail must reach the real owner.
      if (!user.emailVerified) throw new MfaError(MFA_EMAIL_UNVERIFIED);
    }
    return user;
  }

  async status(userId: string) {
    const user = await this.prisma.user.findUniqueOrThrow({
      where: { id: userId },
      select: { role: true, mfaEnabled: true },
    });
    const recoveryCodesRemaining = user.mfaEnabled
      ? await this.prisma.mfaRecoveryCode.count({ where: { userId, usedAt: null } })
      : 0;
    return {
      enabled: user.mfaEnabled,
      eligible: this.isEligible(user.role),
      required: this.isRequired(user.role),
      recoveryCodesRemaining,
    };
  }

  /**
   * Password re-check (enrolment from a session, regeneration). Uses the same
   * per-account attempt counter as the codes (there is no separate login
   * lockout): wrong passwords count, 5 in a row lock. A correct password only
   * gives its own reservation back, it does not reset earlier failures.
   */
  private async checkPassword(userId: string, password: string | undefined, lang?: string): Promise<void> {
    const user = await this.prisma.user.findUniqueOrThrow({ where: { id: userId }, select: { password: true } });
    const reserved = await this.reserveAttempt(userId);
    if (!password || !(await bcrypt.compare(password, user.password))) {
      return this.failAttempt(userId, reserved, MFA_PASSWORD_INVALID, lang);
    }
    await this.releaseAttempt(userId, 'replay', reserved);
  }

  /**
   * Decrypts a stored secret before any attempt is reserved, so a key problem
   * never burns the user's attempts. Fails with MFA_UNAVAILABLE and an error
   * log for operators (no secret material logged).
   */
  private decryptOrUnavailable(payload: string, userId: string): { plaintext: Buffer; needsReencrypt: boolean } {
    try {
      return decryptSecret(payload, userId);
    } catch (error) {
      this.logger.error(
        `MFA secret could not be decrypted for userId=${userId} (${(error as Error)?.name ?? 'unknown'}); ` +
          'check MFA_ENCRYPTION_KEY / MFA_ENCRYPTION_KEY_PREVIOUS',
      );
      throw new MfaError(MFA_UNAVAILABLE);
    }
  }

  /**
   * Starts enrolment. From a signed-in session the password must be entered
   * again ([password]); at login the challenge already proves it.
   */
  async startEnrolment(
    userId: string,
    opts: { password?: string; requirePassword: boolean; lang?: string },
  ): Promise<{ secret: string; otpauthUri: string }> {
    const user = await this.prisma.user.findUniqueOrThrow({
      where: { id: userId },
      select: { email: true, role: true, mfaEnabled: true },
    });
    if (!this.isEligible(user.role)) throw new MfaError(MFA_NOT_ELIGIBLE);
    if (user.mfaEnabled) throw new MfaError(MFA_ALREADY_ENABLED);
    if (opts.requirePassword) await this.checkPassword(userId, opts.password, opts.lang);

    const secret = randomBytes(20);
    await this.prisma.user.update({
      where: { id: userId },
      data: { mfaPendingSecretEnc: encryptSecret(secret, userId), mfaPendingCreatedAt: new Date() },
    });
    const secretBase32 = base32Encode(secret);
    return { secret: secretBase32, otpauthUri: otpauthUri(secretBase32, user.email) };
  }

  /**
   * Confirms enrolment with a code. Bumps tokenVersion and signs out every
   * other session; [keepFamilyId] (the current session) moves to the new
   * tokenVersion. Returns the recovery codes (shown once) and the new tokenVersion.
   */
  async confirmEnrolment(
    userId: string,
    code: string,
    keepFamilyId: string | null,
    lang?: string,
  ): Promise<{ recoveryCodes: string[]; tokenVersion: number }> {
    const user = await this.prisma.user.findUniqueOrThrow({
      where: { id: userId },
      select: { role: true, mfaEnabled: true, mfaPendingSecretEnc: true, mfaPendingCreatedAt: true },
    });
    if (!this.isEligible(user.role)) throw new MfaError(MFA_NOT_ELIGIBLE);
    if (user.mfaEnabled) throw new MfaError(MFA_ALREADY_ENABLED);
    if (
      !user.mfaPendingSecretEnc ||
      !user.mfaPendingCreatedAt ||
      user.mfaPendingCreatedAt.getTime() + MfaService.PENDING_TTL_MS < Date.now()
    ) {
      throw new MfaError(MFA_ENROLMENT_EXPIRED);
    }

    const { plaintext } = this.decryptOrUnavailable(user.mfaPendingSecretEnc, userId);
    const reserved = await this.reserveAttempt(userId);
    const step = verifyTotp(plaintext, code);
    if (step === null) return this.failAttempt(userId, reserved, MFA_INVALID_CODE, lang);

    const recoveryCodes = MfaService.newRecoveryCodes();
    const result = await this.prisma.$transaction(async (tx) => {
      const tokenVersion = await this.sessionService.rotateCredentialsKeeping(tx, userId, keepFamilyId, 'MFA_CHANGED');
      const updated = await tx.user.updateMany({
        where: { id: userId, mfaEnabled: false, mfaPendingSecretEnc: user.mfaPendingSecretEnc },
        data: {
          mfaEnabled: true,
          mfaEnabledAt: new Date(),
          mfaSecretEnc: encryptSecret(plaintext, userId),
          mfaPendingSecretEnc: null,
          mfaPendingCreatedAt: null,
          mfaLastUsedStep: step,
          mfaFailedAttempts: 0,
          mfaLockCount: 0,
          mfaLockedUntil: null,
        },
      });
      if (updated.count !== 1) throw new MfaError(MFA_ENROLMENT_EXPIRED);
      await tx.mfaRecoveryCode.deleteMany({ where: { userId } });
      await tx.mfaRecoveryCode.createMany({
        data: recoveryCodes.map((c) => ({ userId, codeHash: MfaService.hashRecoveryCode(c) })),
      });
      return { tokenVersion };
    });

    await this.audit(userId, 'MFA_ENROLLED');
    void this.notify(userId, 'MFA_ENROLLED', lang);
    return { recoveryCodes, tokenVersion: result.tokenVersion };
  }

  /** Verifies a TOTP code or a recovery code. Throws MfaError on failure. */
  async verifySecondFactor(
    userId: string,
    input: { code?: string; recoveryCode?: string },
    lang?: string,
  ): Promise<{ usedRecoveryCode: boolean }> {
    const user = await this.prisma.user.findUniqueOrThrow({
      where: { id: userId },
      select: { mfaEnabled: true, mfaSecretEnc: true },
    });
    if (!user.mfaEnabled || !user.mfaSecretEnc) throw new MfaError(MFA_CHALLENGE_INVALID);

    const secret = input.recoveryCode ? null : this.decryptOrUnavailable(user.mfaSecretEnc, userId);
    const reserved = await this.reserveAttempt(userId);

    if (input.recoveryCode) {
      const used = await this.prisma.mfaRecoveryCode.updateMany({
        where: { userId, codeHash: MfaService.hashRecoveryCode(input.recoveryCode), usedAt: null },
        data: { usedAt: new Date() },
      });
      if (used.count !== 1) return this.failAttempt(userId, reserved, MFA_INVALID_CODE, lang);
      await this.releaseAttempt(userId, 'success');
      await this.audit(userId, 'MFA_RECOVERY_CODE_USED');
      void this.notify(userId, 'MFA_RECOVERY_CODE_USED', lang);
      return { usedRecoveryCode: true };
    }

    const { plaintext, needsReencrypt } = secret!;
    const step = verifyTotp(plaintext, input.code ?? '');
    if (step === null) return this.failAttempt(userId, reserved, MFA_INVALID_CODE, lang);

    // Accept each time step at most once (no replay within the window).
    const claimed = await this.prisma.user.updateMany({
      where: { id: userId, OR: [{ mfaLastUsedStep: null }, { mfaLastUsedStep: { lt: step } }] },
      data: {
        mfaLastUsedStep: step,
        mfaFailedAttempts: 0,
        mfaLockCount: 0,
        mfaLockedUntil: null,
        ...(needsReencrypt ? { mfaSecretEnc: encryptSecret(plaintext, userId) } : {}),
      },
    });
    if (claimed.count !== 1) {
      // A correct but already used code: not a guess, so not counted.
      await this.releaseAttempt(userId, 'replay', reserved);
      throw new MfaError(MFA_INVALID_CODE);
    }
    return { usedRecoveryCode: false };
  }

  /** New recovery codes; needs the password and a current TOTP code. */
  async regenerateRecoveryCodes(
    userId: string,
    password: string,
    code: string,
    lang?: string,
  ): Promise<{ recoveryCodes: string[] }> {
    await this.checkPassword(userId, password, lang);
    await this.verifySecondFactor(userId, { code }, lang);
    const recoveryCodes = MfaService.newRecoveryCodes();
    await this.prisma.$transaction([
      this.prisma.mfaRecoveryCode.deleteMany({ where: { userId } }),
      this.prisma.mfaRecoveryCode.createMany({
        data: recoveryCodes.map((c) => ({ userId, codeHash: MfaService.hashRecoveryCode(c) })),
      }),
    ]);
    await this.audit(userId, 'MFA_RECOVERY_CODES_REGENERATED');
    void this.notify(userId, 'MFA_RECOVERY_CODES_REGENERATED', lang);
    return { recoveryCodes };
  }

  /**
   * Operator procedure (backend/prisma/mfa-reset.ts, `npm run mfa:reset`): removes the second factor,
   * ends every session, writes an MFA_RESET audit row with the operator and
   * ticket reference (written in the same transaction, so there is no reset
   * without its audit row), and emails the user (awaited, at most
   * [mailTimeoutMs], so the CLI does not exit before the mail is handed over).
   * Identity must be verified out of band first.
   */
  async adminReset(
    userId: string,
    operator: string,
    reference: string,
    opts: { lang?: string; mailTimeoutMs?: number } = {},
  ): Promise<{ mailSent: boolean }> {
    await this.prisma.$transaction(async (tx) => {
      await this.sessionService.rotateCredentialsKeeping(tx, userId, null, 'ADMIN');
      await tx.user.update({
        where: { id: userId },
        data: {
          mfaEnabled: false,
          mfaEnabledAt: null,
          mfaSecretEnc: null,
          mfaPendingSecretEnc: null,
          mfaPendingCreatedAt: null,
          mfaLastUsedStep: null,
          mfaFailedAttempts: 0,
          mfaLockCount: 0,
          mfaLockedUntil: null,
        },
      });
      await tx.mfaRecoveryCode.deleteMany({ where: { userId } });
      await tx.auditLog.create({
        data: {
          userId,
          action: AuditAction.MFA_RESET,
          entityType: AuditEntityType.USER,
          entityId: userId,
          description: `operator=${operator.slice(0, 64)}; reference=${reference.slice(0, 64)}`,
        },
      });
    });
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<boolean>((resolve) => {
      timer = setTimeout(() => resolve(false), opts.mailTimeoutMs ?? 15000);
    });
    const mailSent = await Promise.race([this.notify(userId, 'MFA_RESET', opts.lang), timeout]);
    if (timer) clearTimeout(timer);
    return { mailSent };
  }

  /**
   * Reserves one attempt in a single conditional UPDATE, so parallel
   * requests cannot exceed the limit. The attempt that reaches the limit
   * also sets the lock (15 min x 2^previous locks, max 24 h) in the same
   * statement; a correct code on that attempt lifts it again. An expired
   * lock starts a fresh window. Returns the attempt number, or throws
   * MFA_LOCKED when no attempt is left.
   */
  private async reserveAttempt(userId: string): Promise<number> {
    const max = MfaService.MAX_FAILED_ATTEMPTS;
    const baseMinutes = MfaService.LOCK_MS / 60000;
    const maxMinutes = MfaService.MAX_LOCK_MS / 60000;
    const rows = await this.prisma.$queryRaw<Array<{ attempts: number }>>`
      WITH cur AS (
        SELECT "id",
          CASE WHEN "mfaLockedUntil" IS NOT NULL AND "mfaLockedUntil" <= NOW() THEN 1
               ELSE "mfaFailedAttempts" + 1 END AS next_attempts
        FROM "User"
        WHERE "id" = ${userId}
          AND (("mfaLockedUntil" IS NULL AND "mfaFailedAttempts" < ${max}) OR "mfaLockedUntil" <= NOW())
        FOR UPDATE
      )
      UPDATE "User" u SET
        "mfaFailedAttempts" = cur.next_attempts,
        "mfaLockedUntil" = CASE WHEN cur.next_attempts >= ${max}
          THEN NOW() + make_interval(mins => LEAST(${baseMinutes} * POWER(2, LEAST(u."mfaLockCount", 10)), ${maxMinutes})::int)
          ELSE NULL END,
        "mfaLockCount" = CASE WHEN cur.next_attempts >= ${max} THEN u."mfaLockCount" + 1 ELSE u."mfaLockCount" END
      FROM cur WHERE u."id" = cur."id"
      RETURNING u."mfaFailedAttempts" AS "attempts"`;
    if (rows.length === 0) throw new MfaError(MFA_LOCKED);
    return Number(rows[0].attempts);
  }

  /**
   * Gives a reserved attempt back. 'success' clears all counters and any
   * lock; 'replay' (correct code, step already used) undoes just this
   * reservation, including a lock it set.
   */
  private async releaseAttempt(userId: string, mode: 'success' | 'replay', reserved = 0): Promise<void> {
    if (mode === 'success') {
      await this.prisma.user.update({
        where: { id: userId },
        data: { mfaFailedAttempts: 0, mfaLockCount: 0, mfaLockedUntil: null },
      });
      return;
    }
    const undoLock = reserved >= MfaService.MAX_FAILED_ATTEMPTS;
    await this.prisma.$executeRaw`
      UPDATE "User" SET
        "mfaFailedAttempts" = GREATEST("mfaFailedAttempts" - 1, 0),
        "mfaLockedUntil" = CASE WHEN ${undoLock} THEN NULL ELSE "mfaLockedUntil" END,
        "mfaLockCount" = CASE WHEN ${undoLock} THEN GREATEST("mfaLockCount" - 1, 0) ELSE "mfaLockCount" END
      WHERE "id" = ${userId}`;
  }

  /** The reserved attempt was wrong. On the last attempt the lock is already set. Always throws. */
  private async failAttempt(
    userId: string,
    reserved: number,
    code: string = MFA_INVALID_CODE,
    lang?: string,
  ): Promise<never> {
    if (reserved < MfaService.MAX_FAILED_ATTEMPTS) throw new MfaError(code);
    this.logger.warn(`MFA locked after repeated failures: userId=${userId}`);
    await this.audit(userId, 'MFA_LOCKED');
    void this.notify(userId, 'MFA_LOCKED', lang);
    throw new MfaError(MFA_LOCKED);
  }

  /**
   * Security mail. The user's language is not stored, so the language of the
   * request that triggered it is used (German by default). Never rejects;
   * failures are logged by error class only. Resolves true when handed over.
   */
  private notify(userId: string, kind: SecurityNoticeKind, lang?: string): Promise<boolean> {
    return this.prisma.user
      .findUnique({ where: { id: userId }, select: { email: true, firstName: true } })
      .then((user) =>
        user
          ? this.emailService.sendSecurityNotice({ to: user.email, firstName: user.firstName, kind, lang })
          : false,
      )
      .catch((error: unknown) => {
        this.logger.warn(`Security notice ${kind} failed for userId=${userId} (${(error as Error)?.name ?? 'unknown'})`);
        return false;
      });
  }

  private async audit(
    userId: string,
    action: 'MFA_ENROLLED' | 'MFA_LOCKED' | 'MFA_RESET' | 'MFA_RECOVERY_CODE_USED' | 'MFA_RECOVERY_CODES_REGENERATED',
    description?: string,
  ): Promise<void> {
    try {
      await this.auditLogService.create({ userId, action, entityType: 'USER', entityId: userId, description });
    } catch (error) {
      this.logger.warn(`Audit log write failed (${action}) userId=${userId} (${(error as Error)?.name ?? 'unknown'})`);
    }
  }

  static newRecoveryCodes(): string[] {
    return Array.from({ length: MfaService.RECOVERY_CODE_COUNT }, () => MfaService.generateRecoveryCode());
  }

  /** 16 characters from a 31-letter alphabet (about 79 bits), shown as XXXX-XXXX-XXXX-XXXX. */
  static generateRecoveryCode(): string {
    let raw = '';
    for (let i = 0; i < RECOVERY_CODE_LENGTH; i++) raw += RECOVERY_ALPHABET[randomInt(RECOVERY_ALPHABET.length)];
    return raw.match(/.{4}/g)!.join('-');
  }

  static normalizeRecoveryCode(code: string): string {
    return code.toUpperCase().replace(/[^A-Z0-9]/g, '');
  }

  static hashRecoveryCode(code: string): string {
    return createHash('sha256').update(MfaService.normalizeRecoveryCode(code)).digest('hex');
  }
}
