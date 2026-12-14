import 'dart:async';

import 'package:flutter_dotenv/flutter_dotenv.dart';
import 'package:sentry_flutter/sentry_flutter.dart';

import 'sentry_scrubber.dart';

/// Runs [appRunner]. When SENTRY_DSN is set in .env, error tracking is
/// initialised first (Sentry or self-hosted GlitchTip); otherwise this simply
/// calls [appRunner] and no SDK is started. All events are PHI-scrubbed.
Future<void> runWithErrorTracking(FutureOr<void> Function() appRunner) async {
  final dsn = dotenv.env['SENTRY_DSN']?.trim() ?? '';
  if (dsn.isEmpty) {
    await appRunner();
    return;
  }
  final rate = double.tryParse(dotenv.env['SENTRY_TRACES_SAMPLE_RATE'] ?? '') ?? 0.0;
  await SentryFlutter.init((options) {
    options.dsn = dsn;
    options.environment = dotenv.env['SENTRY_ENVIRONMENT']?.trim().isNotEmpty == true
        ? dotenv.env['SENTRY_ENVIRONMENT']!.trim()
        : 'production';
    final release = dotenv.env['SENTRY_RELEASE']?.trim();
    if (release != null && release.isNotEmpty) options.release = release;
    options.sendDefaultPii = false;
    options.tracesSampleRate = rate;
    options.attachScreenshot = false;
    options.attachViewHierarchy = false;
    options.enableUserInteractionBreadcrumbs = false;
    options.captureFailedRequests = false;
    options.maxRequestBodySize = MaxRequestBodySize.never;
    options.maxBreadcrumbs = 30;
    options.beforeSend = scrubSentryEvent;
    options.beforeBreadcrumb = scrubSentryBreadcrumb;
  }, appRunner: appRunner);
}
