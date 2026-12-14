import { ConflictException, ForbiddenException, Injectable, Logger } from '@nestjs/common';
import * as bcrypt from 'bcrypt';
import { randomBytes } from 'crypto';
import { PrismaService } from './prisma.service';
import { FileUploadService } from './file-upload.service';
import { getAccountRetentionYears } from '../config/env.config';
import {
  accountDeletionAlreadyDeletedMessage,
  accountDeletionDoctorAppointmentsMessage,
  accountDeletionWrongPasswordMessage,
} from '../utils/account-deletion-messages';

/** Appointment states that still block a slot / expect a consult. */
const OPEN_APPOINTMENT_STATUSES = ['PENDING', 'CONFIRMED'] as const;

/** Look-back window so consults that have already started are included. */
const RUNNING_APPOINTMENT_LOOKBACK_MS = 24 * 60 * 60 * 1000;

/** True while the appointment has not ended yet (upcoming or in progress). */
function notEnded(a: { scheduledAt: Date; durationMin: number }, now: Date): boolean {
  return a.scheduledAt.getTime() + a.durationMin * 60_000 > now.getTime();
}

/**
 * Upload folders whose files are deleted with the account:
 * - identification: ID document photos
 * - videos: test-procedure videos (show the person)
 * - certificates: rendered certificate PDFs (print the full name)
 * Test-device photos (photos/) are kept as part of the pseudonymised test
 * record (they show the test cassette, not the person).
 */
const DELETED_MEDIA_FOLDERS = ['identification', 'videos', 'certificates'];

export const DELETED_USER_FIRST_NAME = 'Deleted';
export const DELETED_USER_LAST_NAME = 'User';

export function deletedUserEmail(userId: string): string {
  return `deleted-${userId}@deleted.invalid`;
}

export interface AccountDeletionResult {
  deletedAt: Date;
  counts: Record<string, number>;
}

/**
 * In-app account deletion (GDPR Art. 17) with the product decision ANONYMISE:
 * personal data is deleted or overwritten in one transaction; test results,
 * certificates, payments and audit logs are kept, linked to the anonymised
 * user row, for a retention period that is still TBD (ACCOUNT_RETENTION_YEARS,
 * to be confirmed by legal/PRRC; nothing purges automatically yet).
 */
@Injectable()
export class AccountDeletionService {
  private readonly logger = new Logger(AccountDeletionService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly fileUploadService: FileUploadService,
  ) {}

  async deleteAccount(userId: string, password: string, lang?: string): Promise<AccountDeletionResult> {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      include: { doctorProfile: { select: { id: true } } },
    });
    if (!user || user.deletedAt) {
      throw new ForbiddenException(accountDeletionAlreadyDeletedMessage(lang));
    }

    // Re-authentication. Forbidden (not 401) so the client does not treat a
    // typo as an expired session and log the user out.
    const passwordMatches = await bcrypt.compare(password, user.password);
    if (!passwordMatches) {
      throw new ForbiddenException(accountDeletionWrongPasswordMessage(lang));
    }

    const now = new Date();
    const doctorProfileId = user.doctorProfile?.id ?? null;
    const unusablePasswordHash = await bcrypt.hash(randomBytes(48).toString('hex'), 12);

    const lookback = new Date(now.getTime() - RUNNING_APPOINTMENT_LOOKBACK_MS);

    const { counts, mediaPaths } = await this.prisma.$transaction(async (tx) => {
      // Claim the row first: the update takes a row lock, so a concurrent
      // second request waits and then finds deletedAt set (no double run).
      const claimed = await tx.user.updateMany({
        where: { id: userId, deletedAt: null },
        data: { deletedAt: now },
      });
      if (claimed.count !== 1) {
        throw new ForbiddenException(accountDeletionAlreadyDeletedMessage(lang));
      }

      // Doctors with upcoming or running consults must not silently disappear
      // on patients.
      if (doctorProfileId) {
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

      // Personal media references; the test rows themselves are retained.
      const testsUpdated = await tx.rapidTest.updateMany({
        where: { userId },
        data: { videoUrl: null, identityCard1Url: null, identityCard2Url: null, identityCardId: null },
      });
      // Certificate rows retained; the stored PDF (prints the name) is deleted.
      const certificatesUpdated = await tx.certificate.updateMany({
        where: { userId, pdfUrl: { not: null } },
        data: { pdfUrl: null },
      });

      // Upcoming or running appointments as patient: cancel, notify the doctor
      // without PII.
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
          data: { status: 'CANCELLED', videoRoomName: null, videoRoomUrl: null },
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
      // Free-text notes on any appointment of this patient may hold PII.
      const appointmentNotesCleared = await tx.appointment.updateMany({
        where: { patientId: userId, notes: { not: null } },
        data: { notes: null },
      });

      if (doctorProfileId) {
        await tx.doctorAvailability.deleteMany({ where: { doctorId: doctorProfileId } });
        await tx.doctorProfile.update({
          where: { id: doctorProfileId },
          data: { isActive: false, bio: null },
        });
      }

      const notificationsDeleted = await tx.notification.deleteMany({ where: { userId } });
      // All questionnaire rows: the v04 catalogue has free-text (textarea)
      // answers, so submitted rows can hold PII as well as drafts. Questionnaires
      // are not in the retained categories. See CHANGELOG / PR for the decision.
      const questionnairesDeleted = await tx.questionnaireSubmission.deleteMany({ where: { userId } });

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
          deletedAt: now,
          tokenVersion: { increment: 1 },
        },
      });

      const counts = {
        rapidTestsRetained: testsUpdated.count,
        certificatePdfsUnlinked: certificatesUpdated.count,
        appointmentsCancelled: futureAppointments.length,
        appointmentNotesCleared: appointmentNotesCleared.count,
        notificationsDeleted: notificationsDeleted.count,
        questionnaireSubmissionsDeleted: questionnairesDeleted.count,
        mediaFilesScheduled: mediaPaths.length,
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

      return { counts, mediaPaths };
    });

    // Files only after commit: a rollback must not lose files of a live account.
    const fileCounts = await this.fileUploadService.deleteStoredPaths(mediaPaths, DELETED_MEDIA_FOLDERS);
    this.logger.log(
      `Account deleted userId=${userId} files deleted=${fileCounts.deleted} missing=${fileCounts.missing} failed=${fileCounts.failed} skipped=${fileCounts.skipped}`,
    );
    if (fileCounts.failed > 0 || fileCounts.skipped > 0) {
      // The DB references are already cleared, so this log line is the only
      // trace for a manual cleanup. Object names are random UUID file names
      // ("<folder>/<folder>_<uuid>.<ext>"), not personal data.
      const leftovers = fileCounts.leftover.join(',');
      this.logger.error(
        `Account deletion left media undeleted userId=${userId} failed=${fileCounts.failed} skipped=${fileCounts.skipped} objects=${leftovers}`,
      );
    }

    return {
      deletedAt: now,
      counts: {
        ...counts,
        mediaFilesDeleted: fileCounts.deleted,
        mediaFilesMissing: fileCounts.missing,
        mediaFilesFailed: fileCounts.failed + fileCounts.skipped,
      },
    };
  }
}
