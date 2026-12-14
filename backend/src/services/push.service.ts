import { Injectable, Logger } from '@nestjs/common';
import { PrismaService } from './prisma.service';

/** Route keys the mobile app understands. Anything else is ignored by the app. */
export type PushRouteKey = 'appointment' | 'certificate' | 'payment' | 'notifications';

export interface PushTarget {
  route: PushRouteKey;
  /** Opaque entity id (never a name, result or other health data). */
  id?: string;
}

export const PUSH_ROUTE_KEYS: readonly PushRouteKey[] = [
  'appointment',
  'certificate',
  'payment',
  'notifications',
];
export const PUSH_ID_PATTERN = /^[A-Za-z0-9_-]{1,64}$/;

/**
 * Neutral, PHI-free push text. Push payloads transit FCM/APNs and show on lock
 * screens, so they carry no product, condition, result, name, specialisation,
 * test type or appointment detail. No title is set: the OS shows the app name.
 * Details stay in the authenticated in-app inbox. The users table stores no
 * locale, so the text is bilingual (DE / EN) instead of guessing; override with
 * PUSH_NOTIFICATION_BODY if the PRRC prefers other wording.
 */
export const PUSH_BODY_DEFAULT = 'Neue Benachrichtigung / New notification';
export const PUSH_BODY_MAX_LENGTH = 120;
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

    // Never forward unvalidated route/id: drop the push for an unknown route,
    // and omit a malformed id.
    if (!PUSH_ROUTE_KEYS.includes(target.route)) {
      this.logger.warn(`Push dropped (unknown route) userId=${userId}`);
      return false;
    }
    const id = target.id && PUSH_ID_PATTERN.test(target.id) ? target.id : undefined;
    if (target.id && !id) {
      this.logger.warn(`Push id dropped (invalid format) userId=${userId}`);
    }

    try {
      const admin = await import('firebase-admin');
      if (!admin.apps.length) {
        const cred = JSON.parse(process.env.FIREBASE_SERVICE_ACCOUNT_JSON);
        admin.initializeApp({ credential: admin.credential.cert(cred) });
      }
      const data: Record<string, string> = { route: target.route };
      if (id) data.id = id;
      await admin.messaging().send({
        token,
        notification: { body: this.resolveBody() },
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

  /**
   * PRRC-controlled configuration: PUSH_NOTIFICATION_BODY replaces the default
   * text. It is capped so a misconfiguration cannot turn the push into a
   * content channel; longer values are ignored.
   */
  private resolveBody(): string {
    const configured = process.env.PUSH_NOTIFICATION_BODY?.trim();
    if (!configured) return PUSH_BODY_DEFAULT;
    if (configured.length > PUSH_BODY_MAX_LENGTH) {
      this.logger.warn(`PUSH_NOTIFICATION_BODY exceeds ${PUSH_BODY_MAX_LENGTH} chars, using default`);
      return PUSH_BODY_DEFAULT;
    }
    return configured;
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
