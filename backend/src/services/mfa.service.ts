import { Injectable, Logger } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { createHash, randomBytes, randomInt } from 'crypto';
import { PrismaService } from './prisma.service';
import { AuditLogService } from './audit-log.service';
import { getJwtSecret, getMfaRequiredRoles, MFA_ELIGIBLE_ROLES } from '../config/env.config';
import { base32Encode, otpauthUri, verifyTotp } from '../auth/totp';
import { decryptSecret, encryptSecret } from '../auth/secret-box';
import {
  MFA_ALREADY_ENABLED,
  MFA_CHALLENGE_INVALID,
  MFA_ENROLMENT_EXPIRED,
  MFA_INVALID_CODE,
  MFA_LOCKED,
  MFA_NOT_ELIGIBLE,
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
};

const MFA_USER_SELECT = {
  id: true,
  email: true,
  role: true,
  tokenVersion: true,
  status: true,
  mfaEnabled: true,
} as const;

/** Unambiguous alphabet for recovery codes (no 0/O, 1/I/L). */
const RECOVERY_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';

/**
 * TOTP second factor for ADMIN and DOCTOR accounts.
 * Secrets are encrypted at rest (secret-box) and never logged. Codes are
 * accepted within +-1 step (30 s); a step is accepted at most once (replay).
 * Five wrong codes in a row lock the second factor for 15 minutes.
 */
@Injectable()
export class MfaService {
  private readonly logger = new Logger(MfaService.name);

  static readonly MAX_FAILED_ATTEMPTS = 5;
  static readonly LOCK_MS = 15 * 60 * 1000;
  static readonly PENDING_TTL_MS = 15 * 60 * 1000;
  static readonly CHALLENGE_TTL_SECONDS = 5 * 60;
  static readonly RECOVERY_CODE_COUNT = 10;

  constructor(
    private readonly prisma: PrismaService,
    private readonly jwtService: JwtService,
    private readonly auditLogService: AuditLogService,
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
    if (!user || user.status !== 'ACTIVE' || user.tokenVersion !== payload.tv) {
      throw new MfaError(MFA_CHALLENGE_INVALID);
    }
    if (purpose === 'verify' && !user.mfaEnabled) throw new MfaError(MFA_CHALLENGE_INVALID);
    if (purpose === 'enrol' && user.mfaEnabled) throw new MfaError(MFA_ALREADY_ENABLED);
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

  async startEnrolment(userId: string): Promise<{ secret: string; otpauthUri: string }> {
    const user = await this.prisma.user.findUniqueOrThrow({
      where: { id: userId },
      select: { email: true, role: true, mfaEnabled: true },
    });
    if (!this.isEligible(user.role)) throw new MfaError(MFA_NOT_ELIGIBLE);
    if (user.mfaEnabled) throw new MfaError(MFA_ALREADY_ENABLED);

    const secret = randomBytes(20);
    await this.prisma.user.update({
      where: { id: userId },
      data: { mfaPendingSecretEnc: encryptSecret(secret), mfaPendingCreatedAt: new Date() },
    });
    const secretBase32 = base32Encode(secret);
    return { secret: secretBase32, otpauthUri: otpauthUri(secretBase32, user.email) };
  }

  /** Confirms enrolment with a code; returns the recovery codes (shown once). */
  async confirmEnrolment(userId: string, code: string): Promise<{ recoveryCodes: string[] }> {
    const user = await this.prisma.user.findUniqueOrThrow({
      where: { id: userId },
      select: {
        role: true,
        mfaEnabled: true,
        mfaPendingSecretEnc: true,
        mfaPendingCreatedAt: true,
        mfaLockedUntil: true,
      },
    });
    if (!this.isEligible(user.role)) throw new MfaError(MFA_NOT_ELIGIBLE);
    if (user.mfaEnabled) throw new MfaError(MFA_ALREADY_ENABLED);
    this.assertNotLocked(user.mfaLockedUntil);
    if (
      !user.mfaPendingSecretEnc ||
      !user.mfaPendingCreatedAt ||
      user.mfaPendingCreatedAt.getTime() + MfaService.PENDING_TTL_MS < Date.now()
    ) {
      throw new MfaError(MFA_ENROLMENT_EXPIRED);
    }

    const { plaintext } = decryptSecret(user.mfaPendingSecretEnc);
    const step = verifyTotp(plaintext, code);
    if (step === null) {
      await this.registerFailure(userId);
    }

    const recoveryCodes = Array.from({ length: MfaService.RECOVERY_CODE_COUNT }, () =>
      MfaService.generateRecoveryCode(),
    );
    const enabled = await this.prisma.$transaction(async (tx) => {
      const updated = await tx.user.updateMany({
        where: { id: userId, mfaEnabled: false, mfaPendingSecretEnc: user.mfaPendingSecretEnc },
        data: {
          mfaEnabled: true,
          mfaEnabledAt: new Date(),
          mfaSecretEnc: encryptSecret(plaintext),
          mfaPendingSecretEnc: null,
          mfaPendingCreatedAt: null,
          mfaLastUsedStep: step,
          mfaFailedAttempts: 0,
          mfaLockedUntil: null,
        },
      });
      if (updated.count !== 1) return false;
      await tx.mfaRecoveryCode.deleteMany({ where: { userId } });
      await tx.mfaRecoveryCode.createMany({
        data: recoveryCodes.map((c) => ({ userId, codeHash: MfaService.hashRecoveryCode(c) })),
      });
      return true;
    });
    if (!enabled) throw new MfaError(MFA_ENROLMENT_EXPIRED);

    await this.audit(userId, 'MFA_ENROLLED');
    return { recoveryCodes };
  }

  /** Verifies a TOTP code or a recovery code. Throws MfaError on failure. */
  async verifySecondFactor(
    userId: string,
    input: { code?: string; recoveryCode?: string },
  ): Promise<{ usedRecoveryCode: boolean }> {
    const user = await this.prisma.user.findUniqueOrThrow({
      where: { id: userId },
      select: { mfaEnabled: true, mfaSecretEnc: true, mfaLockedUntil: true },
    });
    if (!user.mfaEnabled || !user.mfaSecretEnc) throw new MfaError(MFA_CHALLENGE_INVALID);
    this.assertNotLocked(user.mfaLockedUntil);

    if (input.recoveryCode) {
      const used = await this.prisma.mfaRecoveryCode.updateMany({
        where: {
          userId,
          codeHash: MfaService.hashRecoveryCode(input.recoveryCode),
          usedAt: null,
        },
        data: { usedAt: new Date() },
      });
      if (used.count !== 1) await this.registerFailure(userId);
      await this.prisma.user.update({ where: { id: userId }, data: { mfaFailedAttempts: 0 } });
      return { usedRecoveryCode: true };
    }

    const { plaintext, needsReencrypt } = decryptSecret(user.mfaSecretEnc);
    const step = verifyTotp(plaintext, input.code ?? '');
    if (step === null) await this.registerFailure(userId);

    // Accept each time step at most once (no replay within the window).
    const claimed = await this.prisma.user.updateMany({
      where: {
        id: userId,
        OR: [{ mfaLastUsedStep: null }, { mfaLastUsedStep: { lt: step as number } }],
      },
      data: {
        mfaLastUsedStep: step as number,
        mfaFailedAttempts: 0,
        ...(needsReencrypt ? { mfaSecretEnc: encryptSecret(plaintext) } : {}),
      },
    });
    if (claimed.count !== 1) await this.registerFailure(userId);
    return { usedRecoveryCode: false };
  }

  private assertNotLocked(lockedUntil: Date | null): void {
    if (lockedUntil && lockedUntil.getTime() > Date.now()) {
      throw new MfaError(MFA_LOCKED);
    }
  }

  /** Counts a failed attempt and always throws (MFA_INVALID_CODE or MFA_LOCKED). */
  private async registerFailure(userId: string): Promise<never> {
    const updated = await this.prisma.user.update({
      where: { id: userId },
      data: { mfaFailedAttempts: { increment: 1 } },
      select: { mfaFailedAttempts: true },
    });
    if (updated.mfaFailedAttempts >= MfaService.MAX_FAILED_ATTEMPTS) {
      await this.prisma.user.update({
        where: { id: userId },
        data: { mfaFailedAttempts: 0, mfaLockedUntil: new Date(Date.now() + MfaService.LOCK_MS) },
      });
      this.logger.warn(`MFA locked after repeated failures: userId=${userId}`);
      await this.audit(userId, 'MFA_LOCKED');
      throw new MfaError(MFA_LOCKED);
    }
    throw new MfaError(MFA_INVALID_CODE);
  }

  private async audit(userId: string, action: 'MFA_ENROLLED' | 'MFA_LOCKED'): Promise<void> {
    try {
      await this.auditLogService.create({ userId, action, entityType: 'USER', entityId: userId });
    } catch (error) {
      this.logger.warn(`Audit log write failed (${action}) userId=${userId}: ${(error as Error)?.message ?? error}`);
    }
  }

  static generateRecoveryCode(): string {
    let raw = '';
    for (let i = 0; i < 10; i++) raw += RECOVERY_ALPHABET[randomInt(RECOVERY_ALPHABET.length)];
    return `${raw.slice(0, 5)}-${raw.slice(5)}`;
  }

  static normalizeRecoveryCode(code: string): string {
    return code.toUpperCase().replace(/[^A-Z0-9]/g, '');
  }

  static hashRecoveryCode(code: string): string {
    return createHash('sha256').update(MfaService.normalizeRecoveryCode(code)).digest('hex');
  }
}
