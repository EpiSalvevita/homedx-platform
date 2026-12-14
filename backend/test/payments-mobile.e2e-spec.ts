import { Test, TestingModule } from '@nestjs/testing';
import {
  ExecutionContext,
  INestApplication,
  UnauthorizedException,
} from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import * as request from 'supertest';

import { MobilePaymentController } from '../src/controllers/mobile-payment.controller';
import { JwtAuthGuard } from '../src/auth/jwt-auth.guard';
import { AuthService } from '../src/services/auth.service';
import { UserService } from '../src/services/user.service';
import { RapidTestService } from '../src/services/rapid-test.service';
import { FileUploadService } from '../src/services/file-upload.service';
import { DoctorService } from '../src/services/doctor.service';
import { AppointmentService } from '../src/services/appointment.service';
import { CubeService } from '../src/services/cube.service';
import { MobilePaymentService } from '../src/services/mobile-payment.service';
import { RefundService } from '../src/services/refund.service';
import { MobileTestService } from '../src/services/mobile-test.service';
import { MobileCertificateService } from '../src/services/mobile-certificate.service';
import { MobileNotificationService } from '../src/services/mobile-notification.service';
import { AuditLogService } from '../src/services/audit-log.service';
import { PrismaService } from '../src/services/prisma.service';
import { bootstrapTestApp } from './test-app';

const BASE = '/gg-homedx-json/gg-api/v1';
const TEST_USER_ID = 'user-pay-1';

async function buildApp(): Promise<INestApplication> {
  const mobilePaymentService = {
    getPaymentAmount: jest.fn(() => ({
      amount: 29.99,
      reducedAmount: 24.99,
      discount: 5,
      discountType: 'percentage',
    })),
    createPayment: jest.fn(async (_userId: string, body: Record<string, unknown>) => ({
      id: 'pay-1',
      userId: TEST_USER_ID,
      amount: 24.99,
      currency: 'EUR',
      method: body.paymentMethod ?? 'CREDIT_CARD',
      status: 'PENDING',
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    })),
  };

  const moduleRef: TestingModule = await Test.createTestingModule({
    controllers: [MobilePaymentController],
    providers: [
      CubeService,
      { provide: PrismaService, useValue: {} },
      { provide: AuthService, useValue: {} },
      { provide: UserService, useValue: {} },
      { provide: RapidTestService, useValue: {} },
      { provide: FileUploadService, useValue: {} },
      { provide: DoctorService, useValue: {} },
      { provide: AppointmentService, useValue: {} },
      { provide: MobilePaymentService, useValue: mobilePaymentService },
      { provide: RefundService, useValue: {} },
      { provide: MobileTestService, useValue: {} },
      { provide: MobileCertificateService, useValue: { issueForRapidTest: jest.fn() } },
      { provide: MobileNotificationService, useValue: { notifyUser: jest.fn() } },
      { provide: AuditLogService, useValue: { create: jest.fn(async () => ({})) } },
      { provide: JwtService, useValue: {} },
    ],
  })
    .overrideGuard(JwtAuthGuard)
    .useValue({
      canActivate: (ctx: ExecutionContext) => {
        ctx.switchToHttp().getRequest().user = { sub: TEST_USER_ID };
        return true;
      },
    })
    .compile();

  const app = moduleRef.createNestApplication();
  bootstrapTestApp(app);
  await app.init();
  return app;
}

describe('Mobile payment REST (e2e)', () => {
  let app: INestApplication;

  beforeEach(async () => {
    app = await buildApp();
  });

  afterEach(async () => {
    await app.close();
  });

  it('POST create-payment returns a payment record', async () => {
    const response = await request(app.getHttpServer())
      .post(`${BASE}/create-payment`)
      .send({
        paymentMethod: 'CREDIT_CARD',
      })
      .expect(201);

    expect(response.body.success).toBe(true);
    expect(response.body.payment.id).toBe('pay-1');
    expect(response.body.payment.amount).toBe(24.99);
  });

  it('POST get-payment-amount returns pricing', async () => {
    const response = await request(app.getHttpServer())
      .post(`${BASE}/get-payment-amount`)
      .send({})
      .expect(201);

    expect(response.body.success).toBe(true);
    expect(response.body.amount).toBe(29.99);
    expect(response.body.reducedAmount).toBe(24.99);
  });

  it('POST create-payment rejects unauthenticated requests', async () => {
    const moduleRef: TestingModule = await Test.createTestingModule({
      controllers: [MobilePaymentController],
      providers: [
        CubeService,
        { provide: PrismaService, useValue: {} },
        { provide: AuthService, useValue: {} },
        { provide: UserService, useValue: {} },
        { provide: RapidTestService, useValue: {} },
        { provide: FileUploadService, useValue: {} },
        { provide: DoctorService, useValue: {} },
        { provide: AppointmentService, useValue: {} },
        { provide: MobilePaymentService, useValue: {} },
        { provide: RefundService, useValue: {} },
        { provide: MobileTestService, useValue: {} },
        { provide: MobileCertificateService, useValue: {} },
        { provide: MobileNotificationService, useValue: {} },
        { provide: AuditLogService, useValue: { create: jest.fn(async () => ({})) } },
        { provide: JwtService, useValue: {} },
      ],
    })
      .overrideGuard(JwtAuthGuard)
      .useValue({
        canActivate: () => {
          throw new UnauthorizedException('No token provided');
        },
      })
      .compile();

    const unauthApp = moduleRef.createNestApplication();
    bootstrapTestApp(unauthApp);
    await unauthApp.init();

    const response = await request(unauthApp.getHttpServer())
      .post(`${BASE}/create-payment`)
      .send({
        paymentMethod: 'PAYPAL',
      })
      .expect(401);

    expect(response.body.message).toMatch(/token|Unauthorized/i);
    await unauthApp.close();
  });
});
