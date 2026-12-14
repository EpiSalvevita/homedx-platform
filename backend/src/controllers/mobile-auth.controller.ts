import { Body, Controller, Logger, Post, Req, Request, Res, UseGuards } from '@nestjs/common';
import type { Request as ExpressRequest, Response } from 'express';
import { JwtService } from '@nestjs/jwt';
import { Throttle } from '@nestjs/throttler';
import { AuthService } from '../services/auth.service';
import { UserService } from '../services/user.service';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { Public } from '../auth/public.decorator';
import { SessionService, SessionUser } from '../services/session.service';
import { MfaService } from '../services/mfa.service';
import {
  AUTH_COOKIE_NAME,
  REFRESH_COOKIE_NAME,
  getAccessCookieOptions,
  getAuthCookieClearOptions,
  getAuthCookieOptions,
  getRefreshCookieClearOptions,
  getRefreshCookieOptions,
} from '../config/auth-cookie.config';
import { getJwtSecret, getRefreshTokenTtlMs, legacySessionsAllowed } from '../config/env.config';
import {
  APP_UPDATE_REQUIRED,
  MFA_ERROR_CODES,
  MFA_CHALLENGE_INVALID,
  MfaError,
  REFRESH_INVALID,
  SessionStaleError,
  unauthorized,
} from '../utils/session-codes';
import {
  LoginDto,
  LogoutDto,
  MfaChallengeDto,
  MfaEnrolConfirmDto,
  MfaEnrolStartDto,
  MfaLoginEnrolConfirmDto,
  MfaRegenerateRecoveryCodesDto,
  RefreshSessionDto,
  SessionClient,
  VerifyMfaDto,
  RegisterDto,
  RequestPasswordResetDto,
  ResetPasswordDto,
  ResendVerificationEmailDto,
  UpdateUserDataDto,
  VerifyEmailDto,
} from '../dto/mobile/auth.dto';
import { sanitizeMobileError } from '../utils/mobile-error.util';
import { registrationEmailExistsMessage } from '../utils/registration-messages';
import { assertCurrentLegalAcceptance } from '../utils/legal-acceptance';
import { getCurrentLegalVersions } from '../config/env.config';
import {
  BackendStatusResponse,
  LoginResponse,
  MfaEnrolConfirmResponse,
  MfaEnrolStartResponse,
  MfaStatusResponse,
  MOBILE_API_PATH,
  MobileResponse,
  UserDataResponse,
} from './mobile.types';

@Controller(MOBILE_API_PATH)
export class MobileAuthController {
  private readonly logger = new Logger(MobileAuthController.name);

  constructor(
    private readonly authService: AuthService,
    private readonly userService: UserService,
    private readonly sessionService: SessionService,
    private readonly mfaService: MfaService,
    private readonly jwtService: JwtService,
  ) {}

  /**
   * Issues the session for a user who passed every login step.
   * web: access + refresh token as HttpOnly cookies (refresh cookie scoped to
   * refresh-session), access token also in the body (kept in memory only).
   * mobile: access + refresh token in the body (refresh token goes to secure storage).
   * no client (legacy builds): 24 h token without refresh, as before.
   */
  private async issueSession(
    res: Response,
    req: ExpressRequest,
    user: SessionUser,
    client: SessionClient | undefined,
  ): Promise<LoginResponse> {
    if (!client) {
      // Legacy 24 h path: patients on old app builds only, until LEGACY_SESSIONS_UNTIL.
      if (this.mfaService.isEligible(user.role) || !legacySessionsAllowed()) {
        return { success: false, error: APP_UPDATE_REQUIRED };
      }
      const token = this.sessionService.signLegacyAccessToken(user);
      res.cookie(AUTH_COOKIE_NAME, token, getAuthCookieOptions());
      return { success: true, token };
    }
    if (client === 'web') {
      // A new web login replaces this browser's previous session.
      await this.revokeFamilyOfAccessToken(
        (req.cookies as Record<string, string> | undefined)?.[AUTH_COOKIE_NAME],
        getRefreshTokenTtlMs(),
      );
    }
    const session = await this.sessionService.createSession(user, req.headers['user-agent']);
    if (client === 'web') {
      res.cookie(AUTH_COOKIE_NAME, session.accessToken, getAccessCookieOptions(session.familyExpiresAt));
      res.cookie(REFRESH_COOKIE_NAME, session.refreshToken, getRefreshCookieOptions(session.familyExpiresAt));
      return { success: true, token: session.accessToken, expiresIn: session.expiresIn };
    }
    return {
      success: true,
      token: session.accessToken,
      refreshToken: session.refreshToken,
      expiresIn: session.expiresIn,
    };
  }

  /**
   * Revokes the family of an access token we issued (signature checked,
   * expiry ignored up to [maxAgeMs] after expiry). Used by logout and by a
   * new web login. Anything else is ignored.
   */
  private async revokeFamilyOfAccessToken(token: string | undefined, maxAgeMs: number): Promise<void> {
    if (!token) return;
    const payload = await this.jwtService
      .verifyAsync<{ sid?: string; typ?: string; exp?: number }>(token, {
        secret: getJwtSecret(),
        algorithms: ['HS256'],
        ignoreExpiration: true,
      })
      .catch(() => null);
    if (!payload || payload.typ !== 'access' || typeof payload.sid !== 'string') return;
    if (typeof payload.exp !== 'number' || payload.exp * 1000 < Date.now() - maxAgeMs) return;
    await this.sessionService.revokeFamily(payload.sid, 'LOGOUT');
  }

  private clearSessionCookies(res: Response): void {
    res.clearCookie(AUTH_COOKIE_NAME, getAuthCookieClearOptions());
    res.clearCookie(REFRESH_COOKIE_NAME, getRefreshCookieClearOptions());
  }

  private mfaFailure(error: unknown, fallback: string): MobileResponse {
    // Credentials changed between the challenge and the session: sign in again.
    if (error instanceof SessionStaleError) return { success: false, error: MFA_CHALLENGE_INVALID };
    if (error instanceof MfaError && MFA_ERROR_CODES.includes(error.code)) {
      return { success: false, error: error.code };
    }
    return sanitizeMobileError(error, fallback);
  }

  @Public()
  @Throttle({ default: { limit: 10, ttl: 60000 } })
  @Post('login')
  async login(
    @Body() body: LoginDto,
    @Req() req: ExpressRequest,
    @Res({ passthrough: true }) res: Response,
  ): Promise<LoginResponse> {
    try {
      const result = await this.authService.login(body.user, body.pw, body.lang);
      if (result.status === 'mfa') {
        // Builds without "client" cannot complete MFA: ask for an update.
        if (!body.client) return { success: false, error: APP_UPDATE_REQUIRED };
        // No session and no cookie until the second factor is done.
        return { success: false, error: result.code, mfaToken: result.mfaToken };
      }
      return await this.issueSession(res, req, result.user, body.client);
    } catch (error) {
      return sanitizeMobileError(error, 'Anmeldung fehlgeschlagen');
    }
  }

  /** Second login step: MFA challenge + TOTP code or one-time recovery code. */
  @Public()
  @Throttle({ default: { limit: 5, ttl: 60000 } })
  @Post('verify-mfa')
  async verifyMfa(
    @Body() body: VerifyMfaDto,
    @Req() req: ExpressRequest,
    @Res({ passthrough: true }) res: Response,
  ): Promise<LoginResponse> {
    try {
      const user = await this.authService.verifyMfaLogin(
        body.mfaToken,
        { code: body.code, recoveryCode: body.recoveryCode },
        body.lang,
      );
      return await this.issueSession(res, req, user, body.client ?? 'mobile');
    } catch (error) {
      return this.mfaFailure(error, 'Anmeldung fehlgeschlagen');
    }
  }

  /** Enrolment forced at login: start (challenge from login with MFA_ENROLMENT_REQUIRED). */
  @Public()
  @Throttle({ default: { limit: 10, ttl: 60000 } })
  @Post('mfa-login-enrol-start')
  async mfaLoginEnrolStart(@Body() body: MfaChallengeDto): Promise<MfaEnrolStartResponse> {
    try {
      const result = await this.authService.startMfaEnrolmentAtLogin(body.mfaToken);
      return { success: true, ...result };
    } catch (error) {
      return this.mfaFailure(error, 'Request failed');
    }
  }

  /** Enrolment forced at login: confirm with a code, returns recovery codes and the session. */
  @Public()
  @Throttle({ default: { limit: 5, ttl: 60000 } })
  @Post('mfa-login-enrol-confirm')
  async mfaLoginEnrolConfirm(
    @Body() body: MfaLoginEnrolConfirmDto,
    @Req() req: ExpressRequest,
    @Res({ passthrough: true }) res: Response,
  ): Promise<LoginResponse> {
    try {
      const { user, recoveryCodes } = await this.authService.confirmMfaEnrolmentAtLogin(
        body.mfaToken,
        body.code,
        body.lang,
      );
      const session = await this.issueSession(res, req, user, body.client ?? 'mobile');
      return { ...session, recoveryCodes };
    } catch (error) {
      return this.mfaFailure(error, 'Request failed');
    }
  }

  /** Voluntary enrolment from a signed-in session (ADMIN / DOCTOR). */
  @Throttle({ default: { limit: 10, ttl: 60000 } })
  @Post('mfa-enrol-start')
  @UseGuards(JwtAuthGuard)
  async mfaEnrolStart(
    @Request() req: { user: { sub: string } },
    @Body() body: MfaEnrolStartDto,
  ): Promise<MfaEnrolStartResponse> {
    try {
      // A stolen session alone must not be able to bind an attacker's authenticator.
      const result = await this.mfaService.startEnrolment(req.user.sub, {
        password: body.password,
        requirePassword: true,
        lang: body.lang,
      });
      return { success: true, ...result };
    } catch (error) {
      return this.mfaFailure(error, 'Request failed');
    }
  }

  @Throttle({ default: { limit: 5, ttl: 60000 } })
  @Post('mfa-enrol-confirm')
  @UseGuards(JwtAuthGuard)
  async mfaEnrolConfirm(
    @Req() req: ExpressRequest & { user: { sub: string; sid?: string; email: string; role: string } },
    @Body() body: MfaEnrolConfirmDto,
    @Res({ passthrough: true }) res: Response,
  ): Promise<MfaEnrolConfirmResponse> {
    try {
      // Every other session is signed out; this one continues with a new token.
      const keep = typeof req.user.sid === 'string' ? req.user.sid : null;
      const result = await this.mfaService.confirmEnrolment(req.user.sub, body.code, keep, body.lang);
      if (!keep) return { success: true, recoveryCodes: result.recoveryCodes };
      const access = this.sessionService.signAccessToken(
        { id: req.user.sub, email: req.user.email, role: req.user.role, tokenVersion: result.tokenVersion },
        keep,
      );
      if ((req.cookies as Record<string, string> | undefined)?.[AUTH_COOKIE_NAME]) {
        const familyEnd = await this.sessionService.familyExpiresAt(keep);
        res.cookie(AUTH_COOKIE_NAME, access.token, getAccessCookieOptions(familyEnd ?? undefined));
      }
      return { success: true, recoveryCodes: result.recoveryCodes, token: access.token, expiresIn: access.expiresIn };
    } catch (error) {
      return this.mfaFailure(error, 'Request failed');
    }
  }

  /** New recovery codes (old ones stop working); needs password and a current TOTP code. */
  @Throttle({ default: { limit: 5, ttl: 60000 } })
  @Post('mfa-recovery-codes-regenerate')
  @UseGuards(JwtAuthGuard)
  async regenerateRecoveryCodes(
    @Request() req: { user: { sub: string } },
    @Body() body: MfaRegenerateRecoveryCodesDto,
  ): Promise<MfaEnrolConfirmResponse> {
    try {
      const result = await this.mfaService.regenerateRecoveryCodes(req.user.sub, body.password, body.code, body.lang);
      return { success: true, recoveryCodes: result.recoveryCodes };
    } catch (error) {
      return this.mfaFailure(error, 'Request failed');
    }
  }

  @Post('get-mfa-status')
  @UseGuards(JwtAuthGuard)
  async getMfaStatus(@Request() req: { user: { sub: string } }): Promise<MfaStatusResponse> {
    try {
      return { success: true, mfa: await this.mfaService.status(req.user.sub) };
    } catch (error) {
      return sanitizeMobileError(error, 'Request failed');
    }
  }

  /**
   * Rotates the refresh token (body for mobile, cookie for web). Any failure
   * is a 401 REFRESH_INVALID; the client then logs out.
   */
  @Public()
  @Throttle({ default: { limit: 30, ttl: 60000 } })
  @Post('refresh-session')
  async refreshSession(
    @Body() body: RefreshSessionDto,
    @Req() req: ExpressRequest,
    @Res({ passthrough: true }) res: Response,
  ): Promise<LoginResponse> {
    const fromBody = body.refreshToken;
    const fromCookie = (req.cookies as Record<string, string> | undefined)?.[REFRESH_COOKIE_NAME];
    const raw = fromBody ?? fromCookie;
    if (!raw) {
      throw unauthorized(REFRESH_INVALID, 'Invalid refresh token');
    }
    try {
      const session = await this.sessionService.rotate(raw, req.headers['user-agent']);
      if (!fromBody) {
        res.cookie(AUTH_COOKIE_NAME, session.accessToken, getAccessCookieOptions(session.familyExpiresAt));
        res.cookie(REFRESH_COOKIE_NAME, session.refreshToken, getRefreshCookieOptions(session.familyExpiresAt));
        return { success: true, token: session.accessToken, expiresIn: session.expiresIn };
      }
      return {
        success: true,
        token: session.accessToken,
        refreshToken: session.refreshToken,
        expiresIn: session.expiresIn,
      };
    } catch (error) {
      if (!fromBody) this.clearSessionCookies(res);
      throw error;
    }
  }

  /**
   * Mobile logout: revokes the refresh token family. Public so that it works
   * with an expired access token; a bearer token's family is revoked too if
   * it expired less than 24 h ago. It reads no cookies and sets none, so a
   * cross-site request cannot use it against a browser session (web logout
   * is unset-authentication). Always answers success (no token oracle).
   */
  @Public()
  @Throttle({ default: { limit: 10, ttl: 60000 } })
  @Post('logout')
  async logout(@Body() body: LogoutDto, @Req() req: ExpressRequest): Promise<MobileResponse> {
    try {
      if (body.refreshToken) {
        await this.sessionService.revokeFamilyByToken(body.refreshToken);
      }
      const bearer = req.headers.authorization?.split(' ');
      if (bearer?.[0] === 'Bearer' && bearer[1]) {
        await this.revokeFamilyOfAccessToken(bearer[1], 24 * 60 * 60 * 1000);
      }
    } catch (error) {
      this.logger.warn(`Logout revocation failed: ${(error as Error)?.name ?? 'unknown'}`);
    }
    return { success: true };
  }

  @Public()
  @Throttle({ default: { limit: 5, ttl: 60000 } })
  @Post('request-password-reset')
  async requestPasswordReset(@Body() body: RequestPasswordResetDto): Promise<MobileResponse> {
    try {
      const result = await this.authService.requestPasswordReset(body.email, body.lang);
      return { success: true, message: result.message };
    } catch (error) {
      return sanitizeMobileError(error, 'Passwort zurücksetzen fehlgeschlagen');
    }
  }

  @Public()
  @Throttle({ default: { limit: 10, ttl: 60000 } })
  @Post('reset-password')
  async resetPassword(@Body() body: ResetPasswordDto): Promise<MobileResponse> {
    try {
      const result = await this.authService.resetPassword(body.token, body.password, body.lang);
      return { success: true, message: result.message };
    } catch (error) {
      return sanitizeMobileError(error, 'Passwort zurücksetzen fehlgeschlagen');
    }
  }

  @Public()
  @Throttle({ default: { limit: 10, ttl: 60000 } })
  @Post('register-account')
  async registerAccount(@Body() body: RegisterDto): Promise<MobileResponse> {
    try {
      // Checked before the email lookup so the consent error never depends on
      // whether the account exists.
      const legal = assertCurrentLegalAcceptance(
        body.acceptedTermsVersion,
        body.acceptedPrivacyVersion,
      );
      const existingUser = await this.userService.findByEmail(body.email);
      if (existingUser) {
        return {
          success: false,
          error: registrationEmailExistsMessage(body.lang),
        };
      }
      await this.authService.signup(
        body.email,
        body.password,
        body.firstname,
        body.lastname,
        body.role === 'DOCTOR'
          ? {
              asDoctor: true,
              specialization: body.specialization,
              clinicAddress: body.clinic_address,
              lang: body.lang,
              legalAcceptance: legal,
            }
          : { lang: body.lang, legalAcceptance: legal },
      );
      return { success: true };
    } catch (error) {
      return sanitizeMobileError(error, 'Registrierung fehlgeschlagen');
    }
  }

  @Public()
  @Throttle({ default: { limit: 10, ttl: 60000 } })
  @Post('verify-email')
  async verifyEmail(@Body() body: VerifyEmailDto): Promise<MobileResponse> {
    try {
      const result = await this.authService.verifyEmail(body.token, body.lang);
      return { success: true, message: result.message };
    } catch (error) {
      return sanitizeMobileError(error, 'E-Mail-Bestätigung fehlgeschlagen');
    }
  }

  @Public()
  @Throttle({ default: { limit: 5, ttl: 60000 } })
  @Post('resend-verification-email')
  async resendVerificationEmail(
    @Body() body: ResendVerificationEmailDto,
  ): Promise<MobileResponse> {
    try {
      const result = await this.authService.resendVerificationEmail(body.email, body.lang);
      return { success: true, message: result.message };
    } catch (error) {
      return sanitizeMobileError(error, 'E-Mail-Bestätigung fehlgeschlagen');
    }
  }

  @Post('get-user-data')
  @UseGuards(JwtAuthGuard)
  async getUserData(@Request() req: { user: { sub: string } }): Promise<UserDataResponse> {
    try {
      const userData = await this.userService.findById(req.user.sub);
      return {
        success: true,
        userdata: {
          id: userData.id,
          firstname: userData.firstName,
          lastname: userData.lastName,
          email: userData.email,
          dob: userData.dateOfBirth?.getTime(),
          city: userData.city,
          country: userData.country,
          phone: userData.phone,
          address1: userData.address,
          postcode: userData.postalCode,
          gender: userData.gender ?? null,
          emailVerified: userData.emailVerified,
          testaccount: userData.role === 'ADMIN',
          role: userData.role,
          authorized: 'accepted',
        },
      };
    } catch (error) {
      return sanitizeMobileError(error, 'Failed to get user data');
    }
  }

  @Post('update-user-data')
  @UseGuards(JwtAuthGuard)
  async updateUserData(
    @Request() req: { user: { sub: string } },
    @Body() body: UpdateUserDataDto,
  ): Promise<MobileResponse> {
    try {
      await this.userService.update(req.user.sub, {
        firstName: body.first_name,
        lastName: body.last_name,
        dateOfBirth: body.dob ? new Date(body.dob) : undefined,
        city: body.city,
        country: body.country,
        phone: body.phone,
        address1: body.address1,
        postcode: body.postcode,
        gender: body.gender,
      });
      return { success: true };
    } catch (error) {
      return sanitizeMobileError(error, 'Failed to update user data');
    }
  }

  @Public()
  @Post('get-be-status-flags')
  async getBackendStatus(): Promise<BackendStatusResponse> {
    return { success: true, online: true, legalVersions: getCurrentLegalVersions() };
  }

  /** Web session probe: validates JWT/cookie without loading profile data. */
  @Post('init-authentication')
  @UseGuards(JwtAuthGuard)
  async initAuthentication(@Request() req: { user: { sub: string } }): Promise<MobileResponse> {
    if (!req.user?.sub) {
      return { success: false, error: 'Invalid token' };
    }
    return { success: true };
  }

  /**
   * Web logout: revokes the session's refresh token family and clears both
   * cookies (Flutter also clears local state). Legacy tokens have no family.
   */
  @Post('unset-authentication')
  @UseGuards(JwtAuthGuard)
  async unsetAuthentication(
    @Request() req: { user: { sub: string; sid?: string } },
    @Res({ passthrough: true }) res: Response,
  ): Promise<MobileResponse> {
    if (!req.user?.sub) {
      return { success: false, error: 'Invalid token' };
    }
    if (typeof req.user.sid === 'string') {
      await this.sessionService.revokeFamily(req.user.sid, 'LOGOUT');
    }
    this.clearSessionCookies(res);
    return { success: true };
  }
}
