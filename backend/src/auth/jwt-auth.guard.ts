import {
  Injectable,
  CanActivate,
  ExecutionContext,
  UnauthorizedException,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { JwtService } from '@nestjs/jwt';
import { getJwtSecret, legacySessionsAllowed, MFA_ELIGIBLE_ROLES } from '../config/env.config';
import { AUTH_COOKIE_NAME } from '../config/auth-cookie.config';
import { IS_PUBLIC_KEY } from './public.decorator';
import { PrismaService } from '../services/prisma.service';
import { TOKEN_EXPIRED, TOKEN_INVALID, unauthorized } from '../utils/session-codes';

@Injectable()
export class JwtAuthGuard implements CanActivate {
  constructor(
    private jwtService: JwtService,
    private reflector: Reflector,
    private prisma: PrismaService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const isPublic = this.reflector.getAllAndOverride<boolean>(IS_PUBLIC_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (isPublic) {
      return true;
    }

    const request = context.switchToHttp().getRequest();
    const token = this.extractToken(request);

    if (!token) {
      throw unauthorized(TOKEN_INVALID, 'No token provided');
    }

    let payload: Record<string, unknown>;
    try {
      payload = await this.jwtService.verifyAsync(token, {
        secret: getJwtSecret(),
        algorithms: ['HS256'],
      });
    } catch (error) {
      // jsonwebtoken checks the signature before the expiry, so TOKEN_EXPIRED
      // is only returned for tokens we issued. The client then refreshes once.
      if ((error as Error)?.name === 'TokenExpiredError') {
        throw unauthorized(TOKEN_EXPIRED, 'Token expired');
      }
      throw unauthorized(TOKEN_INVALID, 'Invalid token');
    }

    try {
      // Only access tokens authenticate requests. Tokens without "typ" are
      // legacy 24 h tokens (accepted until they expire); MFA challenge
      // tokens and anything else are refused.
      if (payload.typ !== undefined && payload.typ !== 'access') {
        throw unauthorized(TOKEN_INVALID, 'Invalid token');
      }
      // Short-lived access tokens are always bound to a session family.
      if (payload.typ === 'access' && typeof payload.sid !== 'string') {
        throw unauthorized(TOKEN_INVALID, 'Invalid token');
      }
      // Legacy tokens end with the legacy period (LEGACY_SESSIONS_UNTIL).
      if (payload.typ === undefined && !legacySessionsAllowed()) {
        throw unauthorized(TOKEN_INVALID, 'Invalid token');
      }

      const user = await this.prisma.user.findUnique({
        where: { id: payload.sub as string },
        select: { id: true, status: true, role: true, email: true, tokenVersion: true },
      });

      if (!user || user.status !== 'ACTIVE') {
        throw unauthorized(TOKEN_INVALID, 'User account is not active');
      }

      // Legacy 24 h tokens (no typ) never authenticate ADMIN or DOCTOR: those
      // roles must use the short-lived, revocable, MFA-capable sessions.
      if (payload.typ === undefined && (MFA_ELIGIBLE_ROLES as readonly string[]).includes(user.role)) {
        throw unauthorized(TOKEN_INVALID, 'Invalid token');
      }

      const tokenVersion = typeof payload.tv === 'number' ? payload.tv : 0;
      if (tokenVersion !== user.tokenVersion) {
        throw unauthorized(TOKEN_INVALID, 'Invalid token');
      }

      // Short-lived tokens are bound to a refresh token family: logout and
      // reuse detection revoke the family, which ends the access token too.
      if (typeof payload.sid === 'string') {
        const active = await this.prisma.refreshToken.findFirst({
          where: { familyId: payload.sid, revokedAt: null, expiresAt: { gt: new Date() } },
          select: { id: true },
        });
        if (!active) {
          throw unauthorized(TOKEN_INVALID, 'Invalid token');
        }
      }

      request.user = { ...payload, role: user.role, email: user.email };
      return true;
    } catch (error) {
      if (error instanceof UnauthorizedException) {
        throw error;
      }
      throw unauthorized(TOKEN_INVALID, 'Invalid token');
    }
  }

  private extractToken(request: Record<string, unknown>): string | undefined {
    const headers = request.headers as Record<string, string | undefined>;
    const authHeader = headers?.authorization;
    if (authHeader) {
      const [type, token] = authHeader.split(' ');
      if (type === 'Bearer' && token) {
        return token;
      }
    }

    const xAuthToken = headers?.['x-auth-token'];
    if (xAuthToken) {
      return xAuthToken;
    }

    const cookies = request.cookies as Record<string, string> | undefined;
    const cookieToken = cookies?.[AUTH_COOKIE_NAME];
    if (cookieToken) {
      return cookieToken;
    }

    return undefined;
  }
}
