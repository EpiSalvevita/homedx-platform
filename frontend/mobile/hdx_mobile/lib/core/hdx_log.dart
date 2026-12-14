import 'dart:developer' as developer;

import 'package:flutter/foundation.dart';

import 'constants.dart';

/// Single place where the app writes Cube / test-flow logs.
///
/// Regulatory note (PHI, GDPR Art. 9): these logs may contain Cube result
/// rows, device names, config paths, test ids and error details. They are
/// written only in debug builds, or in profile builds with an explicit
/// `CUBE_VERBOSE=true`; never in release builds. Do not call
/// `developer.log`, `debugPrint` or `print` elsewhere in `lib/`:
/// `test/core/log_gate_wiring_test.dart` fails if you do.

/// Pure gate for Cube traces. Release builds never log, regardless of
/// [verbose]; profile builds log only when [verbose] is true (which
/// [AppConstants.resolveCubeVerbose] allows only for an explicit
/// `CUBE_VERBOSE=true`); debug builds always log.
bool cubeTraceAllowed({
  required bool isReleaseMode,
  required bool isDebugMode,
  required bool verbose,
}) {
  if (isReleaseMode) return false;
  return isDebugMode || verbose;
}

/// Pure gate for the high-volume poll traces: never in release, otherwise
/// only when [verbose] is on.
bool cubePollTraceAllowed({
  required bool isReleaseMode,
  required bool verbose,
}) {
  if (isReleaseMode) return false;
  return verbose;
}

/// [cubeTraceAllowed] for the running build.
bool get hdxLogAllowed => cubeTraceAllowed(
      isReleaseMode: kReleaseMode,
      isDebugMode: kDebugMode,
      verbose: AppConstants.cubeVerboseLogging,
    );

/// [cubePollTraceAllowed] for the running build.
bool get hdxPollLogAllowed => cubePollTraceAllowed(
      isReleaseMode: kReleaseMode,
      verbose: AppConstants.cubeVerboseLogging,
    );

/// Gated log; [message] may contain PHI.
void hdxLog(
  String message, {
  String name = 'HDX_CUBE',
  Object? error,
  StackTrace? stackTrace,
  int level = 0,
}) {
  if (!hdxLogAllowed) return;
  developer.log(
    message,
    name: name,
    error: error,
    stackTrace: stackTrace,
    level: level,
  );
}

/// Text for an error report. With [detailed] false only the error's runtime
/// type is included (exception messages can carry PHI or file paths).
@visibleForTesting
String hdxErrorSummary(String context, Object error, {required bool detailed}) {
  return detailed ? '$context: $error' : '$context: ${error.runtimeType}';
}

/// Error report. Full error and stack trace only when [hdxLogAllowed];
/// otherwise a single line with the error type (no message, no stack).
void hdxLogError(
  String context,
  Object error,
  StackTrace stackTrace, {
  String name = 'HDX_CUBE',
}) {
  if (hdxLogAllowed) {
    developer.log(
      hdxErrorSummary(context, error, detailed: true),
      name: name,
      error: error,
      stackTrace: stackTrace,
      level: 1000,
    );
    debugPrint('${hdxErrorSummary(context, error, detailed: true)}\n$stackTrace');
    return;
  }
  debugPrint(hdxErrorSummary(context, error, detailed: false));
}

/// Routes framework and uncaught async errors through [hdxLogError].
///
/// Debug builds keep the existing behaviour (the previous
/// `FlutterError.onError`, normally `FlutterError.presentError`, and the
/// engine's default unhandled-error report). Profile and release builds go
/// through [hdxLogError], so outside the gate only the error type is printed
/// (the default handlers would print the exception text, which can contain
/// config paths or SDK data).
void installHdxErrorHandlers({bool? isDebugMode}) {
  final debug = isDebugMode ?? kDebugMode;
  final previous = FlutterError.onError;
  FlutterError.onError = (FlutterErrorDetails details) {
    if (debug) {
      previous?.call(details);
      return;
    }
    hdxLogError(
      'FlutterError',
      details.exception,
      details.stack ?? StackTrace.empty,
    );
  };
  PlatformDispatcher.instance.onError = (Object error, StackTrace stack) {
    if (debug) return false; // engine default: report as before
    hdxLogError('Uncaught error', error, stack);
    return true;
  };
}
