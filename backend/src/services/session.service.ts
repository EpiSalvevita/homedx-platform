import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { Prisma } from '@prisma/client';
import { createHash, randomBytes, randomUUID } from 'crypto';
import { PrismaService } from './prisma.service';
import { AuditLogService } from './audit-log.service';
import { getAccessTokenTtlSeconds, getRefreshTokenTtlMs, getSessionMaxAgeMs } from '../config/env.config';
import { REFRESH_INVALID, SessionStaleError, unauthorized } from '../utils/session-codes';

export type SessionUser = { id: string; email: string; role: string; tokenVersion: number };

export type IssuedSession = {
  accessToken: string;
  /** Access token lifetime in seconds. */
  expiresIn: number;
  refreshToken: string;
  familyId: string;
  /** Absolute end of the family; cookies must not outlive it. */
  familyExpiresAt: Date;
};

export type RevokeReason = 'ROTATED' | 'LOGOUT' | 'REUSE' | 'CREDENTIALS' | 'MFA_CHANGED' | 'ADMIN';

type Tx = Prisma.TransactionClient;
type LockedUser = { id: string; email: string; role: string; tokenVersion: number; status: string };

type RotateOutcome =
  | { kind: 'ok'; session: IssuedSession; userId: string; grace: boolean }
  | { kind: 'invalid' }
  | { kind: 'reuse'; userId: string; global: boolean };

/**
 * Short-lived access tokens plus rotating refresh tokens.
 *
 * - Refresh tokens are 32 random bytes (base64url); only their SHA-256 is stored.
 * - Every login starts a family; each refresh revokes the presented token and
 *   issues a new one in the same family (sliding REFRESH_TOKEN_TTL_DAYS).
 * - Every write (create, rotate, revoke) first locks the User row
 *   (SELECT ... FOR UPDATE) in its transaction, so a rotation can never
 *   outlive a concurrent revocation, and of two concurrent rotations of the
 *   same token the second sees the first's result.
 * - Each family remembers User.tokenVersion at its start; rotation is refused
 *   once the account's tokenVersion moved on (password reset, MFA change).
 * - Grace window (REUSE_GRACE_MS): presenting the token that was rotated a
 *   moment ago, with the same User-Agent hash, while its successor is still
 *   unused, re-issues the successor instead of treating it as theft (audit
 *   row SESSION_REFRESH_GRACE). Covers a lost refresh response and two
 *   browser tabs. The User-Agent comparison is only a heuristic against
 *   accidental matches, not client binding: a thief can copy the header.
 *   At most one token of a family is live at any time. Clients must keep
 *   their refresh timeout plus one retry well below this window (the app
 *   uses 10 s; asserted in test/auth-refresh-mfa.e2e-spec.ts).
 * - Each family has an absolute end (familyExpiresAt, SESSION_MAX_AGE_HOURS,
 *   12 h for ADMIN/DOCTOR by default); refreshes never extend it.
 * - Any other use of a rotated-away token revokes its family (reuse
 *   detection). If a rotated-away token of a family that was already revoked
 *   for reuse is presented again, every session of the account ends
 *   (tokenVersion bump).
 * - Access tokens carry the family id ("sid"); JwtAuthGuard rejects them once
 *   their family is revoked (logout takes effect immediately).
 */
@Injectable()
export class SessionService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(SessionService.name);
  private pruneTimer?: ReturnType<typeof setInterval>;

  static readonly REUSE_GRACE_MS = 30 * 1000;
  static readonly PRUNE_INTERVAL_MS = 6 * 60 * 60 * 1000;

  constructor(
    private readonly prisma: PrismaService,
    private readonly jwtService: JwtService,
    private readonly auditLogService: AuditLogService,
  ) {}

  onModuleInit(): void {
    if (process.env.NODE_ENV === 'test' || process.env.JEST_WORKER_ID !== undefined) return;
    this.pruneTimer = setInterval(() => {
      this.pruneExpired().catch((error: unknown) =>
        this.logger.warn(`Refresh token prune failed (${(error as Error)?.name ?? 'unknown'})`),
      );
    }, SessionService.PRUNE_INTERVAL_MS);
    this.pruneTimer.unref?.();
  }

  onModuleDestroy(): void {
    if (this.pruneTimer) clearInterval(this.pruneTimer);
  }

  static hashToken(raw: string): string {
    return createHash('sha256').update(raw).digest('hex');
  }

  static hashUserAgent(userAgent?: string): string | null {
    const ua = userAgent?.trim();
    return ua ? createHash('sha256').update(ua.slice(0, 512)).digest('hex') : null;
  }

  /** Locks the User row for the rest of the transaction. */
  async lockUser(tx: Tx, userId: string): Promise<LockedUser | null> {
    const rows = await tx.$queryRaw<LockedUser[]>`
      SELECT "id", "email", "role"::text AS "role", "tokenVersion", "status"::text AS "status"
      FROM "User" WHERE "id" = ${userId} FOR UPDATE`;
    return rows[0] ?? null;
  }

  signAccessToken(user: SessionUser, familyId: string): { token: string; expiresIn: number } {
    const expiresIn = getAccessTokenTtlSeconds();
    const token = this.jwtService.sign(
      { email: user.email, sub: user.id, role: user.role, tv: user.tokenVersion, typ: 'access', sid: familyId },
      { expiresIn },
    );
    return { token, expiresIn };
  }

  /**
   * Legacy 24 h token without refresh, only for patients on app builds that
   * do not send "client" (until LEGACY_SESSIONS_UNTIL). Never issued to
   * MFA-eligible roles.
   */
  signLegacyAccessToken(user: SessionUser): string {
    return this.jwtService.sign(
      { email: user.email, sub: user.id, role: user.role, tv: user.tokenVersion },
      { expiresIn: '24h' },
    );
  }

  private async insertToken(
    tx: Tx,
    data: {
      userId: string;
      familyId: string;
      tokenVersion: number;
      userAgentHash: string | null;
      familyExpiresAt: Date;
    },
  ): Promise<{ id: string; raw: string }> {
    const raw = randomBytes(32).toString('base64url');
    const sliding = Date.now() + getRefreshTokenTtlMs();
    const row = await tx.refreshToken.create({
      data: {
        ...data,
        tokenHash: SessionService.hashToken(raw),
        expiresAt: new Date(Math.min(sliding, data.familyExpiresAt.getTime())),
      },
    });
    return { id: row.id, raw };
  }

  /**
   * Starts a new family. [user].tokenVersion must be the version the caller
   * authenticated against (password check, MFA challenge); if it moved on in
   * the meantime (password reset, MFA change, admin reset) no session is
   * issued (SessionStaleError).
   */
  async createSession(user: SessionUser, userAgent?: string, tx?: Tx): Promise<IssuedSession> {
    const run = async (t: Tx) => {
      const locked = await this.lockUser(t, user.id);
      if (!locked || locked.status !== 'ACTIVE') throw unauthorized(REFRESH_INVALID, 'Invalid session');
      if (locked.tokenVersion !== user.tokenVersion) throw new SessionStaleError();
      const familyId = randomUUID();
      const familyExpiresAt = new Date(Date.now() + getSessionMaxAgeMs(locked.role));
      const token = await this.insertToken(t, {
        userId: user.id,
        familyId,
        tokenVersion: locked.tokenVersion,
        userAgentHash: SessionService.hashUserAgent(userAgent),
        familyExpiresAt,
      });
      const access = this.signAccessToken({ ...user, tokenVersion: locked.tokenVersion }, familyId);
      return {
        accessToken: access.token,
        expiresIn: access.expiresIn,
        refreshToken: token.raw,
        familyId,
        familyExpiresAt,
      };
    };
    return tx ? run(tx) : this.prisma.$transaction(run);
  }

  /** Rotates a refresh token. Throws 401 REFRESH_INVALID on any failure. */
  async rotate(rawToken: string, userAgent?: string): Promise<IssuedSession> {
    const invalid = () => unauthorized(REFRESH_INVALID, 'Invalid refresh token');
    if (!rawToken || rawToken.length > 256) throw invalid();
    const tokenHash = SessionService.hashToken(rawToken);
    const probe = await this.prisma.refreshToken.findUnique({
      where: { tokenHash },
      select: { userId: true },
    });
    if (!probe) throw invalid();
    const uaHash = SessionService.hashUserAgent(userAgent);

    const outcome = await this.prisma.$transaction(async (tx): Promise<RotateOutcome> => {
      const user = await this.lockUser(tx, probe.userId);
      // TODO(#46): also refuse when the account is soft-deleted (User.deletedAt)
      // once the account deletion PR has added that column.
      if (!user || user.status !== 'ACTIVE') return { kind: 'invalid' };
      const row = await tx.refreshToken.findUnique({ where: { tokenHash } });
      if (!row) return { kind: 'invalid' };
      const now = new Date();

      if (row.revokedAt) {
        const successor = row.replacedById
          ? await tx.refreshToken.findUnique({ where: { id: row.replacedById } })
          : null;
        const inGrace =
          row.revokedReason === 'ROTATED' &&
          successor !== null &&
          successor.revokedAt === null &&
          successor.replacedById === null &&
          now.getTime() - row.revokedAt.getTime() <= SessionService.REUSE_GRACE_MS &&
          row.familyExpiresAt.getTime() > now.getTime() &&
          // Heuristic only (the header can be copied), see class comment.
          (row.userAgentHash ?? null) === uaHash &&
          row.tokenVersion === user.tokenVersion;
        if (inGrace && successor) {
          // Lost response or a second tab: the unseen successor is replaced.
          const next = await this.insertToken(tx, {
            userId: row.userId,
            familyId: row.familyId,
            tokenVersion: user.tokenVersion,
            userAgentHash: uaHash,
            familyExpiresAt: row.familyExpiresAt,
          });
          await tx.refreshToken.update({
            where: { id: successor.id },
            data: { revokedAt: now, revokedReason: 'ROTATED', replacedById: next.id },
          });
          const access = this.signAccessToken(user, row.familyId);
          return {
            kind: 'ok',
            userId: row.userId,
            grace: true,
            session: { accessToken: access.token, expiresIn: access.expiresIn, refreshToken: next.raw, familyId: row.familyId, familyExpiresAt: row.familyExpiresAt },
          };
        }

        const familyRows = await tx.refreshToken.findMany({
          where: { familyId: row.familyId },
          select: { revokedAt: true, revokedReason: true },
        });
        const familyActive = familyRows.some((r) => r.revokedAt === null);
        const alreadyReuse = familyRows.some((r) => r.revokedReason === 'REUSE');
        if (familyActive) {
          await tx.refreshToken.updateMany({
            where: { familyId: row.familyId, revokedAt: null },
            data: { revokedAt: now, revokedReason: 'REUSE' },
          });
          return { kind: 'reuse', userId: row.userId, global: false };
        }
        if (alreadyReuse && row.revokedReason === 'ROTATED') {
          // A rotated-away token replayed again after its family was already
          // revoked for reuse: ongoing compromise, end every session. (A token
          // that was live and only revoked as collateral, reason REUSE, is the
          // owner retrying: simply invalid.)
          await tx.user.update({ where: { id: row.userId }, data: { tokenVersion: { increment: 1 } } });
          await tx.refreshToken.updateMany({
            where: { userId: row.userId, revokedAt: null },
            data: { revokedAt: now, revokedReason: 'REUSE' },
          });
          return { kind: 'reuse', userId: row.userId, global: true };
        }
        return { kind: 'invalid' };
      }

      if (
        row.expiresAt.getTime() <= now.getTime() ||
        row.familyExpiresAt.getTime() <= now.getTime() ||
        row.tokenVersion !== user.tokenVersion
      ) {
        return { kind: 'invalid' };
      }

      const next = await this.insertToken(tx, {
        userId: row.userId,
        familyId: row.familyId,
        tokenVersion: user.tokenVersion,
        userAgentHash: uaHash ?? row.userAgentHash,
        familyExpiresAt: row.familyExpiresAt,
      });
      const claimed = await tx.refreshToken.updateMany({
        where: { id: row.id, revokedAt: null },
        data: { revokedAt: now, revokedReason: 'ROTATED', replacedById: next.id },
      });
      if (claimed.count !== 1) throw new Error('refresh token changed under lock');
      const access = this.signAccessToken(user, row.familyId);
      return {
        kind: 'ok',
        userId: row.userId,
        grace: false,
        session: { accessToken: access.token, expiresIn: access.expiresIn, refreshToken: next.raw, familyId: row.familyId, familyExpiresAt: row.familyExpiresAt },
      };
    });

    if (outcome.kind === 'ok') {
      if (outcome.grace) await this.audit(outcome.userId, 'SESSION_REFRESH_GRACE');
      return outcome.session;
    }
    if (outcome.kind === 'reuse') {
      this.logger.warn(
        `Refresh token reuse detected, ${outcome.global ? 'all sessions' : 'family'} revoked: userId=${outcome.userId}`,
      );
      await this.audit(outcome.userId, 'SESSION_REUSE_DETECTED');
    }
    throw invalid();
  }

  private async audit(userId: string, action: 'SESSION_REUSE_DETECTED' | 'SESSION_REFRESH_GRACE'): Promise<void> {
    try {
      await this.auditLogService.create({
        userId,
        action,
        entityType: 'USER',
        entityId: userId,
      });
    } catch (error) {
      this.logger.warn(`Audit log write failed (${action}) userId=${userId} (${(error as Error)?.name ?? 'unknown'})`);
    }
  }

  /** Revokes one family (logout). */
  async revokeFamily(familyId: string, reason: RevokeReason = 'LOGOUT'): Promise<void> {
    const any = await this.prisma.refreshToken.findFirst({ where: { familyId }, select: { userId: true } });
    if (!any) return;
    await this.prisma.$transaction(async (tx) => {
      await this.lockUser(tx, any.userId);
      await tx.refreshToken.updateMany({
        where: { familyId, revokedAt: null },
        data: { revokedAt: new Date(), revokedReason: reason },
      });
    });
  }

  /** Logout with a refresh token: revokes its family. Unknown tokens are ignored. */
  async revokeFamilyByToken(rawToken: string): Promise<void> {
    if (!rawToken || rawToken.length > 256) return;
    const row = await this.prisma.refreshToken.findUnique({
      where: { tokenHash: SessionService.hashToken(rawToken) },
      select: { familyId: true },
    });
    if (row) await this.revokeFamily(row.familyId, 'LOGOUT');
  }

  /**
   * Revokes every family of a user, inside the caller's transaction when one
   * is given (e.g. password reset). Callers that change credentials must
   * also bump tokenVersion in the same transaction.
   */
  async revokeAllForUser(userId: string, reason: RevokeReason, tx?: Tx): Promise<void> {
    const run = async (t: Tx) => {
      await this.lockUser(t, userId);
      await t.refreshToken.updateMany({
        where: { userId, revokedAt: null },
        data: { revokedAt: new Date(), revokedReason: reason },
      });
    };
    if (tx) await run(tx);
    else await this.prisma.$transaction(run);
  }

  /**
   * Bumps tokenVersion and revokes every family except [keepFamilyId], which
   * moves to the new tokenVersion (MFA enrolment: other devices are signed
   * out, this one stays). Returns the new tokenVersion.
   */
  async rotateCredentialsKeeping(tx: Tx, userId: string, keepFamilyId: string | null, reason: RevokeReason): Promise<number> {
    await this.lockUser(tx, userId);
    const updated = await tx.user.update({
      where: { id: userId },
      data: { tokenVersion: { increment: 1 } },
      select: { tokenVersion: true },
    });
    await tx.refreshToken.updateMany({
      where: { userId, revokedAt: null, ...(keepFamilyId ? { NOT: { familyId: keepFamilyId } } : {}) },
      data: { revokedAt: new Date(), revokedReason: reason },
    });
    if (keepFamilyId) {
      await tx.refreshToken.updateMany({
        where: { familyId: keepFamilyId, revokedAt: null },
        data: { tokenVersion: updated.tokenVersion },
      });
    }
    return updated.tokenVersion;
  }

  /** Absolute end of a family (null if unknown). */
  async familyExpiresAt(familyId: string): Promise<Date | null> {
    const row = await this.prisma.refreshToken.findFirst({
      where: { familyId },
      select: { familyExpiresAt: true },
    });
    return row?.familyExpiresAt ?? null;
  }

  async isFamilyActive(familyId: string): Promise<boolean> {
    const active = await this.prisma.refreshToken.findFirst({
      where: { familyId, revokedAt: null, expiresAt: { gt: new Date() } },
      select: { id: true },
    });
    return Boolean(active);
  }

  /**
   * Deletes expired rows (they can no longer be used, so they are not needed
   * for reuse detection either). Revoked but unexpired rows are kept.
   */
  async pruneExpired(now: Date = new Date()): Promise<number> {
    const result = await this.prisma.refreshToken.deleteMany({ where: { expiresAt: { lt: now } } });
    return result.count;
  }
}
