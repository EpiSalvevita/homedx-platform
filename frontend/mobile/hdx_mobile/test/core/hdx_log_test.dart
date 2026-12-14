import 'dart:ui' show ErrorCallback, PlatformDispatcher;

import 'package:flutter/foundation.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:hdx_mobile/core/hdx_log.dart';

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();

  late FlutterExceptionHandler? savedFlutterOnError;
  late ErrorCallback? savedPlatformOnError;

  setUp(() {
    savedFlutterOnError = FlutterError.onError;
    savedPlatformOnError = PlatformDispatcher.instance.onError;
  });

  tearDown(() {
    FlutterError.onError = savedFlutterOnError;
    PlatformDispatcher.instance.onError = savedPlatformOnError;
  });

  test('debug: previous FlutterError handler still presents errors', () {
    var presented = 0;
    FlutterError.onError = (_) => presented++;
    installHdxErrorHandlers(isDebugMode: true);
    final handler = FlutterError.onError!;
    final platformHandler = PlatformDispatcher.instance.onError!;
    FlutterError.onError = savedFlutterOnError;
    handler(FlutterErrorDetails(exception: Exception('x')));
    expect(presented, 1);
    expect(platformHandler(Exception('x'), StackTrace.empty), isFalse);
  });

  test('non-debug: previous handler is not called, errors are handled', () {
    var presented = 0;
    FlutterError.onError = (_) => presented++;
    installHdxErrorHandlers(isDebugMode: false);
    final handler = FlutterError.onError!;
    final platformHandler = PlatformDispatcher.instance.onError!;
    FlutterError.onError = savedFlutterOnError;
    handler(FlutterErrorDetails(exception: Exception('secret path')));
    expect(presented, 0);
    expect(platformHandler(Exception('secret path'), StackTrace.empty), isTrue);
  });
}
