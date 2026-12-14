import 'package:flutter_dotenv/flutter_dotenv.dart';
import 'package:flutter/foundation.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:hdx_mobile/core/api_service.dart';
import 'package:hdx_mobile/features/cube/cube_service.dart';

import 'cube_test_harness.dart';

/// In-memory ApiService double. We inherit from the real class instead of
/// using a mock library so the type still satisfies CubeService's
/// constructor parameter without any runtime stubbing.
class _FakeApiService extends ApiService {
  _FakeApiService() : super(baseUrl: 'http://test', authToken: 'tok');

  Map<String, dynamic>? lastBody;
  Map<String, dynamic> nextResponse = {
    'success': true,
    'testId': 'test-123',
    'result': 'POSITIVE',
  };
  int callCount = 0;

  @override
  Future<Map<String, dynamic>> submitCubeData({
    required String testTypeId,
    String? rapidTestId,
    List<int>? rawData,
    String? deviceSerial,
    int? measurementTimestamp,
    String? result,
    List<Map<String, dynamic>>? resultData,
  }) async {
    callCount++;
    lastBody = {
      'testTypeId': testTypeId,
      'rapidTestId': rapidTestId,
      'rawData': rawData,
      'deviceSerial': deviceSerial,
      'measurementTimestamp': measurementTimestamp,
      'result': result,
      'resultData': resultData,
    };
    return nextResponse;
  }
}

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();

  setUpAll(() {
    dotenv.loadFromString(envString: 'API_BASE_URL=http://test\nCUBE_VERBOSE=false\n');
  });

  late CubeChannelHarness harness;
  late _FakeApiService api;
  late CubeService cube;

  setUp(() {
    harness = CubeChannelHarness();
    api = _FakeApiService();
    cube = CubeService(api)
      // Short waits instead of the production 20 s / 12 s, so fail-closed
      // paths end quickly; the logic under test is the same.
      ..newMeasurementTimeout = const Duration(seconds: 5)
      ..measurementListTimeout = const Duration(seconds: 2)
      ..resultRowsTimeout = const Duration(seconds: 2)
      ..fullReadRecheckTimeout = const Duration(seconds: 5);
  });

  /// Device timestamp (Android SDK format) for "now": a record of this run.
  String freshDeviceTime() {
    final t = DateTime.now();
    String two(int v) => v.toString().padLeft(2, '0');
    return '${t.year}-${two(t.month)}-${two(t.day)} ${two(t.hour)}:${two(t.minute)}:${two(t.second)}';
  }

  bool evaluationStarted() => harness.calls.any((c) => c.method == 'startEvaluation');

  /// The SDK lists [before] until startEvaluation, then [after] (the new
  /// measurement appears only once it has been recorded).
  void measurementsBeforeAfter(List<Map<String, Object?>> before, List<Map<String, Object?>> after) {
    harness.whenMethod('getMeasurements', (_) async => evaluationStarted() ? after : before);
  }

  tearDown(() {
    cube.stopListening();
    harness.dispose();
  });

  // ─────────────────────────────────────────────────────────────────────
  // EventChannel → callback dispatch
  // ─────────────────────────────────────────────────────────────────────

  group('EventChannel dispatch', () {
    test('"state" events fire onStateChanged', () async {
      String? seen;
      cube.onStateChanged = (s) => seen = s;
      cube.startListening();

      await harness.pushEvent({'type': 'state', 'state': 'ST_IDLE'});

      expect(seen, 'ST_IDLE');
    });

    test('missing state defaults to ST_DISCONNECTED', () async {
      String? seen;
      cube.onStateChanged = (s) => seen = s;
      cube.startListening();

      await harness.pushEvent({'type': 'state'});

      expect(seen, 'ST_DISCONNECTED');
    });

    test('"devices" events parse name + commType + index', () async {
      List<CubeDeviceInfo>? seen;
      cube.onDevicesUpdated = (d) => seen = d;
      cube.startListening();

      await harness.pushEvent({
        'type': 'devices',
        'devices': [
          {'name': 'Cube-001', 'commType': 'BLUETOOTH_LE', 'index': 0},
          {'name': 'Cube-002', 'commType': 'BLUETOOTH', 'index': 1},
        ],
      });

      expect(seen, isNotNull);
      expect(seen!.length, 2);
      expect(seen![0].name, 'Cube-001');
      expect(seen![0].commType, 'BLUETOOTH_LE');
      expect(seen![0].index, 0);
      expect(seen![1].name, 'Cube-002');
      expect(seen![1].index, 1);
    });

    test('"message" events parse msgType/msgCode/msgData', () async {
      String? type;
      int? code;
      int? data;
      cube.onMessage = (t, c, d) {
        type = t;
        code = c;
        data = d;
      };
      cube.startListening();

      await harness.pushEvent({
        'type': 'message',
        'msgType': 'MT_INFO',
        'msgCode': 5, // IM_TIMER_RUNNING (cubelib EInfoMessage code)
        'msgData': 75,
      });

      expect(type, 'MT_INFO');
      expect(code, 5);
      expect(data, 75);
    });

    test('"results" events deserialize CubeResultData fields', () async {
      List<CubeResultData>? seen;
      cube.onResultsReady = (r) => seen = r;
      cube.startListening();

      await harness.pushEvent({
        'type': 'results',
        'results': [
          {
            'name': 'Rheuma',
            'value': '1.23',
            'unit': 'mg/L',
            'class': 'POSITIVE',
            'validity': 0,
          },
        ],
      });

      expect(seen, isNotNull);
      expect(seen!.length, 1);
      expect(seen![0].name, 'Rheuma');
      expect(seen![0].value, '1.23');
      expect(seen![0].unit, 'mg/L');
      expect(seen![0].resultClass, 'POSITIVE');
      expect(seen![0].validity, 0);
    });

    test('unknown event types are silently ignored', () async {
      var stateCalls = 0;
      cube.onStateChanged = (_) => stateCalls++;
      cube.startListening();

      await harness.pushEvent({'type': 'something_new', 'foo': 'bar'});

      expect(stateCalls, 0);
    });
  });

  // ─────────────────────────────────────────────────────────────────────
  // MethodChannel-backed getters
  // ─────────────────────────────────────────────────────────────────────

  group('MethodChannel calls', () {
    test('getVersion returns SDK string', () async {
      harness.answerMethod('getVersion', '1.2.3');
      expect(await cube.getVersion(), '1.2.3');
    });

    test('getVersion handles null gracefully', () async {
      harness.answerMethod('getVersion', null);
      expect(await cube.getVersion(), '');
    });

    test('licenseValid returns false when null', () async {
      harness.answerMethod('licenseValid', null);
      expect(await cube.licenseValid(), false);
    });

    test('startScan forwards timeout argument', () async {
      harness.answerMethod('startScan', true);

      final ok = await cube.startScan(timeoutMs: 9000);

      expect(ok, true);
      final call = harness.calls.singleWhere((c) => c.method == 'startScan');
      expect(call.arguments, {'timeoutMs': 9000});
    });

    test('connectDevice forwards index and disableButton', () async {
      harness.answerMethod('connectDevice', true);

      final ok = await cube.connectDevice(2, disableButton: true);

      expect(ok, true);
      final call = harness.calls.singleWhere((c) => c.method == 'connectDevice');
      expect(call.arguments, {'index': 2, 'disableButton': true});
    });

    test('startEvaluation forwards useTimer + configAssetName', () async {
      harness.answerMethod('startEvaluation', true);

      await cube.startEvaluation(
        useTimer: true,
        configAssetName: 'cube_test_config.bin',
        requireBundledConfig: true,
      );

      final call =
          harness.calls.singleWhere((c) => c.method == 'startEvaluation');
      expect(call.arguments, {
        'useTimer': true,
        'requireBundledConfig': true,
        'configAssetName': 'cube_test_config.bin',
      });
    });

    test('startEvaluation forwards configAbsolutePath / configUri when set', () async {
      harness.answerMethod('startEvaluation', true);

      await cube.startEvaluation(
        useTimer: true,
        configAbsolutePath: '/data/user/0/.../picked.config',
        configUri: 'content://com.android.providers.../42',
      );

      final call =
          harness.calls.singleWhere((c) => c.method == 'startEvaluation');
      expect(call.arguments, {
        'useTimer': true,
        'requireBundledConfig': false,
        'configAbsolutePath': '/data/user/0/.../picked.config',
        'configUri': 'content://com.android.providers.../42',
      });
    });

    test('startEvaluation omits configAssetName when not provided', () async {
      harness.answerMethod('startEvaluation', true);

      await cube.startEvaluation(useTimer: false);

      final call =
          harness.calls.singleWhere((c) => c.method == 'startEvaluation');
      expect(call.arguments, {
        'useTimer': false,
        'requireBundledConfig': false,
      });
    });

    test('getMeasurements parses list and coerces numeric fields', () async {
      harness.answerMethod('getMeasurements', [
        {
          'index': 5,
          'uid': 'UID-1',
          'deviceSerial': 'SN-123',
          'dateTime': '2026-05-05T12:00:00Z',
          'temperature': 22.5,
          'cfgName': 'Rheuma',
        },
      ]);

      final list = await cube.getMeasurements();

      expect(list, hasLength(1));
      expect(list.first.index, 5);
      expect(list.first.deviceSerial, 'SN-123');
      expect(list.first.temperature, 22.5);
    });

    test('getResults parses class field as resultClass', () async {
      harness.answerMethod('getResults', [
        {
          'name': 'COVID',
          'value': '0.1',
          'unit': '',
          'class': 'NEGATIVE',
          'validity': 0,
        },
      ]);

      final results = await cube.getResults();

      expect(results, hasLength(1));
      expect(results.first.resultClass, 'NEGATIVE');
    });
  });

  // ─────────────────────────────────────────────────────────────────────
  // submitResults — covers _determineResultString indirectly
  // ─────────────────────────────────────────────────────────────────────

  group('submitResults / _determineResultString', () {
    test('classifies POSITIVE on explicit class', () async {
      harness.answerMethod('getResults', [
        {'class': 'POSITIVE', 'name': 'X', 'value': '0', 'unit': '', 'validity': 0},
      ]);

      final out = await cube.submitResults(
        testTypeId: 'rheumacheck',
        deviceSerial: 'SN-1',
      );

      expect(out.success, true);
      expect(api.lastBody!['result'], 'POSITIVE');
      expect(api.lastBody!['testTypeId'], 'rheumacheck');
      expect(api.lastBody!['deviceSerial'], 'SN-1');
    });

    test('accepts short-form POS / NEG class strings', () async {
      harness.answerMethod('getResults', [
        {'class': 'POS', 'name': 'X', 'value': '0', 'unit': '', 'validity': 0},
      ]);

      await cube.submitResults(testTypeId: 't');
      expect(api.lastBody!['result'], 'POSITIVE');

      harness.answerMethod('getResults', [
        {'class': 'NEG', 'name': 'X', 'value': '0', 'unit': '', 'validity': 0},
      ]);
      await cube.submitResults(testTypeId: 't');
      expect(api.lastBody!['result'], 'NEGATIVE');
    });

    test('does not invent POSITIVE from numeric value when class missing',
        () async {
      harness.answerMethod('getResults', [
        {'class': '', 'name': 'X', 'value': '0.9', 'unit': '', 'validity': 0},
      ]);

      await cube.submitResults(testTypeId: 't');
      expect(api.lastBody!['result'], 'INCONCLUSIVE');
    });

    test('defaults to INCONCLUSIVE when nothing classifies', () async {
      harness.answerMethod('getResults', [
        {'class': '', 'name': 'X', 'value': '0.1', 'unit': '', 'validity': 0},
      ]);

      await cube.submitResults(testTypeId: 't');
      expect(api.lastBody!['result'], 'INCONCLUSIVE');
    });

    test('maps INVALID / INCONCLUSIVE class strings', () async {
      harness.answerMethod('getResults', [
        {'class': 'INVALID', 'name': 'X', 'value': '0', 'unit': '', 'validity': 0},
      ]);
      await cube.submitResults(testTypeId: 't');
      expect(api.lastBody!['result'], 'INVALID');

      harness.answerMethod('getResults', [
        {
          'class': 'INCONCLUSIVE',
          'name': 'X',
          'value': '0',
          'unit': '',
          'validity': 0,
        },
      ]);
      await cube.submitResults(testTypeId: 't');
      expect(api.lastBody!['result'], 'INCONCLUSIVE');
    });

    test('returns failure CubeTestResult when no results available', () async {
      harness.answerMethod('getResults', []);

      final out = await cube.submitResults(testTypeId: 't');

      expect(out.success, false);
      expect(out.error, contains('No Cube results'));
      expect(api.callCount, 0);
    });
  });

  // ─────────────────────────────────────────────────────────────────────
  // runTestAndSubmit — full orchestration
  // ─────────────────────────────────────────────────────────────────────

  group('runTestAndSubmit', () {
    test('treats IM_* msgCodes as INFO when msgType is not MT_INFO', () async {
      harness.answerMethod('startEvaluation', true);
      harness.answerMethod('readDeviceDatabase', true);
      harness.answerMethod('selectMeasurement', true);
      measurementsBeforeAfter([], [
        {
          'index': 0,
          'uid': 'u',
          'deviceSerial': 'SN',
          'dateTime': freshDeviceTime(),
          'temperature': 22.0,
          'cfgName': 'x',
        },
      ]);
      harness.answerMethod('getResults', [
        {
          'class': 'NEGATIVE',
          'name': 'CRP',
          'value': '0',
          'unit': 'mg/L',
          'validity': 0,
          'measureLink': 'u',
        },
      ]);
      cube.startListening();

      final future = cube.runTestAndSubmit(testTypeId: 'crp');
      await Future<void>.delayed(const Duration(milliseconds: 30));

      Future<void> push(int code, {String msgType = 'MT_USER_DEFINED', int data = 0}) =>
          harness.pushEvent({
            'type': 'message',
            'msgType': msgType,
            'msgCode': code,
            'msgData': data,
          });

      await push(3); // IM_PLACE_WHITE
      await push(4); // IM_PLACE_TEST
      await push(5, data: 5); // IM_TIMER_RUNNING
      await push(6); // IM_EVALUATION_RUNNING
      await push(8, data: 0); // IM_MEASUREMENT_DONE
      await Future<void>.delayed(const Duration(milliseconds: 30));
      await push(9); // IM_MEASURE_COUNT

      final result = await future;
      expect(result.success, true);
    });

    test('infoMessage from native overrides wrong msgCode (string codes safe)', () async {
      harness.answerMethod('startEvaluation', true);
      harness.answerMethod('readDeviceDatabase', true);
      harness.answerMethod('selectMeasurement', true);
      measurementsBeforeAfter([], [
        {
          'index': 0,
          'uid': 'u',
          'deviceSerial': 'SN',
          'dateTime': freshDeviceTime(),
          'temperature': 22.0,
          'cfgName': 'x',
        },
      ]);
      harness.answerMethod('getResults', [
        {
          'class': 'NEGATIVE',
          'name': 'CRP',
          'value': '0',
          'unit': 'mg/L',
          'validity': 0,
          'measureLink': 'u',
        },
      ]);
      cube.startListening();

      final future = cube.runTestAndSubmit(testTypeId: 'crp');
      await Future<void>.delayed(const Duration(milliseconds: 30));

      await harness.pushEvent({
        'type': 'message',
        'msgType': 'MT_PROGRESS',
        'msgCode': '0', // string; wrong raw assay code
        'msgData': '0',
        'infoMessage': 'IM_PLACE_WHITE',
      });
      await harness.pushEvent({
        'type': 'message',
        'msgType': 'MT_INFO',
        'msgCode': 4,
        'msgData': 0,
      });
      await harness.pushEvent({
        'type': 'message',
        'msgType': 'MT_INFO',
        'msgCode': 5,
        'msgData': 1,
      });
      await harness.pushEvent({
        'type': 'message',
        'msgType': 'MT_INFO',
        'msgCode': 6,
        'msgData': 0,
      });
      await harness.pushEvent({
        'type': 'message',
        'msgType': 'MT_INFO',
        'msgCode': 8,
        'msgData': 0,
      });
      await Future<void>.delayed(const Duration(milliseconds: 30));
      await harness.pushEvent({
        'type': 'message',
        'msgType': 'MT_INFO',
        'msgCode': 9,
        'msgData': 0,
      });

      final result = await future;
      expect(result.success, true);
    });

    test('drives placeWhite → placeTest → timer → evaluate → done → submit', () async {
      // Wire happy-path MethodChannel responses.
      harness.answerMethod('startEvaluation', true);
      harness.answerMethod('readDeviceDatabase', true);
      harness.answerMethod('selectMeasurement', true);
      measurementsBeforeAfter([], [
        {
          'index': 7,
          'uid': 'UID-7',
          'deviceSerial': 'SN-007',
          'dateTime': freshDeviceTime(),
          'temperature': 22.0,
          'cfgName': 'Rheuma',
        },
      ]);
      harness.answerMethod('getResults', [
        {
          'class': 'POSITIVE',
          'name': 'Rheuma',
          'value': '1.0',
          'unit': 'mg/L',
          'validity': 0,
          'measureLink': 'UID-7',
        },
      ]);

      final steps = <CubeMeasureStep>[];
      cube.startListening();

      // Run the orchestration concurrently with our event injection.
      final future = cube.runTestAndSubmit(
        testTypeId: 'rheumacheck',
        onStep: (s) => steps.add(s.step),
      );

      // Give CubeService a moment to install its message/state listeners
      // and start the evaluation MethodChannel call.
      await Future<void>.delayed(const Duration(milliseconds: 30));

      // Simulate the SDK message stream the Cube device would send.
      Future<void> push(int code, {int data = 0}) => harness.pushEvent({
            'type': 'message',
            'msgType': 'MT_INFO',
            'msgCode': code,
            'msgData': data,
          });

      await push(3); // IM_PLACE_WHITE
      await push(4); // IM_PLACE_TEST
      await push(5, data: 30); // IM_TIMER_RUNNING (30s remaining)
      await push(6); // IM_EVALUATION_RUNNING
      await push(8, data: 7); // IM_MEASUREMENT_DONE on slot 7
      // Allow stateCompleter to resolve and CubeService to call readDeviceDatabase.
      await Future<void>.delayed(const Duration(milliseconds: 30));
      await push(9); // IM_MEASURE_COUNT (database read complete)

      final result = await future;

      // Result derived from the fake ApiService response.
      expect(result.success, true);
      expect(result.result, 'POSITIVE');

      // Backend received the right payload.
      expect(api.lastBody!['testTypeId'], 'rheumacheck');
      expect(api.lastBody!['deviceSerial'], 'SN-007');
      expect(api.lastBody!['result'], 'POSITIVE');
      expect((api.lastBody!['resultData'] as List).first['name'], 'Rheuma');

      // Step machine progressed through every phase.
      expect(steps, contains(CubeMeasureStep.starting));
      expect(steps, contains(CubeMeasureStep.placeWhite));
      expect(steps, contains(CubeMeasureStep.placeTest));
      expect(steps, contains(CubeMeasureStep.timerRunning));
      expect(steps, contains(CubeMeasureStep.evaluating));
      expect(steps, contains(CubeMeasureStep.readingResults));
      expect(steps, contains(CubeMeasureStep.submitting));
      expect(steps, contains(CubeMeasureStep.done));

      // useTimer defaults to true.
      final evalCall =
          harness.calls.singleWhere((c) => c.method == 'startEvaluation');
      expect((evalCall.arguments as Map)['useTimer'], true);
    });

    test('returns error when startEvaluation fails', () async {
      harness.answerMethod('startEvaluation', false);
      cube.startListening();

      final result = await cube.runTestAndSubmit(testTypeId: 'rheumacheck');

      expect(result.success, false);
      expect(result.error, contains('Messung konnte nicht gestartet'));
      expect(api.callCount, 0);
    });

    test('reports SDK error message when MT_ERROR arrives', () async {
      harness.answerMethod('startEvaluation', true);
      cube.startListening();

      final future = cube.runTestAndSubmit(testTypeId: 'rheumacheck');
      await Future<void>.delayed(const Duration(milliseconds: 30));

      await harness.pushEvent({
        'type': 'message',
        'msgType': 'MT_ERROR',
        'msgCode': 42,
        'msgData': 1,
      });

      final result = await future;

      expect(result.success, false);
      expect(result.error, contains('SDK-Fehlercode 42'));
      expect(api.callCount, 0);
    });

    test('forwards configAbsolutePath via runTestAndSubmit to startEvaluation', () async {
      harness.answerMethod('startEvaluation', true);
      cube.startListening();

      final future = cube.runTestAndSubmit(
        testTypeId: 't',
        useTimer: false,
        configAbsolutePath: '/sdcard/Download/pcr_assay.config',
      );
      await Future<void>.delayed(const Duration(milliseconds: 30));
      await harness.pushEvent({
        'type': 'message',
        'msgType': 'MT_ERROR',
        'msgCode': 1,
        'msgData': 0,
      });
      await future;

      final evalCall =
          harness.calls.singleWhere((c) => c.method == 'startEvaluation');
      final m = Map<String, dynamic>.from(evalCall.arguments as Map);
      expect(m['configAbsolutePath'], '/sdcard/Download/pcr_assay.config');
      expect(m['useTimer'], false);
    });

    test('forwards useTimer=false when caller opts out', () async {
      harness.answerMethod('startEvaluation', true);
      // We don't progress past startEvaluation — just inspect the args and
      // then end the run via an SDK error so the test exits quickly.
      cube.startListening();

      final future = cube.runTestAndSubmit(
        testTypeId: 't',
        useTimer: false,
      );
      await Future<void>.delayed(const Duration(milliseconds: 30));
      await harness.pushEvent({
        'type': 'message',
        'msgType': 'MT_ERROR',
        'msgCode': 1,
        'msgData': 0,
      });
      await future;

      final evalCall =
          harness.calls.singleWhere((c) => c.method == 'startEvaluation');
      expect((evalCall.arguments as Map)['useTimer'], false);
    });
  });

  // ─────────────────────────────────────────────────────────────────────
  // Early pick of the new measurement while the full device DB read runs
  // (the SDK sends IM_MEASURE_COUNT only after reading every stored record).
  // ─────────────────────────────────────────────────────────────────────

  group('device timestamp helpers', () {
    test('parseDeviceDateTime accepts the Android SDK format (local time)', () {
      expect(CubeService.parseDeviceDateTime('2026-11-24 11:07:24'),
          DateTime(2026, 11, 24, 11, 7, 24));
    });


    test('parseDeviceDateTime rejects anything else (fail closed)', () {
      for (final raw in ['', '2026-05-05T12:00:00Z', '2026-13-01 00:00:00', '24.11.2026 11:07', 'null']) {
        expect(CubeService.parseDeviceDateTime(raw), isNull, reason: raw);
      }
    });

    test('isFreshMeasurement uses the evaluation start and clock skew', () {
      final start = DateTime(2026, 11, 24, 11, 0, 0);
      final now = DateTime(2026, 11, 24, 11, 5, 0);
      CubeMeasurementInfo at(String t) => CubeMeasurementInfo(
          index: 0, uid: 'U', deviceSerial: 'S', dateTime: t, temperature: 0, cfgName: 'C');
      expect(CubeService.isFreshMeasurement(at('2026-11-24 11:03:00'), start, now), isTrue);
      expect(CubeService.isFreshMeasurement(at('2026-11-24 10:58:30'), start, now), isTrue); // within skew
      expect(CubeService.isFreshMeasurement(at('2026-11-24 10:57:59'), start, now), isFalse); // before start - skew
      expect(CubeService.isFreshMeasurement(at('2026-11-24 11:07:01'), start, now), isFalse); // future beyond skew
      expect(CubeService.isFreshMeasurement(at('2026-11-23 11:03:00'), start, now), isFalse); // old record
      expect(CubeService.isFreshMeasurement(at('garbage'), start, now), isFalse);
    });

    test('early-pick window: no 2 min skew below the evaluation start', () {
      final start = DateTime(2026, 11, 24, 11, 0, 0);
      final now = DateTime(2026, 11, 24, 11, 5, 0);
      CubeMeasurementInfo at(String t) => CubeMeasurementInfo(
          index: 0, uid: 'U', deviceSerial: 'S', dateTime: t, temperature: 0, cfgName: 'C');
      const tight = CubeService.earlyPickLowerTolerance;
      // A previous run's record 30 s before the start: fresh for the full-read
      // path (2 min skew), not for the early pick.
      expect(CubeService.isFreshMeasurement(at('2026-11-24 10:59:30'), start, now), isTrue);
      expect(CubeService.isFreshMeasurement(at('2026-11-24 10:59:30'), start, now, lowerSkew: tight), isFalse);
      expect(CubeService.isFreshMeasurement(at('2026-11-24 10:59:58'), start, now, lowerSkew: tight), isTrue);
      expect(CubeService.isFreshMeasurement(at('2026-11-24 11:00:01'), start, now, lowerSkew: tight), isTrue);
    });

    group('identifyNewMeasurement', () {
      final start = DateTime(2026, 11, 24, 11, 0, 0);
      final now = DateTime(2026, 11, 24, 11, 5, 0);
      CubeMeasurementInfo m(String uid, String t) => CubeMeasurementInfo(
          index: 0, uid: uid, deviceSerial: 'S', dateTime: t, temperature: 0, cfgName: 'C');

      test('exactly one UID not seen before: taken only if its timestamp is readable and fresh', () {
        expect(CubeService.identifyNewMeasurement(
            [m('OLD', '2025-01-01 00:00:00'), m('NEW', '2026-11-24 11:03:00')], {'OLD'}, start, now)?.uid, 'NEW');
      });

      test('a single new UID with an unparseable timestamp is rejected (fail closed)', () {
        expect(CubeService.identifyNewMeasurement(
            [m('OLD', '2025-01-01 00:00:00'), m('NEW', 'unparseable')], {'OLD'}, start, now), isNull);
        expect(CubeService.identifyNewMeasurement([m('NEW', '')], {'OLD'}, start, now), isNull);
      });

      test('a single new UID with a readable stale timestamp is rejected (DB import)', () {
        expect(CubeService.identifyNewMeasurement(
            [m('OLD', '2025-01-01 00:00:00'), m('IMPORTED', '2025-06-01 10:00:00')], {'OLD'}, start, now), isNull);
      });

      test('no new UID: null (an old row is never chosen)', () {
        expect(CubeService.identifyNewMeasurement([m('OLD', '2026-11-24 11:03:00')], {'OLD'}, start, now), isNull);
      });

      test('several new UIDs: only a single fresh one qualifies', () {
        final listed = [m('A', '2025-01-01 00:00:00'), m('B', '2026-11-24 11:03:00')];
        expect(CubeService.identifyNewMeasurement(listed, <String>{}, start, now)?.uid, 'B');
        final twoFresh = [m('A', '2026-11-24 11:02:00'), m('B', '2026-11-24 11:03:00')];
        expect(CubeService.identifyNewMeasurement(twoFresh, <String>{}, start, now), isNull);
      });

      test('unknown snapshot: the only listed row is NOT assumed new unless fresh', () {
        expect(CubeService.identifyNewMeasurement([m('OLD', '2025-01-01 00:00:00')], null, start, now), isNull);
        expect(CubeService.identifyNewMeasurement([m('NEW', '2026-11-24 11:03:00')], null, start, now)?.uid, 'NEW');
      });
    });
  });

  group('runTestAndSubmit before the full DB read ends', () {
    String deviceNow([Duration offset = Duration.zero]) {
      final t = DateTime.now().add(offset);
      String two(int v) => v.toString().padLeft(2, '0');
      return '${t.year}-${two(t.month)}-${two(t.day)} ${two(t.hour)}:${two(t.minute)}:${two(t.second)}';
    }

    Map<String, Object?> measurement(int index, String uid, String dateTime) => {
          'index': index,
          'uid': uid,
          'deviceSerial': 'SN-$uid',
          'dateTime': dateTime,
          'temperature': 22.0,
          'cfgName': 'CRP',
        };

    Map<String, Object?> row(String measureLink, {String cls = 'NEGATIVE'}) => {
          'class': cls,
          'name': 'CRP',
          'value': '<0,5',
          'unit': 'mg/L',
          'validity': 0,
          'measureLink': measureLink,
        };

    Future<void> pushInfo(int code, {int data = 0}) => harness.pushEvent({
          'type': 'message',
          'msgType': 'MT_INFO',
          'msgCode': code,
          'msgData': data,
        });

    /// Runs the flow up to IM_MEASUREMENT_DONE, then sends IM_MEASURE_COUNT
    /// (9, full read finished) after [sendMeasureCountAfter] (default 3 s, so
    /// an early pick happens first and is then re-checked after the read).
    Future<CubeTestResult> run({Duration? sendMeasureCountAfter = const Duration(milliseconds: 3000)}) async {
      harness.answerMethod('startEvaluation', true);
      harness.answerMethod('readDeviceDatabase', true);
      cube.startListening();
      final future = cube.runTestAndSubmit(testTypeId: 'crp');
      await Future<void>.delayed(const Duration(milliseconds: 30));
      await pushInfo(6); // IM_EVALUATION_RUNNING
      await pushInfo(8, data: 0); // IM_MEASUREMENT_DONE, index 0
      if (sendMeasureCountAfter != null) {
        await Future<void>.delayed(sendMeasureCountAfter);
        await pushInfo(9); // IM_MEASURE_COUNT (full read finished)
      }
      return future;
    }

    test('picks the single fresh measurement by UID and submits its linked rows', () async {
      measurementsBeforeAfter([measurement(0, 'OLD-1', '2025-01-10 09:00:00')], [
        measurement(0, 'OLD-1', '2025-01-10 09:00:00'),
        measurement(1, 'NEW', deviceNow()),
      ]);
      harness.answerMethod('selectMeasurement', true);
      harness.answerMethod('getResults', [row('NEW')]);

      final result = await run();

      expect(result.success, isTrue, reason: result.error);
      final select = harness.calls.singleWhere((c) => c.method == 'selectMeasurement');
      expect((select.arguments as Map)['uid'], 'NEW');
      final snapshot = harness.calls.firstWhere((c) => c.method == 'getMeasurements');
      expect(snapshot.arguments, {'requireLoaded': true});
      expect(api.callCount, 1);
      expect(api.lastBody!['deviceSerial'], 'SN-NEW');
      expect(api.lastBody!['result'], 'NEGATIVE');
      // measureLink stays on the device side.
      expect(((api.lastBody!['resultData'] as List).single as Map).containsKey('measureLink'), isFalse);
    });

    test('fails closed when result rows belong to another measurement', () async {
      measurementsBeforeAfter([], [measurement(0, 'NEW', deviceNow())]);
      harness.answerMethod('selectMeasurement', true);
      harness.answerMethod('getResults', [row('OLD-1', cls: 'POSITIVE')]);

      final result = await run();

      expect(result.success, isFalse);
      expect(api.callCount, 0);
    });

    test('fails closed on the early path when rows carry no measureLink', () async {
      measurementsBeforeAfter([], [measurement(0, 'NEW', deviceNow())]);
      harness.answerMethod('selectMeasurement', true);
      harness.answerMethod('getResults', [
        {'class': 'NEGATIVE', 'name': 'CRP', 'value': '<0,5', 'unit': 'mg/L', 'validity': 0},
      ]);

      final result = await run();

      expect(result.success, isFalse);
      expect(api.callCount, 0);
    });

    test('two new fresh candidates stay ambiguous after the full read: fails closed', () async {
      measurementsBeforeAfter([], [
        measurement(0, 'NEW-A', deviceNow()),
        measurement(1, 'NEW-B', deviceNow()),
      ]);
      harness.answerMethod('selectMeasurement', true);
      harness.answerMethod('getResults', [row('NEW-A')]);

      final result = await run(sendMeasureCountAfter: const Duration(milliseconds: 900));

      expect(result.success, isFalse);
      expect(harness.calls.where((c) => c.method == 'selectMeasurement'), isEmpty);
      expect(api.callCount, 0);
      // The post-read wait polls for an identifiable record until measurementListTimeout.
    });

    test('a previous in-window measurement that was already known is never picked', () async {
      // PREV was recorded seconds ago (e.g. a retry) and is fresh; the new
      // row only becomes visible later in the read.
      final prev = measurement(0, 'PREV', deviceNow(const Duration(seconds: -30)));
      final shownAt = DateTime.now().add(const Duration(milliseconds: 1500));
      harness.whenMethod('getMeasurements', (_) async {
        if (!evaluationStarted()) return [prev];
        return DateTime.now().isBefore(shownAt) ? [prev] : [prev, measurement(1, 'NEW', deviceNow())];
      });
      harness.answerMethod('selectMeasurement', true);
      harness.whenMethod('getResults', (_) async => [row('NEW')]);

      final result = await run();

      expect(result.success, isTrue, reason: result.error);
      final select = harness.calls.singleWhere((c) => c.method == 'selectMeasurement');
      expect((select.arguments as Map)['uid'], 'NEW');
    });

    test('non-fresh new row (e.g. imported by the DB read): never selected, fails closed', () async {
      measurementsBeforeAfter([measurement(0, 'OLD-1', '2025-01-10 09:00:00')], [
        measurement(0, 'OLD-1', '2025-01-10 09:00:00'),
        measurement(1, 'NEW', '2025-01-10 09:05:00'),
      ]);
      harness.answerMethod('selectMeasurement', true);
      harness.answerMethod('getResults', [row('NEW')]);

      harness.answerMethod('startEvaluation', true);
      harness.answerMethod('readDeviceDatabase', true);
      cube.startListening();
      final future = cube.runTestAndSubmit(testTypeId: 'crp');
      await Future<void>.delayed(const Duration(milliseconds: 30));
      await pushInfo(8, data: 0);
      await Future<void>.delayed(const Duration(milliseconds: 900));
      expect(harness.calls.where((c) => c.method == 'selectMeasurement'), isEmpty);
      await pushInfo(9);
      final result = await future;

      expect(result.success, isFalse);
      expect(harness.calls.where((c) => c.method == 'selectMeasurement'), isEmpty);
      expect(api.callCount, 0);
      // The post-read wait polls for an identifiable record until measurementListTimeout.
    });

    test('after the full read, keeps polling past an unidentifiable new UID until the run\'s record appears', () async {
      // The read imports a stale record first (new UID, readable old
      // timestamp: not identifiable); the run's own fresh record shows up
      // only later. Returning on the first new UID would fail this run.
      final imported = measurement(1, 'IMPORTED', '2025-01-10 09:05:00');
      final old = measurement(0, 'OLD-1', '2025-01-10 09:00:00');
      final shownAt = DateTime.now().add(const Duration(milliseconds: 1500));
      harness.whenMethod('getMeasurements', (_) async {
        if (!evaluationStarted()) return [old];
        return DateTime.now().isBefore(shownAt)
            ? [old, imported]
            : [old, imported, measurement(2, 'NEW', deviceNow())];
      });
      harness.answerMethod('selectMeasurement', true);
      harness.answerMethod('getResults', [row('NEW')]);

      final result = await run(sendMeasureCountAfter: const Duration(milliseconds: 300));

      expect(result.success, isTrue, reason: result.error);
      final select = harness.calls.singleWhere((c) => c.method == 'selectMeasurement');
      expect((select.arguments as Map)['uid'], 'NEW');
      expect(api.callCount, 1);
    });

    test('unknown previous-run record arriving first in the read is never picked early', () async {
      // PREV: the previous attempt's record, stored on the Cube 30 s before
      // this evaluation started but never seen by the phone (not in the
      // snapshot). It arrives first in the partial read and is the only new
      // UID for many polls; its rows link to it. The run's own record shows
      // up later.
      final prev = measurement(1, 'PREV', deviceNow(const Duration(seconds: -30)));
      final old = measurement(0, 'OLD-1', '2025-01-10 09:00:00');
      final shownAt = DateTime.now().add(const Duration(milliseconds: 1500));
      harness.whenMethod('getMeasurements', (_) async {
        if (!evaluationStarted()) return [old];
        return DateTime.now().isBefore(shownAt) ? [old, prev] : [old, prev, measurement(2, 'NEW', deviceNow())];
      });
      harness.answerMethod('selectMeasurement', true);
      harness.whenMethod('getResults', (_) async {
        final uid = (harness.calls.lastWhere((c) => c.method == 'selectMeasurement').arguments as Map)['uid'] as String;
        return [row(uid, cls: uid == 'PREV' ? 'POSITIVE' : 'NEGATIVE')];
      });

      final result = await run();

      final selects = harness.calls.where((c) => c.method == 'selectMeasurement').toList();
      expect(selects.map((c) => (c.arguments as Map)['uid']), isNot(contains('PREV')));
      // NEW may be picked early, but the re-check after the full read still
      // lists PREV as a second fresh unknown record: fail closed.
      expect(result.success, isFalse);
      expect(api.callCount, 0);
    });

    test('unknown previous-run record and the new one both listed after the full read: fails closed', () async {
      // The run's record never becomes visible during the read, only PREV
      // does; after the read both are new and fresh (2 min skew): ambiguous.
      final prev = measurement(1, 'PREV', deviceNow(const Duration(seconds: -30)));
      var readDone = false;
      harness.whenMethod('getMeasurements', (_) async {
        if (!evaluationStarted()) return <Map<String, Object?>>[];
        return readDone ? [prev, measurement(2, 'NEW', deviceNow())] : [prev];
      });
      harness.answerMethod('selectMeasurement', true);
      harness.answerMethod('getResults', [row('PREV', cls: 'POSITIVE')]);
      harness.answerMethod('startEvaluation', true);
      harness.answerMethod('readDeviceDatabase', true);
      cube.startListening();

      final future = cube.runTestAndSubmit(testTypeId: 'crp');
      await Future<void>.delayed(const Duration(milliseconds: 30));
      await pushInfo(8, data: 0);
      await Future<void>.delayed(const Duration(milliseconds: 900));
      expect(harness.calls.where((c) => c.method == 'selectMeasurement'), isEmpty);
      readDone = true;
      await pushInfo(9);
      final result = await future;

      expect(result.success, isFalse);
      expect(harness.calls.where((c) => c.method == 'selectMeasurement'), isEmpty);
      expect(api.callCount, 0);
    });

    test('Cube clock more than 2 min off phone time: every Android run fails closed', () async {
      // Phone clock 3 min ahead of the Cube: the run's record looks stale.
      cube.clock = () => DateTime.now().add(const Duration(minutes: 3));
      measurementsBeforeAfter([], [measurement(0, 'NEW', deviceNow())]);
      harness.answerMethod('selectMeasurement', true);
      harness.answerMethod('getResults', [row('NEW')]);

      final result = await run(sendMeasureCountAfter: const Duration(milliseconds: 900));

      expect(result.success, isFalse);
      expect(harness.calls.where((c) => c.method == 'selectMeasurement'), isEmpty);
      expect(api.callCount, 0);
    });

    test('full read, list lags: only the previous run\'s record for 400 ms, then both: fails closed', () async {
      // Round-4 repro: PREV (previous attempt, 30 s before this start, never
      // seen by the phone) is the only new UID for 400 ms after IM_MEASURE_COUNT.
      final prev = measurement(1, 'PREV', deviceNow(const Duration(seconds: -30)));
      final old = measurement(0, 'OLD-1', '2025-01-10 09:00:00');
      DateTime? readDoneAt;
      harness.whenMethod('getMeasurements', (_) async {
        if (!evaluationStarted()) return [old];
        if (readDoneAt == null) return [old];
        return DateTime.now().isBefore(readDoneAt.add(const Duration(milliseconds: 400)))
            ? [old, prev]
            : [old, prev, measurement(2, 'NEW', deviceNow())];
      });
      harness.answerMethod('selectMeasurement', true);
      harness.answerMethod('getResults', [row('PREV', cls: 'POSITIVE')]);
      harness.answerMethod('startEvaluation', true);
      harness.answerMethod('readDeviceDatabase', true);
      cube.startListening();

      final future = cube.runTestAndSubmit(testTypeId: 'crp');
      await Future<void>.delayed(const Duration(milliseconds: 30));
      await pushInfo(8, data: 0);
      await Future<void>.delayed(const Duration(milliseconds: 300));
      readDoneAt = DateTime.now();
      await pushInfo(9);
      final result = await future;

      expect(harness.calls.where((c) => c.method == 'selectMeasurement'), isEmpty);
      expect(result.success, isFalse);
      expect(api.callCount, 0);
    });

    test('full read: a candidate seen on only one poll is not taken (identity and new-UID set must be stable)', () async {
      // The first poll after the read lists only X (fresh, unknown); every
      // later poll lists X and NEW: two fresh candidates, ambiguous.
      final old = measurement(0, 'OLD-1', '2025-01-10 09:00:00');
      var afterRead = false;
      var pollsAfterRead = 0;
      harness.whenMethod('getMeasurements', (_) async {
        if (!evaluationStarted() || !afterRead) return [old];
        pollsAfterRead++;
        final x = measurement(1, 'X', deviceNow());
        return pollsAfterRead == 1 ? [old, x] : [old, x, measurement(2, 'NEW', deviceNow())];
      });
      harness.answerMethod('selectMeasurement', true);
      harness.answerMethod('getResults', [row('X')]);
      harness.answerMethod('startEvaluation', true);
      harness.answerMethod('readDeviceDatabase', true);
      cube.startListening();

      final future = cube.runTestAndSubmit(testTypeId: 'crp');
      await Future<void>.delayed(const Duration(milliseconds: 30));
      await pushInfo(8, data: 0);
      await Future<void>.delayed(const Duration(milliseconds: 300));
      await pushInfo(9);
      afterRead = true;
      final result = await future;

      expect(harness.calls.where((c) => c.method == 'selectMeasurement'), isEmpty);
      expect(result.success, isFalse);
      expect(api.callCount, 0);
    });

    test('early pick: an unknown record stamped ahead of the phone clock is not taken; re-check fails closed', () async {
      // Round-4 repro: PREV stamped +60 s (Cube clock jump), NEW listed 1.5 s later.
      final prev = measurement(1, 'PREV', deviceNow(const Duration(seconds: 60)));
      final old = measurement(0, 'OLD-1', '2025-01-10 09:00:00');
      final shownAt = DateTime.now().add(const Duration(milliseconds: 1500));
      harness.whenMethod('getMeasurements', (_) async {
        if (!evaluationStarted()) return [old];
        return DateTime.now().isBefore(shownAt) ? [old, prev] : [old, prev, measurement(2, 'NEW', deviceNow())];
      });
      harness.answerMethod('selectMeasurement', true);
      harness.whenMethod('getResults', (_) async {
        final uid = (harness.calls.lastWhere((c) => c.method == 'selectMeasurement').arguments as Map)['uid'] as String;
        return [row(uid, cls: uid == 'PREV' ? 'POSITIVE' : 'NEGATIVE')];
      });

      final result = await run();

      final selects = harness.calls.where((c) => c.method == 'selectMeasurement');
      expect(selects.map((c) => (c.arguments as Map)['uid']), isNot(contains('PREV')));
      expect(result.success, isFalse);
      expect(api.callCount, 0);
    });

    test('early pick re-check: a second fresh unknown record that appears late in the read fails closed', () async {
      // NEW is picked early; LATE (fresh within the 2 min full-read rule, but
      // stamped before this start) only shows up near the end of the read.
      final old = measurement(0, 'OLD-1', '2025-01-10 09:00:00');
      final lateAt = DateTime.now().add(const Duration(milliseconds: 2000));
      harness.whenMethod('getMeasurements', (_) async {
        if (!evaluationStarted()) return [old];
        final listed = [old, measurement(1, 'NEW', deviceNow())];
        if (!DateTime.now().isBefore(lateAt)) {
          listed.add(measurement(2, 'LATE', deviceNow(const Duration(seconds: -40))));
        }
        return listed;
      });
      harness.answerMethod('selectMeasurement', true);
      harness.answerMethod('getResults', [row('NEW')]);

      final result = await run();

      final select = harness.calls.singleWhere((c) => c.method == 'selectMeasurement');
      expect((select.arguments as Map)['uid'], 'NEW');
      expect(result.success, isFalse);
      expect(api.callCount, 0);
    });

    test('no early pick when the snapshot failed (knownUids unknown)', () async {
      harness.whenMethod('getMeasurements', (call) async {
        if ((call.arguments as Map?)?['requireLoaded'] == true) {
          throw PlatformException(code: 'NOT_LOADED', message: 'SDK list not loaded');
        }
        return evaluationStarted() ? [measurement(0, 'NEW', deviceNow())] : <Map<String, Object?>>[];
      });
      harness.answerMethod('selectMeasurement', true);
      harness.answerMethod('getResults', [row('NEW')]);
      harness.answerMethod('startEvaluation', true);
      harness.answerMethod('readDeviceDatabase', true);
      cube.startListening();

      final future = cube.runTestAndSubmit(testTypeId: 'crp');
      await Future<void>.delayed(const Duration(milliseconds: 30));
      await pushInfo(8, data: 0);
      await Future<void>.delayed(const Duration(milliseconds: 1200));
      expect(harness.calls.where((c) => c.method == 'selectMeasurement'), isEmpty);
      await pushInfo(9);
      final result = await future;

      // After the full read the single fresh record is identified as usual.
      expect(result.success, isTrue, reason: result.error);
      expect((harness.calls.singleWhere((c) => c.method == 'selectMeasurement').arguments as Map)['uid'], 'NEW');
    });

    test('Android full-read path: result rows without measureLink fail closed', () async {
      // NEW becomes visible only after the read, so the full-read path selects it.
      var afterRead = false;
      harness.whenMethod('getMeasurements', (_) async =>
          evaluationStarted() && afterRead ? [measurement(0, 'NEW', deviceNow())] : <Map<String, Object?>>[]);
      harness.answerMethod('selectMeasurement', true);
      harness.answerMethod('getResults', [
        {'class': 'NEGATIVE', 'name': 'CRP', 'value': '<0,5', 'unit': 'mg/L', 'validity': 0},
      ]);
      harness.answerMethod('startEvaluation', true);
      harness.answerMethod('readDeviceDatabase', true);
      cube.startListening();

      final future = cube.runTestAndSubmit(testTypeId: 'crp');
      await Future<void>.delayed(const Duration(milliseconds: 30));
      await pushInfo(8, data: 0);
      await Future<void>.delayed(const Duration(milliseconds: 300));
      afterRead = true;
      await pushInfo(9);
      final result = await future;

      expect(harness.calls.singleWhere((c) => c.method == 'selectMeasurement'), isNotNull);
      expect(result.success, isFalse);
      expect(api.callCount, 0);
    });

    test('iOS: after the full read waits until the bridge-reported index is listed', () async {
      debugDefaultTargetPlatformOverride = TargetPlatform.iOS;
      addTearDown(() => debugDefaultTargetPlatformOverride = null);
      final old = measurement(0, 'OLD-1', '2025-01-10 09:00:00');
      final pinnedAt = DateTime.now().add(const Duration(milliseconds: 1200));
      harness.whenMethod('getMeasurements', (_) async =>
          DateTime.now().isBefore(pinnedAt) ? [old] : [old, measurement(1, 'PINNED', deviceNow())]);
      harness.answerMethod('selectMeasurement', true);
      harness.answerMethod('getResults', [
        {'class': 'NEGATIVE', 'name': 'CRP', 'value': '<0,5', 'unit': 'mg/L', 'validity': 0},
      ]);
      harness.answerMethod('startEvaluation', true);
      harness.answerMethod('readDeviceDatabase', true);
      cube.startListening();

      final future = cube.runTestAndSubmit(testTypeId: 'crp');
      await Future<void>.delayed(const Duration(milliseconds: 30));
      await pushInfo(8, data: 1); // bridge reports the pinned row's index
      await Future<void>.delayed(const Duration(milliseconds: 100));
      await pushInfo(9);
      final result = await future;

      expect(result.success, isTrue, reason: result.error);
      final select = harness.calls.singleWhere((c) => c.method == 'selectMeasurement');
      expect((select.arguments as Map)['index'], 1);
    });

    test('iOS keeps the bridge-pinned index selection and never picks early', () async {
      debugDefaultTargetPlatformOverride = TargetPlatform.iOS;
      addTearDown(() => debugDefaultTargetPlatformOverride = null);
      measurementsBeforeAfter([measurement(0, 'OLD-1', '2025-01-10 09:00:00')], [
        measurement(0, 'OLD-1', '2025-01-10 09:00:00'),
        measurement(1, 'PINNED', deviceNow()),
      ]);
      harness.answerMethod('selectMeasurement', true);
      harness.answerMethod('getResults', [
        {'class': 'NEGATIVE', 'name': 'CRP', 'value': '<0,5', 'unit': 'mg/L', 'validity': 0},
      ]);

      harness.answerMethod('startEvaluation', true);
      harness.answerMethod('readDeviceDatabase', true);
      cube.startListening();
      final future = cube.runTestAndSubmit(testTypeId: 'crp');
      await Future<void>.delayed(const Duration(milliseconds: 30));
      await pushInfo(8, data: 1); // bridge reports the pinned row's index
      await Future<void>.delayed(const Duration(milliseconds: 900));
      expect(harness.calls.where((c) => c.method == 'selectMeasurement'), isEmpty);
      await pushInfo(9);
      final result = await future;

      expect(result.success, isTrue, reason: result.error);
      final select = harness.calls.singleWhere((c) => c.method == 'selectMeasurement');
      expect((select.arguments as Map)['index'], 1);
    });

    test('results that keep changing are never submitted', () async {
      measurementsBeforeAfter([], [measurement(0, 'NEW', deviceNow())]);
      harness.answerMethod('selectMeasurement', true);
      var n = 0;
      harness.whenMethod('getResults', (_) async => [
            {...row('NEW'), 'value': '${n++}'},
          ]);

      final result = await run();

      expect(result.success, isFalse);
      expect(api.callCount, 0);
    });
  });

  group('cubeTraceEnabled (HDX_CUBE trace gate)', () {
    test('debug builds always log', () {
      expect(cubeTraceEnabled(debugMode: true, releaseMode: false, verboseLogging: false), isTrue);
      expect(cubeTraceEnabled(debugMode: true, releaseMode: false, verboseLogging: true), isTrue);
    });

    test('profile builds log only with verbose logging on', () {
      // NAS no-incubation demo APK: profile build with CUBE_VERBOSE=false.
      expect(cubeTraceEnabled(debugMode: false, releaseMode: false, verboseLogging: false), isFalse);
      expect(cubeTraceEnabled(debugMode: false, releaseMode: false, verboseLogging: true), isTrue);
    });

    test('release builds never log, even with verbose logging on', () {
      expect(cubeTraceEnabled(debugMode: false, releaseMode: true, verboseLogging: false), isFalse);
      expect(cubeTraceEnabled(debugMode: false, releaseMode: true, verboseLogging: true), isFalse);
    });
  });

  group('CubeResultData.validityLabel', () {
    test('maps Cube SDK validity codes to German labels', () {
      expect(
        CubeResultData(
          name: 'x',
          value: '1',
          unit: '',
          resultClass: '',
          validity: 0,
        ).validityLabel,
        'Gültig',
      );
      expect(
        CubeResultData(
          name: 'x',
          value: '1',
          unit: '',
          resultClass: '',
          validity: 1,
        ).validityLabel,
        'Kein Wert',
      );
      expect(
        CubeResultData(
          name: 'x',
          value: '1',
          unit: '',
          resultClass: '',
          validity: 4,
        ).validityLabel,
        'Gerät abgelaufen',
      );
    });
  });
}
