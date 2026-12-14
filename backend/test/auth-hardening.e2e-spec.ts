import { Controller, INestApplication, Logger, Post, Req } from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import * as bcrypt from 'bcrypt';
import { createHash } from 'crypto';
import * as request from 'supertest';
import type { Request } from 'express';
import { AppModule } from '../src/app.module';
import { Public } from '../src/auth/public.decorator';
import {
  describeEmailVerificationGate,
  getTrustProxySetting,
  shouldLogMailLinks,
  validateEnvironment,
  validateLegalVersions,
} from '../src/config/env.config';
import { LegalPageService } from '../src/services/legal-page.service';
import { verificationEmailHtml, verificationEmailText } from '../src/utils/email-messages';
import { EmailService } from '../src/services/email.service';
import { PrismaService } from '../src/services/prisma.service';
import { bootstrapTestApp } from './test-app';

const API = '/gg-homedx-json/gg-api/v1';
const PASSWORD = 'Synthetic-Pass1!';
const DOMAIN = '@hardening-e2e.homedx.local';
/** Passes class-validator IsEmail(); nodemailer's parser would deliver to a@evil.com. */
const INJECTED_EMAILS = [
  '"a@evil.com, b"@example.com',
  '"a@evil.com;b"@example.com',
  'victim@example.com <a@evil.com>',
  '"a b"@example.com',
];
const ENV_KEYS = [
  'TRUST_PROXY',
  'MAIL_LOG_LINKS',
  'NODE_ENV',
  'TERMS_VERSION',
  'PRIVACY_VERSION',
  'EMAIL_VERIFICATION_REQUIRED_FROM',
] as const;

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
    where: { email: { endsWith: DOMAIN, mode: 'insensitive' } },
    select: { id: true },
  });
  const ids = users.map((u) => u.id);
  if (ids.length === 0) return;
  await prisma.auditLog.deleteMany({ where: { userId: { in: ids } } });
  await prisma.user.deleteMany({ where: { id: { in: ids } } });
}

describe('Auth hardening (e2e)', () => {
  const savedEnv: Record<string, string | undefined> = {};
  beforeAll(() => {
    for (const key of ENV_KEYS) savedEnv[key] = process.env[key];
  });
  afterEach(() => {
    for (const key of ENV_KEYS) {
      if (savedEnv[key] === undefined) delete process.env[key];
      else process.env[key] = savedEnv[key];
    }
    jest.restoreAllMocks();
  });

  describe('email address injection (S1)', () => {
    let app: INestApplication;
    let prisma: PrismaService;

    beforeAll(async () => {
      ({ app, prisma } = await createApp());
    });
    afterAll(async () => {
      await cleanup(prisma);
      await app.close();
    });

    it.each(INJECTED_EMAILS)('register-account rejects %s and creates nothing', async (email) => {
      const res = await request(app.getHttpServer())
        .post(`${API}/register-account`)
        .send({
          firstname: 'Synth',
          lastname: 'Etic',
          email,
          password: PASSWORD,
          acceptedTermsVersion: '2026-12',
          acceptedPrivacyVersion: '2026-12',
        })
        .expect(201);
      expect(res.body.success).toBe(false);
      expect(res.body.error).toBe('Invalid request');
      expect(await prisma.user.findUnique({ where: { email } })).toBeNull();
    });

    it('resend-verification-email and request-password-reset reject an injected address', async () => {
      const send = jest.spyOn(EmailService.prototype, 'sendVerificationEmail');
      const reset = jest.spyOn(EmailService.prototype, 'sendPasswordResetEmail');
      for (const path of ['resend-verification-email', 'request-password-reset']) {
        const res = await request(app.getHttpServer())
          .post(`${API}/${path}`)
          .send({ email: INJECTED_EMAILS[0] })
          .expect(201);
        expect(res.body.success).toBe(false);
        expect(res.body.error).toBe('Invalid request');
      }
      expect(send).not.toHaveBeenCalled();
      expect(reset).not.toHaveBeenCalled();
    });

    it('EmailService passes the recipient in object form, never as a parsable string', async () => {
      const service = new EmailService();
      const sendMail = jest.fn().mockResolvedValue({});
      (service as unknown as { transporter: unknown }).transporter = { sendMail };
      await service.sendVerificationEmail({
        to: 'synthetic@example.test',
        firstName: 'Synth',
        token: 'synthetic-token',
      });
      expect(sendMail).toHaveBeenCalledTimes(1);
      expect(sendMail.mock.calls[0][0].to).toEqual({ name: '', address: 'synthetic@example.test' });
    });
  });

  describe('verification resend cooldown (S2)', () => {
    let app: INestApplication;
    let prisma: PrismaService;
    const email = `resend${DOMAIN}`;
    const resend = (to: string) =>
      request(app.getHttpServer())
        .post(`${API}/resend-verification-email`)
        .send({ email: to, lang: 'de' })
        .expect(201);
    const tokenHash = async () =>
      (await prisma.user.findUniqueOrThrow({ where: { email } })).emailVerificationTokenHash;

    beforeAll(async () => {
      ({ app, prisma } = await createApp());
      await cleanup(prisma);
      await prisma.user.create({
        data: {
          email,
          password: await bcrypt.hash(PASSWORD, 10),
          firstName: 'Synth',
          lastName: 'Etic',
          emailVerificationTokenHash: 'initial-hash',
          emailVerificationExpiresAt: new Date(Date.now() + 3600_000),
        },
      });
    });
    afterAll(async () => {
      await cleanup(prisma);
      await app.close();
    });

    it('rotates on the first request, then keeps the link valid within the cooldown', async () => {
      const send = jest.spyOn(EmailService.prototype, 'sendVerificationEmail');
      const first = await resend(email);
      const afterFirst = await tokenHash();
      expect(afterFirst).not.toBe('initial-hash');

      const second = await resend(email);
      expect(await tokenHash()).toBe(afterFirst);
      expect(send).toHaveBeenCalledTimes(1);

      // Enumeration-neutral: same answer as for an unknown address.
      const unknown = await resend(`nobody${DOMAIN}`);
      expect(second.body).toEqual(first.body);
      expect(unknown.body).toEqual(first.body);
    });

    it('caps sends per hour, and allows again once the window has passed', async () => {
      const longAgo = new Date(Date.now() - 2 * 60_000);
      await prisma.user.update({
        where: { email },
        data: {
          emailVerificationLastSentAt: longAgo,
          emailVerificationSendWindowStart: new Date(Date.now() - 10 * 60_000),
          emailVerificationSendCount: 5,
        },
      });
      const capped = await tokenHash();
      await resend(email);
      expect(await tokenHash()).toBe(capped);

      await prisma.user.update({
        where: { email },
        data: { emailVerificationSendWindowStart: new Date(Date.now() - 61 * 60_000) },
      });
      await resend(email);
      expect(await tokenHash()).not.toBe(capped);
      const row = await prisma.user.findUniqueOrThrow({ where: { email } });
      expect(row.emailVerificationSendCount).toBe(1);
    });
  });

  describe('token length limits (S5) and password reset proves mailbox ownership', () => {
    let app: INestApplication;
    let prisma: PrismaService;

    beforeAll(async () => {
      ({ app, prisma } = await createApp());
      await cleanup(prisma);
    });
    afterAll(async () => {
      await cleanup(prisma);
      await app.close();
    });

    it('rejects over-long tokens on verify-email and reset-password', async () => {
      const token = 'a'.repeat(129);
      for (const [path, body] of [
        ['verify-email', { token }],
        ['reset-password', { token, password: PASSWORD }],
      ] as const) {
        const res = await request(app.getHttpServer()).post(`${API}/${path}`).send(body).expect(201);
        expect(res.body.error).toBe('Invalid request');
        expect(res.body.validation.some((m: string) => m.includes('token'))).toBe(true);
      }
    });

    it('a successful password reset marks the email as verified', async () => {
      const email = `reset${DOMAIN}`;
      const rawToken = 'synthetic-reset-token';
      await prisma.user.create({
        data: {
          email,
          password: await bcrypt.hash('Old-Synthetic1!', 10),
          firstName: 'Synth',
          lastName: 'Etic',
          emailVerified: false,
          emailVerificationTokenHash: 'pending-hash',
          passwordResetTokenHash: createHash('sha256').update(rawToken).digest('hex'),
          passwordResetExpiresAt: new Date(Date.now() + 3600_000),
        },
      });
      const res = await request(app.getHttpServer())
        .post(`${API}/reset-password`)
        .send({ token: rawToken, password: PASSWORD })
        .expect(201);
      expect(res.body.success).toBe(true);
      const user = await prisma.user.findUniqueOrThrow({ where: { email } });
      expect(user.emailVerified).toBe(true);
      expect(user.emailVerificationTokenHash).toBeNull();
      expect(user.passwordResetTokenHash).toBeNull();
    });
  });

  describe('mail link logging (S4)', () => {
    it('logs links only in development/test with MAIL_LOG_LINKS=true', () => {
      const cases: Array<[string, string | undefined, boolean]> = [
        ['development', 'true', true],
        ['test', 'true', true],
        ['development', undefined, false],
        ['test', 'false', false],
        ['production', 'true', false],
        ['staging', 'true', false],
      ];
      for (const [nodeEnv, flag, expected] of cases) {
        process.env.NODE_ENV = nodeEnv;
        if (flag === undefined) delete process.env.MAIL_LOG_LINKS;
        else process.env.MAIL_LOG_LINKS = flag;
        expect(shouldLogMailLinks()).toBe(expected);
      }
    });

    it('never logs recipient or token without the opt-in', async () => {
      process.env.NODE_ENV = 'test';
      delete process.env.MAIL_LOG_LINKS;
      const log = jest.spyOn(Logger.prototype, 'log');
      const service = new EmailService();
      (service as unknown as { transporter: unknown }).transporter = {
        sendMail: jest.fn().mockResolvedValue({}),
      };
      await service.sendVerificationEmail({
        to: 'synthetic@example.test',
        firstName: 'Synth',
        token: 'secret-synthetic-token',
      });
      const logged = log.mock.calls.map((c) => String(c[0])).join('\n');
      expect(logged).not.toContain('secret-synthetic-token');
      expect(logged).not.toContain('synthetic@example.test');
    });
  });

  describe('trust proxy (S3)', () => {
    @Controller(API)
    class IpProbeController {
      @Public()
      @Post('ip-probe')
      probe(@Req() req: Request) {
        return { ip: req.ip };
      }
    }

    async function probeIp(trustProxy: string | undefined): Promise<string> {
      if (trustProxy === undefined) delete process.env.TRUST_PROXY;
      else process.env.TRUST_PROXY = trustProxy;
      const moduleRef = await Test.createTestingModule({ controllers: [IpProbeController] }).compile();
      const app = moduleRef.createNestApplication();
      bootstrapTestApp(app);
      await app.init();
      try {
        const res = await request(app.getHttpServer())
          .post(`${API}/ip-probe`)
          .set('X-Forwarded-For', '203.0.113.7')
          .send({})
          .expect(201);
        return res.body.ip;
      } finally {
        await app.close();
      }
    }

    it('ignores X-Forwarded-For by default', async () => {
      expect(await probeIp(undefined)).not.toBe('203.0.113.7');
    });

    it('uses X-Forwarded-For from a trusted proxy when TRUST_PROXY is set', async () => {
      expect(await probeIp('loopback')).toBe('203.0.113.7');
      expect(await probeIp('1')).toBe('203.0.113.7');
    });

    it('parses valid TRUST_PROXY values', () => {
      process.env.TRUST_PROXY = '';
      expect(getTrustProxySetting()).toBeUndefined();
      process.env.TRUST_PROXY = 'false';
      expect(getTrustProxySetting()).toBeUndefined();
      process.env.TRUST_PROXY = '2';
      expect(getTrustProxySetting()).toBe(2);
      process.env.TRUST_PROXY = '172.18.0.0/16';
      expect(getTrustProxySetting()).toBe('172.18.0.0/16');
      process.env.TRUST_PROXY = '172.18.0.3, loopback';
      expect(getTrustProxySetting()).toBe('172.18.0.3, loopback');
      process.env.TRUST_PROXY = '10.0.0.0/8';
      expect(getTrustProxySetting()).toBe('10.0.0.0/8');
      process.env.TRUST_PROXY = 'fd00:1234::/32';
      expect(getTrustProxySetting()).toBe('fd00:1234::/32');
      process.env.TRUST_PROXY = '192.168.0.0/16';
      expect(getTrustProxySetting()).toBe('192.168.0.0/16');
      process.env.TRUST_PROXY = '::1';
      expect(getTrustProxySetting()).toBe('::1');
      process.env.TRUST_PROXY = '2001:db8::/32';
      expect(getTrustProxySetting()).toBe('2001:db8::/32');
    });

    it.each([
      'true',
      'TRUE',
      '*',
      'all',
      '0.0.0.0/0',
      '::/0',
      '0',
      '4',
      '100',
      '10.0.0.0/7',
      '0.0.0.0/1',
      'fd00::/31',
      'fc00::/7',
      '::ffff:0:0/96',
      '::ffff:0:0/100',
      '0:0:0:0:0:ffff:0:0/96',
      '0::ffff:0:0/96',
      '::0:ffff:0:0/96',
      '0000::ffff:0:0/96',
      '0:0:0:0:0:ffff::/96',
      '::ffff:172.18.0.3',
      '::ffff:ac12:3',
      '::ffff:172.18.0.0/120',
      '::172.18.0.3',
      '::/96',
      '::/80',
      '0:0:0:0:0:0:0:0/64',
      '0x0a.0.0.1',
      'uniquelocal',
      'linklocal',
      'not-an-ip',
      '172.18.0.0/abc',
      'loopback, 0.0.0.0/0',
    ])('refuses TRUST_PROXY=%s with a boot error', (value) => {
      process.env.TRUST_PROXY = value;
      expect(() => getTrustProxySetting()).toThrow(/TRUST_PROXY is invalid/);
      expect(() => validateEnvironment()).toThrow(/TRUST_PROXY is invalid/);
    });
  });

  describe('concurrent mail requests (atomic per-account slot)', () => {
    let app: INestApplication;
    let prisma: PrismaService;
    const verifyEmail = `concurrent-verify${DOMAIN}`;
    const resetEmail = `concurrent-reset${DOMAIN}`;

    beforeAll(async () => {
      ({ app, prisma } = await createApp());
      await cleanup(prisma);
      const password = await bcrypt.hash(PASSWORD, 10);
      await prisma.user.create({
        data: { email: verifyEmail, password, firstName: 'Synth', lastName: 'Etic' },
      });
      await prisma.user.create({
        data: { email: resetEmail, password, firstName: 'Synth', lastName: 'Etic', emailVerified: true },
      });
    });
    afterAll(async () => {
      await cleanup(prisma);
      await app.close();
    });

    it('parallel resend requests rotate the token and send the mail exactly once', async () => {
      const send = jest.spyOn(EmailService.prototype, 'sendVerificationEmail');
      const responses = await Promise.all(
        Array.from({ length: 5 }, () =>
          request(app.getHttpServer())
            .post(`${API}/resend-verification-email`)
            .send({ email: verifyEmail })
            .expect(201),
        ),
      );
      expect(new Set(responses.map((r) => JSON.stringify(r.body))).size).toBe(1);
      expect(send).toHaveBeenCalledTimes(1);
      const row = await prisma.user.findUniqueOrThrow({ where: { email: verifyEmail } });
      expect(row.emailVerificationSendCount).toBe(1);
      expect(row.emailVerificationTokenHash).not.toBeNull();
    });

    it('parallel password reset requests issue one token and one mail; a retry within the cooldown none', async () => {
      const send = jest.spyOn(EmailService.prototype, 'sendPasswordResetEmail');
      await Promise.all(
        Array.from({ length: 4 }, () =>
          request(app.getHttpServer())
            .post(`${API}/request-password-reset`)
            .send({ email: resetEmail })
            .expect(201),
        ),
      );
      expect(send).toHaveBeenCalledTimes(1);
      const first = await prisma.user.findUniqueOrThrow({ where: { email: resetEmail } });
      expect(first.passwordResetSendCount).toBe(1);

      await request(app.getHttpServer())
        .post(`${API}/request-password-reset`)
        .send({ email: resetEmail })
        .expect(201);
      expect(send).toHaveBeenCalledTimes(1);
      const second = await prisma.user.findUniqueOrThrow({ where: { email: resetEmail } });
      expect(second.passwordResetTokenHash).toBe(first.passwordResetTokenHash);
    });
  });

  describe('mail is sent off the request path (S5)', () => {
    let app: INestApplication;
    let prisma: PrismaService;
    const email = `slow-smtp${DOMAIN}`;

    beforeAll(async () => {
      ({ app, prisma } = await createApp());
      await cleanup(prisma);
      await prisma.user.create({
        data: { email, password: await bcrypt.hash(PASSWORD, 10), firstName: 'Synth', lastName: 'Etic' },
      });
    });
    afterAll(async () => {
      await cleanup(prisma);
      await app.close();
    });

    it('resend and reset answer while SMTP is still pending', async () => {
      const never = new Promise<boolean>(() => undefined);
      jest.spyOn(EmailService.prototype, 'sendVerificationEmail').mockReturnValue(never);
      jest.spyOn(EmailService.prototype, 'sendPasswordResetEmail').mockReturnValue(never);
      const resend = await request(app.getHttpServer())
        .post(`${API}/resend-verification-email`)
        .send({ email })
        .timeout(5000)
        .expect(201);
      const reset = await request(app.getHttpServer())
        .post(`${API}/request-password-reset`)
        .send({ email })
        .timeout(5000)
        .expect(201);
      expect(resend.body.success).toBe(true);
      expect(reset.body.success).toBe(true);
    });
  });

  describe('email normalisation and case-insensitive lookup (S3)', () => {
    let app: INestApplication;
    let prisma: PrismaService;
    const legacyStored = `Legacy.Mixed${DOMAIN.replace('hardening', 'Hardening')}`;
    const wildcardStored = `a_b${DOMAIN}`;

    const login = (user: string) =>
      request(app.getHttpServer()).post(`${API}/login`).send({ user, pw: PASSWORD }).expect(201);
    const register = (email: string) =>
      request(app.getHttpServer())
        .post(`${API}/register-account`)
        .send({
          firstname: 'Synth',
          lastname: 'Etic',
          email,
          password: PASSWORD,
          lang: 'de',
          acceptedTermsVersion: '2026-12',
          acceptedPrivacyVersion: '2026-12',
        })
        .expect(201);

    beforeAll(async () => {
      delete process.env.EMAIL_VERIFICATION_REQUIRED_FROM;
      delete process.env.TERMS_VERSION;
      delete process.env.PRIVACY_VERSION;
      ({ app, prisma } = await createApp());
      await cleanup(prisma);
      const password = await bcrypt.hash(PASSWORD, 10);
      // Legacy account stored in mixed case, as before normalisation existed.
      await prisma.user.create({
        data: { email: legacyStored, password, firstName: 'Synth', lastName: 'Etic' },
      });
      await prisma.user.create({
        data: { email: wildcardStored, password, firstName: 'Synth', lastName: 'Etic' },
      });
    });
    afterAll(async () => {
      await cleanup(prisma);
      await app.close();
    });

    it('a mixed-case legacy account logs in with any casing and surrounding spaces', async () => {
      expect((await login(legacyStored.toLowerCase())).body.success).toBe(true);
      expect((await login(`  ${legacyStored.toUpperCase()}  `)).body.success).toBe(true);
    });

    it('underscore is not a wildcard in the lookup', async () => {
      const res = await login(`axb${DOMAIN}`);
      expect(res.body.success).toBe(false);
    });

    it('rejects an over-long login user (MaxLength 254)', async () => {
      const res = await login(`${'a'.repeat(250)}${DOMAIN}`);
      expect(res.body.error).toBe('Invalid request');
    });

    it('registration rejects an email that matches an existing one case-insensitively', async () => {
      const res = await register(legacyStored.toUpperCase());
      expect(res.body.success).toBe(false);
      expect(res.body.error).toMatch(/bereits registriert/);
      const count = await prisma.$queryRaw<Array<{ n: bigint }>>`
        SELECT count(*) AS n FROM "User" WHERE lower("email") = ${legacyStored.toLowerCase()}`;
      expect(Number(count[0].n)).toBe(1);
    });

    it('stores new registrations trimmed and lower-cased', async () => {
      const res = await register(`  New.User${DOMAIN.toUpperCase()}  `);
      expect(res.body).toEqual({ success: true });
      const stored = await prisma.user.findUnique({ where: { email: `new.user${DOMAIN}` } });
      expect(stored).not.toBeNull();
    });

    it("accepts an apostrophe and punycode, rejects non-ASCII addresses", async () => {
      expect((await register(`o'brien${DOMAIN}`)).body).toEqual({ success: true });
      expect((await register('synthetic@xn--exmple-cua.test')).body).toEqual({ success: true });
      await prisma.user.deleteMany({ where: { email: 'synthetic@xn--exmple-cua.test' } });
      for (const email of ['müller@example.test', 'synthetic@exämple.test', 'synthetic@еxample.test']) {
        const res = await register(email);
        expect(res.body.error).toBe('Invalid request');
      }
    });
  });

  describe('startup checks (C2, C4, C5) and mail wording (S4, S6)', () => {
    let app: INestApplication;
    let prisma: PrismaService;
    const createdPages: string[] = [];

    beforeAll(async () => {
      ({ app, prisma } = await createApp());
    });
    afterAll(async () => {
      await prisma.legalPage.deleteMany({ where: { id: { in: createdPages } } });
      await app.close();
    });

    it('rejects TERMS_VERSION / PRIVACY_VERSION longer than 64 characters', () => {
      process.env.TERMS_VERSION = 'v'.repeat(65);
      expect(() => validateLegalVersions()).toThrow(/TERMS_VERSION/);
      process.env.TERMS_VERSION = 'v'.repeat(64);
      process.env.PRIVACY_VERSION = 'p'.repeat(65);
      expect(() => validateLegalVersions()).toThrow(/PRIVACY_VERSION/);
      process.env.PRIVACY_VERSION = '2026-12';
      expect(() => validateLegalVersions()).not.toThrow();
    });

    it('describes the effective verification cut-off', () => {
      delete process.env.EMAIL_VERIFICATION_REQUIRED_FROM;
      expect(describeEmailVerificationGate()).toMatch(/OFF/);
      process.env.EMAIL_VERIFICATION_REQUIRED_FROM = '2026-12-15';
      expect(describeEmailVerificationGate()).toContain('2026-12-15T00:00:00.000Z');
    });

    it('reports legal page versions that differ from the versions signup requires', async () => {
      delete process.env.TERMS_VERSION;
      delete process.env.PRIVACY_VERSION;
      const service = app.get(LegalPageService);
      const existing = await prisma.legalPage.count({
        where: { type: { in: ['TERMS_CONDITIONS', 'PRIVACY_POLICY'] }, isActive: true },
      });
      if (existing === 0) {
        const none = await service.checkLegalVersionsConsistency();
        expect(none.map((m) => [m.type, m.actual])).toEqual([
          ['TERMS_CONDITIONS', null],
          ['PRIVACY_POLICY', null],
        ]);
      }
      const terms = await prisma.legalPage.create({
        data: { type: 'TERMS_CONDITIONS', title: 'Synthetic', content: 'x', language: 'xx', version: '2026-12' },
      });
      const privacy = await prisma.legalPage.create({
        data: { type: 'PRIVACY_POLICY', title: 'Synthetic', content: 'x', language: 'xx', version: '1.0' },
      });
      createdPages.push(terms.id, privacy.id);
      const mismatches = (await service.checkLegalVersionsConsistency()).filter((m) => m.language === 'xx');
      expect(mismatches).toEqual([
        { type: 'PRIVACY_POLICY', language: 'xx', expected: '2026-12', actual: '1.0' },
      ]);
    });

    it('verification mail tells people who did not register to ignore it', () => {
      const de = verificationEmailText({ firstName: 'Synth', verifyUrl: 'https://x.test', lang: 'de' });
      const en = verificationEmailText({ firstName: 'Synth', verifyUrl: 'https://x.test', lang: 'en' });
      expect(de).toContain('Falls Sie kein Konto angelegt haben, können Sie diese E-Mail ignorieren.');
      expect(en).toContain('If you did not create an account, you can ignore this email.');
      expect(verificationEmailHtml({ firstName: 'Synth', verifyUrl: 'https://x.test' })).toContain(
        'Falls Sie kein Konto angelegt haben',
      );
    });

    it.each(['production', 'staging', undefined])(
      'with NODE_ENV=%s SMTP errors are logged by code only, without the error text',
      async (nodeEnv) => {
      if (nodeEnv === undefined) delete process.env.NODE_ENV;
      else process.env.NODE_ENV = nodeEnv;
      const errorLog = jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
      const service = new EmailService();
      const failure = Object.assign(new Error('550 mailbox synthetic@example.test unavailable'), {
        code: 'EENVELOPE',
      });
      (service as unknown as { transporter: unknown }).transporter = {
        sendMail: jest.fn().mockRejectedValue(failure),
      };
      const ok = await service.sendVerificationEmail({
        to: 'synthetic@example.test',
        firstName: 'Synth',
        token: 'secret-synthetic-token',
      });
      expect(ok).toBe(false);
      const logged = errorLog.mock.calls.map((c) => String(c[0])).join('\n');
      expect(logged).toContain('EENVELOPE');
      expect(logged).not.toContain('synthetic@example.test');
      expect(logged).not.toContain('550');
      },
    );

    it('has the lower(email) index backing the case-insensitive lookup', async () => {
      const rows = await prisma.$queryRaw<Array<{ indexdef: string }>>`
        SELECT indexdef FROM pg_indexes WHERE tablename = 'User' AND indexname = 'User_email_lower_idx'`;
      expect(rows).toHaveLength(1);
      expect(rows[0].indexdef).toMatch(/lower\(email\)/i);
      expect(rows[0].indexdef).not.toMatch(/UNIQUE/);
    });
  });

  describe('single-use tokens under concurrency', () => {
    let app: INestApplication;
    let prisma: PrismaService;
    const sha = (raw: string) => createHash('sha256').update(raw).digest('hex');

    beforeAll(async () => {
      ({ app, prisma } = await createApp());
      await cleanup(prisma);
    });
    afterAll(async () => {
      await cleanup(prisma);
      await app.close();
    });

    it('a reset token works exactly once, even for parallel requests', async () => {
      const raw = 'synthetic-parallel-reset-token';
      const email = `parallel-reset${DOMAIN}`;
      await prisma.user.create({
        data: {
          email,
          password: await bcrypt.hash('Old-Synthetic1!', 10),
          firstName: 'Synth',
          lastName: 'Etic',
          passwordResetTokenHash: sha(raw),
          passwordResetExpiresAt: new Date(Date.now() + 3600_000),
        },
      });
      const responses = await Promise.all(
        Array.from({ length: 4 }, () =>
          request(app.getHttpServer())
            .post(`${API}/reset-password`)
            .send({ token: raw, password: PASSWORD })
            .expect(201),
        ),
      );
      expect(responses.filter((r) => r.body.success === true)).toHaveLength(1);
      const user = await prisma.user.findUniqueOrThrow({ where: { email } });
      expect(user.tokenVersion).toBe(1);
      expect(user.passwordResetTokenHash).toBeNull();
    });

    it('an expired reset token is refused and changes nothing', async () => {
      const raw = 'synthetic-expired-reset-token';
      const email = `expired-reset${DOMAIN}`;
      await prisma.user.create({
        data: {
          email,
          password: await bcrypt.hash('Old-Synthetic1!', 10),
          firstName: 'Synth',
          lastName: 'Etic',
          passwordResetTokenHash: sha(raw),
          passwordResetExpiresAt: new Date(Date.now() - 1000),
        },
      });
      const res = await request(app.getHttpServer())
        .post(`${API}/reset-password`)
        .send({ token: raw, password: PASSWORD })
        .expect(201);
      expect(res.body.success).toBe(false);
      const user = await prisma.user.findUniqueOrThrow({ where: { email } });
      expect(user.tokenVersion).toBe(0);
      expect(await bcrypt.compare('Old-Synthetic1!', user.password)).toBe(true);
    });

    it('a verification token works exactly once, even for parallel requests', async () => {
      const raw = 'synthetic-parallel-verify-token';
      const email = `parallel-verify${DOMAIN}`;
      await prisma.user.create({
        data: {
          email,
          password: await bcrypt.hash(PASSWORD, 10),
          firstName: 'Synth',
          lastName: 'Etic',
          emailVerificationTokenHash: sha(raw),
          emailVerificationExpiresAt: new Date(Date.now() + 3600_000),
        },
      });
      const responses = await Promise.all(
        Array.from({ length: 4 }, () =>
          request(app.getHttpServer()).post(`${API}/verify-email`).send({ token: raw }).expect(201),
        ),
      );
      expect(responses.filter((r) => r.body.success === true)).toHaveLength(1);
      const user = await prisma.user.findUniqueOrThrow({ where: { email } });
      expect(user.emailVerified).toBe(true);
      expect(user.emailVerificationTokenHash).toBeNull();
    });
  });
});
