import { INestApplication } from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import { ThrottlerGuard } from '@nestjs/throttler';
import * as bcrypt from 'bcrypt';
import * as jwt from 'jsonwebtoken';
import * as request from 'supertest';
import { AppModule } from '../src/app.module';
import { base32Decode, totp } from '../src/auth/totp';
import { SessionService } from '../src/services/session.service';
import { PrismaService } from '../src/services/prisma.service';
import { bootstrapTestApp } from './test-app';

const API = '/gg-homedx-json/gg-api/v1';
const PASSWORD = 'Synthetic-Pass1!';
const DOMAIN = '@refresh-mfa-e2e.homedx.local';
const ENV_KEYS = ['MFA_REQUIRED_ROLES', 'ACCESS_TOKEN_TTL_MINUTES', 'NODE_ENV'] as const;

async function createApp(): Promise<{ app: INestApplication; prisma: PrismaService }> {
  process.env.JWT_SECRET = process.env.JWT_SECRET || 'test-jwt-secret-for-e2e';
  const moduleFixture: TestingModule = await Test.createTestingModule({
    imports: [AppModule],
  }).compile();
  const app = moduleFixture.createNestApplication({ rawBody: true });
  bootstrapTestApp(app);
  await app.init();
  return { app, prisma: moduleFixture.get(PrismaService) };
}

async function cleanup(prisma: PrismaService) {
  const users = await prisma.user.findMany({
    where: { email: { endsWith: DOMAIN } },
    select: { id: true },
  });
  const ids = users.map((u) => u.id);
  if (ids.length === 0) return;
  await prisma.auditLog.deleteMany({ where: { userId: { in: ids } } });
  await prisma.user.deleteMany({ where: { id: { in: ids } } });
}

function cookieValue(res: request.Response, name: string): string | undefined {
  const raw = res.headers['set-cookie'] as unknown as string[] | undefined;
  const hit = raw?.find((c) => c.startsWith(`${name}=`));
  return hit ? decodeURIComponent(hit.split(';')[0].slice(name.length + 1)) : undefined;
}

function cookieHeader(res: request.Response, name: string): string | undefined {
  const raw = res.headers['set-cookie'] as unknown as string[] | undefined;
  return raw?.find((c) => c.startsWith(`${name}=`));
}

describe('Sessions with rotating refresh tokens and TOTP MFA (e2e)', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  const saved: Record<string, string | undefined> = {};
  let counter = 0;

  const post = (path: string, body: object = {}, token?: string) => {
    const r = request(app.getHttpServer()).post(`${API}/${path}`);
    return (token ? r.set('Authorization', `Bearer ${token}`) : r).send(body);
  };

  async function createUser(role: 'USER' | 'DOCTOR' | 'ADMIN' = 'USER') {
    counter += 1;
    const email = `${role.toLowerCase()}-${counter}-${Date.now()}${DOMAIN}`;
    const user = await prisma.user.create({
      data: {
        email,
        password: await bcrypt.hash(PASSWORD, 4),
        firstName: 'Synth',
        lastName: 'Etic',
        role,
        emailVerified: true,
      },
    });
    return { id: user.id, email };
  }

  const login = (email: string, client?: 'web' | 'mobile') =>
    post('login', { user: email, pw: PASSWORD, ...(client ? { client } : {}) }).expect(201);

  /** Enrols MFA for a signed-in user; returns the secret and recovery codes. */
  async function enrol(accessToken: string, userId: string) {
    const start = await post('mfa-enrol-start', {}, accessToken).expect(201);
    expect(start.body.success).toBe(true);
    const secret = base32Decode(start.body.secret);
    const confirm = await post('mfa-enrol-confirm', { code: totp(secret) }, accessToken).expect(201);
    expect(confirm.body.success).toBe(true);
    // Allow the next login to reuse the current step in tests.
    await prisma.user.update({ where: { id: userId }, data: { mfaLastUsedStep: null } });
    return { secret, recoveryCodes: confirm.body.recoveryCodes as string[] };
  }

  beforeAll(async () => {
    for (const key of ENV_KEYS) saved[key] = process.env[key];
    delete process.env.MFA_REQUIRED_ROLES;
    ({ app, prisma } = await createApp());
    await cleanup(prisma);
  });
  beforeEach(() => {
    // The per-route limits (verify-mfa 5/min) are covered in their own test.
    jest.spyOn(ThrottlerGuard.prototype, 'canActivate').mockResolvedValue(true);
  });
  afterEach(() => {
    jest.restoreAllMocks();
    for (const key of ENV_KEYS) {
      if (saved[key] === undefined) delete process.env[key];
      else process.env[key] = saved[key];
    }
  });
  afterAll(async () => {
    await cleanup(prisma);
    await app.close();
  });

  describe('refresh token rotation', () => {
    it('mobile login returns a 15 min access token and a refresh token stored only as a hash', async () => {
      const { id, email } = await createUser();
      const res = await login(email, 'mobile');
      expect(res.body.success).toBe(true);
      expect(res.body.expiresIn).toBe(15 * 60);
      expect(typeof res.body.refreshToken).toBe('string');
      expect(Buffer.from(res.body.refreshToken, 'base64url').length).toBe(32);
      const payload = jwt.decode(res.body.token) as Record<string, unknown>;
      expect(payload.typ).toBe('access');
      expect((payload.exp as number) - (payload.iat as number)).toBe(900);

      const rows = await prisma.refreshToken.findMany({ where: { userId: id } });
      expect(rows).toHaveLength(1);
      expect(rows[0].tokenHash).toBe(SessionService.hashToken(res.body.refreshToken));
      expect(rows[0].tokenHash).not.toBe(res.body.refreshToken);
      const ttlDays = (rows[0].expiresAt.getTime() - rows[0].createdAt.getTime()) / 86400000;
      expect(Math.round(ttlDays)).toBe(30);
      await post('get-user-data', {}, res.body.token).expect(201);
    });

    it('rotates: old token revoked, new token in the same family', async () => {
      const { id, email } = await createUser();
      const first = await login(email, 'mobile');
      const refreshed = await post('refresh-session', { refreshToken: first.body.refreshToken }).expect(201);
      expect(refreshed.body.success).toBe(true);
      expect(refreshed.body.refreshToken).not.toBe(first.body.refreshToken);

      const rows = await prisma.refreshToken.findMany({ where: { userId: id }, orderBy: { createdAt: 'asc' } });
      expect(rows).toHaveLength(2);
      expect(rows[0].familyId).toBe(rows[1].familyId);
      expect(rows[0].revokedAt).not.toBeNull();
      expect(rows[0].replacedById).toBe(rows[1].id);
      expect(rows[1].revokedAt).toBeNull();
      await post('get-user-data', {}, refreshed.body.token).expect(201);
    });

    it('reuse of a revoked token revokes the family and bumps tokenVersion', async () => {
      const { id, email } = await createUser();
      const first = await login(email, 'mobile');
      const other = await login(email, 'mobile');
      const rotated = await post('refresh-session', { refreshToken: first.body.refreshToken }).expect(201);
      const before = (await prisma.user.findUniqueOrThrow({ where: { id } })).tokenVersion;

      const reuse = await post('refresh-session', { refreshToken: first.body.refreshToken }).expect(401);
      expect(reuse.body.code).toBe('REFRESH_INVALID');

      const after = await prisma.user.findUniqueOrThrow({ where: { id } });
      expect(after.tokenVersion).toBe(before + 1);
      expect(await prisma.auditLog.count({ where: { userId: id, action: 'SESSION_REUSE_DETECTED' } })).toBe(1);
      // The thief's and the owner's latest tokens are both dead.
      await post('refresh-session', { refreshToken: rotated.body.refreshToken }).expect(401);
      await post('get-user-data', {}, rotated.body.token).expect(401);
      // tokenVersion bump also ends the other device's access token.
      await post('get-user-data', {}, other.body.token).expect(401);
    });

    it('rejects unknown, missing and expired refresh tokens', async () => {
      const { id, email } = await createUser();
      await post('refresh-session', { refreshToken: 'synthetic-unknown' }).expect(401);
      await post('refresh-session', {}).expect(401);
      const res = await login(email, 'mobile');
      await prisma.refreshToken.updateMany({ where: { userId: id }, data: { expiresAt: new Date(Date.now() - 1000) } });
      const expired = await post('refresh-session', { refreshToken: res.body.refreshToken }).expect(401);
      expect(expired.body.code).toBe('REFRESH_INVALID');
    });

    it('an expired access token gets 401 TOKEN_EXPIRED and refresh issues a working one', async () => {
      const { id, email } = await createUser();
      const res = await login(email, 'mobile');
      const payload = jwt.decode(res.body.token) as Record<string, unknown>;
      const expiredToken = jwt.sign(
        { sub: id, email, role: 'USER', tv: 0, typ: 'access', sid: payload.sid },
        process.env.JWT_SECRET as string,
        { algorithm: 'HS256', expiresIn: -10 },
      );
      const expired = await post('get-user-data', {}, expiredToken).expect(401);
      expect(expired.body.code).toBe('TOKEN_EXPIRED');

      const invalid = await post('get-user-data', {}, `${res.body.token}x`).expect(401);
      expect(invalid.body.code).toBe('TOKEN_INVALID');

      const refreshed = await post('refresh-session', { refreshToken: res.body.refreshToken }).expect(201);
      const ok = await post('get-user-data', {}, refreshed.body.token).expect(201);
      expect(ok.body.success).toBe(true);
    });

    it('web: HttpOnly cookies, refresh cookie scoped to refresh-session, rotation via cookie', async () => {
      const { email } = await createUser();
      const res = await login(email, 'web');
      expect(res.body.refreshToken).toBeUndefined();
      const refreshCookie = cookieHeader(res, 'homedx_refresh') as string;
      expect(refreshCookie).toMatch(/HttpOnly/);
      expect(refreshCookie).toMatch(/Path=\/gg-homedx-json\/gg-api\/v1\/refresh-session/);
      expect(cookieHeader(res, 'homedx_auth')).toMatch(/HttpOnly/);

      const refreshed = await request(app.getHttpServer())
        .post(`${API}/refresh-session`)
        .set('Cookie', `homedx_refresh=${cookieValue(res, 'homedx_refresh')}`)
        .send({})
        .expect(201);
      expect(refreshed.body.refreshToken).toBeUndefined();
      expect(cookieValue(refreshed, 'homedx_refresh')).not.toBe(cookieValue(res, 'homedx_refresh'));
      await request(app.getHttpServer())
        .post(`${API}/get-user-data`)
        .set('Cookie', `homedx_auth=${cookieValue(refreshed, 'homedx_auth')}`)
        .send({})
        .expect(201);
    });

    it('legacy login without client keeps the 24 h token (backward compatibility)', async () => {
      const { id, email } = await createUser();
      const res = await login(email);
      expect(res.body.refreshToken).toBeUndefined();
      const payload = jwt.decode(res.body.token) as Record<string, unknown>;
      expect(payload.typ).toBeUndefined();
      expect((payload.exp as number) - (payload.iat as number)).toBe(24 * 3600);
      expect(await prisma.refreshToken.count({ where: { userId: id } })).toBe(0);
      await post('get-user-data', {}, res.body.token).expect(201);
      // Pre-existing tokens signed before this release (no typ/sid) still work.
      const old = jwt.sign({ email, sub: id, role: 'USER', tv: 0 }, process.env.JWT_SECRET as string, {
        algorithm: 'HS256',
        expiresIn: '24h',
      });
      await post('get-user-data', {}, old).expect(201);
    });
  });

  describe('revocation', () => {
    it('mobile logout revokes the family: refresh and access token stop working', async () => {
      const { id, email } = await createUser();
      const res = await login(email, 'mobile');
      const out = await post('logout', { refreshToken: res.body.refreshToken }, res.body.token).expect(201);
      expect(out.body).toEqual({ success: true });
      await post('refresh-session', { refreshToken: res.body.refreshToken }).expect(401);
      await post('get-user-data', {}, res.body.token).expect(401);
      expect(await prisma.refreshToken.count({ where: { userId: id, revokedAt: null } })).toBe(0);
      // Unknown tokens get the same answer.
      expect((await post('logout', { refreshToken: 'synthetic' }).expect(201)).body).toEqual({ success: true });
    });

    it('unset-authentication revokes the family and clears both cookies', async () => {
      const { email } = await createUser();
      const res = await login(email, 'web');
      const out = await request(app.getHttpServer())
        .post(`${API}/unset-authentication`)
        .set('Cookie', `homedx_auth=${cookieValue(res, 'homedx_auth')}`)
        .send({})
        .expect(201);
      expect(cookieHeader(out, 'homedx_auth')).toMatch(/Expires=Thu, 01 Jan 1970/);
      expect(cookieHeader(out, 'homedx_refresh')).toMatch(/Path=\/gg-homedx-json\/gg-api\/v1\/refresh-session/);
      await request(app.getHttpServer())
        .post(`${API}/refresh-session`)
        .set('Cookie', `homedx_refresh=${cookieValue(res, 'homedx_refresh')}`)
        .send({})
        .expect(401);
    });

    it('logout of one device leaves other devices signed in', async () => {
      const { email } = await createUser();
      const a = await login(email, 'mobile');
      const b = await login(email, 'mobile');
      await post('logout', { refreshToken: a.body.refreshToken }).expect(201);
      await post('refresh-session', { refreshToken: b.body.refreshToken }).expect(201);
    });

    it('password reset revokes every family and bumps tokenVersion', async () => {
      const { id, email } = await createUser();
      const a = await login(email, 'mobile');
      const b = await login(email, 'web');
      const rawToken = 'synthetic-reset-token-refresh-e2e';
      await prisma.user.update({
        where: { id },
        data: {
          passwordResetTokenHash: SessionService.hashToken(rawToken),
          passwordResetExpiresAt: new Date(Date.now() + 3600_000),
        },
      });
      const reset = await post('reset-password', { token: rawToken, password: 'New-Synthetic-Pass2!' }).expect(201);
      expect(reset.body.success).toBe(true);
      expect(await prisma.refreshToken.count({ where: { userId: id, revokedAt: null } })).toBe(0);
      await post('refresh-session', { refreshToken: a.body.refreshToken }).expect(401);
      await post('get-user-data', {}, a.body.token).expect(401);
      await post('get-user-data', {}, b.body.token).expect(401);
    });
  });

  describe('MFA enrolment and login', () => {
    it('enrolment: start returns secret + otpauth URI, the secret is encrypted at rest', async () => {
      const { id, email } = await createUser('DOCTOR');
      const session = await login(email, 'mobile');
      const start = await post('mfa-enrol-start', {}, session.body.token).expect(201);
      expect(start.body.secret).toMatch(/^[A-Z2-7]{32}$/);
      expect(start.body.otpauthUri).toContain(`secret=${start.body.secret}`);
      const row = await prisma.user.findUniqueOrThrow({ where: { id } });
      expect(row.mfaPendingSecretEnc).toMatch(/^v1:/);
      expect(row.mfaPendingSecretEnc).not.toContain(start.body.secret);
      expect(row.mfaEnabled).toBe(false);

      const wrong = await post('mfa-enrol-confirm', { code: '000000' }, session.body.token).expect(201);
      expect(wrong.body.error).toBe('MFA_INVALID_CODE');
      const secret = base32Decode(start.body.secret);
      const ok = await post('mfa-enrol-confirm', { code: totp(secret) }, session.body.token).expect(201);
      expect(ok.body.recoveryCodes).toHaveLength(10);
      expect(new Set(ok.body.recoveryCodes).size).toBe(10);
      const enabled = await prisma.user.findUniqueOrThrow({ where: { id } });
      expect(enabled.mfaEnabled).toBe(true);
      expect(enabled.mfaPendingSecretEnc).toBeNull();
      const stored = await prisma.mfaRecoveryCode.findMany({ where: { userId: id } });
      expect(stored).toHaveLength(10);
      expect(stored.map((s) => s.codeHash)).not.toContain(ok.body.recoveryCodes[0]);
      // Cannot silently re-enrol over an active factor.
      const again = await post('mfa-enrol-start', {}, session.body.token).expect(201);
      expect(again.body.error).toBe('MFA_ALREADY_ENABLED');
      const status = await post('get-mfa-status', {}, session.body.token).expect(201);
      expect(status.body.mfa).toEqual({ enabled: true, eligible: true, required: false, recoveryCodesRemaining: 10 });
    });

    it('patients cannot enrol', async () => {
      const { email } = await createUser('USER');
      const session = await login(email, 'mobile');
      const res = await post('mfa-enrol-start', {}, session.body.token).expect(201);
      expect(res.body.error).toBe('MFA_NOT_ELIGIBLE');
    });

    it('login with MFA: challenge first, TOTP gives the session, the same code is not accepted twice', async () => {
      const { id, email } = await createUser('DOCTOR');
      const { secret } = await enrol((await login(email, 'mobile')).body.token, id);

      const first = await login(email, 'mobile');
      expect(first.body).toEqual({ success: false, error: 'MFA_REQUIRED', mfaToken: expect.any(String) });
      expect(first.headers['set-cookie']).toBeUndefined();
      // The challenge is not an access token.
      const asBearer = await post('get-user-data', {}, first.body.mfaToken).expect(401);
      expect(asBearer.body.code).toBe('TOKEN_INVALID');

      const code = totp(secret);
      const ok = await post('verify-mfa', { mfaToken: first.body.mfaToken, code, client: 'mobile' }).expect(201);
      expect(ok.body.success).toBe(true);
      expect(ok.body.refreshToken).toBeDefined();
      await post('get-user-data', {}, ok.body.token).expect(201);

      const second = await login(email, 'mobile');
      const replay = await post('verify-mfa', { mfaToken: second.body.mfaToken, code, client: 'mobile' }).expect(201);
      expect(replay.body).toEqual({ success: false, error: 'MFA_INVALID_CODE' });
    });

    it('recovery codes work once', async () => {
      const { id, email } = await createUser('DOCTOR');
      const { recoveryCodes } = await enrol((await login(email, 'mobile')).body.token, id);
      const challenge = (await login(email, 'mobile')).body.mfaToken;
      const lower = recoveryCodes[0].toLowerCase().replace('-', ' ');
      const ok = await post('verify-mfa', { mfaToken: challenge, recoveryCode: lower, client: 'mobile' }).expect(201);
      expect(ok.body.success).toBe(true);
      const again = await post('verify-mfa', {
        mfaToken: (await login(email, 'mobile')).body.mfaToken,
        recoveryCode: recoveryCodes[0],
      }).expect(201);
      expect(again.body.error).toBe('MFA_INVALID_CODE');
      const status = await post('get-mfa-status', {}, ok.body.token).expect(201);
      expect(status.body.mfa.recoveryCodesRemaining).toBe(9);
    });

    it('locks after 5 wrong codes, even the right code is refused while locked', async () => {
      const { id, email } = await createUser('DOCTOR');
      const { secret } = await enrol((await login(email, 'mobile')).body.token, id);
      const challenge = (await login(email, 'mobile')).body.mfaToken;
      for (let i = 0; i < 4; i++) {
        const res = await post('verify-mfa', { mfaToken: challenge, code: '000000' }).expect(201);
        expect(res.body.error).toBe('MFA_INVALID_CODE');
      }
      const fifth = await post('verify-mfa', { mfaToken: challenge, code: '000000' }).expect(201);
      expect(fifth.body.error).toBe('MFA_LOCKED');
      const right = await post('verify-mfa', { mfaToken: challenge, code: totp(secret) }).expect(201);
      expect(right.body.error).toBe('MFA_LOCKED');
      const row = await prisma.user.findUniqueOrThrow({ where: { id } });
      expect(row.mfaLockedUntil!.getTime()).toBeGreaterThan(Date.now() + 14 * 60_000);
      expect(await prisma.auditLog.count({ where: { userId: id, action: 'MFA_LOCKED' } })).toBe(1);

      // After the lock expires the right code works again.
      await prisma.user.update({ where: { id }, data: { mfaLockedUntil: new Date(Date.now() - 1000) } });
      const after = await post('verify-mfa', { mfaToken: challenge, code: totp(secret) }).expect(201);
      expect(after.body.success).toBe(true);
    });

    it('rejects a tampered, wrong-purpose or stale challenge', async () => {
      const { id, email } = await createUser('DOCTOR');
      const { secret } = await enrol((await login(email, 'mobile')).body.token, id);
      const challenge = (await login(email, 'mobile')).body.mfaToken as string;
      const bad = await post('verify-mfa', { mfaToken: `${challenge}x`, code: totp(secret) }).expect(201);
      expect(bad.body.error).toBe('MFA_CHALLENGE_INVALID');
      const enrolStart = await post('mfa-login-enrol-start', { mfaToken: challenge }).expect(201);
      expect(enrolStart.body.success).toBe(false);
      // A password reset (tokenVersion bump) invalidates outstanding challenges.
      await prisma.user.update({ where: { id }, data: { tokenVersion: { increment: 1 } } });
      const stale = await post('verify-mfa', { mfaToken: challenge, code: totp(secret) }).expect(201);
      expect(stale.body.error).toBe('MFA_CHALLENGE_INVALID');
    });
  });

  describe('role enforcement (MFA_REQUIRED_ROLES)', () => {
    it('ADMIN without MFA must enrol at login; enrolment returns recovery codes and the session', async () => {
      const { id, email } = await createUser('ADMIN');
      const res = await login(email, 'mobile');
      expect(res.body.error).toBe('MFA_ENROLMENT_REQUIRED');
      expect(res.body.token).toBeUndefined();
      expect(await prisma.refreshToken.count({ where: { userId: id } })).toBe(0);
      // Same for legacy clients: no way around the second factor.
      expect((await login(email)).body.error).toBe('MFA_ENROLMENT_REQUIRED');

      const start = await post('mfa-login-enrol-start', { mfaToken: res.body.mfaToken }).expect(201);
      const secret = base32Decode(start.body.secret);
      const confirm = await post('mfa-login-enrol-confirm', {
        mfaToken: res.body.mfaToken,
        code: totp(secret),
        client: 'mobile',
      }).expect(201);
      expect(confirm.body.success).toBe(true);
      expect(confirm.body.recoveryCodes).toHaveLength(10);
      await post('get-user-data', {}, confirm.body.token).expect(201);
      // Next login asks for the code.
      expect((await login(email, 'mobile')).body.error).toBe('MFA_REQUIRED');
    });

    it('DOCTOR is optional by default and enforced with MFA_REQUIRED_ROLES=ADMIN,DOCTOR', async () => {
      const { email } = await createUser('DOCTOR');
      expect((await login(email, 'mobile')).body.success).toBe(true);
      process.env.MFA_REQUIRED_ROLES = 'ADMIN,DOCTOR';
      expect((await login(email, 'mobile')).body.error).toBe('MFA_ENROLMENT_REQUIRED');
      const { email: patient } = await createUser('USER');
      expect((await login(patient, 'mobile')).body.success).toBe(true);
    });
  });

  describe('rate limit', () => {
    it('verify-mfa answers 429 after 5 requests per minute', async () => {
      jest.restoreAllMocks();
      const statuses: number[] = [];
      for (let i = 0; i < 6; i++) {
        const res = await post('verify-mfa', { mfaToken: 'synthetic', code: '000000' });
        statuses.push(res.status);
      }
      expect(statuses.slice(0, 5)).toEqual([201, 201, 201, 201, 201]);
      expect(statuses[5]).toBe(429);
    });
  });
});
