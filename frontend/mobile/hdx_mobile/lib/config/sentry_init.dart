import 'dart:async';

import 'package:flutter/foundation.dart' show visibleForTesting;
import 'package:flutter_dotenv/flutter_dotenv.dart';
import 'package:sentry_flutter/sentry_flutter.dart';

import 'sentry_scrubber.dart';

/// Runs [appRunner]. When SENTRY_DSN is set in .env, error tracking is
/// initialised first (Sentry or self-hosted GlitchTip); otherwise this simply
/// calls [appRunner] and no SDK is started.
///
/// Dart errors only, by design: native crash handling, ANR/watchdog/app-hang
/// tracking and native breadcrumbs are OFF because native events bypass the
/// Dart scrubber hooks. Native crashes are therefore not reported. Tracing is
/// hard-coded off. All events pass through the fail-closed allowlist scrubber.
Future<void> runWithErrorTracking(
  FutureOr<void> Function() appRunner, {
  @visibleForTesting Future<void> Function(String dsn, FutureOr<void> Function() appRunner) initAndRun = _initAndRun,
}) async {
  final dsn = dotenv.env['SENTRY_DSN']?.trim() ?? '';
  if (dsn.isEmpty) {
    await appRunner();
    return;
  }
  var started = false;
  try {
    await initAndRun(dsn, () {
      started = true;
      return appRunner();
    });
  } catch (_) {
    // Once the app runner has started, its errors are the app's: never swallow them.
    if (started) rethrow;
    // Invalid DSN or SDK start-up failure must never stop the app: run it without error tracking.
    await appRunner();
  }
}

Future<void> _initAndRun(String dsn, FutureOr<void> Function() appRunner) async {
  await SentryFlutter.init((options) {
    options.dsn = dsn;
    options.environment = dotenv.env['SENTRY_ENVIRONMENT']?.trim().isNotEmpty == true
        ? dotenv.env['SENTRY_ENVIRONMENT']!.trim()
        : 'production';
    final release = dotenv.env['SENTRY_RELEASE']?.trim();
    if (release != null && release.isNotEmpty) options.release = release;
    options.sendDefaultPii = false;
    options.tracesSampleRate = 0;
    options.enableAutoSessionTracking = false; // session envelopes bypass beforeSend and carry an install id
    options.enableNativeCrashHandling = false;
    options.enableAutoNativeBreadcrumbs = false;
    options.anrEnabled = false;
    options.enableWatchdogTerminationTracking = false;
    options.enableAppHangTracking = false;
    options.enableNdkScopeSync = false;
    options.autoInitializeNativeSdk = false; // the native SDK is never started (see AndroidManifest.xml)
    options.enablePrintBreadcrumbs = false;
    options.attachScreenshot = false;
    options.attachViewHierarchy = false;
    options.enableUserInteractionBreadcrumbs = false;
    options.enableUserInteractionTracing = false;
    options.enableAutoPerformanceTracing = false;
    options.captureFailedRequests = false;
    options.maxRequestBodySize = MaxRequestBodySize.never;
    options.maxBreadcrumbs = 30;
    options.beforeSend = scrubSentryEvent;
    options.beforeBreadcrumb = scrubSentryBreadcrumb;
    options.beforeSendTransaction = dropSentryTransaction;
  }, appRunner: appRunner);
}
