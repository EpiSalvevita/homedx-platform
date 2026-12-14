import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { PrismaService } from './prisma.service';
import { VideoService } from './video.service';
import { NotificationService } from './notification.service';

const JOIN_WINDOW_BEFORE_MS = 10 * 60 * 1000;
const JOIN_WINDOW_AFTER_MS = 30 * 60 * 1000;

export interface AppointmentListItem {
  id: string;
  doctorId: string;
  doctorName: string;
  patientId: string;
  patientName: string;
  patientGender: string | null;
  appointmentTime: string;
  type: string;
  status: string;
  notes: string | null;
  testTypeId: string | null;
  durationMin: number;
  canJoin: boolean;
  videoRoomUrl: string | null;
}

@Injectable()
export class AppointmentService {
  constructor(
    private prisma: PrismaService,
    private videoService: VideoService,
    private notificationService: NotificationService,
  ) {}

  async bookAppointment(params: {
    patientId: string;
    doctorId: string;
    appointmentTime: Date;
    type: string;
    notes?: string;
    testTypeId?: string;
    linkedRapidTestId?: string;
  }) {
    const doctor = await this.prisma.doctorProfile.findUnique({
      where: { id: params.doctorId },
      include: { user: true },
    });
    if (!doctor || !doctor.isActive || doctor.user.deletedAt) {
      throw new NotFoundException('Doctor not found');
    }
    // Pre-check before any external side effect (Daily room): a taken slot or
    // an inactive patient must not create an orphan room. Re-checked under
    // locks in the transaction below.
    const patientPre = await this.prisma.user.findUnique({
      where: { id: params.patientId },
      select: { deletedAt: true, status: true },
    });
    if (!patientPre || patientPre.deletedAt || patientPre.status !== 'ACTIVE') {
      throw new ForbiddenException('User account is not active');
    }
    const preConflict = await this.prisma.appointment.findFirst({
      where: {
        doctorId: params.doctorId,
        scheduledAt: params.appointmentTime,
        status: { in: ['PENDING', 'CONFIRMED'] },
      },
      select: { id: true },
    });
    if (preConflict) {
      throw new BadRequestException('Selected slot is no longer available');
    }

    const appointmentType = params.type?.toLowerCase() === 'in-person' ? 'IN_PERSON' : 'ONLINE';
    let videoRoomName: string | null = null;
    let videoRoomUrl: string | null = null;

    if (appointmentType === 'ONLINE') {
      videoRoomName = `homedx-${Date.now()}-${params.patientId.slice(-6)}`;
      if (this.videoService.isConfigured()) {
        const room = await this.videoService.createRoom(videoRoomName);
        videoRoomName = room.roomName;
        videoRoomUrl = room.roomUrl;
      }
    }

    // Re-check inside a transaction that takes the same row locks as account
    // deletion (patient User row, then DoctorProfile row), so a booking cannot
    // slip in while the doctor or the patient is being deleted.
    const appointment = await this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT "id" FROM "User" WHERE "id" = ${params.patientId} FOR UPDATE`;
      await tx.$queryRaw`SELECT "id" FROM "DoctorProfile" WHERE "id" = ${params.doctorId} FOR UPDATE`;
      const [patient, lockedDoctor] = await Promise.all([
        tx.user.findUnique({ where: { id: params.patientId }, select: { deletedAt: true, status: true } }),
        tx.doctorProfile.findUnique({
          where: { id: params.doctorId },
          select: { isActive: true, user: { select: { deletedAt: true, status: true } } },
        }),
      ]);
      if (!patient || patient.deletedAt || patient.status !== 'ACTIVE') {
        throw new ForbiddenException('User account is not active');
      }
      if (
        !lockedDoctor ||
        !lockedDoctor.isActive ||
        lockedDoctor.user.deletedAt ||
        lockedDoctor.user.status !== 'ACTIVE'
      ) {
        throw new NotFoundException('Doctor not found');
      }
      const conflict = await tx.appointment.findFirst({
        where: {
          doctorId: params.doctorId,
          scheduledAt: params.appointmentTime,
          status: { in: ['PENDING', 'CONFIRMED'] },
        },
      });
      if (conflict) {
        throw new BadRequestException('Selected slot is no longer available');
      }
      const created = await tx.appointment.create({
      data: {
        patientId: params.patientId,
        doctorId: params.doctorId,
        scheduledAt: params.appointmentTime,
        type: appointmentType,
        status: 'CONFIRMED',
        notes: params.notes,
        testTypeId: params.testTypeId,
        linkedRapidTestId: params.linkedRapidTestId,
        videoRoomName,
        videoRoomUrl,
      },
      include: {
        doctor: { include: { user: true } },
        patient: true,
      },
    });
      // Notifications in the same transaction (under the locks), so a
      // concurrent account deletion sees and handles them.
      await tx.notification.create({ data: {
      userId: params.patientId,
      type: 'APPOINTMENT_CONFIRMED',
      title: 'Termin bestätigt',
      message: `Ihr Online-Termin mit Dr. ${doctor.user.firstName} ${doctor.user.lastName} wurde bestätigt.`,
      data: JSON.stringify({ appointmentId: created.id }),
    } });

      await tx.notification.create({ data: {
      userId: doctor.userId,
      type: 'APPOINTMENT_CONFIRMED',
      title: 'Neuer Termin',
      message: `Neuer Online-Termin am ${params.appointmentTime.toLocaleString('de-DE')}.`,
      data: JSON.stringify({ appointmentId: created.id }),
    } });
      return created;
    }, { timeout: 20_000, maxWait: 10_000 });

    return appointment;
  }

  async listAppointments(userId: string, role: string): Promise<AppointmentListItem[]> {
    let where: any = {};

    if (role === 'DOCTOR') {
      const doctorProfile = await this.prisma.doctorProfile.findUnique({
        where: { userId },
      });
      if (!doctorProfile) {
        return [];
      }
      where = { doctorId: doctorProfile.id };
    } else {
      where = { patientId: userId };
    }

    const appointments = await this.prisma.appointment.findMany({
      where,
      include: {
        doctor: { include: { user: true } },
        patient: true,
      },
      orderBy: { scheduledAt: 'asc' },
    });

    return appointments.map((a) => this.toListItem(a));
  }

  async getAppointment(appointmentId: string, userId: string, role: string) {
    const appointment = await this.prisma.appointment.findUnique({
      where: { id: appointmentId },
      include: {
        doctor: { include: { user: true } },
        patient: true,
      },
    });
    if (!appointment) {
      throw new NotFoundException('Appointment not found');
    }

    this.assertCanAccess(appointment, userId, role);
    return this.toListItem(appointment);
  }

  async cancelAppointment(
    appointmentId: string,
    userId: string,
    role: string,
    message?: string,
  ) {
    const appointment = await this.prisma.appointment.findUnique({
      where: { id: appointmentId },
      include: {
        doctor: { include: { user: true } },
        patient: true,
      },
    });
    if (!appointment) {
      throw new NotFoundException('Appointment not found');
    }

    this.assertCanAccess(appointment, userId, role);

    // Under both users' locks (deterministic order): re-check the appointment
    // and the accounts, so a cancellation in flight cannot write a name or free
    // text into the inbox of an account that is being deleted, and a deleted
    // canceller cannot write at all.
    const isPatient = appointment.patientId === userId;
    const recipientUserId = isPatient ? appointment.doctor.userId : appointment.patientId;
    const updated = await this.prisma.$transaction(async (tx) => {
      const ids = [appointment.patientId, appointment.doctor.userId].sort();
      const state = new Map<string, Date | null>();
      for (const id of ids) {
        const rows = await tx.$queryRaw<Array<{ deletedAt: Date | null }>>`
          SELECT "deletedAt" FROM "User" WHERE "id" = ${id} FOR SHARE`;
        // A missing user row counts as deleted.
        state.set(id, rows.length === 1 ? rows[0].deletedAt : new Date(0));
      }
      if (state.get(userId)) {
        throw new ForbiddenException('User account is not active');
      }
      const current = await tx.appointment.findUnique({ where: { id: appointmentId }, select: { status: true } });
      if (!current || current.status === 'CANCELLED' || current.status === 'COMPLETED') {
        throw new BadRequestException('Appointment cannot be cancelled');
      }

      const result = await tx.appointment.update({
        where: { id: appointmentId },
        data: { status: 'CANCELLED' },
        include: {
          doctor: { include: { user: true } },
          patient: true,
        },
      });

      // A deleted recipient gets no notification.
      if (!state.get(recipientUserId)) {
        const cancellerName = isPatient
          ? `${appointment.patient.firstName} ${appointment.patient.lastName}`
          : `Dr. ${appointment.doctor.user.firstName} ${appointment.doctor.user.lastName}`;
        const scheduledLabel = appointment.scheduledAt.toLocaleString('de-DE');
        const trimmedMessage = message?.trim();

        let notificationMessage = isPatient
          ? `${cancellerName} hat den Termin am ${scheduledLabel} storniert.`
          : `${cancellerName} hat Ihren Termin am ${scheduledLabel} storniert.`;
        if (trimmedMessage) {
          notificationMessage += ` Nachricht: ${trimmedMessage}`;
        }

        await tx.notification.create({
          data: {
            userId: recipientUserId,
            type: 'APPOINTMENT_CANCELLED',
            title: 'Termin storniert',
            message: notificationMessage,
            // The free-text message is only shown in the notification text; it
            // is not duplicated into the data payload.
            data: JSON.stringify({ appointmentId }),
          },
        });
      }
      return result;
    }, { timeout: 20_000, maxWait: 10_000 });

    return this.toListItem(updated);
  }

  async getVideoCallToken(appointmentId: string, userId: string, role: string) {
    const appointment = await this.prisma.appointment.findUnique({
      where: { id: appointmentId },
      include: {
        doctor: { include: { user: true } },
        patient: true,
      },
    });
    if (!appointment) {
      throw new NotFoundException('Appointment not found');
    }

    this.assertCanAccess(appointment, userId, role);

    if (appointment.type !== 'ONLINE') {
      throw new BadRequestException('This appointment is not an online consultation');
    }

    if (appointment.status === 'CANCELLED') {
      throw new BadRequestException('Appointment was cancelled');
    }

    // Never (re)create or re-write video room references for an appointment
    // of a deleted account.
    if (appointment.patient.deletedAt || appointment.doctor.user.deletedAt) {
      throw new BadRequestException('Appointment is no longer available');
    }

    if (!this.canJoinNow(appointment.scheduledAt, appointment.durationMin)) {
      throw new BadRequestException('Video call is not available yet');
    }

    if (!this.videoService.isConfigured()) {
      throw new BadRequestException(
        'Videoanrufe sind auf diesem Server nicht konfiguriert (DAILY_API_KEY fehlt).',
      );
    }

    const roomName =
      appointment.videoRoomName ?? `homedx-${appointment.id.slice(-12)}`;
    const room = await this.videoService.ensureRoom(roomName);

    if (
      appointment.videoRoomName !== room.roomName ||
      appointment.videoRoomUrl !== room.roomUrl
    ) {
      // Conditional: skipped if either account was deleted meanwhile.
      await this.prisma.appointment.updateMany({
        where: {
          id: appointmentId,
          status: { not: 'CANCELLED' },
          patient: { is: { deletedAt: null } },
          doctor: { is: { user: { is: { deletedAt: null } } } },
        },
        data: {
          videoRoomName: room.roomName,
          videoRoomUrl: room.roomUrl,
        },
      });
    }

    const isDoctor = role === 'DOCTOR';
    const displayName = isDoctor
      ? `Dr. ${appointment.doctor.user.firstName} ${appointment.doctor.user.lastName}`
      : `${appointment.patient.firstName} ${appointment.patient.lastName}`;

    const { token, expiresAt } = await this.videoService.createMeetingToken(
      room.roomName,
      displayName,
      isDoctor,
    );

    return {
      roomUrl: room.roomUrl,
      joinUrl: this.videoService.buildJoinUrl(room.roomUrl, token),
      token,
      expiresAt: expiresAt.toISOString(),
    };
  }

  canJoinNow(scheduledAt: Date, durationMin = 30): boolean {
    const now = Date.now();
    const start = scheduledAt.getTime() - JOIN_WINDOW_BEFORE_MS;
    const end = scheduledAt.getTime() + durationMin * 60 * 1000 + JOIN_WINDOW_AFTER_MS;
    return now >= start && now <= end;
  }

  private assertCanAccess(
    appointment: {
      patientId: string;
      doctor: { userId: string };
    },
    userId: string,
    role: string,
  ) {
    const isPatient = appointment.patientId === userId;
    const isDoctor = role === 'DOCTOR' && appointment.doctor.userId === userId;
    const isAdmin = role === 'ADMIN';

    if (!isPatient && !isDoctor && !isAdmin) {
      throw new ForbiddenException('Not authorized for this appointment');
    }
  }

  private toListItem(appointment: {
    id: string;
    doctorId: string;
    patientId: string;
    scheduledAt: Date;
    type: string;
    status: string;
    notes: string | null;
    testTypeId?: string | null;
    durationMin: number;
    videoRoomUrl: string | null;
    doctor: { user: { firstName: string; lastName: string } };
    patient: { firstName: string; lastName: string; gender: string | null };
  }): AppointmentListItem {
    return {
      id: appointment.id,
      doctorId: appointment.doctorId,
      doctorName: `Dr. ${appointment.doctor.user.firstName} ${appointment.doctor.user.lastName}`,
      patientId: appointment.patientId,
      patientName: `${appointment.patient.firstName} ${appointment.patient.lastName}`,
      patientGender: appointment.patient.gender ?? null,
      appointmentTime: appointment.scheduledAt.toISOString(),
      type: appointment.type === 'IN_PERSON' ? 'in-person' : 'online',
      status: appointment.status.toLowerCase(),
      notes: appointment.notes,
      testTypeId: appointment.testTypeId ?? null,
      durationMin: appointment.durationMin,
      canJoin:
        appointment.type === 'ONLINE' &&
        appointment.status === 'CONFIRMED' &&
        this.canJoinNow(appointment.scheduledAt, appointment.durationMin),
      videoRoomUrl: appointment.videoRoomUrl,
    };
  }
}
