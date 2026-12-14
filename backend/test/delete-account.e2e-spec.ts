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
import { REAUTH_FAILED_MARKER } from '../src/services/account-deletion.service';
import { bootstrapTestApp } from './test-app';

const TEST_JWT_SECRET = process.env.JWT_SECRET || 'test-jwt-secret-for-e2e';
const API = '/gg-homedx-json/gg-api/v1';
const PASSWORD = 'Synthetic-Pass-123!';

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
      await prisma.auditLog.count({ where: { userId: racerId, action: 'DELETE', entityType: 'USER' } }),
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
    expect(await mobileTests.attachIdentificationPhoto(u.id, rt.id, 'identification_a.png', 'front')).toBeNull();
    expect(await mobileTests.attachIdentificationPhoto(u.id, rt.id, 'identification_b.png', 'front')).toBe(
      'identification/identification_a.png',
    );
    await prisma.rapidTest.update({ where: { id: rt.id }, data: { status: 'COMPLETED' } });
    await expect(
      mobileTests.attachIdentificationPhoto(u.id, rt.id, 'identification_c.png', 'front'),
    ).rejects.toThrow('Rapid test media cannot be replaced');
    // First attach of an empty column is still allowed on a completed test.
    expect(await mobileTests.attachIdentificationPhoto(u.id, rt.id, 'identification_back.png', 'back')).toBeNull();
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
