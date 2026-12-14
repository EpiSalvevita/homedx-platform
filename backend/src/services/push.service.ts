import { Injectable, Logger } from '@nestjs/common';
import { PrismaService } from './prisma.service';

/** Route keys the mobile app understands. Anything else is ignored by the app. */
export type PushRouteKey = 'appointment' | 'certificate' | 'payment' | 'notifications';

export interface PushTarget {
  route: PushRouteKey;
  /** Opaque entity id (never a name, result or other health data). */
  id?: string;
}

/**
 * Generic, PHI-free push text. Push payloads transit third-party infrastructure
 * (FCM/APNs) and lock screens, so they must never carry results, names,
 * specialisations, test types or appointment details. Details stay in the
 * authenticated in-app inbox.
 */
export const PUSH_TITLE = 'RheumaCheck';
export const PUSH_BODY = 'Neue Benachrichtigung in RheumaCheck';
export const PUSH_ANDROID_CHANNEL_ID = 'homedx_default';

const INVALID_TOKEN_CODES = new Set([
  'messaging/registration-token-not-registered',
  'messaging/invalid-registration-token',
]);

@Injectable()
export class PushService {
  private readonly logger = new Logger(PushService.name);

  constructor(private readonly prisma: PrismaService) {}

  /**
   * Sends a generic push to one device token. Never throws: a push failure
   * must not break the request that triggered it. Logs ids only.
   */
  async sendToUser(userId: string, token: string, target: PushTarget): Promise<boolean> {
    if (!process.env.FIREBASE_SERVICE_ACCOUNT_JSON?.trim()) {
      this.logger.debug(`Push skipped (no FIREBASE_SERVICE_ACCOUNT_JSON) userId=${userId}`);
      return false;
    }

    try {
      const admin = await import('firebase-admin');
      if (!admin.apps.length) {
        const cred = JSON.parse(process.env.FIREBASE_SERVICE_ACCOUNT_JSON);
        admin.initializeApp({ credential: admin.credential.cert(cred) });
      }
      const data: Record<string, string> = { route: target.route };
      if (target.id) data.id = target.id;
      await admin.messaging().send({
        token,
        notification: { title: PUSH_TITLE, body: PUSH_BODY },
        data,
        android: { notification: { channelId: PUSH_ANDROID_CHANNEL_ID } },
      });
      return true;
    } catch (error) {
      const code: string | undefined = error?.code ?? error?.errorInfo?.code;
      if (code && INVALID_TOKEN_CODES.has(code)) {
        await this.invalidateToken(userId, token);
        this.logger.warn(`Push token invalidated userId=${userId} code=${code}`);
      } else {
        // Log the error code only; messages can echo request content.
        this.logger.warn(`Push send failed userId=${userId} code=${code ?? 'unknown'}`);
      }
      return false;
    }
  }

  private async invalidateToken(userId: string, token: string): Promise<void> {
    try {
      await this.prisma.user.updateMany({
        where: { id: userId, pushToken: token },
        data: { pushToken: null },
      });
    } catch {
      this.logger.warn(`Push token cleanup failed userId=${userId}`);
    }
  }
}
