import { INestApplication } from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import { ThrottlerGuard } from '@nestjs/throttler';
import * as bcrypt from 'bcrypt';
import { readFileSync } from 'fs';
import { join } from 'path';
import * as jwt from 'jsonwebtoken';
import * as request from 'supertest';
import { AppModule } from '../src/app.module';
import { base32Decode, totp } from '../src/auth/totp';
import { SessionService } from '../src/services/session.service';
import { MfaService } from '../src/services/mfa.service';
import { EmailService } from '../src/services/email.service';
import { AuthService } from '../src/services/auth.service';
import { SessionStaleError } from '../src/utils/session-codes';
import { PrismaService } from '../src/services/prisma.service';
import { bootstrapTestApp } from './test-app';

const API = '/gg-homedx-json/gg-api/v1';
const PASSWORD = 'Synthetic-Pass1!';
const DOMAIN = '@refresh-mfa-e2e.homedx.local';
const ENV_KEYS = ['MFA_REQUIRED_ROLES', 'ACCESS_TOKEN_TTL_MINUTES', 'NODE_ENV', 'LEGACY_SESSIONS_UNTIL', 'SESSION_MAX_AGE_HOURS_PRIVILEGED'] as const;
const UA_A = 'SyntheticAgent/1.0 (device A)';
const UA_B = 'SyntheticAgent/1.0 (device B)';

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

  async function createUser(role: 'USER' | 'DOCTOR' | 'ADMIN' = 'USER', emailVerified = true) {
    counter += 1;
    const email = `${role.toLowerCase()}-${counter}-${Date.now()}${DOMAIN}`;
    const user = await prisma.user.create({
      data: {
        email,
        password: await bcrypt.hash(PASSWORD, 4),
        firstName: 'Synth',
        lastName: 'Etic',
        role,
        emailVerified,
      },
    });
    return { id: user.id, email };
  }

  const login = (email: string, client?: 'web' | 'mobile') =>
    post('login', { user: email, pw: PASSWORD, ...(client ? { client } : {}) }).expect(201);

  const refresh = (refreshToken: string, ua = UA_A) =>
    request(app.getHttpServer()).post(`${API}/refresh-session`).set('User-Agent', ua).send({ refreshToken });

  const loginUa = (email: string, ua = UA_A) =>
    request(app.getHttpServer())
      .post(`${API}/login`)
      .set('User-Agent', ua)
      .send({ user: email, pw: PASSWORD, client: 'mobile' })
      .expect(201);

  const liveTokens = (userId: string) => prisma.refreshToken.count({ where: { userId, revokedAt: null } });

  /** Enrols MFA for a signed-in user; returns the secret, recovery codes and the new access token. */
  async function enrol(accessToken: string, userId: string) {
    const start = await post('mfa-enrol-start', { password: PASSWORD }, accessToken).expect(201);
    expect(start.body.success).toBe(true);
    const secret = base32Decode(start.body.secret);
    const confirm = await post('mfa-enrol-confirm', { code: totp(secret) }, accessToken).expect(201);
    expect(confirm.body.success).toBe(true);
    // Allow the next login to reuse the current step in tests.
    await prisma.user.update({ where: { id: userId }, data: { mfaLastUsedStep: null } });
    return { secret, recoveryCodes: confirm.body.recoveryCodes as string[], token: confirm.body.token as string };
  }

  /** Background security mails: waits until the spy saw [kind] for [email]. */
  async function expectNotice(spy: jest.SpyInstance, email: string, kind: string) {
    for (let i = 0; i < 50; i++) {
      if (spy.mock.calls.some(([arg]) => arg.to === email && arg.kind === kind)) return;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    throw new Error(`security notice ${kind} not sent`);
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

    it('reuse outside the grace window revokes only that family; a second reuse ends every session', async () => {
      const { id, email } = await createUser();
      const first = await loginUa(email);
      const other = await loginUa(email, UA_B);
      const rotated = await refresh(first.body.refreshToken).expect(201);
      // Move the rotation out of the 30 s grace window.
      await prisma.refreshToken.updateMany({
        where: { tokenHash: SessionService.hashToken(first.body.refreshToken) },
        data: { revokedAt: new Date(Date.now() - 60_000) },
      });
      const before = (await prisma.user.findUniqueOrThrow({ where: { id } })).tokenVersion;

      const reuse = await refresh(first.body.refreshToken).expect(401);
      expect(reuse.body.code).toBe('REFRESH_INVALID');
      expect(await prisma.auditLog.count({ where: { userId: id, action: 'SESSION_REUSE_DETECTED' } })).toBe(1);
      // The family is dead (thief and owner), the other device is not affected.
      await refresh(rotated.body.refreshToken).expect(401);
      await post('get-user-data', {}, rotated.body.token).expect(401);
      expect((await prisma.user.findUniqueOrThrow({ where: { id } })).tokenVersion).toBe(before);
      await post('get-user-data', {}, other.body.token).expect(201);

      // Replaying the rotated-away token once more ends everything.
      await refresh(first.body.refreshToken).expect(401);
      expect((await prisma.user.findUniqueOrThrow({ where: { id } })).tokenVersion).toBe(before + 1);
      await post('get-user-data', {}, other.body.token).expect(401);
      expect(await liveTokens(id)).toBe(0);
    });

    it('grace window: a lost refresh response is recovered by presenting the old token again', async () => {
      const { id, email } = await createUser();
      const first = await loginUa(email);
      const lost = await refresh(first.body.refreshToken).expect(201); // the client never sees this
      const retry = await refresh(first.body.refreshToken).expect(201);
      expect(retry.body.refreshToken).not.toBe(lost.body.refreshToken);
      await post('get-user-data', {}, retry.body.token).expect(201);
      // The unseen successor is retired, the retried one continues the family.
      const lostRow = await prisma.refreshToken.findUniqueOrThrow({
        where: { tokenHash: SessionService.hashToken(lost.body.refreshToken) },
      });
      expect(lostRow.revokedAt).not.toBeNull();
      expect(await liveTokens(id)).toBe(1);
      expect(await prisma.auditLog.count({ where: { userId: id, action: 'SESSION_REUSE_DETECTED' } })).toBe(0);
      expect(await prisma.auditLog.count({ where: { userId: id, action: 'SESSION_REFRESH_GRACE' } })).toBe(1);
      expect((await prisma.user.findUniqueOrThrow({ where: { id } })).tokenVersion).toBe(0);
      await refresh(retry.body.refreshToken).expect(201);
    });

    it('the app refresh timeout plus one retry fits inside the grace window', () => {
      const dart = readFileSync(join(__dirname, '../../frontend/mobile/hdx_mobile/lib/core/api_service.dart'), 'utf8');
      const timeout = /kRefreshTimeout = Duration\(seconds: (\d+)\)/.exec(dart);
      const grace = /kServerRefreshGraceWindow = Duration\(seconds: (\d+)\)/.exec(dart);
      expect(timeout && grace).toBeTruthy();
      expect(Number(grace![1]) * 1000).toBe(SessionService.REUSE_GRACE_MS);
      // First attempt times out, the retry must still arrive inside the window (5 s margin).
      expect(2 * Number(timeout![1]) * 1000 + 5000).toBeLessThan(SessionService.REUSE_GRACE_MS);
    });

    it('families have an absolute lifetime (12 h for ADMIN/DOCTOR, 30 days otherwise) that refreshes never extend', async () => {
      const hoursOf = (row: { createdAt: Date; familyExpiresAt: Date }) =>
        Math.round((row.familyExpiresAt.getTime() - row.createdAt.getTime()) / 3600_000);
      const doctor = await createUser('DOCTOR');
      const d = await loginUa(doctor.email);
      const drow = await prisma.refreshToken.findFirstOrThrow({ where: { userId: doctor.id } });
      expect(hoursOf(drow)).toBe(12);
      expect(drow.expiresAt.getTime()).toBeLessThanOrEqual(drow.familyExpiresAt.getTime());
      const rotated = await refresh(d.body.refreshToken).expect(201);
      const next = await prisma.refreshToken.findUniqueOrThrow({
        where: { tokenHash: SessionService.hashToken(rotated.body.refreshToken) },
      });
      expect(next.familyExpiresAt.getTime()).toBe(drow.familyExpiresAt.getTime());

      const patient = await createUser();
      const p = await loginUa(patient.email);
      expect(hoursOf(await prisma.refreshToken.findFirstOrThrow({ where: { userId: patient.id } }))).toBe(720);
      // Past the absolute end: no refresh, and the access token's family is no longer active.
      await prisma.refreshToken.updateMany({
        where: { userId: patient.id },
        data: { familyExpiresAt: new Date(Date.now() - 1000), expiresAt: new Date(Date.now() - 1000) },
      });
      await refresh(p.body.refreshToken).expect(401);
      await post('get-user-data', {}, p.body.token).expect(401);

      process.env.SESSION_MAX_AGE_HOURS_PRIVILEGED = '2';
      await loginUa(doctor.email);
      const latest = await prisma.refreshToken.findFirstOrThrow({
        where: { userId: doctor.id },
        orderBy: { createdAt: 'desc' },
      });
      expect(hoursOf(latest)).toBe(2);
    });

    it('createSession refuses a tokenVersion that moved on after authentication', async () => {
      const { id, email } = await createUser();
      await prisma.user.update({ where: { id }, data: { tokenVersion: { increment: 1 } } });
      await expect(
        app.get(SessionService).createSession({ id, email, role: 'USER', tokenVersion: 0 }),
      ).rejects.toBeInstanceOf(SessionStaleError);
      expect(await prisma.refreshToken.count({ where: { userId: id } })).toBe(0);
    });

    it('login racing a password reset: the reset wins, no session is issued', async () => {
      const { id, email } = await createUser();
      const auth = app.get(AuthService);
      const original = auth.login.bind(auth);
      const rawToken = `synthetic-reset-login-race-${Date.now()}`;
      jest.spyOn(auth, 'login').mockImplementation(async (...args: Parameters<AuthService['login']>) => {
        const result = await original(...args);
        // Password checked; the reset lands before the session is created.
        await prisma.user.update({
          where: { id },
          data: {
            passwordResetTokenHash: SessionService.hashToken(rawToken),
            passwordResetExpiresAt: new Date(Date.now() + 3600_000),
          },
        });
        await auth.resetPassword(rawToken, 'New-Synthetic-Pass2!');
        return result;
      });
      const res = await login(email, 'mobile');
      expect(res.body.success).toBe(false);
      expect(res.body.token).toBeUndefined();
      expect(await liveTokens(id)).toBe(0);
    });

    it('verify-mfa racing an admin MFA reset: no session is issued', async () => {
      const { id, email } = await createUser('DOCTOR');
      const { secret } = await enrol((await login(email, 'mobile')).body.token, id);
      jest.spyOn(app.get(EmailService), 'sendSecurityNotice').mockResolvedValue(true);
      const challenge = (await login(email, 'mobile')).body.mfaToken;
      const auth = app.get(AuthService);
      const original = auth.verifyMfaLogin.bind(auth);
      jest.spyOn(auth, 'verifyMfaLogin').mockImplementation(async (...args: Parameters<AuthService['verifyMfaLogin']>) => {
        const user = await original(...args);
        await app.get(MfaService).adminReset(id, 'Synthetic Operator', 'TICKET-RACE');
        return user;
      });
      const res = await post('verify-mfa', { mfaToken: challenge, code: totp(secret), client: 'mobile' }).expect(201);
      expect(res.body).toEqual({ success: false, error: 'MFA_CHALLENGE_INVALID' });
      expect(await liveTokens(id)).toBe(0);
    });

    it('grace window needs the same User-Agent (a heuristic, not client binding) and an unused successor', async () => {
      const { id, email } = await createUser();
      const first = await loginUa(email);
      await refresh(first.body.refreshToken).expect(201);
      await refresh(first.body.refreshToken, UA_B).expect(401);
      expect(await liveTokens(id)).toBe(0);

      const again = await loginUa(email);
      const next = await refresh(again.body.refreshToken).expect(201);
      await refresh(next.body.refreshToken).expect(201); // successor used
      await refresh(again.body.refreshToken).expect(401);
      expect(await liveTokens(id)).toBe(0);
    });

    it('two tabs refreshing at once: both get an answer, exactly one token stays live', async () => {
      const { id, email } = await createUser();
      const first = await loginUa(email);
      const [a, b] = await Promise.all([refresh(first.body.refreshToken), refresh(first.body.refreshToken)]);
      expect([a.status, b.status]).toEqual([201, 201]);
      const live = await prisma.refreshToken.findMany({ where: { userId: id, revokedAt: null } });
      expect(live).toHaveLength(1);
      const hashes = [a.body.refreshToken, b.body.refreshToken].map((t: string) => SessionService.hashToken(t));
      expect(hashes).toContain(live[0].tokenHash);
      expect(await prisma.auditLog.count({ where: { userId: id, action: 'SESSION_REUSE_DETECTED' } })).toBe(0);
    });

    it('concurrent rotations with different User-Agents: exactly one rotation succeeds, the other counts as reuse', async () => {
      const { id, email } = await createUser();
      const first = await loginUa(email);
      const results = await Promise.all([refresh(first.body.refreshToken, UA_A), refresh(first.body.refreshToken, UA_B)]);
      expect(results.map((r) => r.status).sort()).toEqual([201, 401]);
      // The loser presented a rotated-away token: the family (incl. the winner's token) is revoked.
      expect(await liveTokens(id)).toBe(0);
      expect(await prisma.auditLog.count({ where: { userId: id, action: 'SESSION_REUSE_DETECTED' } })).toBe(1);
    });

    it('rotation racing a revocation (logout, password reset) leaves no live token', async () => {
      for (let i = 0; i < 4; i++) {
        const { id, email } = await createUser();
        const s1 = await loginUa(email);
        const [r] = await Promise.all([refresh(s1.body.refreshToken), post('logout', { refreshToken: s1.body.refreshToken })]);
        expect(await liveTokens(id)).toBe(0);
        if (r.status === 201) await refresh(r.body.refreshToken).expect(401);

        const s2 = await loginUa(email);
        const rawToken = `synthetic-reset-race-${i}-${Date.now()}`;
        await prisma.user.update({
          where: { id },
          data: {
            passwordResetTokenHash: SessionService.hashToken(rawToken),
            passwordResetExpiresAt: new Date(Date.now() + 3600_000),
          },
        });
        const [r2] = await Promise.all([
          refresh(s2.body.refreshToken),
          post('reset-password', { token: rawToken, password: 'New-Synthetic-Pass2!' }),
        ]);
        expect(await liveTokens(id)).toBe(0);
        if (r2.status === 201) {
          await post('get-user-data', {}, r2.body.token).expect(401);
          await refresh(r2.body.refreshToken).expect(401);
        }
      }
    }, 120_000);

    it('refuses rotation when the family was issued under an older tokenVersion', async () => {
      const { id, email } = await createUser();
      const s1 = await loginUa(email);
      await prisma.user.update({ where: { id }, data: { tokenVersion: { increment: 1 } } });
      await refresh(s1.body.refreshToken).expect(401);
    });

    it('prunes expired refresh tokens and keeps live ones', async () => {
      const { id, email } = await createUser();
      await loginUa(email);
      const old = await loginUa(email);
      await prisma.refreshToken.updateMany({
        where: { tokenHash: SessionService.hashToken(old.body.refreshToken) },
        data: { expiresAt: new Date(Date.now() - 1000) },
      });
      expect(await app.get(SessionService).pruneExpired()).toBeGreaterThanOrEqual(1);
      expect(await prisma.refreshToken.count({ where: { userId: id } })).toBe(1);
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

      // An access token must name its session family.
      const noSid = jwt.sign({ sub: id, email, role: 'USER', tv: 0, typ: 'access' }, process.env.JWT_SECRET as string, {
        algorithm: 'HS256',
        expiresIn: 600,
      });
      expect((await post('get-user-data', {}, noSid).expect(401)).body.code).toBe('TOKEN_INVALID');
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

      // After LEGACY_SESSIONS_UNTIL neither new legacy logins nor old tokens work.
      process.env.LEGACY_SESSIONS_UNTIL = 'off';
      expect((await login(email)).body.error).toBe('APP_UPDATE_REQUIRED');
      await post('get-user-data', {}, old).expect(401);
    });

    it('never issues legacy tokens to MFA-eligible roles', async () => {
      const { id, email } = await createUser('DOCTOR');
      const res = await login(email);
      expect(res.body).toEqual({ success: false, error: 'APP_UPDATE_REQUIRED' });
      expect(await prisma.refreshToken.count({ where: { userId: id } })).toBe(0);
      // Nor do typ-less tokens from before this release authenticate them.
      const legacy = jwt.sign({ email, sub: id, role: 'DOCTOR', tv: 0 }, process.env.JWT_SECRET as string, {
        algorithm: 'HS256',
        expiresIn: '24h',
      });
      expect((await post('get-user-data', {}, legacy).expect(401)).body.code).toBe('TOKEN_INVALID');
    });

    it('a new web login revokes the session behind the browser\'s previous access cookie', async () => {
      const { id, email } = await createUser();
      const first = await login(email, 'web');
      const second = await request(app.getHttpServer())
        .post(`${API}/login`)
        .set('Cookie', `homedx_auth=${cookieValue(first, 'homedx_auth')}`)
        .send({ user: email, pw: PASSWORD, client: 'web' })
        .expect(201);
      expect(second.body.success).toBe(true);
      expect(await liveTokens(id)).toBe(1);
      await request(app.getHttpServer())
        .post(`${API}/refresh-session`)
        .set('Cookie', `homedx_refresh=${cookieValue(first, 'homedx_refresh')}`)
        .send({})
        .expect(401);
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
      // Logout reads and sets no cookies (not usable cross-site against a browser session).
      expect(out.headers['set-cookie']).toBeUndefined();
    });

    it('logout by bearer: accepted up to 24 h after expiry, older tokens are ignored', async () => {
      const { id, email } = await createUser();
      const a = await login(email, 'mobile');
      const b = await login(email, 'mobile');
      const sign = (sid: unknown, expSecondsAgo: number) =>
        jwt.sign(
          { sub: id, email, role: 'USER', tv: 0, typ: 'access', sid, exp: Math.floor(Date.now() / 1000) - expSecondsAgo },
          process.env.JWT_SECRET as string,
          { algorithm: 'HS256' },
        );
      await post('logout', {}, sign((jwt.decode(a.body.token) as { sid: string }).sid, 25 * 3600)).expect(201);
      await post('refresh-session', { refreshToken: a.body.refreshToken }).expect(201);
      await post('logout', {}, sign((jwt.decode(b.body.token) as { sid: string }).sid, 3600)).expect(201);
      await post('refresh-session', { refreshToken: b.body.refreshToken }).expect(401);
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
      const other = await login(email, 'mobile');
      // A session alone is not enough: the password is asked again.
      expect((await post('mfa-enrol-start', {}, session.body.token).expect(201)).body.success).toBe(false);
      const wrongPw = await post('mfa-enrol-start', { password: 'wrong-synthetic' }, session.body.token).expect(201);
      expect(wrongPw.body.error).toBe('MFA_PASSWORD_INVALID');
      const start = await post('mfa-enrol-start', { password: PASSWORD }, session.body.token).expect(201);
      expect(start.body.secret).toMatch(/^[A-Z2-7]{32}$/);
      expect(start.body.otpauthUri).toContain(`secret=${start.body.secret}`);
      const row = await prisma.user.findUniqueOrThrow({ where: { id } });
      expect(row.mfaPendingSecretEnc).toMatch(/^v1:/);
      expect(row.mfaPendingSecretEnc).not.toContain(start.body.secret);
      expect(row.mfaEnabled).toBe(false);

      const wrong = await post('mfa-enrol-confirm', { code: '000000' }, session.body.token).expect(201);
      expect(wrong.body.error).toBe('MFA_INVALID_CODE');
      const secret = base32Decode(start.body.secret);
      const spy = jest.spyOn(app.get(EmailService), 'sendSecurityNotice').mockResolvedValue(true);
      const tvBefore = (await prisma.user.findUniqueOrThrow({ where: { id } })).tokenVersion;
      const ok = await post('mfa-enrol-confirm', { code: totp(secret) }, session.body.token).expect(201);
      expect(ok.body.recoveryCodes).toHaveLength(10);
      expect(new Set(ok.body.recoveryCodes).size).toBe(10);
      expect(ok.body.recoveryCodes[0]).toMatch(/^[A-Z2-9]{4}-[A-Z2-9]{4}-[A-Z2-9]{4}-[A-Z2-9]{4}$/);
      await expectNotice(spy, email, 'MFA_ENROLLED');
      // Credentials changed: tokenVersion bumped, other sessions ended, this one continues.
      expect((await prisma.user.findUniqueOrThrow({ where: { id } })).tokenVersion).toBe(tvBefore + 1);
      await post('get-user-data', {}, other.body.token).expect(401);
      await post('refresh-session', { refreshToken: other.body.refreshToken }).expect(401);
      await post('get-user-data', {}, session.body.token).expect(401);
      await post('get-user-data', {}, ok.body.token).expect(201);
      const continued = await post('refresh-session', { refreshToken: session.body.refreshToken }).expect(201);
      await post('get-user-data', {}, continued.body.token).expect(201);
      const enabled = await prisma.user.findUniqueOrThrow({ where: { id } });
      expect(enabled.mfaEnabled).toBe(true);
      expect(enabled.mfaPendingSecretEnc).toBeNull();
      const stored = await prisma.mfaRecoveryCode.findMany({ where: { userId: id } });
      expect(stored).toHaveLength(10);
      expect(stored.map((s) => s.codeHash)).not.toContain(ok.body.recoveryCodes[0]);
      // Cannot silently re-enrol over an active factor.
      const again = await post('mfa-enrol-start', { password: PASSWORD }, ok.body.token).expect(201);
      expect(again.body.error).toBe('MFA_ALREADY_ENABLED');
      const status = await post('get-mfa-status', {}, ok.body.token).expect(201);
      expect(status.body.mfa).toEqual({ enabled: true, eligible: true, required: false, recoveryCodesRemaining: 10 });
    });

    it('patients cannot enrol', async () => {
      const { email } = await createUser('USER');
      const session = await login(email, 'mobile');
      const res = await post('mfa-enrol-start', { password: PASSWORD }, session.body.token).expect(201);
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
      const spy = jest.spyOn(app.get(EmailService), 'sendSecurityNotice').mockResolvedValue(true);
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
      await expectNotice(spy, email, 'MFA_RECOVERY_CODE_USED');
      expect(await prisma.auditLog.count({ where: { userId: id, action: 'MFA_RECOVERY_CODE_USED' } })).toBe(1);
    });

    it('regenerates recovery codes only with password and a current code', async () => {
      const { id, email } = await createUser('DOCTOR');
      const { secret, recoveryCodes, token } = await enrol((await login(email, 'mobile')).body.token, id);
      const spy = jest.spyOn(app.get(EmailService), 'sendSecurityNotice').mockResolvedValue(true);
      const noPw = await post('mfa-recovery-codes-regenerate', { password: 'wrong-synthetic', code: totp(secret) }, token);
      expect(noPw.body.error).toBe('MFA_PASSWORD_INVALID');
      const badCode = await post('mfa-recovery-codes-regenerate', { password: PASSWORD, code: '000000' }, token);
      expect(badCode.body.error).toBe('MFA_INVALID_CODE');
      const ok = await post('mfa-recovery-codes-regenerate', { password: PASSWORD, code: totp(secret) }, token).expect(201);
      expect(ok.body.recoveryCodes).toHaveLength(10);
      expect(ok.body.recoveryCodes).not.toContain(recoveryCodes[0]);
      await expectNotice(spy, email, 'MFA_RECOVERY_CODES_REGENERATED');
      const old = await post('verify-mfa', {
        mfaToken: (await login(email, 'mobile')).body.mfaToken,
        recoveryCode: recoveryCodes[0],
      }).expect(201);
      expect(old.body.error).toBe('MFA_INVALID_CODE');
      const fresh = await post('verify-mfa', {
        mfaToken: (await login(email, 'mobile')).body.mfaToken,
        recoveryCode: ok.body.recoveryCodes[0],
      }).expect(201);
      expect(fresh.body.success).toBe(true);
    });

    it('locks after 5 wrong codes, even the right code is refused while locked', async () => {
      const { id, email } = await createUser('DOCTOR');
      const { secret } = await enrol((await login(email, 'mobile')).body.token, id);
      const spy = jest.spyOn(app.get(EmailService), 'sendSecurityNotice').mockResolvedValue(true);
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
      await expectNotice(spy, email, 'MFA_LOCKED');

      // The next lock (no success in between) lasts twice as long.
      await prisma.user.update({ where: { id }, data: { mfaLockedUntil: new Date(Date.now() - 1000) } });
      for (let i = 0; i < 5; i++) await post('verify-mfa', { mfaToken: challenge, code: '000000' }).expect(201);
      const second = await prisma.user.findUniqueOrThrow({ where: { id } });
      expect(second.mfaLockedUntil!.getTime()).toBeGreaterThan(Date.now() + 29 * 60_000);
      expect(second.mfaLockCount).toBe(2);

      // After the lock expires the right code works again and resets the escalation.
      await prisma.user.update({ where: { id }, data: { mfaLockedUntil: new Date(Date.now() - 1000) } });
      const after = await post('verify-mfa', { mfaToken: challenge, code: totp(secret) }).expect(201);
      expect(after.body.success).toBe(true);
      const reset = await prisma.user.findUniqueOrThrow({ where: { id } });
      expect([reset.mfaFailedAttempts, reset.mfaLockCount, reset.mfaLockedUntil]).toEqual([0, 0, null]);
    });

    it('parallel wrong codes: exactly 5 attempts are counted, then locked', async () => {
      const { id, email } = await createUser('DOCTOR');
      await enrol((await login(email, 'mobile')).body.token, id);
      const challenge = (await login(email, 'mobile')).body.mfaToken;
      expect(challenge).toEqual(expect.any(String));
      // Service level, 12 at once (no throttler: e.g. distributed IPs); the lock alone must hold.
      const mfa = app.get(MfaService);
      const results = await Promise.allSettled(
        Array.from({ length: 12 }, () => mfa.verifySecondFactor(id, { code: '000000' })),
      );
      const errors = results.map((r) => (r.status === 'rejected' ? (r.reason as { code?: string }).code : 'ok'));
      expect(errors.filter((e) => e === 'MFA_INVALID_CODE')).toHaveLength(4);
      expect(errors.filter((e) => e === 'MFA_LOCKED')).toHaveLength(8);
      const row = await prisma.user.findUniqueOrThrow({ where: { id } });
      expect(row.mfaFailedAttempts).toBe(5);
      expect(row.mfaLockCount).toBe(1);
      expect(await prisma.auditLog.count({ where: { userId: id, action: 'MFA_LOCKED' } })).toBe(1);
    });

    it('an undecryptable secret fails as MFA_UNAVAILABLE without using up attempts', async () => {
      const { id, email } = await createUser('DOCTOR');
      await enrol((await login(email, 'mobile')).body.token, id);
      await prisma.user.update({ where: { id }, data: { mfaSecretEnc: 'v1:00000000:AAAA:AAAA:AAAA' } });
      const challenge = (await login(email, 'mobile')).body.mfaToken;
      for (let i = 0; i < 6; i++) {
        const res = await post('verify-mfa', { mfaToken: challenge, code: '123456' }).expect(201);
        expect(res.body.error).toBe('MFA_UNAVAILABLE');
      }
      const row = await prisma.user.findUniqueOrThrow({ where: { id } });
      expect([row.mfaFailedAttempts, row.mfaLockedUntil]).toEqual([0, null]);
    });

    it('wrong passwords on enrolment count towards the lock; a right one does not reset it', async () => {
      const { id, email } = await createUser('DOCTOR');
      const session = await login(email, 'mobile');
      const start = (password: string) => post('mfa-enrol-start', { password }, session.body.token).expect(201);
      for (let i = 0; i < 2; i++) expect((await start('wrong-synthetic')).body.error).toBe('MFA_PASSWORD_INVALID');
      expect((await start(PASSWORD)).body.success).toBe(true);
      expect((await prisma.user.findUniqueOrThrow({ where: { id } })).mfaFailedAttempts).toBe(2);
      for (let i = 0; i < 2; i++) expect((await start('wrong-synthetic')).body.error).toBe('MFA_PASSWORD_INVALID');
      expect((await start('wrong-synthetic')).body.error).toBe('MFA_LOCKED');
      expect((await start(PASSWORD)).body.error).toBe('MFA_LOCKED');
      expect(await prisma.auditLog.count({ where: { userId: id, action: 'MFA_LOCKED' } })).toBe(1);
    });

    it('wrong passwords on recovery-code regeneration count towards the lock', async () => {
      const { id, email } = await createUser('DOCTOR');
      const { secret, token } = await enrol((await login(email, 'mobile')).body.token, id);
      const regen = (password: string) =>
        post('mfa-recovery-codes-regenerate', { password, code: totp(secret) }, token).expect(201);
      for (let i = 0; i < 4; i++) expect((await regen('wrong-synthetic')).body.error).toBe('MFA_PASSWORD_INVALID');
      expect((await prisma.user.findUniqueOrThrow({ where: { id } })).mfaFailedAttempts).toBe(4);
      expect((await regen('wrong-synthetic')).body.error).toBe('MFA_LOCKED');
      // Locked: even the right password and code are refused, the codes stay unchanged.
      const before = await prisma.mfaRecoveryCode.findMany({ where: { userId: id }, select: { codeHash: true } });
      expect((await regen(PASSWORD)).body.error).toBe('MFA_LOCKED');
      const after = await prisma.mfaRecoveryCode.findMany({ where: { userId: id }, select: { codeHash: true } });
      expect(after).toEqual(before);
      expect(await prisma.auditLog.count({ where: { userId: id, action: 'MFA_LOCKED' } })).toBe(1);
    });

    it('a replayed (correct, already used) code is not counted as a failure', async () => {
      const { id, email } = await createUser('DOCTOR');
      const { secret } = await enrol((await login(email, 'mobile')).body.token, id);
      const code = totp(secret);
      const ok = await post('verify-mfa', { mfaToken: (await login(email, 'mobile')).body.mfaToken, code });
      expect(ok.body.success).toBe(true);
      const challenge = (await login(email, 'mobile')).body.mfaToken;
      for (let i = 0; i < 7; i++) {
        const replay = await post('verify-mfa', { mfaToken: challenge, code }).expect(201);
        expect(replay.body.error).toBe('MFA_INVALID_CODE');
      }
      const row = await prisma.user.findUniqueOrThrow({ where: { id } });
      expect(row.mfaFailedAttempts).toBe(0);
      expect(row.mfaLockedUntil).toBeNull();
    });

    it('admin reset removes the factor, ends all sessions, audits and notifies', async () => {
      const { id, email } = await createUser('DOCTOR');
      const { token } = await enrol((await login(email, 'mobile')).body.token, id);
      const spy = jest.spyOn(app.get(EmailService), 'sendSecurityNotice').mockResolvedValue(true);
      const result = await app.get(MfaService).adminReset(id, 'Synthetic Operator', 'TICKET-0001');
      expect(result.mailSent).toBe(true);
      const row = await prisma.user.findUniqueOrThrow({ where: { id } });
      expect([row.mfaEnabled, row.mfaSecretEnc]).toEqual([false, null]);
      expect(await prisma.mfaRecoveryCode.count({ where: { userId: id } })).toBe(0);
      expect(await liveTokens(id)).toBe(0);
      await post('get-user-data', {}, token).expect(401);
      const audit = await prisma.auditLog.findFirstOrThrow({ where: { userId: id, action: 'MFA_RESET' } });
      expect(audit.description).toContain('TICKET-0001');
      await expectNotice(spy, email, 'MFA_RESET');
      expect((await login(email, 'mobile')).body.success).toBe(true);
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
      // Legacy clients cannot do MFA: they are asked to update, no session.
      expect((await login(email)).body.error).toBe('APP_UPDATE_REQUIRED');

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
      expect(await prisma.auditLog.count({ where: { userId: id, action: 'MFA_ENROLLED' } })).toBe(1);
      // Next login asks for the code.
      expect((await login(email, 'mobile')).body.error).toBe('MFA_REQUIRED');
    });

    it('forced enrolment needs a verified email address', async () => {
      const { id, email } = await createUser('ADMIN', false);
      const res = await login(email, 'mobile');
      expect(res.body.success).toBe(false);
      expect(res.body.error).toBe('EMAIL_NOT_VERIFIED');
      expect(res.body.mfaToken).toBeUndefined();
      expect(await prisma.refreshToken.count({ where: { userId: id } })).toBe(0);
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

  describe('rate limits (real throttler, fresh app so counters are isolated)', () => {
    let fresh: INestApplication;
    beforeEach(async () => {
      jest.restoreAllMocks();
      ({ app: fresh } = await createApp());
    });
    afterEach(async () => {
      await fresh.close();
    });
    const freshPost = (path: string, body: object = {}) =>
      request(fresh.getHttpServer()).post(`${API}/${path}`).send(body);

    it('verify-mfa: 4 wrong codes, the 5th locks, the 6th request is throttled (429)', async () => {
      const { id, email } = await createUser('DOCTOR');
      await enrol((await login(email, 'mobile')).body.token, id);
      jest.restoreAllMocks();
      const challenge = (await freshPost('login', { user: email, pw: PASSWORD, client: 'mobile' })).body.mfaToken;
      const out: string[] = [];
      for (let i = 0; i < 6; i++) {
        const res = await freshPost('verify-mfa', { mfaToken: challenge, code: '000000' });
        out.push(res.status === 429 ? '429' : res.body.error);
      }
      expect(out).toEqual(['MFA_INVALID_CODE', 'MFA_INVALID_CODE', 'MFA_INVALID_CODE', 'MFA_INVALID_CODE', 'MFA_LOCKED', '429']);
    });

    it('refresh-session answers 429 after 30 requests per minute', async () => {
      const statuses: number[] = [];
      for (let i = 0; i < 31; i++) statuses.push((await freshPost('refresh-session', { refreshToken: 'synthetic' })).status);
      expect(statuses.slice(0, 30).every((st) => st === 401)).toBe(true);
      expect(statuses[30]).toBe(429);
    });
  });
});
