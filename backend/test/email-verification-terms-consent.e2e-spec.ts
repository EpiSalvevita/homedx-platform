import { Test, TestingModule } from '@nestjs/testing';
import { INestApplication } from '@nestjs/common';
import * as bcrypt from 'bcrypt';
import * as request from 'supertest';
import { AppModule } from '../src/app.module';
import { PrismaService } from '../src/services/prisma.service';
import {
  DEFAULT_PRIVACY_VERSION,
  DEFAULT_TERMS_VERSION,
  getEmailVerificationRequiredFrom,
} from '../src/config/env.config';
import { loginInvalidCredentialsMessage } from '../src/utils/login-messages';
import { bootstrapTestApp } from './test-app';

const API = '/gg-homedx-json/gg-api/v1';
const PASSWORD = 'Synthetic-Pass1!';
const DOMAIN = '@evtc-e2e.homedx.local';

/** Synthetic accounts only. */
const emails = {
  oldUnverified: `old-unverified${DOMAIN}`,
  newUnverified: `new-unverified${DOMAIN}`,
  newVerified: `new-verified${DOMAIN}`,
};

const ENV_KEYS = ['EMAIL_VERIFICATION_REQUIRED_FROM', 'TERMS_VERSION', 'PRIVACY_VERSION'] as const;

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
  await prisma.doctorProfile.deleteMany({ where: { userId: { in: ids } } });
  await prisma.user.deleteMany({ where: { id: { in: ids } } });
}

describe('Email verification login gate and terms/privacy consent (e2e)', () => {
  const savedEnv: Record<string, string | undefined> = {};

  beforeAll(() => {
    for (const key of ENV_KEYS) savedEnv[key] = process.env[key];
  });

  afterEach(() => {
    for (const key of ENV_KEYS) {
      if (savedEnv[key] === undefined) delete process.env[key];
      else process.env[key] = savedEnv[key];
    }
  });

  describe('login gate (EMAIL_VERIFICATION_REQUIRED_FROM)', () => {
    let app: INestApplication;
    let prisma: PrismaService;

    const login = (email: string, pw = PASSWORD) =>
      request(app.getHttpServer())
        .post(`${API}/login`)
        .send({ user: email, pw, lang: 'de' })
        .expect(201);

    beforeAll(async () => {
      delete process.env.EMAIL_VERIFICATION_REQUIRED_FROM;
      ({ app, prisma } = await createApp());
      await cleanup(prisma);
      const password = await bcrypt.hash(PASSWORD, 10);
      const base = { password, firstName: 'Synth', lastName: 'Etic', role: 'USER' as const };
      await prisma.user.create({
        data: {
          ...base,
          email: emails.oldUnverified,
          emailVerified: false,
          createdAt: new Date('2025-06-01T00:00:00Z'),
        },
      });
      await prisma.user.create({
        data: { ...base, email: emails.newUnverified, emailVerified: false },
      });
      await prisma.user.create({
        data: { ...base, email: emails.newVerified, emailVerified: true },
      });
    });

    afterAll(async () => {
      await cleanup(prisma);
      await app.close();
    });

    it('gate OFF (env unset): new unverified account still logs in', async () => {
      delete process.env.EMAIL_VERIFICATION_REQUIRED_FROM;
      const res = await login(emails.newUnverified);
      expect(res.body.success).toBe(true);
      expect(typeof res.body.token).toBe('string');
    });

    it('gate OFF (env empty string): new unverified account still logs in', async () => {
      process.env.EMAIL_VERIFICATION_REQUIRED_FROM = '  ';
      const res = await login(emails.newUnverified);
      expect(res.body.success).toBe(true);
    });

    it('gate ON: account created before the cut-off logs in although unverified', async () => {
      process.env.EMAIL_VERIFICATION_REQUIRED_FROM = '2026-01-01';
      const res = await login(emails.oldUnverified);
      expect(res.body.success).toBe(true);
      expect(typeof res.body.token).toBe('string');
    });

    it('gate ON: new unverified account gets EMAIL_NOT_VERIFIED, no token and no cookie', async () => {
      process.env.EMAIL_VERIFICATION_REQUIRED_FROM = '2026-01-01';
      const res = await login(emails.newUnverified);
      expect(res.body).toEqual({ success: false, error: 'EMAIL_NOT_VERIFIED' });
      expect(res.body.token).toBeUndefined();
      const cookies = ([] as string[]).concat(res.headers['set-cookie'] ?? []);
      expect(cookies.some((c) => c.toLowerCase().includes('token'))).toBe(false);
    });

    it('gate ON: wrong password on a gated account returns the generic error, not EMAIL_NOT_VERIFIED', async () => {
      process.env.EMAIL_VERIFICATION_REQUIRED_FROM = '2026-01-01';
      const wrong = await login(emails.newUnverified, 'Wrong-Pass1!');
      const unknown = await login(`nobody${DOMAIN}`, 'Wrong-Pass1!');
      expect(wrong.body).toEqual({ success: false, error: loginInvalidCredentialsMessage('de') });
      // Same response as for an account that does not exist (no enumeration).
      expect(unknown.body).toEqual(wrong.body);
    });

    it('gate ON: verified new account logs in', async () => {
      process.env.EMAIL_VERIFICATION_REQUIRED_FROM = '2026-01-01';
      const res = await login(emails.newVerified);
      expect(res.body.success).toBe(true);
      expect(typeof res.body.token).toBe('string');
    });

    it('get-user-data exposes emailVerified for the reminder banner', async () => {
      delete process.env.EMAIL_VERIFICATION_REQUIRED_FROM;
      const loginRes = await login(emails.oldUnverified);
      const res = await request(app.getHttpServer())
        .post(`${API}/get-user-data`)
        .set('Authorization', `Bearer ${loginRes.body.token}`)
        .send({})
        .expect(201);
      expect(res.body.userdata.emailVerified).toBe(false);
    });

    it('rejects an unparseable cut-off date instead of silently disabling the gate', () => {
      process.env.EMAIL_VERIFICATION_REQUIRED_FROM = 'not-a-date';
      expect(() => getEmailVerificationRequiredFrom()).toThrow(/EMAIL_VERIFICATION_REQUIRED_FROM/);
    });
  });

  describe('register-account terms/privacy acceptance', () => {
    let app: INestApplication;
    let prisma: PrismaService;

    const baseBody = (email: string) => ({
      firstname: 'Synth',
      lastname: 'Etic',
      email,
      password: PASSWORD,
      lang: 'de',
    });
    const register = (body: object) =>
      request(app.getHttpServer()).post(`${API}/register-account`).send(body).expect(201);

    beforeAll(async () => {
      delete process.env.TERMS_VERSION;
      delete process.env.PRIVACY_VERSION;
      ({ app, prisma } = await createApp());
      await cleanup(prisma);
    });

    afterAll(async () => {
      await cleanup(prisma);
      await app.close();
    });

    it('get-be-status-flags publishes the current versions', async () => {
      const res = await request(app.getHttpServer())
        .post(`${API}/get-be-status-flags`)
        .send({})
        .expect(201);
      expect(res.body.legalVersions).toEqual({
        terms: DEFAULT_TERMS_VERSION,
        privacy: DEFAULT_PRIVACY_VERSION,
      });
    });

    it('rejects a signup without versions with LEGAL_ACCEPTANCE_REQUIRED and creates nothing', async () => {
      const email = `no-versions${DOMAIN}`;
      const res = await register(baseBody(email));
      expect(res.body).toEqual({ success: false, error: 'LEGAL_ACCEPTANCE_REQUIRED' });
      expect(await prisma.user.findUnique({ where: { email } })).toBeNull();
    });

    it('rejects a signup with only one version with LEGAL_ACCEPTANCE_REQUIRED', async () => {
      const res = await register({
        ...baseBody(`one-version${DOMAIN}`),
        acceptedTermsVersion: DEFAULT_TERMS_VERSION,
      });
      expect(res.body.error).toBe('LEGAL_ACCEPTANCE_REQUIRED');
    });

    it('rejects stale terms or privacy versions with LEGAL_VERSION_MISMATCH and creates nothing', async () => {
      const email = `stale${DOMAIN}`;
      const staleTerms = await register({
        ...baseBody(email),
        acceptedTermsVersion: '2020-01',
        acceptedPrivacyVersion: DEFAULT_PRIVACY_VERSION,
      });
      const stalePrivacy = await register({
        ...baseBody(email),
        acceptedTermsVersion: DEFAULT_TERMS_VERSION,
        acceptedPrivacyVersion: '2020-01',
      });
      expect(staleTerms.body).toEqual({ success: false, error: 'LEGAL_VERSION_MISMATCH' });
      expect(stalePrivacy.body).toEqual({ success: false, error: 'LEGAL_VERSION_MISMATCH' });
      expect(await prisma.user.findUnique({ where: { email } })).toBeNull();
    });

    it('stores accepted versions and timestamps for a correct patient signup', async () => {
      const email = `patient${DOMAIN}`;
      const before = Date.now();
      const res = await register({
        ...baseBody(email),
        acceptedTermsVersion: DEFAULT_TERMS_VERSION,
        acceptedPrivacyVersion: DEFAULT_PRIVACY_VERSION,
      });
      expect(res.body).toEqual({ success: true });
      const user = await prisma.user.findUnique({ where: { email } });
      expect(user?.termsAcceptedVersion).toBe(DEFAULT_TERMS_VERSION);
      expect(user?.privacyAcceptedVersion).toBe(DEFAULT_PRIVACY_VERSION);
      expect(user?.termsAcceptedAt?.getTime()).toBeGreaterThanOrEqual(before - 1000);
      expect(user?.privacyAcceptedAt?.getTime()).toBeGreaterThanOrEqual(before - 1000);
      expect(user?.emailVerified).toBe(false);
    });

    it('stores accepted versions for a correct doctor signup and honours env overrides', async () => {
      process.env.TERMS_VERSION = '2027-03';
      process.env.PRIVACY_VERSION = '2027-04';
      const email = `doctor${DOMAIN}`;
      const stale = await register({
        ...baseBody(email),
        role: 'DOCTOR',
        specialization: 'Rheumatologie',
        clinic_address: 'Synthetic Str. 1',
        acceptedTermsVersion: DEFAULT_TERMS_VERSION,
        acceptedPrivacyVersion: DEFAULT_PRIVACY_VERSION,
      });
      expect(stale.body.error).toBe('LEGAL_VERSION_MISMATCH');

      const res = await register({
        ...baseBody(email),
        role: 'DOCTOR',
        specialization: 'Rheumatologie',
        clinic_address: 'Synthetic Str. 1',
        acceptedTermsVersion: '2027-03',
        acceptedPrivacyVersion: '2027-04',
      });
      expect(res.body).toEqual({ success: true });
      const user = await prisma.user.findUnique({ where: { email } });
      expect(user?.role).toBe('DOCTOR');
      expect(user?.termsAcceptedVersion).toBe('2027-03');
      expect(user?.privacyAcceptedVersion).toBe('2027-04');
    });

    it('checks consent before the email lookup (same answer for an existing email)', async () => {
      const res = await register({
        ...baseBody(`patient${DOMAIN}`),
        acceptedTermsVersion: '2020-01',
        acceptedPrivacyVersion: '2020-01',
      });
      expect(res.body.error).toBe('LEGAL_VERSION_MISMATCH');
    });
  });
});
