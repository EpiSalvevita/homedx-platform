import { Injectable, Logger } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { createHash, randomBytes, randomUUID } from 'crypto';
import { PrismaService } from './prisma.service';
import { AuditLogService } from './audit-log.service';
import { getAccessTokenTtlSeconds, getRefreshTokenTtlMs } from '../config/env.config';
import { REFRESH_INVALID, unauthorized } from '../utils/session-codes';

export type SessionUser = { id: string; email: string; role: string; tokenVersion: number };

export type IssuedSession = {
  accessToken: string;
  /** Access token lifetime in seconds. */
  expiresIn: number;
  refreshToken: string;
  familyId: string;
};

/**
 * Short-lived access tokens plus rotating refresh tokens.
 *
 * - Refresh tokens are 32 random bytes (base64url); only their SHA-256 is stored.
 * - Every login starts a family; each refresh revokes the presented token and
 *   issues a new one in the same family (sliding REFRESH_TOKEN_TTL_DAYS).
 * - Presenting an already revoked token (reuse) revokes the whole family and
 *   bumps User.tokenVersion, which also kills every access token of the user.
 * - Access tokens carry the family id ("sid"); JwtAuthGuard rejects them once
 *   their family is revoked (logout takes effect immediately).
 */
@Injectable()
export class SessionService {
  private readonly logger = new Logger(SessionService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly jwtService: JwtService,
    private readonly auditLogService: AuditLogService,
  ) {}

  static hashToken(raw: string): string {
    return createHash('sha256').update(raw).digest('hex');
  }

  private static hashUserAgent(userAgent?: string): string | null {
    const ua = userAgent?.trim();
    return ua ? createHash('sha256').update(ua.slice(0, 512)).digest('hex') : null;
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
   * Legacy 24 h token without refresh, for clients that do not send "client"
   * in the login body (app builds before the refresh rollout). Deprecated:
   * remove in the release after this one.
   */
  signLegacyAccessToken(user: SessionUser): string {
    return this.jwtService.sign(
      { email: user.email, sub: user.id, role: user.role, tv: user.tokenVersion },
      { expiresIn: '24h' },
    );
  }

  async createSession(user: SessionUser, userAgent?: string): Promise<IssuedSession> {
    const familyId = randomUUID();
    const refreshToken = randomBytes(32).toString('base64url');
    await this.prisma.refreshToken.create({
      data: {
        userId: user.id,
        familyId,
        tokenHash: SessionService.hashToken(refreshToken),
        expiresAt: new Date(Date.now() + getRefreshTokenTtlMs()),
        userAgentHash: SessionService.hashUserAgent(userAgent),
      },
    });
    const access = this.signAccessToken(user, familyId);
    return { accessToken: access.token, expiresIn: access.expiresIn, refreshToken, familyId };
  }

  /** Rotates a refresh token. Throws 401 REFRESH_INVALID on any failure. */
  async rotate(rawToken: string, userAgent?: string): Promise<IssuedSession> {
    const invalid = () => unauthorized(REFRESH_INVALID, 'Invalid refresh token');
    if (!rawToken || rawToken.length > 256) throw invalid();

    const row = await this.prisma.refreshToken.findUnique({
      where: { tokenHash: SessionService.hashToken(rawToken) },
      include: {
        user: { select: { id: true, email: true, role: true, tokenVersion: true, status: true } },
      },
    });
    if (!row) throw invalid();

    if (row.revokedAt) {
      await this.handleReuse(row.userId, row.familyId);
      throw invalid();
    }
    if (row.expiresAt.getTime() <= Date.now() || row.user.status !== 'ACTIVE') {
      throw invalid();
    }

    const newRaw = randomBytes(32).toString('base64url');
    const now = new Date();
    const claimed = await this.prisma.$transaction(async (tx) => {
      const created = await tx.refreshToken.create({
        data: {
          userId: row.userId,
          familyId: row.familyId,
          tokenHash: SessionService.hashToken(newRaw),
          expiresAt: new Date(now.getTime() + getRefreshTokenTtlMs()),
          userAgentHash: SessionService.hashUserAgent(userAgent) ?? row.userAgentHash,
        },
      });
      // Conditional revoke: of two concurrent rotations only one wins.
      const result = await tx.refreshToken.updateMany({
        where: { id: row.id, revokedAt: null },
        data: { revokedAt: now, replacedById: created.id },
      });
      if (result.count !== 1) {
        throw new Error('refresh-token-already-rotated');
      }
      return true;
    }).catch((error: unknown) => {
      if ((error as Error)?.message === 'refresh-token-already-rotated') return false;
      throw error;
    });

    if (!claimed) {
      // Lost the race: the token was used twice, treat as reuse.
      await this.handleReuse(row.userId, row.familyId);
      throw invalid();
    }

    const access = this.signAccessToken(row.user, row.familyId);
    return {
      accessToken: access.token,
      expiresIn: access.expiresIn,
      refreshToken: newRaw,
      familyId: row.familyId,
    };
  }

  private async handleReuse(userId: string, familyId: string): Promise<void> {
    await this.prisma.$transaction([
      this.prisma.refreshToken.updateMany({
        where: { familyId, revokedAt: null },
        data: { revokedAt: new Date() },
      }),
      this.prisma.user.update({
        where: { id: userId },
        data: { tokenVersion: { increment: 1 } },
      }),
    ]);
    this.logger.warn(`Refresh token reuse detected, family revoked: userId=${userId}`);
    try {
      await this.auditLogService.create({
        userId,
        action: 'SESSION_REUSE_DETECTED',
        entityType: 'USER',
        entityId: userId,
      });
    } catch (error) {
      this.logger.warn(`Audit log write failed for reuse userId=${userId}: ${(error as Error)?.message ?? error}`);
    }
  }

  async revokeFamily(familyId: string): Promise<void> {
    await this.prisma.refreshToken.updateMany({
      where: { familyId, revokedAt: null },
      data: { revokedAt: new Date() },
    });
  }

  /** Logout with a refresh token: revokes its family. Unknown tokens are ignored. */
  async revokeFamilyByToken(rawToken: string): Promise<void> {
    if (!rawToken || rawToken.length > 256) return;
    const row = await this.prisma.refreshToken.findUnique({
      where: { tokenHash: SessionService.hashToken(rawToken) },
      select: { familyId: true },
    });
    if (row) await this.revokeFamily(row.familyId);
  }

  /**
   * Revokes every refresh token family of a user. Callers that change
   * credentials (password reset; password change and account deletion once
   * those endpoints exist) must also bump tokenVersion.
   */
  async revokeAllForUser(userId: string): Promise<void> {
    await this.prisma.refreshToken.updateMany({
      where: { userId, revokedAt: null },
      data: { revokedAt: new Date() },
    });
  }

  async isFamilyActive(familyId: string): Promise<boolean> {
    const active = await this.prisma.refreshToken.findFirst({
      where: { familyId, revokedAt: null, expiresAt: { gt: new Date() } },
      select: { id: true },
    });
    return Boolean(active);
  }
}
