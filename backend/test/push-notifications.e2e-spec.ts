import { Test, TestingModule } from '@nestjs/testing';
import { INestApplication } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import * as request from 'supertest';

const sendMock = jest.fn();
jest.mock('firebase-admin', () => ({
  apps: [{}],
  initializeApp: jest.fn(),
  credential: { cert: jest.fn() },
  messaging: () => ({ send: (...args: unknown[]) => sendMock(...args) }),
}));

import { AppModule } from '../src/app.module';
import { PrismaService } from '../src/services/prisma.service';
import { MobileNotificationService } from '../src/services/mobile-notification.service';
import { PUSH_BODY_DEFAULT, PUSH_BODY_MAX_LENGTH } from '../src/services/push.service';
import { AuthService } from '../src/services/auth.service';
import { createHash } from 'crypto';
import { CubeService } from '../src/services/cube.service';
import { NotificationService } from '../src/services/notification.service';
import { bootstrapTestApp } from './test-app';

const API = '/gg-homedx-json/gg-api/v1';

describe('Push notifications (e2e, firebase-admin mocked)', () => {
  let app: INestApplication;
  let moduleFixture: TestingModule;
  let prisma: PrismaService;
  let notifier: MobileNotificationService;
  let tokenA: string;
  let tokenB: string;
  const userA = 'push-e2e-user-a';
  const userB = 'push-e2e-user-b';
  const prevEnv = process.env.FIREBASE_SERVICE_ACCOUNT_JSON;

  beforeAll(async () => {
    process.env.JWT_SECRET = process.env.JWT_SECRET || 'test-jwt-secret-for-e2e';
    process.env.FIREBASE_SERVICE_ACCOUNT_JSON = '{"type":"service_account"}';

    moduleFixture = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleFixture.createNestApplication({ rawBody: true });
    bootstrapTestApp(app);
    await app.init();

    prisma = moduleFixture.get(PrismaService);
    notifier = moduleFixture.get(MobileNotificationService);
    for (const [id, last] of [
      [userA, 'PushA'],
      [userB, 'PushB'],
    ]) {
      await prisma.user.upsert({
        where: { email: `${id}@homedx.local` },
        create: { id, email: `${id}@homedx.local`, password: 'x', firstName: 'Pat', lastName: last, role: 'USER' },
        update: { pushToken: null },
      });
    }
    const jwt = moduleFixture.get(JwtService);
    tokenA = jwt.sign({ sub: userA, email: `${userA}@homedx.local` });
    tokenB = jwt.sign({ sub: userB, email: `${userB}@homedx.local` });
  });

  // Every test starts from a clean slate so the suite is order independent.
  beforeEach(async () => {
    sendMock.mockReset();
    sendMock.mockResolvedValue('msg-id');
    await prisma.user.updateMany({
      where: { id: { in: [userA, userB] } },
      data: { pushToken: null },
    });
  });

  afterAll(async () => {
    await prisma.notification.deleteMany({ where: { userId: { in: [userA, userB] } } });
    await prisma.rapidTest.deleteMany({ where: { userId: { in: [userA, userB] } } });
    await prisma.user.deleteMany({ where: { id: { in: [userA, userB] } } });
    if (prevEnv === undefined) delete process.env.FIREBASE_SERVICE_ACCOUNT_JSON;
    else process.env.FIREBASE_SERVICE_ACCOUNT_JSON = prevEnv;
    await app.close();
  });

  const token = async (id: string) =>
    (await prisma.user.findUnique({ where: { id } }))?.pushToken ?? null;

  it('sends a generic payload without PHI', async () => {
    await request(app.getHttpServer())
      .post(`${API}/register-push-token`)
      .set('Authorization', `Bearer ${tokenA}`)
      .send({ pushToken: 'fcm-token-a' })
      .expect(201);

    await notifier.notifyUser(userA, {
      type: 'CERTIFICATE_READY',
      title: 'Zertifikat bereit',
      message: 'Ihr Testzertifikat HDX-123 ist verfügbar. Ergebnis POSITIV, Rheumatologie, Dr. Muster',
      data: { certificateId: 'cert-1' },
      push: { route: 'certificate', id: 'cert-1' },
    });

    expect(sendMock).toHaveBeenCalledTimes(1);
    const msg = sendMock.mock.calls[0][0];
    expect(msg.token).toBe('fcm-token-a');
    expect(msg.notification).toEqual({ body: PUSH_BODY_DEFAULT });
    expect(msg.notification.title).toBeUndefined();
    expect(msg.data).toEqual({ route: 'certificate', id: 'cert-1' });
    const serialized = JSON.stringify(msg);
    for (const phi of ['POSITIV', 'Rheuma', 'Muster', 'HDX-123', 'PushA', 'Zertifikat']) {
      expect(serialized).not.toContain(phi);
    }
  });

  it('defaults to the notifications route', async () => {
    await prisma.user.update({ where: { id: userA }, data: { pushToken: 'fcm-token-d' } });
    await notifier.notifyUser(userA, { type: 'PAYMENT_SUCCESS', title: 't', message: 'm' });
    expect(sendMock.mock.calls[0][0].data).toEqual({ route: 'notifications' });
  });

  it('removes tokens FCM reports as not registered', async () => {
    await prisma.user.update({ where: { id: userA }, data: { pushToken: 'fcm-token-r' } });
    sendMock.mockRejectedValue(
      Object.assign(new Error('gone'), { code: 'messaging/registration-token-not-registered' }),
    );
    await notifier.notifyUser(userA, { type: 'PAYMENT_SUCCESS', title: 't', message: 'm' });
    expect(await token(userA)).toBeNull();
  });

  it.each([
    ['code', { code: 'messaging/invalid-registration-token' }],
    ['errorInfo.code', { errorInfo: { code: 'messaging/registration-token-not-registered' } }],
  ])('removes tokens FCM rejects via %s', async (_label, props) => {
    await prisma.user.update({ where: { id: userA }, data: { pushToken: 'fcm-token-i' } });
    sendMock.mockRejectedValue(Object.assign(new Error('x'), props));
    await notifier.notifyUser(userA, { type: 'PAYMENT_SUCCESS', title: 't', message: 'm' });
    expect(await token(userA)).toBeNull();
  });

  it('does not clear a newer token when an old one is reported dead', async () => {
    await prisma.user.update({ where: { id: userA }, data: { pushToken: 'fcm-token-new' } });
    sendMock.mockImplementation(async () => {
      await prisma.user.update({ where: { id: userA }, data: { pushToken: 'fcm-token-newer' } });
      throw Object.assign(new Error('gone'), { code: 'messaging/registration-token-not-registered' });
    });
    await notifier.notifyUser(userA, { type: 'PAYMENT_SUCCESS', title: 't', message: 'm' });
    expect(await token(userA)).toBe('fcm-token-newer');
  });

  it('keeps the token and does not throw on other push failures', async () => {
    await prisma.user.update({ where: { id: userA }, data: { pushToken: 'fcm-token-a2' } });
    sendMock.mockRejectedValue(Object.assign(new Error('boom'), { code: 'messaging/internal-error' }));
    await expect(
      notifier.notifyUser(userA, { type: 'PAYMENT_SUCCESS', title: 't', message: 'm' }),
    ).resolves.toBeUndefined();
    expect(await token(userA)).toBe('fcm-token-a2');
    const stored = await prisma.notification.count({ where: { userId: userA, type: 'PAYMENT_SUCCESS' } });
    expect(stored).toBeGreaterThan(0);
  });

  it('moves a device token to the newest account', async () => {
    await request(app.getHttpServer())
      .post(`${API}/register-push-token`)
      .set('Authorization', `Bearer ${tokenA}`)
      .send({ pushToken: 'shared-device' })
      .expect(201);
    await request(app.getHttpServer())
      .post(`${API}/register-push-token`)
      .set('Authorization', `Bearer ${tokenB}`)
      .send({ pushToken: 'shared-device' })
      .expect(201);
    expect(await token(userA)).toBeNull();
    expect(await token(userB)).toBe('shared-device');
  });

  it('unregister-push-token clears the token and requires auth', async () => {
    await prisma.user.update({ where: { id: userB }, data: { pushToken: 'shared-device' } });
    await request(app.getHttpServer()).post(`${API}/unregister-push-token`).send({}).expect(401);

    // Non-matching token leaves it alone.
    await request(app.getHttpServer())
      .post(`${API}/unregister-push-token`)
      .set('Authorization', `Bearer ${tokenB}`)
      .send({ pushToken: 'other' })
      .expect(201);
    expect(await token(userB)).toBe('shared-device');

    const res = await request(app.getHttpServer())
      .post(`${API}/unregister-push-token`)
      .set('Authorization', `Bearer ${tokenB}`)
      .send({})
      .expect(201);
    expect(res.body.success).toBe(true);
    expect(await token(userB)).toBeNull();

    await notifier.notifyUser(userB, { type: 'PAYMENT_SUCCESS', title: 't', message: 'm' });
    expect(sendMock).not.toHaveBeenCalled();
  });

  it('drops unknown routes and malformed ids', async () => {
    await prisma.user.update({ where: { id: userA }, data: { pushToken: 'fcm-token-v' } });
    await notifier.notifyUser(userA, {
      type: 'PAYMENT_SUCCESS',
      title: 't',
      message: 'm',
      push: { route: 'https://evil' as never, id: 'x' },
    });
    expect(sendMock).not.toHaveBeenCalled();

    await notifier.notifyUser(userA, {
      type: 'PAYMENT_SUCCESS',
      title: 't',
      message: 'm',
      push: { route: 'payment', id: '../../etc/passwd' },
    });
    expect(sendMock).toHaveBeenCalledTimes(1);
    expect(sendMock.mock.calls[0][0].data).toEqual({ route: 'payment' });
  });

  it('rejects oversized push tokens', async () => {
    const res = await request(app.getHttpServer())
      .post(`${API}/register-push-token`)
      .set('Authorization', `Bearer ${tokenA}`)
      .send({ pushToken: 'a'.repeat(4097) });
    // Mobile API errors are sanitized to 201 + success:false.
    expect(res.body.success).not.toBe(true);
    expect(await token(userA)).toBeNull();
  });

  it('certificate-ready path pushes route certificate with the id, after the in-app record', async () => {
    await prisma.user.update({ where: { id: userA }, data: { pushToken: 'fcm-token-c' } });
    const notificationService = moduleFixture.get(NotificationService);
    const createSpy = jest.spyOn(notificationService, 'create');
    const cube = new CubeService(
      prisma,
      { issueForRapidTest: async () => ({ id: 'cert-77', certificateNumber: 'HDX-77' }) } as never,
      notifier,
      { create: async () => ({}) } as never,
    );
    const res = await cube.submitCubeData(userA, {
      testTypeId: 'crp',
      result: 'NEGATIVE',
      resultData: [{ name: 'CRP', value: '1', class: 'NEGATIVE' }],
    } as never);
    expect(res.success).toBe(true);
    expect(sendMock).toHaveBeenCalledTimes(1);
    expect(sendMock.mock.calls[0][0].data).toEqual({ route: 'certificate', id: 'cert-77' });
    expect(JSON.stringify(sendMock.mock.calls[0][0])).not.toContain('HDX-77');
    expect(createSpy.mock.invocationCallOrder[0]).toBeLessThan(
      sendMock.mock.invocationCallOrder[0],
    );
    createSpy.mockRestore();
  });

  it('PUSH_NOTIFICATION_BODY overrides the body; over-long values fall back to the default', async () => {
    await prisma.user.update({ where: { id: userA }, data: { pushToken: 'fcm-token-o' } });
    try {
      process.env.PUSH_NOTIFICATION_BODY = 'Custom neutral text';
      await notifier.notifyUser(userA, { type: 'PAYMENT_SUCCESS', title: 't', message: 'm' });
      expect(sendMock.mock.calls[0][0].notification.body).toBe('Custom neutral text');

      process.env.PUSH_NOTIFICATION_BODY = 'x'.repeat(PUSH_BODY_MAX_LENGTH + 1);
      await notifier.notifyUser(userA, { type: 'PAYMENT_SUCCESS', title: 't', message: 'm' });
      expect(sendMock.mock.calls[1][0].notification.body).toBe(PUSH_BODY_DEFAULT);
    } finally {
      delete process.env.PUSH_NOTIFICATION_BODY;
    }
  });

  it('logout (unset-authentication) clears the push token', async () => {
    await prisma.user.update({ where: { id: userA }, data: { pushToken: 'fcm-token-l' } });
    await request(app.getHttpServer())
      .post(`${API}/unset-authentication`)
      .set('Authorization', `Bearer ${tokenA}`)
      .send({})
      .expect(201);
    expect(await token(userA)).toBeNull();
  });

  it('password reset clears the push token', async () => {
    const authService = moduleFixture.get(AuthService);
    const rawToken = 'push-e2e-reset-token';
    await prisma.user.update({
      where: { id: userB },
      data: {
        pushToken: 'fcm-token-p',
        passwordResetTokenHash: createHash('sha256').update(rawToken).digest('hex'),
        passwordResetExpiresAt: new Date(Date.now() + 3600_000),
      },
    });
    await authService.resetPassword(rawToken, 'NewPassw0rd!x');
    expect(await token(userB)).toBeNull();
  });
});
