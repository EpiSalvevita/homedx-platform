import { ForbiddenException, Injectable, Logger } from '@nestjs/common';
import { NotificationService } from './notification.service';
import { PrismaService } from './prisma.service';
import { PushService, PushTarget } from './push.service';

export interface MobileNotificationRecord {
  id: string;
  type: string;
  status: string;
  priority: string;
  title: string;
  message: string;
  data: string | null;
  readAt: string | null;
  createdAt: string;
}

@Injectable()
export class MobileNotificationService {
  private readonly logger = new Logger(MobileNotificationService.name);

  constructor(
    private readonly notificationService: NotificationService,
    private readonly prisma: PrismaService,
    private readonly pushService: PushService,
  ) {}

  async listForUser(userId: string): Promise<MobileNotificationRecord[]> {
    const notifications = await this.notificationService.findByUserId(userId);
    return notifications.map((n) => this.toRecord(n));
  }

  async getUnreadCount(userId: string): Promise<number> {
    return this.notificationService.countUnreadByUserId(userId);
  }

  async markRead(userId: string, notificationId: string): Promise<MobileNotificationRecord> {
    const notification = await this.prisma.notification.findUnique({
      where: { id: notificationId },
    });
    if (!notification || notification.userId !== userId) {
      throw new ForbiddenException('Notification not found');
    }
    const updated = await this.notificationService.markAsRead(notificationId);
    return this.toRecord(updated);
  }

  async markAllRead(userId: string): Promise<number> {
    await this.notificationService.markAllAsRead(userId);
    return 0;
  }

  async registerPushToken(userId: string, pushToken: string): Promise<void> {
    // A device token belongs to one account: drop it from any other user so a
    // shared device never receives the previous account's notifications.
    await this.prisma.$transaction([
      this.prisma.user.updateMany({
        where: { pushToken, id: { not: userId } },
        data: { pushToken: null },
      }),
      this.prisma.user.update({
        where: { id: userId },
        data: { pushToken },
      }),
    ]);
  }

  /** Clears the push token (logout). If a token is given, only clears when it matches. */
  async unregisterPushToken(userId: string, pushToken?: string): Promise<void> {
    await this.prisma.user.updateMany({
      where: pushToken ? { id: userId, pushToken } : { id: userId },
      data: { pushToken: null },
    });
  }

  async notifyUser(
    userId: string,
    payload: {
      type: string;
      title: string;
      message: string;
      data?: Record<string, unknown>;
      /** Whitelisted deep-link target sent with the (generic) push. */
      push?: PushTarget;
    },
  ): Promise<void> {
    await this.notificationService.create({
      userId,
      type: payload.type,
      status: 'UNREAD',
      priority: 'MEDIUM',
      title: payload.title,
      message: payload.message,
      data: payload.data ? JSON.stringify(payload.data) : null,
    });

    // Push is best effort and PHI-free: title/message stay in the in-app inbox only.
    try {
      const user = await this.prisma.user.findUnique({
        where: { id: userId },
        select: { pushToken: true },
      });
      if (user?.pushToken) {
        await this.pushService.sendToUser(
          userId,
          user.pushToken,
          payload.push ?? { route: 'notifications' },
        );
      }
    } catch {
      this.logger.warn(`Push dispatch failed userId=${userId}`);
    }
  }

  private toRecord(notification: {
    id: string;
    type: string;
    status: string;
    priority: string;
    title: string;
    message: string;
    data: string | null;
    readAt: Date | null;
    createdAt: Date;
  }): MobileNotificationRecord {
    return {
      id: notification.id,
      type: notification.type,
      status: notification.status,
      priority: notification.priority,
      title: notification.title,
      message: notification.message,
      data: notification.data,
      readAt: notification.readAt?.toISOString() ?? null,
      createdAt: notification.createdAt.toISOString(),
    };
  }
}
