import { Controller, INestApplication, Logger, Post, Req } from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import * as bcrypt from 'bcrypt';
import { createHash } from 'crypto';
import * as request from 'supertest';
import type { Request } from 'express';
import { AppModule } from '../src/app.module';
import { Public } from '../src/auth/public.decorator';
import { getTrustProxySetting, shouldLogMailLinks } from '../src/config/env.config';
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
const ENV_KEYS = ['TRUST_PROXY', 'MAIL_LOG_LINKS', 'NODE_ENV'] as const;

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

    it('parses TRUST_PROXY and refuses "true"', () => {
      process.env.TRUST_PROXY = '';
      expect(getTrustProxySetting()).toBeUndefined();
      process.env.TRUST_PROXY = 'false';
      expect(getTrustProxySetting()).toBeUndefined();
      process.env.TRUST_PROXY = '2';
      expect(getTrustProxySetting()).toBe(2);
      process.env.TRUST_PROXY = '172.18.0.0/16';
      expect(getTrustProxySetting()).toBe('172.18.0.0/16');
      process.env.TRUST_PROXY = 'true';
      expect(() => getTrustProxySetting()).toThrow(/TRUST_PROXY/);
    });
  });
});
