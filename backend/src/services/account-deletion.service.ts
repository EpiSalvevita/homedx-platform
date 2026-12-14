import { ConflictException, ForbiddenException, Injectable, Logger } from '@nestjs/common';
import * as bcrypt from 'bcrypt';
import { randomBytes } from 'crypto';
import { PrismaService } from './prisma.service';
import { PendingFileDeletionService } from './pending-file-deletion.service';
import { getAccountRetentionYears } from '../config/env.config';
import { isRetryableTxError } from '../utils/user-lock';
import {
  accountDeletionAlreadyDeletedMessage,
  accountDeletionDoctorAppointmentsMessage,
  accountDeletionLockedMessage,
  accountDeletionWrongPasswordMessage,
} from '../utils/account-deletion-messages';

/** Appointment states that still block a slot / expect a consult. */
const OPEN_APPOINTMENT_STATUSES = ['PENDING', 'CONFIRMED'] as const;

/** Look-back window so consults that have already started are included. */
const RUNNING_APPOINTMENT_LOOKBACK_MS = 24 * 60 * 60 * 1000;

/** Failed re-authentication lockout: max attempts per window, then refuse. */
export const REAUTH_MAX_FAILURES = 10;
export const REAUTH_WINDOW_MS = 24 * 60 * 60 * 1000;
/** AuditLog.description marker for a failed delete-account re-authentication. */
export const REAUTH_FAILED_MARKER = 'account-deletion:reauth-failed';
/** A reservation whose password was correct (kept, not counted as a failure). */
export const REAUTH_CONSUMED_MARKER = 'account-deletion:reauth-ok';

/** Neutral replacement texts for other users' appointment notifications. */
const NEUTRAL_APPOINTMENT_MESSAGES: Record<string, string> = {
  APPOINTMENT_CANCELLED: 'Ein Termin wurde storniert.',
  APPOINTMENT_CONFIRMED: 'Ein Termin wurde bestätigt.',
  APPOINTMENT_REMINDER: 'Erinnerung an einen Termin.',
};
const NEUTRAL_APPOINTMENT_FALLBACK = 'Benachrichtigung zu einem Termin.';
/** POSIX regex for the appointmentId value in a notification's data JSON. */
const APPOINTMENT_ID_PATTERN = '"appointmentId"[[:space:]]*:[[:space:]]*"([^"]+)"';
/** AuditLog.description marker written on a successful password reset (ends a lockout). */
export const REAUTH_RESET_MARKER = 'account-deletion:reauth-reset';

/** True while the appointment has not ended yet (upcoming or in progress). */
function notEnded(a: { scheduledAt: Date; durationMin: number }, now: Date): boolean {
  return a.scheduledAt.getTime() + a.durationMin * 60_000 > now.getTime();
}

export const DELETED_USER_FIRST_NAME = 'Deleted';
export const DELETED_USER_LAST_NAME = 'User';
export const DELETED_EMAIL_DOMAIN = 'deleted.invalid';

/** Tombstone email: unique, not guessable from the user id alone, never deliverable. */
export function deletedUserEmail(userId: string): string {
  return `deleted-${userId}-${randomBytes(6).toString('hex')}@${DELETED_EMAIL_DOMAIN}`;
}

export function isDeletedEmailDomain(email: string | undefined | null): boolean {
  return Boolean(email?.trim().toLowerCase().endsWith(`@${DELETED_EMAIL_DOMAIN}`));
}

export interface AccountDeletionResult {
  deletedAt: Date;
  counts: Record<string, number>;
}

function chunk<T>(items: T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
}

/**
 * In-app account deletion (GDPR Art. 17) with the product decision ANONYMISE:
 * profile PII is deleted or overwritten in one transaction; test results,
 * certificates, payments, past appointments and audit logs are kept
 * pseudonymised, linked to the anonymised user row, for a retention period
 * that is still TBD (ACCOUNT_RETENTION_YEARS, to be confirmed by legal/PRRC;
 * nothing purges automatically yet).
 */
@Injectable()
export class AccountDeletionService {
  private readonly logger = new Logger(AccountDeletionService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly pendingFileDeletion: PendingFileDeletionService,
  ) {}

  /**
   * Returns the id of a reserved failure row, or null when the account is
   * locked. Throws if the audit write fails (callers fail closed).
   */
  private async reserveReauthAttempt(userId: string): Promise<string | null> {
    return this.prisma.$transaction(async (tx) => {
      const key = `delete-account-reauth:${userId}`;
      await tx.$queryRaw`SELECT 1 AS "ok" FROM (SELECT pg_advisory_xact_lock(hashtext(${key}))) AS "l"`;
      const lastReset = await tx.auditLog.findFirst({
        where: { userId, description: REAUTH_RESET_MARKER },
        orderBy: { createdAt: 'desc' },
        select: { createdAt: true },
      });
      const windowStart = new Date(Date.now() - REAUTH_WINDOW_MS);
      const since = lastReset && lastReset.createdAt > windowStart ? lastReset.createdAt : windowStart;
      const failures = await tx.auditLog.count({
        where: { userId, description: REAUTH_FAILED_MARKER, createdAt: { gt: since } },
      });
      if (failures >= REAUTH_MAX_FAILURES) return null;
      const row = await tx.auditLog.create({
        data: {
          userId,
          action: 'DELETE',
          entityType: 'USER',
          entityId: userId,
          description: REAUTH_FAILED_MARKER,
        },
        select: { id: true },
      });
      return row.id;
    });
  }

  async deleteAccount(userId: string, password: string, lang?: string): Promise<AccountDeletionResult> {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      include: { doctorProfile: { select: { id: true } } },
    });
    if (!user || user.deletedAt) {
      throw new ForbiddenException(accountDeletionAlreadyDeletedMessage(lang));
    }

    // Per-account lockout, atomic: under an advisory lock per user, count the
    // failures since max(24 h ago, last password reset) and RESERVE this attempt
    // by writing a failure row before the password is checked. A correct
    // password removes the reservation. If the audit write fails, fail closed.
    let reservationId: string | null;
    try {
      reservationId = await this.reserveReauthAttempt(userId);
    } catch {
      this.logger.warn(`delete-account re-auth reservation failed userId=${userId}; refusing`);
      throw new ForbiddenException(accountDeletionLockedMessage(lang));
    }
    if (!reservationId) {
      throw new ForbiddenException(accountDeletionLockedMessage(lang));
    }

    // Re-authentication. Forbidden (not 401) so the client does not treat a
    // typo as an expired session and log the user out.
    const passwordMatches = await bcrypt.compare(password, user.password);
    if (!passwordMatches) {
      throw new ForbiddenException(accountDeletionWrongPasswordMessage(lang));
    }
    // Keep the reservation row as evidence of the attempt; marking it consumed
    // takes it out of the failure count.
    await this.prisma.auditLog
      .updateMany({ where: { id: reservationId }, data: { description: REAUTH_CONSUMED_MARKER } })
      .catch(() => undefined);

    const now = new Date();
    const doctorProfileId = user.doctorProfile?.id ?? null;
    const unusablePasswordHash = await bcrypt.hash(randomBytes(48).toString('hex'), 12);
    const lookback = new Date(now.getTime() - RUNNING_APPOINTMENT_LOOKBACK_MS);

    // One retry on a deadlock/serialization failure (e.g. a patient and their
    // doctor deleting at the same moment touch the same appointment rows).
    const runTx = () => this.prisma.$transaction(async (tx) => {
      // Claim the row first: the update takes a row lock, so a concurrent
      // second request (or a booking that locks this user) waits and then
      // finds deletedAt set.
      // The claim takes the User row lock (FOR NO KEY UPDATE). Every writer
      // of user data holds FOR SHARE on this row (utils/user-lock.ts), so all
      // reads below (media paths, appointments, payments) happen after any
      // in-flight writer has committed, and later writers are refused.
      const claimed = await tx.user.updateMany({
        where: { id: userId, deletedAt: null },
        data: { deletedAt: now },
      });
      if (claimed.count !== 1) {
        throw new ForbiddenException(accountDeletionAlreadyDeletedMessage(lang));
      }

      // Doctors with upcoming or running consults must not silently disappear
      // on patients. The profile row lock serialises against bookings, which
      // take the same lock (AppointmentService.bookAppointment).
      if (doctorProfileId) {
        await tx.$queryRaw`SELECT "id" FROM "DoctorProfile" WHERE "id" = ${doctorProfileId} FOR UPDATE`;
        const open = await tx.appointment.findMany({
          where: {
            doctorId: doctorProfileId,
            scheduledAt: { gt: lookback },
            status: { in: [...OPEN_APPOINTMENT_STATUSES] },
          },
          select: { scheduledAt: true, durationMin: true },
        });
        if (open.some((a) => notEnded(a, now))) {
          throw new ConflictException(accountDeletionDoctorAppointmentsMessage(lang));
        }
      }

      // --- Media and certificate PDFs -------------------------------------
      const tests = await tx.rapidTest.findMany({
        where: { userId },
        select: { id: true, videoUrl: true, identityCard1Url: true, identityCard2Url: true },
      });
      const certificates = await tx.certificate.findMany({
        where: { userId, pdfUrl: { not: null } },
        select: { pdfUrl: true },
      });
      const mediaPaths = [
        ...tests.flatMap((t) => [t.videoUrl, t.identityCard1Url, t.identityCard2Url]),
        ...certificates.map((c) => c.pdfUrl),
      ].filter((p): p is string => typeof p === 'string' && p.length > 0);

      const testsUpdated = await tx.rapidTest.updateMany({
        where: { userId },
        data: { videoUrl: null, identityCard1Url: null, identityCard2Url: null, identityCardId: null },
      });
      // Certificate rows retained (status unchanged); the PDF (prints the name) is deleted.
      const certificatesUpdated = await tx.certificate.updateMany({
        where: { userId, pdfUrl: { not: null } },
        data: { pdfUrl: null },
      });
      // Durable: rows are committed with the anonymisation and removed only
      // once the file is gone.
      const pendingIds = await this.pendingFileDeletion.enqueue(tx, mediaPaths, 'ACCOUNT_DELETED');

      // --- Other users' notifications about this user's appointments --------
      const ownAppointments = await tx.appointment.findMany({
        where: {
          OR: [{ patientId: userId }, ...(doctorProfileId ? [{ doctorId: doctorProfileId }] : [])],
        },
        select: { id: true },
      });
      // One set-based UPDATE per batch on the appointmentId stored in the data
      // JSON (extracted with a regex, so a malformed row cannot abort the
      // transaction the way a ::json cast would).
      let notificationsScrubbed = 0;
      for (const ids of chunk(
        ownAppointments.map((a) => a.id),
        1000,
      )) {
        notificationsScrubbed += await tx.$executeRaw`
          UPDATE "Notification" SET
            "message" = CASE "type"::text
              WHEN 'APPOINTMENT_CANCELLED' THEN ${NEUTRAL_APPOINTMENT_MESSAGES.APPOINTMENT_CANCELLED}
              WHEN 'APPOINTMENT_CONFIRMED' THEN ${NEUTRAL_APPOINTMENT_MESSAGES.APPOINTMENT_CONFIRMED}
              WHEN 'APPOINTMENT_REMINDER' THEN ${NEUTRAL_APPOINTMENT_MESSAGES.APPOINTMENT_REMINDER}
              ELSE ${NEUTRAL_APPOINTMENT_FALLBACK} END,
            "data" = json_build_object('appointmentId', substring("data" from ${APPOINTMENT_ID_PATTERN}))::text,
            "updatedAt" = NOW()
          WHERE "userId" <> ${userId}
            AND "data" IS NOT NULL
            AND substring("data" from ${APPOINTMENT_ID_PATTERN}) = ANY(${ids}::text[])`;
      }

      // --- Appointments -----------------------------------------------------
      const futureAppointments = (
        await tx.appointment.findMany({
          where: {
            patientId: userId,
            scheduledAt: { gt: lookback },
            status: { in: [...OPEN_APPOINTMENT_STATUSES] },
          },
          select: {
            id: true,
            scheduledAt: true,
            durationMin: true,
            doctor: { select: { userId: true } },
          },
        })
      ).filter((a) => notEnded(a, now));
      if (futureAppointments.length > 0) {
        await tx.appointment.updateMany({
          where: { id: { in: futureAppointments.map((a) => a.id) } },
          data: { status: 'CANCELLED' },
        });
        await tx.notification.createMany({
          data: futureAppointments.map((a) => ({
            userId: a.doctor.userId,
            type: 'APPOINTMENT_CANCELLED' as const,
            title: 'Termin storniert',
            message: `Der Termin am ${a.scheduledAt.toLocaleString('de-DE')} wurde storniert, weil das Patientenkonto gelöscht wurde.`,
            data: JSON.stringify({ appointmentId: a.id, reason: 'ACCOUNT_DELETED' }),
          })),
        });
      }
      // Past appointment rows are retained (date, doctor, status, test type,
      // linked test).
      // Notes are written by the patient, so they are cleared only for this
      // user's own patient appointments; video room references for both roles.
      const appointmentsScrubbed = await tx.appointment.updateMany({
        where: { patientId: userId },
        data: { notes: null, videoRoomName: null, videoRoomUrl: null },
      });
      if (doctorProfileId) {
        await tx.appointment.updateMany({
          where: { doctorId: doctorProfileId },
          data: { videoRoomName: null, videoRoomUrl: null },
        });
      }

      if (doctorProfileId) {
        await tx.doctorAvailability.deleteMany({ where: { doctorId: doctorProfileId } });
        await tx.doctorProfile.update({
          where: { id: doctorProfileId },
          data: { isActive: false, bio: null },
        });
      }

      // --- Payments ---------------------------------------------------------
      // Open payments are cancelled; the payment service refuses to complete a
      // CANCELLED payment from a late webhook (see MobilePaymentService).
      const paymentsCancelled = await tx.payment.updateMany({
        where: { userId, status: 'PENDING' },
        data: { status: 'CANCELLED', failureReason: 'ACCOUNT_DELETED' },
      });

      const notificationsDeleted = await tx.notification.deleteMany({ where: { userId } });
      // All questionnaire rows: the v04 catalogue has free-text (textarea)
      // answers, so submitted rows can hold PII as well as drafts.
      const questionnairesDeleted = await tx.questionnaireSubmission.deleteMany({ where: { userId } });

      // Existing audit rows stay (description, action, entity, time) but any
      // free-form value or client metadata a writer may have stored is removed.
      const auditRowsScrubbed = await tx.auditLog.updateMany({
        where: { userId },
        data: { ipAddress: null, userAgent: null, oldValues: null, newValues: null },
      });

      await tx.user.update({
        where: { id: userId },
        data: {
          email: deletedUserEmail(userId),
          password: unusablePasswordHash,
          firstName: DELETED_USER_FIRST_NAME,
          lastName: DELETED_USER_LAST_NAME,
          gender: null,
          dateOfBirth: null,
          city: null,
          country: null,
          phone: null,
          address: null,
          postalCode: null,
          pushToken: null,
          lastLoginAt: null,
          emailVerified: false,
          passwordResetTokenHash: null,
          passwordResetExpiresAt: null,
          emailVerificationTokenHash: null,
          emailVerificationExpiresAt: null,
          status: 'INACTIVE',
          tokenVersion: { increment: 1 },
        },
      });

      const counts = {
        rapidTestsRetained: testsUpdated.count,
        certificatePdfsUnlinked: certificatesUpdated.count,
        appointmentsCancelled: futureAppointments.length,
        appointmentsScrubbed: appointmentsScrubbed.count,
        otherUsersNotificationsScrubbed: notificationsScrubbed,
        notificationsDeleted: notificationsDeleted.count,
        questionnaireSubmissionsDeleted: questionnairesDeleted.count,
        paymentsCancelled: paymentsCancelled.count,
        auditRowsScrubbed: auditRowsScrubbed.count,
        mediaFilesQueued: pendingIds.length,
      };

      // Metadata only: no names, email, IP or user agent.
      await tx.auditLog.create({
        data: {
          userId,
          action: 'DELETE',
          entityType: 'USER',
          entityId: userId,
          description: 'Account deleted in app (anonymised)',
          newValues: JSON.stringify({
            mode: 'ANONYMISE',
            role: user.role,
            retentionYears: getAccountRetentionYears(),
            counts,
          }),
        },
      });

      return { counts, pendingIds };
    }, { timeout: 30_000, maxWait: 10_000 });

    let txResult: Awaited<ReturnType<typeof runTx>>;
    try {
      txResult = await runTx();
    } catch (error) {
      if (!isRetryableTxError(error)) throw error;
      this.logger.warn(`Account deletion transaction retried after deadlock userId=${userId}`);
      txResult = await runTx();
    }
    const { counts, pendingIds } = txResult;

    // Files only after commit: a rollback must not lose files of a live
    // account. Failures stay queued and are retried (startup + periodic).
    let fileResult = { deleted: 0, missing: 0, failed: pendingIds.length, remaining: [] as string[] };
    try {
      fileResult = await this.pendingFileDeletion.process(pendingIds);
    } catch {
      this.logger.warn(`Account deletion: pending file processing failed, will retry userId=${userId}`);
    }
    this.logger.log(
      `Account deleted userId=${userId} files deleted=${fileResult.deleted} missing=${fileResult.missing} pending=${fileResult.failed}`,
    );
    if (fileResult.failed > 0) {
      this.logger.warn(
        `Account deletion left media pending deletion userId=${userId} objects=${fileResult.remaining.join(',')}`,
      );
    }

    return {
      deletedAt: now,
      counts: {
        ...counts,
        mediaFilesDeleted: fileResult.deleted,
        mediaFilesMissing: fileResult.missing,
        mediaFilesPending: fileResult.failed,
      },
    };
  }
}
