import { Test, TestingModule } from '@nestjs/testing';
import { INestApplication } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import * as bcrypt from 'bcrypt';
import { createHash } from 'crypto';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import * as request from 'supertest';
import { AppModule } from '../src/app.module';
import { PrismaService } from '../src/services/prisma.service';
import { MobileTestService } from '../src/services/mobile-test.service';
import { UserService } from '../src/services/user.service';
import { MobileNotificationService } from '../src/services/mobile-notification.service';
import { MobilePaymentService } from '../src/services/mobile-payment.service';
import { PendingFileDeletionService } from '../src/services/pending-file-deletion.service';
import { RolesGuard } from '../src/auth/roles.guard';
import {
  AccountDeletionService,
  REAUTH_FAILED_MARKER,
  REAUTH_RESET_MARKER,
  REAUTH_CONSUMED_MARKER,
} from '../src/services/account-deletion.service';
import { PrismaClient } from '@prisma/client';
import { PayPalService } from '../src/services/paypal.service';
import { DoctorService } from '../src/services/doctor.service';
import { PENDING_MAX_ATTEMPTS } from '../src/services/pending-file-deletion.service';
import { AppointmentService } from '../src/services/appointment.service';
import { VideoService } from '../src/services/video.service';
import { MobileCertificateService } from '../src/services/mobile-certificate.service';
import { QuestionnaireService } from '../src/services/questionnaire.service';
import { CubeService } from '../src/services/cube.service';
import { StripeService } from '../src/services/stripe.service';
import { AuthService } from '../src/services/auth.service';
import { bootstrapTestApp } from './test-app';

const TEST_JWT_SECRET = process.env.JWT_SECRET || 'test-jwt-secret-for-e2e';
const API = '/gg-homedx-json/gg-api/v1';
const PASSWORD = 'Synthetic-Pass-123!';

// Several tests run many bcrypt hashes, races and a 1200-appointment deletion.
jest.setTimeout(60_000);

/** All data below is synthetic. */
describe('Delete account (e2e)', () => {
  let app: INestApplication;
  let moduleFixture: TestingModule;
  let prisma: PrismaService;
  let jwt: JwtService;
  let originalCwd: string;
  let tmpRoot: string;
  let passwordHash: string;

  const runId = Date.now().toString(36);
  const patientId = `del-e2e-patient-${runId}`;
  const patientEmail = `del-e2e-patient-${runId}@example.test`;
  const doctorUserId = `del-e2e-doctor-${runId}`;
  const doctorEmail = `del-e2e-doctor-${runId}@example.test`;
  const doctorProfileId = `del-e2e-doctor-profile-${runId}`;
  const throttleUserId = `del-e2e-throttle-${runId}`;

  const files = {
    idFront: `identification/identification_${runId}-front.png`,
    idBack: `identification/identification_${runId}-back.png`,
    video: `videos/videos_${runId}.mp4`,
    certPdf: `certificates/cert-${runId}.pdf`,
    devicePhoto: `photos/photos_${runId}.png`,
  };
  const abs = (rel: string) => path.join(tmpRoot, 'uploads', rel);

  let rapidTestId: string;
  let certificateId: string;
  let paymentId: string;
  let futureAppointmentId: string;
  let pastAppointmentId: string;
  let pendingPaymentId: string;
  let doctorNotificationId: string;
  let unrelatedNotificationId: string;
  let patientToken: string;
  const pendingIntentId = `pi_synthetic_${runId}`;

  const tokenFor = (id: string, email: string, tv = 0) =>
    jwt.sign({ sub: id, email, tv });

  const post = (endpoint: string, token: string | null, body: Record<string, unknown> = {}) => {
    const r = request(app.getHttpServer()).post(`${API}/${endpoint}`);
    return (token ? r.set('Authorization', `Bearer ${token}`) : r).send(body);
  };

  beforeAll(async () => {
    process.env.JWT_SECRET = TEST_JWT_SECRET;
    originalCwd = process.cwd();
    tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'hdx-delete-e2e-'));
    process.chdir(tmpRoot);

    moduleFixture = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleFixture.createNestApplication({ rawBody: true });
    bootstrapTestApp(app);
    await app.init();

    prisma = moduleFixture.get(PrismaService);
    jwt = moduleFixture.get(JwtService);
    passwordHash = await bcrypt.hash(PASSWORD, 10);

    for (const rel of Object.values(files)) {
      fs.mkdirSync(path.dirname(abs(rel)), { recursive: true });
      fs.writeFileSync(abs(rel), Buffer.from('synthetic-bytes'));
    }

    await prisma.user.create({
      data: {
        id: patientId,
        email: patientEmail,
        password: passwordHash,
        firstName: 'Synth',
        lastName: 'Patient',
        phone: '+49 000 0000000',
        address: 'Musterweg 1',
        postalCode: '00000',
        city: 'Teststadt',
        country: 'DE',
        gender: 'DIVERS',
        dateOfBirth: new Date('1990-01-01'),
        pushToken: 'synthetic-push-token',
        passwordResetTokenHash: 'synthetic-reset-hash',
        passwordResetExpiresAt: new Date(Date.now() + 3600_000),
        emailVerificationTokenHash: 'synthetic-verify-hash',
        emailVerificationExpiresAt: new Date(Date.now() + 3600_000),
      },
    });
    await prisma.user.create({
      data: {
        id: doctorUserId,
        email: doctorEmail,
        password: passwordHash,
        firstName: 'Synth',
        lastName: 'Doctor',
        role: 'DOCTOR',
        doctorProfile: {
          create: { id: doctorProfileId, specialization: 'Allgemeinmedizin', bio: 'Synthetic bio' },
        },
      },
    });
    await prisma.user.create({
      data: {
        id: throttleUserId,
        email: `del-e2e-throttle-${runId}@example.test`,
        password: passwordHash,
        firstName: 'Synth',
        lastName: 'Throttle',
      },
    });

    const kit = await prisma.testKit.create({
      data: {
        serialNumber: `DEL-E2E-${runId}`,
        type: 'COVID_19',
        manufacturer: 'Synthetic',
        model: 'E2E',
        batchNumber: `B-${runId}`,
        expirationDate: new Date(Date.now() + 365 * 86400_000),
      },
    });
    const rt = await prisma.rapidTest.create({
      data: {
        userId: patientId,
        testKitId: kit.id,
        testTypeId: 'covid-19',
        testDate: new Date(),
        status: 'COMPLETED',
        result: 'NEGATIVE',
        photoUrl: files.devicePhoto,
        videoUrl: files.video,
        identityCard1Url: files.idFront,
        identityCard2Url: files.idBack,
        identityCardId: 'SYNTH-ID-0000',
      },
    });
    rapidTestId = rt.id;
    const cert = await prisma.certificate.create({
      data: {
        userId: patientId,
        rapidTestId,
        type: 'TEST_RESULT',
        status: 'ISSUED',
        certificateNumber: `DEL-E2E-CERT-${runId}`,
        issuedAt: new Date(),
        validFrom: new Date(),
        validUntil: new Date(Date.now() + 86400_000),
        pdfUrl: files.certPdf,
      },
    });
    certificateId = cert.id;
    const payment = await prisma.payment.create({
      data: { userId: patientId, amount: 1, currency: 'EUR', method: 'CREDIT_CARD', rapidTestId },
    });
    paymentId = payment.id;
    await prisma.notification.create({
      data: { userId: patientId, type: 'SYSTEM_UPDATE', title: 'Synthetic', message: 'Synthetic' },
    });
    await prisma.questionnaireSubmission.create({
      data: { userId: patientId, moduleId: 'A', moduleVersion: 'v04:e2e', respondentType: 'patient' },
    });
    await prisma.auditLog.create({
      data: { userId: patientId, action: 'LOGIN', entityType: 'USER', entityId: patientId },
    });
    const future = await prisma.appointment.create({
      data: {
        patientId,
        doctorId: doctorProfileId,
        scheduledAt: new Date(Date.now() + 72 * 3600_000),
        status: 'CONFIRMED',
        notes: 'Synthetic free text',
        videoRoomName: 'synthetic-room',
      },
    });
    futureAppointmentId = future.id;
    const past = await prisma.appointment.create({
      data: {
        patientId,
        doctorId: doctorProfileId,
        scheduledAt: new Date(Date.now() - 72 * 3600_000),
        status: 'COMPLETED',
        notes: 'Synthetic past note',
        videoRoomName: 'synthetic-past-room',
        videoRoomUrl: 'https://example.test/synthetic-past-room',
      },
    });
    pastAppointmentId = past.id;

    // Doctor inbox: a notification that names the patient and carries free text.
    const docNote = await prisma.notification.create({
      data: {
        userId: doctorUserId,
        type: 'APPOINTMENT_CANCELLED',
        title: 'Termin storniert',
        message: 'Synth Patient hat den Termin storniert. Nachricht: Synthetic private text',
        data: JSON.stringify({ appointmentId: pastAppointmentId, cancellationMessage: 'Synthetic private text' }),
      },
    });
    doctorNotificationId = docNote.id;
    const unrelated = await prisma.notification.create({
      data: {
        userId: doctorUserId,
        type: 'SYSTEM_UPDATE',
        title: 'Synthetic unrelated',
        message: 'Synthetic unrelated message',
        data: JSON.stringify({ appointmentId: 'some-other-appointment' }),
      },
    });
    unrelatedNotificationId = unrelated.id;

    const pending = await prisma.payment.create({
      data: {
        userId: patientId,
        amount: 2,
        currency: 'EUR',
        method: 'CREDIT_CARD',
        status: 'PENDING',
        stripePaymentIntentId: pendingIntentId,
      },
    });
    pendingPaymentId = pending.id;
    await prisma.auditLog.create({
      data: {
        userId: patientId,
        action: 'UPDATE',
        entityType: 'USER',
        entityId: patientId,
        ipAddress: '192.0.2.1',
        userAgent: 'synthetic-agent',
        oldValues: '{"synthetic":true}',
        newValues: '{"synthetic":true}',
      },
    });

    patientToken = tokenFor(patientId, patientEmail);
  });

  afterAll(async () => {
    await app.close();
    process.chdir(originalCwd);
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  });

  it('rejects a missing password at validation', async () => {
    const res = await post('delete-account', patientToken, {});
    expect(res.body.success).toBe(false);
    const user = await prisma.user.findUnique({ where: { id: patientId } });
    expect(user?.deletedAt).toBeNull();
  });

  it('rejects a wrong password without a 401 and changes nothing', async () => {
    const res = await post('delete-account', patientToken, { password: 'wrong-password', lang: 'en' });
    expect(res.status).not.toBe(401);
    expect(res.body.success).toBe(false);
    expect(res.body.error).toMatch(/password is incorrect/i);

    const user = await prisma.user.findUnique({ where: { id: patientId } });
    expect(user?.email).toBe(patientEmail);
    expect(user?.firstName).toBe('Synth');
    expect(user?.deletedAt).toBeNull();
    expect(user?.tokenVersion).toBe(0);
    expect(fs.existsSync(abs(files.idFront))).toBe(true);
    // The failed re-authentication is audited (metadata only).
    const failed = await prisma.auditLog.findMany({
      where: { userId: patientId, description: REAUTH_FAILED_MARKER },
    });
    expect(failed).toHaveLength(1);
    expect(failed[0].newValues).toBeNull();
    // old token still valid
    const me = await post('get-user-data', patientToken);
    expect(me.body.success).toBe(true);
  });

  it('rejects a doctor with upcoming appointments (contact support)', async () => {
    const doctorToken = tokenFor(doctorUserId, doctorEmail);
    const res = await post('delete-account', doctorToken, { password: PASSWORD, lang: 'en' });
    expect(res.body.success).toBe(false);
    expect(res.body.error).toMatch(/contact support/i);
    const doctor = await prisma.user.findUnique({ where: { id: doctorUserId } });
    expect(doctor?.deletedAt).toBeNull();
    expect(doctor?.email).toBe(doctorEmail);
  });

  it('anonymises the account and keeps retained records linked', async () => {
    const res = await post('delete-account', patientToken, { password: PASSWORD });
    expect(res.body).toEqual({ success: true });

    const user = await prisma.user.findUnique({ where: { id: patientId } });
    expect(user).not.toBeNull();
    expect(user!.email).toMatch(new RegExp(`^deleted-${patientId}-[0-9a-f]{12}@deleted\\.invalid$`));
    expect(user!.firstName).toBe('Deleted');
    expect(user!.lastName).toBe('User');
    for (const field of [
      'phone', 'address', 'postalCode', 'city', 'country', 'gender', 'dateOfBirth', 'pushToken',
      'passwordResetTokenHash', 'passwordResetExpiresAt', 'emailVerificationTokenHash',
      'emailVerificationExpiresAt', 'lastLoginAt',
    ] as const) {
      expect(user![field]).toBeNull();
    }
    expect(user!.deletedAt).toBeInstanceOf(Date);
    expect(user!.status).toBe('INACTIVE');
    expect(user!.tokenVersion).toBe(1);
    expect(user!.password).not.toBe(passwordHash);
    expect(await bcrypt.compare(PASSWORD, user!.password)).toBe(false);

    // Retained, still linked to the anonymised row.
    const rt = await prisma.rapidTest.findUnique({ where: { id: rapidTestId } });
    expect(rt?.userId).toBe(patientId);
    expect(rt?.result).toBe('NEGATIVE');
    expect(rt?.photoUrl).toBe(files.devicePhoto);
    expect(rt?.videoUrl).toBeNull();
    expect(rt?.identityCard1Url).toBeNull();
    expect(rt?.identityCard2Url).toBeNull();
    expect(rt?.identityCardId).toBeNull();
    const cert = await prisma.certificate.findUnique({ where: { id: certificateId } });
    expect(cert?.userId).toBe(patientId);
    expect(cert?.rapidTestId).toBe(rapidTestId);
    expect(cert?.status).toBe('ISSUED');
    expect(cert?.pdfUrl).toBeNull();
    const payment = await prisma.payment.findUnique({ where: { id: paymentId } });
    expect(payment?.userId).toBe(patientId);

    // Deleted.
    expect(await prisma.notification.count({ where: { userId: patientId } })).toBe(0);
    expect(await prisma.questionnaireSubmission.count({ where: { userId: patientId } })).toBe(0);

    // Appointments: future cancelled, notes cleared everywhere; doctor notified without PII.
    const future = await prisma.appointment.findUnique({ where: { id: futureAppointmentId } });
    expect(future?.status).toBe('CANCELLED');
    expect(future?.notes).toBeNull();
    expect(future?.videoRoomName).toBeNull();
    const past = await prisma.appointment.findUnique({ where: { id: pastAppointmentId } });
    expect(past?.status).toBe('COMPLETED');
    expect(past?.notes).toBeNull();
    expect(past?.videoRoomName).toBeNull();
    expect(past?.videoRoomUrl).toBeNull();
    expect(past?.doctorId).toBe(doctorProfileId);

    // Other users' notifications about this user's appointments are scrubbed.
    const scrubbed = await prisma.notification.findUnique({ where: { id: doctorNotificationId } });
    expect(scrubbed?.message).toBe('Ein Termin wurde storniert.');
    expect(JSON.parse(scrubbed!.data!)).toEqual({ appointmentId: pastAppointmentId });
    const untouched = await prisma.notification.findUnique({ where: { id: unrelatedNotificationId } });
    expect(untouched?.message).toBe('Synthetic unrelated message');

    // Open payments cancelled; completed/other payments untouched.
    const pendingPayment = await prisma.payment.findUnique({ where: { id: pendingPaymentId } });
    expect(pendingPayment?.status).toBe('CANCELLED');
    expect(pendingPayment?.failureReason).toBe('ACCOUNT_DELETED');

    // Pre-existing audit rows keep action/description but lose free-form values.
    const scrubbedAudit = await prisma.auditLog.findFirst({
      where: { userId: patientId, action: 'UPDATE', entityType: 'USER' },
    });
    expect(scrubbedAudit?.ipAddress).toBeNull();
    expect(scrubbedAudit?.userAgent).toBeNull();
    expect(scrubbedAudit?.oldValues).toBeNull();
    expect(scrubbedAudit?.newValues).toBeNull();

    // No file deletion left pending.
    expect(
      await prisma.pendingFileDeletion.count({ where: { objectPath: { in: Object.values(files) } } }),
    ).toBe(0);
    const doctorNotes = await prisma.notification.findMany({
      where: { userId: doctorUserId, type: 'APPOINTMENT_CANCELLED', data: { contains: futureAppointmentId } },
    });
    expect(doctorNotes.length).toBe(1);
    expect(doctorNotes[0].message).not.toMatch(/Synth|\bPatient\b/);

    // Audit: retained login entry plus a metadata-only deletion entry.
    const audits = await prisma.auditLog.findMany({ where: { userId: patientId } });
    expect(audits.some((a) => a.action === 'LOGIN')).toBe(true);
    const del = audits.find((a) => a.action === 'DELETE' && a.entityType === 'USER');
    expect(del).toBeDefined();
    expect(JSON.stringify(del)).not.toMatch(new RegExp(`${patientEmail}|Synth|Musterweg|Teststadt`));
    expect(del?.ipAddress).toBeNull();

    // Files: personal media removed, test-device photo kept.
    expect(fs.existsSync(abs(files.idFront))).toBe(false);
    expect(fs.existsSync(abs(files.idBack))).toBe(false);
    expect(fs.existsSync(abs(files.video))).toBe(false);
    expect(fs.existsSync(abs(files.certPdf))).toBe(false);
    expect(fs.existsSync(abs(files.devicePhoto))).toBe(true);
  });

  it('invalidates the old token (401)', async () => {
    const res = await post('get-user-data', patientToken);
    expect(res.status).toBe(401);
  });

  it('writes that passed the guard earlier cannot land on the deleted row', async () => {
    const mobileTests = moduleFixture.get(MobileTestService);
    const users = moduleFixture.get(UserService);
    const notifications = moduleFixture.get(MobileNotificationService);
    await expect(
      mobileTests.attachIdentificationPhoto(patientId, rapidTestId, 'identification_late.png', 'front'),
    ).rejects.toThrow();
    await expect(users.update(patientId, { firstName: 'Late', phone: '+49 1' })).rejects.toThrow();
    await expect(notifications.registerPushToken(patientId, 'late-push-token')).rejects.toThrow();
    const user = await prisma.user.findUniqueOrThrow({ where: { id: patientId } });
    expect(user.firstName).toBe('Deleted');
    expect(user.phone).toBeNull();
    expect(user.pushToken).toBeNull();
    const rt = await prisma.rapidTest.findUniqueOrThrow({ where: { id: rapidTestId } });
    expect(rt.identityCard1Url).toBeNull();
  });

  it('a late payment webhook cannot complete the cancelled payment', async () => {
    await moduleFixture.get(MobilePaymentService).markPaymentCompletedFromStripeIntent(pendingIntentId);
    const p = await prisma.payment.findUniqueOrThrow({ where: { id: pendingPaymentId } });
    expect(p.status).toBe('CANCELLED');
    expect(p.completedAt).toBeNull();
  });

  it('rejects registration with an email in the deleted.invalid domain', async () => {
    const res = await post('register-account', null, {
      email: `someone-${runId}@deleted.invalid`,
      password: 'Another-Synth-1!',
      firstname: 'X',
      lastname: 'Y',
    });
    expect(res.body.success).toBe(false);
    expect(await prisma.user.count({ where: { email: `someone-${runId}@deleted.invalid` } })).toBe(0);
  });

  it('rejects a token carrying the new tokenVersion too (deleted user)', async () => {
    const res = await post('get-user-data', tokenFor(patientId, patientEmail, 1));
    expect(res.status).toBe(401);
  });

  it('login with the old email fails', async () => {
    const res = await post('login', null, { user: patientEmail, pw: PASSWORD });
    expect(res.body.success).toBe(false);
    expect(res.body.token).toBeUndefined();
  });

  it('login with the anonymised email fails', async () => {
    const tomb = await prisma.user.findUniqueOrThrow({ where: { id: patientId } });
    const res = await post('login', null, { user: tomb.email, pw: PASSWORD });
    expect(res.body.success).toBe(false);
  });

  it('password reset and verification tokens no longer work for the deleted user', async () => {
    // Even if a token hash were (re)set on the row, deleted users are excluded.
    await prisma.user.update({
      where: { id: patientId },
      data: {
        passwordResetTokenHash: createHash('sha256').update('raw-reset').digest('hex'),
        passwordResetExpiresAt: new Date(Date.now() + 3600_000),
        emailVerificationTokenHash: createHash('sha256').update('raw-verify').digest('hex'),
        emailVerificationExpiresAt: new Date(Date.now() + 3600_000),
      },
    });
    const reset = await post('reset-password', null, { token: 'raw-reset', password: 'New-Synthetic-1!' });
    expect(reset.body.success).toBe(false);
    const verify = await post('verify-email', null, { token: 'raw-verify' });
    expect(verify.body.success).toBe(false);
    const user = await prisma.user.findUnique({ where: { id: patientId } });
    expect(user?.emailVerified).toBe(false);
    expect(await bcrypt.compare('New-Synthetic-1!', user!.password)).toBe(false);
  });

  it('the old email can register a new, separate account', async () => {
    const res = await post('register-account', null, {
      email: patientEmail,
      password: 'Another-Synth-1!',
      firstname: 'New',
      lastname: 'Account',
    });
    expect(res.body.success).toBe(true);
    const fresh = await prisma.user.findUnique({ where: { email: patientEmail } });
    expect(fresh?.id).not.toBe(patientId);
    expect(await prisma.rapidTest.count({ where: { userId: fresh!.id } })).toBe(0);
  });

  it('is throttled like login (429 after 5 calls per minute)', async () => {
    const token = tokenFor(throttleUserId, 'synthetic@example.test');
    const statuses: number[] = [];
    for (let i = 0; i < 6; i++) {
      const res = await post('delete-account', token, { password: 'wrong-password' });
      statuses.push(res.status);
    }
    expect(statuses).toContain(429);
  });
});

/** Doctor accounts, running consults and double submits. Own app instance, so its own throttle budget. */
describe('Delete account: doctors and concurrency (e2e)', () => {
  let app: INestApplication;
  let moduleFixture: TestingModule;
  let prisma: PrismaService;
  let jwt: JwtService;
  let originalCwd: string;
  let tmpRoot: string;

  const runId = `d${Date.now().toString(36)}`;
  const doctorUserId = `del-e2e-doc2-${runId}`;
  const doctorEmail = `del-e2e-doc2-${runId}@example.test`;
  const doctorProfileId = `del-e2e-doc2-profile-${runId}`;
  const patientId = `del-e2e-pat2-${runId}`;
  const racerId = `del-e2e-racer-${runId}`;
  let runningAppointmentId: string;
  let patientNotificationId: string;

  const post = (endpoint: string, token: string, body: Record<string, unknown> = {}) =>
    request(app.getHttpServer()).post(`${API}/${endpoint}`).set('Authorization', `Bearer ${token}`).send(body);

  beforeAll(async () => {
    process.env.JWT_SECRET = TEST_JWT_SECRET;
    originalCwd = process.cwd();
    tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'hdx-delete-e2e-'));
    process.chdir(tmpRoot);
    moduleFixture = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleFixture.createNestApplication({ rawBody: true });
    bootstrapTestApp(app);
    await app.init();
    prisma = moduleFixture.get(PrismaService);
    jwt = moduleFixture.get(JwtService);
    const hash = await bcrypt.hash(PASSWORD, 10);

    await prisma.user.create({
      data: {
        id: doctorUserId,
        email: doctorEmail,
        password: hash,
        firstName: 'Synth',
        lastName: 'DoctorTwo',
        role: 'DOCTOR',
        address: 'Synthetic clinic 1',
        doctorProfile: {
          create: {
            id: doctorProfileId,
            specialization: 'Allgemeinmedizin',
            bio: 'Synthetic bio',
            availability: { create: { dayOfWeek: 1, startTime: '09:00', endTime: '12:00' } },
          },
        },
      },
    });
    await prisma.user.create({
      data: { id: patientId, email: `${patientId}@example.test`, password: hash, firstName: 'Synth', lastName: 'PatTwo' },
    });
    await prisma.user.create({
      data: { id: racerId, email: `${racerId}@example.test`, password: hash, firstName: 'Synth', lastName: 'Racer' },
    });
    // Started 10 minutes ago, 30 minutes long: running now.
    const running = await prisma.appointment.create({
      data: {
        patientId,
        doctorId: doctorProfileId,
        scheduledAt: new Date(Date.now() - 10 * 60_000),
        durationMin: 30,
        status: 'CONFIRMED',
      },
    });
    runningAppointmentId = running.id;
    // Patient inbox: a notification that names the doctor.
    const pn = await prisma.notification.create({
      data: {
        userId: patientId,
        type: 'APPOINTMENT_CONFIRMED',
        title: 'Termin bestätigt',
        message: 'Ihr Online-Termin mit Dr. Synth DoctorTwo wurde bestätigt.',
        data: JSON.stringify({ appointmentId: running.id }),
      },
    });
    patientNotificationId = pn.id;
  });

  afterAll(async () => {
    await app.close();
    process.chdir(originalCwd);
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  });

  it('refuses a doctor while a consult is running', async () => {
    const res = await post('delete-account', jwt.sign({ sub: doctorUserId, email: doctorEmail, tv: 0 }), {
      password: PASSWORD,
      lang: 'en',
    });
    expect(res.body.success).toBe(false);
    expect(res.body.error).toMatch(/contact support/i);
    const doctor = await prisma.user.findUnique({ where: { id: doctorUserId } });
    expect(doctor?.deletedAt).toBeNull();
  });

  it('deletes a doctor without open appointments and deactivates the profile', async () => {
    await prisma.appointment.update({ where: { id: runningAppointmentId }, data: { status: 'COMPLETED' } });
    const res = await post('delete-account', jwt.sign({ sub: doctorUserId, email: doctorEmail, tv: 0 }), {
      password: PASSWORD,
    });
    expect(res.body).toEqual({ success: true });

    const doctor = await prisma.user.findUnique({ where: { id: doctorUserId }, include: { doctorProfile: true } });
    expect(doctor?.email).toMatch(new RegExp(`^deleted-${doctorUserId}-[0-9a-f]{12}@deleted\\.invalid$`));
    expect(doctor?.address).toBeNull();
    expect(doctor?.deletedAt).toBeInstanceOf(Date);
    expect(doctor?.doctorProfile?.isActive).toBe(false);
    expect(doctor?.doctorProfile?.bio).toBeNull();
    expect(await prisma.doctorAvailability.count({ where: { doctorId: doctorProfileId } })).toBe(0);
    // The patient's appointment record stays linked to the (inactive) doctor profile.
    const appt = await prisma.appointment.findUnique({ where: { id: runningAppointmentId } });
    expect(appt?.doctorId).toBe(doctorProfileId);
    expect(appt?.status).toBe('COMPLETED');
    // The patient's notification no longer names the deleted doctor.
    const pn = await prisma.notification.findUniqueOrThrow({ where: { id: patientNotificationId } });
    expect(pn.message).toBe('Ein Termin wurde bestätigt.');
    expect(pn.message).not.toMatch(/Synth|DoctorTwo/);
  });

  it('cannot book with a deleted doctor, and RolesGuard rejects the deleted user', async () => {
    const patientToken = jwt.sign({ sub: patientId, email: 'synthetic@example.test', tv: 0 });
    const res = await post('book-appointment', patientToken, {
      doctorId: doctorProfileId,
      appointmentTime: new Date(Date.now() + 96 * 3600_000).toISOString(),
      type: 'online',
    });
    expect(res.body.success).toBe(false);
    expect(await prisma.appointment.count({ where: { doctorId: doctorProfileId, status: 'CONFIRMED' } })).toBe(0);

    const guard = new RolesGuard({ getAllAndOverride: () => ['DOCTOR'] } as never, prisma);
    const ctx = {
      getHandler: () => undefined,
      getClass: () => undefined,
      switchToHttp: () => ({ getRequest: () => ({ user: { sub: doctorUserId } }) }),
    };
    await expect(guard.canActivate(ctx as never)).rejects.toThrow('Insufficient permissions');
  });

  it('a booking racing a doctor deletion never leaves an appointment with a deleted doctor', async () => {
    const raceDoctorUserId = `del-e2e-racedoc-${runId}`;
    const raceProfileId = `del-e2e-racedoc-profile-${runId}`;
    const raceEmail = `${raceDoctorUserId}@example.test`;
    await prisma.user.create({
      data: {
        id: raceDoctorUserId,
        email: raceEmail,
        password: await bcrypt.hash(PASSWORD, 10),
        firstName: 'Synth',
        lastName: 'RaceDoc',
        role: 'DOCTOR',
        doctorProfile: { create: { id: raceProfileId, specialization: 'Allgemeinmedizin' } },
      },
    });
    const bookerToken = jwt.sign({ sub: patientId, email: 'synthetic@example.test', tv: 0 });
    const [del, book] = await Promise.all([
      post('delete-account', jwt.sign({ sub: raceDoctorUserId, email: raceEmail, tv: 0 }), { password: PASSWORD }),
      post('book-appointment', bookerToken, {
        doctorId: raceProfileId,
        appointmentTime: new Date(Date.now() + 120 * 3600_000).toISOString(),
        type: 'online',
      }),
    ]);
    const doctor = await prisma.user.findUniqueOrThrow({ where: { id: raceDoctorUserId } });
    const open = await prisma.appointment.count({
      where: { doctorId: raceProfileId, status: { in: ['PENDING', 'CONFIRMED'] } },
    });
    // Exactly one side wins: either the doctor is deleted and nothing is booked,
    // or the booking exists and the deletion was refused.
    if (doctor.deletedAt) {
      expect(del.body.success).toBe(true);
      expect(open).toBe(0);
      expect(book.body.success).toBe(false);
    } else {
      expect(book.body.success).toBe(true);
      expect(open).toBe(1);
      expect(del.body.success).toBe(false);
    }
  });

  it('a double submit deletes once and writes one audit entry', async () => {
    const token = jwt.sign({ sub: racerId, email: 'synthetic@example.test', tv: 0 });
    const [a, b] = await Promise.all([
      post('delete-account', token, { password: PASSWORD }),
      post('delete-account', token, { password: PASSWORD }),
    ]);
    const successes = [a, b].filter((r) => r.body?.success === true).length;
    expect(successes).toBe(1);
    const user = await prisma.user.findUnique({ where: { id: racerId } });
    expect(user?.tokenVersion).toBe(1);
    expect(
      await prisma.auditLog.count({
        where: { userId: racerId, action: 'DELETE', entityType: 'USER', description: 'Account deleted in app (anonymised)' },
      }),
    ).toBe(1);
  });
});

/** Durable file deletion, re-auth lockout and media replacement rules. Own app instance (own throttle budget). */
describe('Delete account: file durability, lockout, media rules (e2e)', () => {
  let app: INestApplication;
  let moduleFixture: TestingModule;
  let prisma: PrismaService;
  let jwt: JwtService;
  let originalCwd: string;
  let tmpRoot: string;
  let hash: string;
  let kitId: string;
  const runId = `f${Date.now().toString(36)}`;

  const post = (endpoint: string, token: string, body: Record<string, unknown> = {}) =>
    request(app.getHttpServer()).post(`${API}/${endpoint}`).set('Authorization', `Bearer ${token}`).send(body);
  const abs = (rel: string) => path.join(tmpRoot, 'uploads', rel);

  async function makeUser(suffix: string) {
    const id = `del-e2e-${suffix}-${runId}`;
    await prisma.user.create({
      data: { id, email: `${id}@example.test`, password: hash, firstName: 'Synth', lastName: suffix },
    });
    return { id, token: jwt.sign({ sub: id, email: 'synthetic@example.test', tv: 0 }) };
  }

  async function makeTest(userId: string, data: Record<string, unknown> = {}) {
    return prisma.rapidTest.create({
      data: { userId, testKitId: kitId, testTypeId: 'covid-19', testDate: new Date(), status: 'PENDING', ...data },
    });
  }

  beforeAll(async () => {
    process.env.JWT_SECRET = TEST_JWT_SECRET;
    originalCwd = process.cwd();
    tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'hdx-delete-e2e-'));
    process.chdir(tmpRoot);
    moduleFixture = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleFixture.createNestApplication({ rawBody: true });
    bootstrapTestApp(app);
    await app.init();
    prisma = moduleFixture.get(PrismaService);
    jwt = moduleFixture.get(JwtService);
    hash = await bcrypt.hash(PASSWORD, 10);
    const kit = await prisma.testKit.create({
      data: {
        serialNumber: `DEL-E2E-${runId}`,
        type: 'COVID_19',
        manufacturer: 'Synthetic',
        model: 'E2E',
        batchNumber: `B-${runId}`,
        expirationDate: new Date(Date.now() + 365 * 86400_000),
      },
    });
    kitId = kit.id;
  });

  afterAll(async () => {
    jest.restoreAllMocks();
    await app.close();
    process.chdir(originalCwd);
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  });

  it('a failing unlink leaves a pending record; a later retry clears it', async () => {
    const u = await makeUser('fsfail');
    const rel = `identification/identification_${runId}-fail.png`;
    fs.mkdirSync(path.dirname(abs(rel)), { recursive: true });
    fs.writeFileSync(abs(rel), Buffer.from('synthetic-bytes'));
    await makeTest(u.id, { identityCard1Url: rel });

    const realUnlink = fs.promises.unlink;
    const spy = jest.spyOn(fs.promises, 'unlink').mockImplementation(async () => {
      throw Object.assign(new Error('synthetic EACCES'), { code: 'EACCES' });
    });
    const res = await post('delete-account', u.token, { password: PASSWORD });
    spy.mockRestore();
    expect(fs.promises.unlink).toBe(realUnlink);

    // Data is anonymised, so the API still reports success.
    expect(res.body).toEqual({ success: true });
    expect(fs.existsSync(abs(rel))).toBe(true);
    const pending = await prisma.pendingFileDeletion.findMany({ where: { objectPath: rel } });
    expect(pending).toHaveLength(1);
    expect(pending[0].attempts).toBe(1);
    expect(pending[0].lastError).toBe('EACCES');
    expect(pending[0].reason).toBe('ACCOUNT_DELETED');

    const result = await moduleFixture.get(PendingFileDeletionService).process([pending[0].id]);
    expect(result.deleted).toBe(1);
    expect(fs.existsSync(abs(rel))).toBe(false);
    expect(await prisma.pendingFileDeletion.count({ where: { objectPath: rel } })).toBe(0);
  });

  it('locks delete-account after 10 failed re-authentications in 24 h', async () => {
    const u = await makeUser('lockout');
    await prisma.auditLog.createMany({
      data: Array.from({ length: 10 }, () => ({
        userId: u.id,
        action: 'DELETE' as const,
        entityType: 'USER' as const,
        entityId: u.id,
        description: REAUTH_FAILED_MARKER,
      })),
    });
    const res = await post('delete-account', u.token, { password: PASSWORD, lang: 'en' });
    expect(res.body.success).toBe(false);
    expect(res.body.error).toMatch(/too many failed attempts/i);
    const user = await prisma.user.findUniqueOrThrow({ where: { id: u.id } });
    expect(user.deletedAt).toBeNull();
  });

  it('media can be replaced only before the test is completed or certified', async () => {
    const u = await makeUser('media');
    const mobileTests = moduleFixture.get(MobileTestService);
    const rt = await makeTest(u.id);
    expect(await mobileTests.attachIdentificationPhoto(u.id, rt.id, 'identification_a.png', 'front')).toEqual({
      previous: null,
      pendingDeletionIds: [],
    });
    const replaced = await mobileTests.attachIdentificationPhoto(u.id, rt.id, 'identification_b.png', 'front');
    expect(replaced.previous).toBe('identification/identification_a.png');
    // The replaced file is queued durably in the same transaction.
    expect(replaced.pendingDeletionIds).toHaveLength(1);
    const queued = await prisma.pendingFileDeletion.findUniqueOrThrow({ where: { id: replaced.pendingDeletionIds[0] } });
    expect(queued).toMatchObject({ objectPath: 'identification/identification_a.png', reason: 'MEDIA_REPLACED' });
    await prisma.pendingFileDeletion.delete({ where: { id: queued.id } });
    await prisma.rapidTest.update({ where: { id: rt.id }, data: { status: 'COMPLETED' } });
    await expect(
      mobileTests.attachIdentificationPhoto(u.id, rt.id, 'identification_c.png', 'front'),
    ).rejects.toThrow('Rapid test media cannot be replaced');
    // First attach of an empty column is still allowed on a completed test.
    expect((await mobileTests.attachIdentificationPhoto(u.id, rt.id, 'identification_back.png', 'back')).previous).toBeNull();
    const after = await prisma.rapidTest.findUniqueOrThrow({ where: { id: rt.id } });
    expect(after.identityCard1Url).toBe('identification/identification_b.png');
    expect(after.identityCard2Url).toBe('identification/identification_back.png');
    // Another user's test is refused.
    const other = await makeUser('media-other');
    await expect(
      mobileTests.attachPhoto(other.id, rt.id, 'photos_x.png'),
    ).rejects.toThrow('Rapid test not found');
  });
});

/**
 * Review round 2: in-flight writers, attach/delete race, queue backoff and
 * parking, atomic lockout, many appointments. Own app instance.
 */
describe('Delete account: in-flight writers, queue, lockout (e2e)', () => {
  let app: INestApplication;
  let moduleFixture: TestingModule;
  let prisma: PrismaService;
  let jwt: JwtService;
  let deletion: AccountDeletionService;
  let queue: PendingFileDeletionService;
  let originalCwd: string;
  let tmpRoot: string;
  let hash: string;
  let kitId: string;
  const runId = `r${Date.now().toString(36)}`;
  const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(64)]);
  const abs = (rel: string) => path.join(tmpRoot, 'uploads', rel);
  const files = (folder: string) => {
    const dir = path.join(tmpRoot, 'uploads', folder);
    return fs.existsSync(dir) ? fs.readdirSync(dir) : [];
  };

  async function makeUser(suffix: string, role: 'USER' | 'DOCTOR' = 'USER') {
    const id = `del-e2e-${suffix}-${runId}`;
    await prisma.user.create({
      data: { id, email: `${id}@example.test`, password: hash, firstName: 'Synth', lastName: suffix, role },
    });
    return { id, token: jwt.sign({ sub: id, email: 'synthetic@example.test', tv: 0 }) };
  }
  async function makeDoctor(suffix: string) {
    const u = await makeUser(suffix, 'DOCTOR');
    const profile = await prisma.doctorProfile.create({
      data: { userId: u.id, specialization: 'Synthetic', isActive: true },
    });
    return { ...u, profileId: profile.id };
  }
  async function makeTest(userId: string, data: Record<string, unknown> = {}) {
    return prisma.rapidTest.create({
      data: { userId, testKitId: kitId, testTypeId: 'covid-19', testDate: new Date(), status: 'PENDING', ...data },
    });
  }
  const markDeleted = (id: string) => prisma.user.update({ where: { id }, data: { deletedAt: new Date() } });

  beforeAll(async () => {
    process.env.JWT_SECRET = TEST_JWT_SECRET;
    originalCwd = process.cwd();
    tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'hdx-delete-r2-e2e-'));
    process.chdir(tmpRoot);
    moduleFixture = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleFixture.createNestApplication({ rawBody: true });
    bootstrapTestApp(app);
    await app.init();
    prisma = moduleFixture.get(PrismaService);
    jwt = moduleFixture.get(JwtService);
    deletion = moduleFixture.get(AccountDeletionService);
    queue = moduleFixture.get(PendingFileDeletionService);
    hash = await bcrypt.hash(PASSWORD, 10);
    const kit = await prisma.testKit.create({
      data: {
        serialNumber: `DEL-R2-${runId}`,
        type: 'COVID_19',
        manufacturer: 'Synthetic',
        model: 'E2E',
        batchNumber: `B-${runId}`,
        expirationDate: new Date(Date.now() + 365 * 86400_000),
      },
    });
    kitId = kit.id;
  });

  afterAll(async () => {
    jest.restoreAllMocks();
    delete process.env.UPLOADS_SHARED;
    await app.close();
    process.chdir(originalCwd);
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  });

  it('attach racing a deletion never leaves an unreferenced file', async () => {
    for (let i = 0; i < 6; i++) {
      const u = await makeUser(`race${i}`);
      const rt = await makeTest(u.id);
      const before = files('identification').length;
      const upload = request(app.getHttpServer())
        .post(`${API}/add-identification-photo`)
        .set('Authorization', `Bearer ${u.token}`)
        .field('type', 'front')
        .field('rapidTestId', rt.id)
        .attach('media', PNG, { filename: 'i.png', contentType: 'image/png' });
      const [up, del] = await Promise.all([upload.then((r) => r), deletion.deleteAccount(u.id, PASSWORD)]);
      expect(del.deletedAt).toBeInstanceOf(Date);
      const after = await prisma.rapidTest.findUniqueOrThrow({ where: { id: rt.id } });
      // Either outcome is fine; what matters: no reference and no file left.
      expect(after.identityCard1Url).toBeNull();
      expect(files('identification').length).toBe(before);
      if (up.body.success === true) {
        expect(await prisma.pendingFileDeletion.count({ where: { objectPath: `identification/${up.body.objectName}` } })).toBe(0);
      }
    }
  });

  it('refuses in-flight writers once the account is deleted', async () => {
    const u = await makeUser('writers');
    const rt = await makeTest(u.id, { status: 'COMPLETED', result: 'POSITIVE' });
    await markDeleted(u.id);
    const before = files('certificates').length;

    await expect(moduleFixture.get(MobileCertificateService).issueForRapidTest(rt.id)).rejects.toThrow(
      'User account is not active',
    );
    expect(await prisma.certificate.count({ where: { rapidTestId: rt.id } })).toBe(0);
    expect(files('certificates').length).toBe(before);

    await expect(
      moduleFixture.get(QuestionnaireService).saveDraft({ userId: u.id, role: 'patient', moduleId: 'any', answers: {} }),
    ).rejects.toThrow('User account is not active');
    await expect(
      moduleFixture.get(QuestionnaireService).submit({ userId: u.id, role: 'patient', moduleId: 'any', answers: {} }),
    ).rejects.toThrow('User account is not active');
    await expect(moduleFixture.get(MobilePaymentService).createPayment(u.id, {})).rejects.toThrow(
      'User account is not active',
    );
    await expect(moduleFixture.get(MobileTestService).createPendingTest(u.id, 'covid-19')).rejects.toThrow(
      'User account is not active',
    );
    const cube = await moduleFixture.get(CubeService).submitCubeData(u.id, {
      testTypeId: 'covid-19',
      result: 'NEGATIVE',
      resultData: [{ class: 'NEGATIVE' }],
    } as never);
    expect(cube.success).toBe(false);
    expect(await prisma.rapidTest.count({ where: { userId: u.id } })).toBe(1);
    expect(await prisma.payment.count({ where: { userId: u.id } })).toBe(0);
    expect(await prisma.questionnaireSubmission.count({ where: { userId: u.id } })).toBe(0);
  });

  it('a cancellation writes no notification into a deleted account and none by a deleted canceller', async () => {
    const p = await makeUser('cancel-p');
    const d = await makeDoctor('cancel-d');
    const appts = moduleFixture.get(AppointmentService);
    const mk = () =>
      prisma.appointment.create({
        data: { patientId: p.id, doctorId: d.profileId, scheduledAt: new Date(Date.now() + 3 * 86400_000), type: 'ONLINE', status: 'CONFIRMED' },
      });
    const a1 = await mk();
    await markDeleted(p.id);
    await appts.cancelAppointment(a1.id, d.id, 'DOCTOR', 'Synthetic free text');
    expect(await prisma.notification.count({ where: { userId: p.id } })).toBe(0);
    const a2 = await mk();
    await expect(appts.cancelAppointment(a2.id, p.id, 'PATIENT', 'x')).rejects.toThrow('User account is not active');
    expect((await prisma.appointment.findUniqueOrThrow({ where: { id: a2.id } })).status).toBe('CONFIRMED');
  });

  it('booking a taken slot creates no Daily room; the video token path never re-writes rooms of deleted users', async () => {
    const p = await makeUser('room-p');
    const d = await makeDoctor('room-d');
    const video = moduleFixture.get(VideoService);
    jest.spyOn(video, 'isConfigured').mockReturnValue(true);
    const createRoom = jest.spyOn(video, 'createRoom').mockResolvedValue({ roomName: 'synthetic', roomUrl: 'https://example.test/r' });
    const ensureRoom = jest.spyOn(video, 'ensureRoom').mockResolvedValue({ roomName: 'synthetic', roomUrl: 'https://example.test/r' });
    const when = new Date(Date.now() + 5 * 86400_000);
    await prisma.appointment.create({
      data: { patientId: p.id, doctorId: d.profileId, scheduledAt: when, type: 'ONLINE', status: 'CONFIRMED' },
    });
    const appts = moduleFixture.get(AppointmentService);
    await expect(
      appts.bookAppointment({ patientId: p.id, doctorId: d.profileId, appointmentTime: when, type: 'ONLINE' }),
    ).rejects.toThrow('Selected slot is no longer available');
    expect(createRoom).not.toHaveBeenCalled();

    const now = await prisma.appointment.create({
      data: { patientId: p.id, doctorId: d.profileId, scheduledAt: new Date(), type: 'ONLINE', status: 'CONFIRMED' },
    });
    await markDeleted(p.id);
    await expect(appts.getVideoCallToken(now.id, d.id, 'DOCTOR')).rejects.toThrow('Appointment is no longer available');
    expect(ensureRoom).not.toHaveBeenCalled();
    const after = await prisma.appointment.findUniqueOrThrow({ where: { id: now.id } });
    expect(after.videoRoomName).toBeNull();
    jest.restoreAllMocks();
  });

  it('the Stripe metadata path cannot complete a payment cancelled after it was read', async () => {
    const u = await makeUser('stripe');
    const payment = await prisma.payment.create({
      data: { userId: u.id, amount: 10, currency: 'EUR', method: 'CREDIT_CARD', status: 'CANCELLED', failureReason: 'ACCOUNT_DELETED' },
    });
    const stripe = moduleFixture.get(StripeService);
    jest.spyOn(stripe, 'getPaymentIntent').mockResolvedValue({ metadata: { paymentId: payment.id } } as never);
    // Stale read: the payment looked PENDING when the webhook read it.
    jest.spyOn(prisma.payment, 'findUnique').mockResolvedValueOnce({ ...payment, status: 'PENDING' } as never);
    await moduleFixture.get(MobilePaymentService).markPaymentCompletedFromStripeIntent(`pi_synthetic_${runId}`);
    const after = await prisma.payment.findUniqueOrThrow({ where: { id: payment.id } });
    expect(after.status).toBe('CANCELLED');
    expect(after.stripePaymentIntentId).toBeNull();

    const open = await prisma.payment.create({
      data: { userId: u.id, amount: 10, currency: 'EUR', method: 'CREDIT_CARD', status: 'PENDING' },
    });
    jest.spyOn(stripe, 'getPaymentIntent').mockResolvedValue({ metadata: { paymentId: open.id } } as never);
    await moduleFixture.get(MobilePaymentService).markPaymentCompletedFromStripeIntent(`pi_synthetic2_${runId}`);
    const done = await prisma.payment.findUniqueOrThrow({ where: { id: open.id } });
    expect(done.status).toBe('COMPLETED');
    expect(done.stripePaymentIntentId).toBe(`pi_synthetic2_${runId}`);
    jest.restoreAllMocks();
  });

  it('counts re-auth failures atomically, fails closed, and a password reset clears the lockout', async () => {
    const u = await makeUser('atomic');
    const results = await Promise.allSettled(
      Array.from({ length: 14 }, () => deletion.deleteAccount(u.id, 'wrong-password', 'en')),
    );
    const messages = results.map((r) => (r.status === 'rejected' ? String((r.reason as Error).message) : 'ok'));
    expect(messages.filter((m) => /incorrect|wrong/i.test(m))).toHaveLength(10);
    expect(messages.filter((m) => /too many failed attempts/i.test(m))).toHaveLength(4);
    expect(await prisma.auditLog.count({ where: { userId: u.id, description: REAUTH_FAILED_MARKER } })).toBe(10);
    // Even the correct password is refused while locked.
    await expect(deletion.deleteAccount(u.id, PASSWORD, 'en')).rejects.toThrow(/too many failed attempts/i);

    // Password reset ends the lockout.
    const rawToken = `synthetic-reset-${runId}`;
    await prisma.user.update({
      where: { id: u.id },
      data: {
        passwordResetTokenHash: createHash('sha256').update(rawToken).digest('hex'),
        passwordResetExpiresAt: new Date(Date.now() + 3600_000),
      },
    });
    await moduleFixture.get(AuthService).resetPassword(rawToken, PASSWORD);
    expect(await prisma.auditLog.count({ where: { userId: u.id, description: REAUTH_RESET_MARKER } })).toBe(1);

    // Fail closed when the failure record cannot be written.
    const spy = jest.spyOn(prisma, '$transaction').mockRejectedValueOnce(new Error('synthetic audit outage'));
    await expect(deletion.deleteAccount(u.id, PASSWORD, 'en')).rejects.toThrow(/too many failed attempts/i);
    spy.mockRestore();
    expect((await prisma.user.findUniqueOrThrow({ where: { id: u.id } })).deletedAt).toBeNull();

    const ok = await deletion.deleteAccount(u.id, PASSWORD, 'en');
    expect(ok.deletedAt).toBeInstanceOf(Date);
    // The successful attempt's reservation is kept, marked consumed: still 10 failures.
    expect(await prisma.auditLog.count({ where: { userId: u.id, description: REAUTH_FAILED_MARKER } })).toBe(10);
    expect(await prisma.auditLog.count({ where: { userId: u.id, description: REAUTH_CONSUMED_MARKER } })).toBe(1);
  });

  it('deletes a patient with many appointments within the transaction budget and scrubs every notification', async () => {
    const p = await makeUser('many-p');
    const d = await makeDoctor('many-d');
    const base = Date.now() - 400 * 86400_000;
    const appointments = await prisma.appointment.createManyAndReturn({
      data: Array.from({ length: 1200 }, (_, i) => ({
        patientId: p.id,
        doctorId: d.profileId,
        scheduledAt: new Date(base + i * 3600_000),
        type: 'ONLINE' as const,
        status: 'COMPLETED' as const,
      })),
      select: { id: true },
    });
    await prisma.notification.createMany({
      data: appointments.map((a, i) => ({
        userId: d.id,
        type: 'APPOINTMENT_CANCELLED' as const,
        title: 'Termin storniert',
        message: `Synth many-p hat den Termin storniert. Nachricht: synthetic ${i}`,
        data: i % 2 ? JSON.stringify({ appointmentId: a.id, message: 'synthetic' }) : `{"message":"x", "appointmentId" : "${a.id}"}`,
      })),
    });
    // A notification with malformed data must not abort the deletion.
    await prisma.notification.create({
      data: { userId: d.id, type: 'SYSTEM_UPDATE', title: 't', message: 'unrelated', data: '{not json' },
    });

    const started = Date.now();
    const res = await deletion.deleteAccount(p.id, PASSWORD);
    expect(res.deletedAt).toBeInstanceOf(Date);
    expect(Date.now() - started).toBeLessThan(30_000);
    const left = await prisma.notification.findMany({
      where: { userId: d.id, type: 'APPOINTMENT_CANCELLED' },
      select: { message: true, data: true },
    });
    expect(left).toHaveLength(1200);
    expect(left.every((n) => n.message === 'Ein Termin wurde storniert.')).toBe(true);
    expect(left.every((n) => !/synthetic|many-p/.test(n.data ?? ''))).toBe(true);
    expect(JSON.parse(left[0].data!)).toEqual({ appointmentId: expect.any(String) });
  });

  describe('PendingFileDeletion queue', () => {
    const make = (objectPath: string, data: Record<string, unknown> = {}) =>
      prisma.pendingFileDeletion.create({
        data: { objectPath, reason: 'ACCOUNT_DELETED', instanceId: queue.instanceId, ...data },
      });
    const seed = (name: string) => {
      const rel = `videos/videos_${runId}-${name}.mp4`;
      fs.mkdirSync(path.dirname(abs(rel)), { recursive: true });
      fs.writeFileSync(abs(rel), Buffer.from('synthetic'));
      return rel;
    };

    it('process() without ids handles due rows, skips rows in backoff and parks invalid paths', async () => {
      const due = await make(seed('due'));
      const later = await make(seed('later'), { attempts: 2, nextAttemptAt: new Date(Date.now() + 3600_000) });
      const invalid = await make('../../etc/passwd');
      const photo = await make(`photos/photos_${runId}.png`); // retained folder: invalid for this reason

      const result = await queue.process(undefined, { limit: 1000 });
      expect(result.parked).toBeGreaterThanOrEqual(2);
      expect(await prisma.pendingFileDeletion.findUnique({ where: { id: due.id } })).toBeNull();
      expect(fs.existsSync(abs(due.objectPath))).toBe(false);
      expect(await prisma.pendingFileDeletion.findUniqueOrThrow({ where: { id: later.id } })).toMatchObject({
        status: 'PENDING',
        attempts: 2,
      });
      expect(fs.existsSync(abs(later.objectPath))).toBe(true);
      for (const id of [invalid.id, photo.id]) {
        expect((await prisma.pendingFileDeletion.findUniqueOrThrow({ where: { id } })).status).toBe('PARKED');
      }
      // Parked rows are never retried.
      await queue.process(undefined, { limit: 1000 });
      expect((await prisma.pendingFileDeletion.findUniqueOrThrow({ where: { id: invalid.id } })).attempts).toBe(1);
    });

    it('backs off exponentially, orders by attempts, and parks after the cap', async () => {
      const rel = seed('backoff');
      const row = await make(rel, { attempts: PENDING_MAX_ATTEMPTS - 3 });
      const fresh = await make(seed('fresh'));
      const spy = jest.spyOn(fs.promises, 'unlink').mockImplementation(async () => {
        throw Object.assign(new Error('synthetic EBUSY'), { code: 'EBUSY' });
      });
      try {
        // Batch of one: the fresh row (fewer attempts) goes first.
        await queue.process(undefined, { limit: 1 });
        const f1 = await prisma.pendingFileDeletion.findUniqueOrThrow({ where: { id: fresh.id } });
        expect(f1.attempts).toBe(1);
        const r0 = await prisma.pendingFileDeletion.findUniqueOrThrow({ where: { id: row.id } });
        expect(r0.attempts).toBe(PENDING_MAX_ATTEMPTS - 3);

        await queue.process([row.id]);
        const r1 = await prisma.pendingFileDeletion.findUniqueOrThrow({ where: { id: row.id } });
        const delay1 = r1.nextAttemptAt.getTime() - Date.now();
        await queue.process([row.id]);
        const r2 = await prisma.pendingFileDeletion.findUniqueOrThrow({ where: { id: row.id } });
        const delay2 = r2.nextAttemptAt.getTime() - Date.now();
        expect(delay2).toBeGreaterThan(delay1 * 1.5);
        // Not due yet: a sweep leaves it alone.
        await queue.process(undefined, { limit: 1000 });
        expect((await prisma.pendingFileDeletion.findUniqueOrThrow({ where: { id: row.id } })).attempts).toBe(r2.attempts);
        await queue.process([row.id]);
        const parked = await prisma.pendingFileDeletion.findUniqueOrThrow({ where: { id: row.id } });
        expect(parked).toMatchObject({ status: 'PARKED', attempts: PENDING_MAX_ATTEMPTS, lastError: 'EBUSY' });
      } finally {
        spy.mockRestore();
      }
      await prisma.pendingFileDeletion.deleteMany({ where: { id: fresh.id } });
    });

    it('treats a missing file as done only on the queuing instance or with UPLOADS_SHARED', async () => {
      const foreign = await make(`videos/videos_${runId}-gone.mp4`, { instanceId: 'other-instance' });
      const own = await make(`videos/videos_${runId}-gone-own.mp4`);
      await queue.process([foreign.id, own.id]);
      // Another instance's row is not even claimed without a shared volume.
      expect(await prisma.pendingFileDeletion.findUniqueOrThrow({ where: { id: foreign.id } })).toMatchObject({ attempts: 0 });
      expect(await prisma.pendingFileDeletion.findUnique({ where: { id: own.id } })).toBeNull();
      process.env.UPLOADS_SHARED = 'true';
      try {
        await queue.process([foreign.id]);
      } finally {
        delete process.env.UPLOADS_SHARED;
      }
      expect(await prisma.pendingFileDeletion.findUnique({ where: { id: foreign.id } })).toBeNull();
    });

    it('a per-row error does not abort the batch', async () => {
      const a = await make(seed('row-a'));
      const b = await make(seed('row-b'));
      const real = moduleFixture.get(PendingFileDeletionService)['fileUploadService'].unlinkStoredPath;
      const fus = moduleFixture.get(PendingFileDeletionService)['fileUploadService'];
      const spy = jest.spyOn(fus, 'unlinkStoredPath').mockImplementation(async (rel: string, folders: string[]) => {
        if (rel === a.objectPath) throw Object.assign(new Error('synthetic'), { code: 'P2025' });
        return real.call(fus, rel, folders);
      });
      try {
        await queue.process([a.id, b.id]);
      } finally {
        spy.mockRestore();
      }
      expect(await prisma.pendingFileDeletion.findUnique({ where: { id: b.id } })).toBeNull();
      await prisma.pendingFileDeletion.deleteMany({ where: { id: a.id } });
    });

    it('two concurrent processors never handle the same row twice (SKIP LOCKED)', async () => {
      const rows = await Promise.all(Array.from({ length: 8 }, (_, i) => make(seed(`skip${i}`))));
      const ids = rows.map((r) => r.id);
      const [x, y] = await Promise.all([queue.process(ids), queue.process(ids)]);
      expect(x.deleted + y.deleted + x.missing + y.missing).toBe(8);
      expect(x.deleted + y.deleted).toBe(8);
      expect(await prisma.pendingFileDeletion.count({ where: { id: { in: ids } } })).toBe(0);
    });
  });
});

/** Review round 3: transaction client threading, foreign-instance rows, more writers. Own app instance. */
describe('Delete account: round 3 writers and queue (e2e)', () => {
  let app: INestApplication;
  let moduleFixture: TestingModule;
  let prisma: PrismaService;
  let queue: PendingFileDeletionService;
  let originalCwd: string;
  let tmpRoot: string;
  let hash: string;
  let kitId: string;
  const runId = `t${Date.now().toString(36)}`;
  const abs = (rel: string) => path.join(tmpRoot, 'uploads', rel);

  async function makeUser(suffix: string, role: 'USER' | 'DOCTOR' = 'USER') {
    const id = `del-e2e-${suffix}-${runId}`;
    await prisma.user.create({
      data: { id, email: `${id}@example.test`, password: hash, firstName: 'Synth', lastName: suffix, role },
    });
    return { id };
  }
  const markDeleted = (id: string) => prisma.user.update({ where: { id }, data: { deletedAt: new Date() } });
  const makePayment = (userId: string, status: 'PENDING' | 'CANCELLED') =>
    prisma.payment.create({ data: { userId, amount: 10, currency: 'EUR', method: 'CREDIT_CARD', status } });

  beforeAll(async () => {
    process.env.JWT_SECRET = TEST_JWT_SECRET;
    originalCwd = process.cwd();
    tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'hdx-delete-r3-e2e-'));
    process.chdir(tmpRoot);
    moduleFixture = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleFixture.createNestApplication({ rawBody: true });
    bootstrapTestApp(app);
    await app.init();
    prisma = moduleFixture.get(PrismaService);
    queue = moduleFixture.get(PendingFileDeletionService);
    hash = await bcrypt.hash(PASSWORD, 10);
    const kit = await prisma.testKit.create({
      data: {
        serialNumber: `DEL-R3-${runId}`,
        type: 'COVID_19',
        manufacturer: 'Synthetic',
        model: 'E2E',
        batchNumber: `B-${runId}`,
        expirationDate: new Date(Date.now() + 365 * 86400_000),
      },
    });
    kitId = kit.id;
  });

  afterAll(async () => {
    jest.restoreAllMocks();
    await app.close();
    process.chdir(originalCwd);
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  });

  it('8 concurrent questionnaire saves succeed with a pool of 3 connections (no query outside the lock transaction)', async () => {
    const base = process.env.DATABASE_URL!;
    const url = base + (base.includes('?') ? '&' : '?') + 'connection_limit=3&pool_timeout=20';
    const limited = new PrismaClient({ datasources: { db: { url } } });
    await limited.$connect();
    // The questionnaire catalogue is resolved from the backend directory.
    process.chdir(originalCwd);
    try {
      const svc = Object.create(moduleFixture.get(QuestionnaireService));
      svc.prisma = limited;
      const users = await Promise.all(Array.from({ length: 8 }, (_, i) => makeUser(`qpool${i}`)));
      const results = await Promise.allSettled(
        users.map((u) => svc.saveDraft({ userId: u.id, role: 'patient', moduleId: 'A', answers: {} })),
      );
      const failures = results.filter((r) => r.status === 'rejected').map((r) => String((r as PromiseRejectedResult).reason));
      expect(failures).toEqual([]);
      expect(await prisma.questionnaireSubmission.count({ where: { userId: { in: users.map((u) => u.id) } } })).toBe(8);
    } finally {
      process.chdir(tmpRoot);
      await limited.$disconnect();
    }
  });

  it('finalize-submission, notifications and availability are refused for a deleted account', async () => {
    const u = await makeUser('fin');
    const rt = await prisma.rapidTest.create({
      data: { userId: u.id, testKitId: kitId, testTypeId: 'covid-19', testDate: new Date(), status: 'PENDING' },
    });
    await markDeleted(u.id);
    await expect(moduleFixture.get(MobileTestService).finalizeSubmission(u.id, rt.id, true)).rejects.toThrow(
      'User account is not active',
    );
    expect((await prisma.rapidTest.findUniqueOrThrow({ where: { id: rt.id } })).status).toBe('PENDING');

    await moduleFixture.get(MobileNotificationService).notifyUser(u.id, {
      type: 'SYSTEM_UPDATE',
      title: 'Synthetic',
      message: 'Synthetic',
    });
    expect(await prisma.notification.count({ where: { userId: u.id } })).toBe(0);

    const d = await makeUser('avail', 'DOCTOR');
    const profile = await prisma.doctorProfile.create({ data: { userId: d.id, specialization: 'Synthetic', isActive: true } });
    const doctors = moduleFixture.get(DoctorService);
    await doctors.setAvailability(d.id, [{ dayOfWeek: 1, startTime: '09:00', endTime: '10:00' }]);
    expect(await prisma.doctorAvailability.count({ where: { doctorId: profile.id } })).toBe(1);
    await markDeleted(d.id);
    await expect(
      doctors.setAvailability(d.id, [{ dayOfWeek: 2, startTime: '09:00', endTime: '10:00' }]),
    ).rejects.toThrow('User account is not active');
    expect(await prisma.doctorAvailability.count({ where: { doctorId: profile.id } })).toBe(1);

    // An active user still gets the notification.
    const a = await makeUser('notify-ok');
    await moduleFixture.get(MobileNotificationService).notifyUser(a.id, { type: 'SYSTEM_UPDATE', title: 't', message: 'm' });
    expect(await prisma.notification.count({ where: { userId: a.id } })).toBe(1);
  });

  it('payment provider calls are refused for CANCELLED payments and deleted owners; reference writes are conditional', async () => {
    const payments = moduleFixture.get(MobilePaymentService);
    const stripe = moduleFixture.get(StripeService);
    const paypal = moduleFixture.get(PayPalService);
    const createIntent = jest.spyOn(stripe, 'createPaymentIntent').mockResolvedValue({
      clientSecret: 'cs_synthetic',
      paymentIntentId: `pi_r3_${runId}`,
    } as never);
    const createOrder = jest.spyOn(paypal, 'createOrder').mockResolvedValue({ orderId: `o_r3_${runId}`, approvalUrl: 'https://example.test' } as never);
    const capture = jest.spyOn(paypal, 'captureOrder').mockResolvedValue({} as never);
    try {
      const u = await makeUser('pay');
      const cancelled = await makePayment(u.id, 'CANCELLED');
      await expect(payments.createStripePaymentIntent(u.id, { paymentId: cancelled.id })).rejects.toThrow('Payment was cancelled');
      await expect(payments.createPayPalOrder(u.id, { paymentId: cancelled.id })).rejects.toThrow('Payment was cancelled');
      await expect(payments.capturePayPalOrder(u.id, cancelled.id, 'o_x')).rejects.toThrow('Payment was cancelled');

      const gone = await makeUser('pay-gone');
      const pending = await makePayment(gone.id, 'PENDING');
      await markDeleted(gone.id);
      await expect(payments.createStripePaymentIntent(gone.id, { paymentId: pending.id })).rejects.toThrow(
        'User account is not active',
      );
      await expect(payments.createPayPalOrder(gone.id, { paymentId: pending.id })).rejects.toThrow('User account is not active');
      await expect(payments.capturePayPalOrder(gone.id, pending.id, 'o_x')).rejects.toThrow('User account is not active');
      expect(createIntent).not.toHaveBeenCalled();
      expect(createOrder).not.toHaveBeenCalled();
      expect(capture).not.toHaveBeenCalled();

      // Cancelled between the check and the reference write: nothing stored.
      const racer = await makeUser('pay-race');
      const raced = await makePayment(racer.id, 'PENDING');
      createIntent.mockImplementationOnce(async () => {
        await prisma.payment.update({ where: { id: raced.id }, data: { status: 'CANCELLED' } });
        return { clientSecret: 'cs_synthetic', paymentIntentId: `pi_race_${runId}` } as never;
      });
      await expect(payments.createStripePaymentIntent(racer.id, { paymentId: raced.id })).rejects.toThrow(
        'Payment is no longer payable',
      );
      expect((await prisma.payment.findUniqueOrThrow({ where: { id: raced.id } })).stripePaymentIntentId).toBeNull();

      // Happy path still stores the reference.
      const ok = await makePayment(racer.id, 'PENDING');
      await payments.createPayPalOrder(racer.id, { paymentId: ok.id });
      expect((await prisma.payment.findUniqueOrThrow({ where: { id: ok.id } })).paypalOrderId).toBe(`o_r3_${runId}`);
    } finally {
      jest.restoreAllMocks();
    }
  });

  it('old rows of another instance: ALERT once per sweep, deleted if the file is here, otherwise left PENDING', async () => {
    const old = new Date(Date.now() - 25 * 3600_000);
    const here = `videos/videos_${runId}-foreign.mp4`;
    fs.mkdirSync(path.dirname(abs(here)), { recursive: true });
    fs.writeFileSync(abs(here), Buffer.from('synthetic'));
    const a = await prisma.pendingFileDeletion.create({
      data: { objectPath: here, reason: 'ACCOUNT_DELETED', instanceId: 'old-host', createdAt: old },
    });
    const b = await prisma.pendingFileDeletion.create({
      data: { objectPath: `videos/videos_${runId}-elsewhere.mp4`, reason: 'ACCOUNT_DELETED', instanceId: 'old-host', createdAt: old },
    });
    const young = await prisma.pendingFileDeletion.create({
      data: { objectPath: `videos/videos_${runId}-young.mp4`, reason: 'ACCOUNT_DELETED', instanceId: 'old-host' },
    });
    const errorSpy = jest.spyOn(queue['logger'], 'error');
    delete process.env.UPLOADS_SHARED;
    await queue.process(undefined, { limit: 1000 });
    const alerts = errorSpy.mock.calls.filter((c) => /ALERT \d+ pending file deletion\(s\) of other instances/.test(String(c[0])));
    expect(alerts).toHaveLength(1);
    expect(String(alerts[0][0])).not.toContain('videos/');
    errorSpy.mockRestore();

    expect(fs.existsSync(abs(here))).toBe(false);
    expect(await prisma.pendingFileDeletion.findUnique({ where: { id: a.id } })).toBeNull();
    const left = await prisma.pendingFileDeletion.findUniqueOrThrow({ where: { id: b.id } });
    expect(left).toMatchObject({ status: 'PENDING', attempts: 0, lastError: 'NOT_VISIBLE' });
    expect(left.nextAttemptAt.getTime()).toBeGreaterThan(Date.now() + 23 * 3600_000);
    expect(await prisma.pendingFileDeletion.findUniqueOrThrow({ where: { id: young.id } })).toMatchObject({
      attempts: 0,
      lastError: null,
    });
    await prisma.pendingFileDeletion.deleteMany({ where: { id: { in: [b.id, young.id] } } });
  });
});
