import * as Sentry from '@sentry/node';
import { scrubBreadcrumb, scrubEvent } from './scrub';

let enabled = false;

/**
 * Initialise error tracking only when SENTRY_DSN is set. Works with Sentry and
 * self-hosted GlitchTip. PHI is scrubbed in beforeSend/beforeBreadcrumb.
 */
export function initSentry(): void {
  const dsn = process.env.SENTRY_DSN?.trim();
  if (!dsn) return;

  const rate = Number.parseFloat(process.env.SENTRY_TRACES_SAMPLE_RATE ?? '0');
  Sentry.init({
    dsn,
    environment: process.env.SENTRY_ENVIRONMENT?.trim() || process.env.NODE_ENV,
    release: process.env.SENTRY_RELEASE?.trim() || undefined,
    sendDefaultPii: false,
    tracesSampleRate: Number.isFinite(rate) ? rate : 0,
    maxBreadcrumbs: 30,
    beforeSend: (event) => scrubEvent(event as any) as any,
    beforeBreadcrumb: (crumb) => scrubBreadcrumb(crumb as any) as any,
  });
  enabled = true;
}

/** Report an unexpected (non-HTTP) exception. No-op when error tracking is off. */
export function captureUnexpected(exception: unknown): void {
  if (enabled) Sentry.captureException(exception);
}
