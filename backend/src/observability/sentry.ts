import * as Sentry from '@sentry/node';
import { Obj, scrubBreadcrumb, scrubEvent } from './scrub';

let enabled = false;

/**
 * Initialise error tracking only when SENTRY_DSN is set. Works with Sentry and
 * self-hosted GlitchTip. Imported first (instrument.ts) so it precedes the app modules.
 * Tracing is hard-coded off. Scrubbing fails closed: an exception while scrubbing drops the event.
 */
export function initSentry(): void {
  const dsn = process.env.SENTRY_DSN?.trim();
  if (!dsn) return;

  Sentry.init({
    dsn,
    environment: process.env.SENTRY_ENVIRONMENT?.trim() || process.env.NODE_ENV,
    release: process.env.SENTRY_RELEASE?.trim() || undefined,
    sendDefaultPii: false,
    tracesSampleRate: 0,
    maxBreadcrumbs: 30,
    // No console breadcrumbs (free text), no local variables/source lines/module list, no process sessions
    // (session envelopes bypass beforeSend and carry an install id), no request-session tracking.
    tracePropagationTargets: [], // never add sentry-trace/baggage headers to outgoing requests (Stripe, PayPal, ...)
    integrations: (defaults) => [
      ...defaults.filter((i) => !['Console', 'Http', 'ProcessSession', 'LocalVariablesAsync', 'ContextLines', 'Modules'].includes(i.name)),
      Sentry.httpIntegration({ trackIncomingRequestsAsSessions: false }),
    ],
    beforeSend: (event) => {
      try {
        return scrubEvent(event as unknown as Obj) as unknown as Sentry.ErrorEvent;
      } catch {
        return null;
      }
    },
    beforeSendTransaction: () => null,
    beforeBreadcrumb: (crumb) => {
      try {
        return scrubBreadcrumb(crumb as unknown as Obj) as unknown as Sentry.Breadcrumb | null;
      } catch {
        return null;
      }
    },
  });
  enabled = true;
}

/** Report an unexpected (non-HTTP) exception. No-op when error tracking is off. */
export function captureUnexpected(exception: unknown): void {
  if (!enabled) return;
  try {
    Sentry.captureException(exception);
  } catch {
    // error tracking must never affect the response
  }
}

/** Flush pending events (graceful shutdown). */
export async function flushSentry(timeoutMs = 2000): Promise<void> {
  if (enabled) await Sentry.close(timeoutMs);
}
