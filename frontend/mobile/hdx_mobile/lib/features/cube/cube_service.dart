import 'dart:async';
import 'dart:developer' as developer;
import 'package:flutter/foundation.dart';
import 'package:flutter/services.dart';
import '../../core/api_service.dart';
import '../../core/constants.dart';

part 'cube_sdk_messages.dart';

/// Log tag filter: `flutter logs` / DevTools, or Android:
/// `adb logcat | grep HDX_CUBE`
///
/// Verbose timing + poll traces: set `CUBE_VERBOSE=true` in `.env` (default on).
/// Disable with `CUBE_VERBOSE=false` for quieter logs.
const String _kCubeLogScope = 'HDX_CUBE';

/// Whether `HDX_CUBE` flow traces (which include result rows, `getResults`
/// and the backend response) may be written. Debug builds always log;
/// profile builds only with verbose logging on; release builds never do,
/// whatever `.env` says. Profile builds matter: the NAS no-incubation demo
/// APK is a profile build.
@visibleForTesting
bool cubeTraceEnabled({
  required bool debugMode,
  required bool releaseMode,
  required bool verboseLogging,
}) =>
    debugMode || (verboseLogging && !releaseMode);

void _cubeTrace(String phase, String message) {
  if (!cubeTraceEnabled(
    debugMode: kDebugMode,
    releaseMode: kReleaseMode,
    verboseLogging: AppConstants.cubeVerboseLogging,
  )) {
    return;
  }
  developer.log('[$phase] $message', name: _kCubeLogScope);
}

void _cubeTracePoll(String message) {
  if (!cubeTraceEnabled(
    debugMode: kDebugMode,
    releaseMode: kReleaseMode,
    verboseLogging: AppConstants.cubeVerboseLogging,
  )) {
    return;
  }
  developer.log('[POLL] $message', name: _kCubeLogScope);
}

/// Result from Cube data processing
class CubeTestResult {
  final bool success;
  final String? testId;
  final String? result;
  /// Workflow status from the backend (`PENDING`, `IN_PROGRESS`, `COMPLETED`).
  /// Distinct from [result], which is the clinical outcome when known.
  final String? status;
  final String? error;
  final List<CubeResultData>? resultData;

  final String? certificateId;

  CubeTestResult({
    required this.success,
    this.testId,
    this.result,
    this.status,
    this.error,
    this.resultData,
    this.certificateId,
  });

  factory CubeTestResult.fromJson(Map<String, dynamic> json) {
    return CubeTestResult(
      success: json['success'] ?? false,
      testId: json['testId'],
      result: json['result'],
      status: json['status'] as String?,
      error: json['error'],
      certificateId: json['certificateId'] as String?,
      resultData: json['resultData'] != null
          ? (json['resultData'] as List)
              .map((r) => CubeResultData.fromJson(r))
              .toList()
          : null,
    );
  }
}

class CubeResultData {
  final String name;
  final String value;
  final String unit;
  final String resultClass;
  final int validity;

  /// UID of the Cube measurement this row belongs to (SDK `ResultData.measureLink`).
  /// Used to verify results match the selected measurement; never sent to the API.
  final String? measureLink;

  CubeResultData({
    required this.name,
    required this.value,
    required this.unit,
    required this.resultClass,
    required this.validity,
    this.measureLink,
  });

  factory CubeResultData.fromJson(Map<String, dynamic> json) {
    return CubeResultData(
      name: json['name'] ?? '',
      value: json['value'] ?? '',
      unit: json['unit'] ?? '',
      resultClass: json['class'] ?? '',
      validity: _toInt(json['validity']),
      measureLink: json['measureLink']?.toString(),
    );
  }

  Map<String, dynamic> toApiJson() {
    return {
      'name': name,
      'value': value,
      'unit': unit,
      'class': resultClass,
      'validity': validity,
    };
  }

  /// Cube SDK `CL_GetResultValidity` codes (Programmer's Guide §7.3).
  bool get isMeasurementValid => validity == 0;

  /// User-facing label for the measurement quality flag from the Cube device.
  String get validityLabel {
    switch (validity) {
      case 0:
        return 'Gültig';
      case 1:
        return 'Kein Wert';
      case 2:
        return 'Unendlich';
      case 3:
        return 'Ungültig';
      case 4:
        return 'Gerät abgelaufen';
      default:
        return 'Unbekannt';
    }
  }

  static int _toInt(dynamic v) {
    if (v is bool) return v ? 1 : 0;
    if (v is num) return v.toInt();
    return 0;
  }
}

/// Cube device info returned from native scan.
class CubeDeviceInfo {
  final int index;
  final String name;

  /// Communication channel reported by the SDK
  /// (e.g. `BLUETOOTH_LE`, `BLUETOOTH`, `FTDI`). Empty when unknown.
  final String commType;

  CubeDeviceInfo({
    required this.index,
    required this.name,
    this.commType = '',
  });
}

/// Measurement summary returned from native SDK.
class CubeMeasurementInfo {
  final int index;
  final String uid;
  final String deviceSerial;
  final String dateTime;
  final double temperature;
  final String cfgName;

  CubeMeasurementInfo({
    required this.index,
    required this.uid,
    required this.deviceSerial,
    required this.dateTime,
    required this.temperature,
    required this.cfgName,
  });
}

/// Identifies a step in the Cube measurement lifecycle.
enum CubeMeasureStep {
  starting,
  placeWhite,
  placeTest,
  timerRunning,
  evaluating,
  readingResults,
  submitting,
  done,
  error,
}

/// Payload for a measurement step update.
class CubeStepUpdate {
  final CubeMeasureStep step;
  final String label;
  final int? secondsLeft;

  const CubeStepUpdate({required this.step, required this.label, this.secondsLeft});
}

/// Service that bridges Flutter to the native Cube Android SDK via MethodChannel/EventChannel.
class CubeService {
  static const MethodChannel _channel =
      MethodChannel('com.homedx.cube/analysis');
  static const EventChannel _eventChannel =
      EventChannel('com.homedx.cube/events');

  final ApiService _apiService;
  StreamSubscription<dynamic>? _eventSubscription;

  /// Logs every platform call and surfaces [PlatformException] (missing channel handler,
  /// invalid args, native `result.error`, etc.).
  Future<T?> _invokeCube<T>(String method, [Object? arguments]) async {
    final argBrief = arguments == null ? '' : arguments.toString();
    _cubeTrace('NATIVE→', '$method($argBrief)');
    try {
      final result = await _channel.invokeMethod<T>(method, arguments);
      _cubeTrace('NATIVE←', '$method → ${result ?? '(null)'}');
      return result;
    } on PlatformException catch (e, st) {
      developer.log(
        'PlatformException on $method: code=${e.code} message=${e.message} details=${e.details}',
        name: _kCubeLogScope,
        error: e,
        stackTrace: st,
        level: 1000,
      );
      rethrow;
    } catch (e, st) {
      developer.log(
        'invoke $method failed: $e',
        name: _kCubeLogScope,
        error: e,
        stackTrace: st,
        level: 1000,
      );
      rethrow;
    }
  }

  void Function(String state)? onStateChanged;
  void Function(List<CubeDeviceInfo> devices)? onDevicesUpdated;
  void Function(String msgType, int msgCode, int msgData)? onMessage;
  void Function(List<CubeResultData> results)? onResultsReady;

  CubeService(this._apiService);

  /// Phone clock used for the evaluation start, freshness checks and the
  /// post-evaluation wait deadlines. Tests inject a shifted clock.
  @visibleForTesting
  DateTime Function() clock = DateTime.now;

  /// Wait for the new measurement or the end of the full device DB read
  /// (`IM_MEASURE_COUNT`).
  @visibleForTesting
  Duration newMeasurementTimeout = const Duration(seconds: 20);

  /// After the full read: wait for the run's measurement to be listed.
  @visibleForTesting
  Duration measurementListTimeout = const Duration(seconds: 20);

  /// Wait for result rows that are stable over two polls.
  @visibleForTesting
  Duration resultRowsTimeout = const Duration(seconds: 12);

  /// After an early pick: wait for the full device DB read to end before
  /// submitting, to re-check that no second fresh unknown record exists.
  @visibleForTesting
  Duration fullReadRecheckTimeout = const Duration(seconds: 20);

  void startListening() {
    if (_eventSubscription != null) {
      _cubeTrace('CHANNEL', 'startListening: already subscribed, no-op');
      return;
    }
    _cubeTrace('CHANNEL', 'startListening: subscribing to EventChannel');
    _eventSubscription = _eventChannel.receiveBroadcastStream().listen(
      _handleEvent,
      onError: (Object e, StackTrace st) {
        developer.log(
          'EventChannel stream error: $e',
          name: _kCubeLogScope,
          error: e,
          stackTrace: st,
          level: 1000,
        );
        debugPrint('CubeService EventChannel error: $e\n$st');
      },
      cancelOnError: false,
    );
  }

  void stopListening() {
    if (_eventSubscription == null) {
      _cubeTrace('CHANNEL', 'stopListening: no subscription, no-op');
      return;
    }
    _cubeTrace('CHANNEL', 'stopListening: cancelling EventChannel subscription');
    _eventSubscription?.cancel();
    _eventSubscription = null;
  }

  void _handleEvent(dynamic event) {
    try {
      if (event is! Map) {
        _cubeTrace('EVENT', 'ignored non-Map event: ${event.runtimeType} $event');
        return;
      }
      final map = Map<String, dynamic>.from(event);
      final type = map['type'] as String?;
      _cubeTrace('EVENT', 'type=$type keys=${map.keys.join(",")}');

      switch (type) {
        case 'state':
          final st = map['state']?.toString() ?? 'ST_DISCONNECTED';
          _cubeTrace('EVENT', 'state=$st');
          onStateChanged?.call(st);
          break;
        case 'devices':
          final raw = (map['devices'] as List?) ?? [];
          final devices = raw.map((d) {
            final dm = Map<String, dynamic>.from(d as Map);
            return CubeDeviceInfo(
              index: (dm['index'] as num?)?.toInt() ?? 0,
              name: dm['name']?.toString() ?? '',
              commType: dm['commType']?.toString() ?? '',
            );
          }).toList();
          _cubeTrace('EVENT', 'devices count=${devices.length} ${devices.map((d) => '#${d.index}:${d.name}[${d.commType}]').join(' | ')}');
          onDevicesUpdated?.call(devices);
          break;
        case 'message':
          var msgType = map['msgType']?.toString() ?? '';
          var msgCode = _cubeEventInt(map['msgCode']);
          final infoName = map['infoMessage']?.toString();
          if (infoName != null &&
              infoName.isNotEmpty &&
              infoName != 'IM_NO_INFO_MESSAGE') {
            final mapped = _cubeEInfoMessageNameToCode(infoName);
            if (mapped != null) {
              msgCode = mapped;
            }
          }
          final msgData = _cubeEventInt(map['msgData']);
          _cubeTrace(
            'EVENT',
            'message msgType=$msgType msgCode=$msgCode (rawCode=${_cubeEventInt(map['msgCode'])}) infoName=${infoName ?? '-'} msgData=$msgData',
          );
          onMessage?.call(msgType, msgCode, msgData);
          break;
        case 'measurements':
          _cubeTrace(
            'EVENT',
            'measurements update count=${map['count'] ?? '?'} (native DB list sync)',
          );
          break;
        case 'results':
          final raw = (map['results'] as List?) ?? [];
          _cubeTrace('EVENT', 'results batch count=${raw.length}');
          final results = raw.map((r) {
            final rm = Map<String, dynamic>.from(r as Map);
            return CubeResultData(
              name: rm['name']?.toString() ?? '',
              value: rm['value']?.toString() ?? '',
              unit: rm['unit']?.toString() ?? '',
              resultClass: rm['class']?.toString() ?? '',
              validity: CubeResultData._toInt(rm['validity']),
              measureLink: rm['measureLink']?.toString(),
            );
          }).toList();
          for (var i = 0; i < results.length && i < 8; i++) {
            final r = results[i];
            _cubeTrace('EVENT', '  result[$i] ${r.name}=${r.value} ${r.unit} class=${r.resultClass} val=${r.validity}');
          }
          if (results.length > 8) {
            _cubeTrace('EVENT', '  … ${results.length - 8} more result rows');
          }
          onResultsReady?.call(results);
          break;
        default:
          _cubeTrace('EVENT', 'unhandled type=$type full=$map');
      }
    } catch (e, st) {
      developer.log('CubeService._handleEvent: $e', name: _kCubeLogScope, error: e, stackTrace: st);
      debugPrint('CubeService._handleEvent: $e\n$st');
    }
  }

  // ── SDK info ──

  Future<String> getVersion() async {
    final version = await _invokeCube<String>('getVersion');
    return version ?? '';
  }

  Future<bool> licenseValid() async {
    final valid = await _invokeCube<bool>('licenseValid');
    return valid ?? false;
  }

  Future<String> getState() async {
    final state = await _invokeCube<String>('getState');
    return state ?? 'ST_DISCONNECTED';
  }

  // ── Scanning ──

  Future<bool> startScan({int timeoutMs = 5000}) async {
    final ok =
        await _invokeCube<bool>('startScan', {'timeoutMs': timeoutMs});
    return ok ?? false;
  }

  Future<void> stopScan() async {
    await _invokeCube<void>('stopScan');
  }

  // ── Connection ──

  Future<bool> connectDevice(int index, {bool disableButton = false}) async {
    final ok = await _invokeCube<bool>(
      'connectDevice',
      {'index': index, 'disableButton': disableButton},
    );
    return ok ?? false;
  }

  Future<void> disconnectDevice({bool shutDown = false}) async {
    await _invokeCube<void>('disconnectDevice', {'shutDown': shutDown});
  }

  Future<bool> isConnected() async {
    final connected = await _invokeCube<bool>('isConnected');
    return connected ?? false;
  }

  // ── Measurement ──

  /// [configAssetName] — optional APK asset under `android/app/src/main/assets/` (vendor `.bin`).
  ///
  /// [configAbsolutePath] — local filesystem path after a pick (e.g. [FilePicker]); passed
  /// through to Android as a readable file. Use this for `.config`/`.bin` blobs on device.
  ///
  /// [configUri] — Android `content://…` or `file://…`; use when the SAF picker only
  /// grants access via a Uri (see [FilePicker] / `getFullPath()` patterns).
  ///
  /// Source priority on Android: [configUri], then [configAbsolutePath], then
  /// [configAssetName]/[requireBundledConfig], otherwise RFID (cassette-stored config).
  Future<bool> startEvaluation({
    bool useTimer = false,
    String? configAssetName,
    bool requireBundledConfig = false,
    String? configAbsolutePath,
    String? configUri,
  }) async {
    final args = <String, dynamic>{
      'useTimer': useTimer,
      'requireBundledConfig': requireBundledConfig,
    };
    if (configAssetName != null && configAssetName.isNotEmpty) {
      args['configAssetName'] = configAssetName;
    }
    if (configAbsolutePath != null && configAbsolutePath.isNotEmpty) {
      args['configAbsolutePath'] = configAbsolutePath;
    }
    if (configUri != null && configUri.isNotEmpty) {
      args['configUri'] = configUri;
    }
    final ok = await _invokeCube<bool>('startEvaluation', args);
    return ok ?? false;
  }

  Future<bool> readDeviceDatabase() async {
    final ok = await _invokeCube<bool>('readDeviceDatabase');
    return ok ?? false;
  }

  /// With [requireLoaded], Android throws if the SDK list has not loaded yet
  /// (instead of returning an empty list).
  Future<List<CubeMeasurementInfo>> getMeasurements({bool requireLoaded = false}) async {
    final raw = await _invokeCube<List<dynamic>>(
      'getMeasurements',
      requireLoaded ? const {'requireLoaded': true} : null,
    );
    if (raw == null) return [];
    return raw.map((item) {
      final m = Map<String, dynamic>.from(item as Map);
      return CubeMeasurementInfo(
        index: (m['index'] as num?)?.toInt() ?? 0,
        uid: m['uid']?.toString() ?? '',
        deviceSerial: m['deviceSerial']?.toString() ?? '',
        dateTime: m['dateTime']?.toString() ?? '',
        temperature: (m['temperature'] as num?)?.toDouble() ?? 0.0,
        cfgName: m['cfgName']?.toString() ?? '',
      );
    }).toList();
  }

  /// Selects a measurement on the SDK. With [uid] the bridge looks it up by
  /// UID (stable while the device DB read is still adding rows); [index] is
  /// the fallback for older callers.
  Future<bool> selectMeasurement(int index, {String? uid}) async {
    final ok = await _invokeCube<bool>('selectMeasurement', {
      'index': index,
      'uid': ?uid,
    });
    return ok ?? false;
  }

  /// Parses the Android Cube device timestamp (`DeviceDateTime.toString()`,
  /// `YYYY-MM-DD HH:MM:SS`) as local time; the SDK syncs the Cube clock to
  /// phone local time (`checkUpdateDateTime`). Anything else returns null.
  /// Returns null for anything else, so callers fail closed.
  @visibleForTesting
  static DateTime? parseDeviceDateTime(String raw) {
    final m = RegExp(r'^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2}):(\d{2})$')
        .firstMatch(raw.trim());
    if (m == null) return null;
    final p = [for (var i = 1; i <= 6; i++) int.parse(m.group(i)!)];
    if (p[1] < 1 || p[1] > 12 || p[2] < 1 || p[2] > 31 || p[3] > 23 || p[4] > 59 || p[5] > 59) {
      return null;
    }
    return DateTime(p[0], p[1], p[2], p[3], p[4], p[5]);
  }

  /// Tolerance for the Cube clock vs the phone clock.
  static const Duration freshMeasurementSkew = Duration(minutes: 2);

  /// Lower-bound tolerance for the early pick during the device DB read:
  /// only second truncation of the device timestamp and sub-second clock
  /// sync error. A previous run's record (finished before this evaluation
  /// started, possibly never seen by the phone) must not count as fresh
  /// there; the full-read path keeps [freshMeasurementSkew] and fails closed
  /// when two fresh candidates are listed.
  static const Duration earlyPickLowerTolerance = Duration(seconds: 2);

  /// Upper-bound tolerance for the early pick: a record stamped more than
  /// this ahead of the phone clock (Cube clock jump, or a record from another
  /// source) is not taken early.
  static const Duration earlyPickUpperTolerance = Duration(seconds: 2);

  /// True when [m] was recorded during this evaluation: its device timestamp
  /// is not earlier than [evalStartedAt] minus [lowerSkew] and not later than
  /// [now] plus [upperSkew] (both default [freshMeasurementSkew]).
  /// Unparseable timestamps are never fresh.
  @visibleForTesting
  static bool isFreshMeasurement(
    CubeMeasurementInfo m,
    DateTime evalStartedAt,
    DateTime now, {
    Duration lowerSkew = freshMeasurementSkew,
    Duration upperSkew = freshMeasurementSkew,
  }) {
    final t = parseDeviceDateTime(m.dateTime);
    if (t == null) return false;
    return !t.isBefore(evalStartedAt.subtract(lowerSkew)) &&
        !t.isAfter(now.add(upperSkew));
  }

  Future<List<CubeResultData>> getResults() async {
    final raw = await _invokeCube<List<dynamic>>('getResults');
    if (raw == null) return [];
    return raw.map((item) {
      final m = Map<String, dynamic>.from(item as Map);
      return CubeResultData(
        name: m['name']?.toString() ?? '',
        value: m['value']?.toString() ?? '',
        unit: m['unit']?.toString() ?? '',
        resultClass: m['class']?.toString() ?? '',
        validity: CubeResultData._toInt(m['validity']),
        measureLink: m['measureLink']?.toString(),
      );
    }).toList();
  }

  Future<void> clearLocalDatabase() async {
    await _invokeCube<void>('clearLocalDatabase');
  }

  // ── Full measurement flow ──

  /// Run a complete measurement with rich step-by-step callbacks.
  ///
  /// [onStep] is called with [CubeStepUpdate] for each lifecycle phase,
  /// enabling the UI to show detailed progress (cassette instructions,
  /// timer countdown, etc.).
  ///
  /// [useTimer] controls whether the SDK runs the standardized incubation
  /// timer defined in the cassette test configuration. Per the Cube
  /// programmer's guide, when this is false the measurement is executed
  /// immediately without waiting — which would skip the assay's required
  /// incubation period and produce clinically meaningless results — so it
  /// defaults to true. Pass false only for reading already-incubated
  /// cassettes.
  Future<CubeTestResult> runTestAndSubmit({
    required String testTypeId,
    String? rapidTestId,
    void Function(String status)? onStatus,
    void Function(CubeStepUpdate step)? onStep,
    Duration timeout = const Duration(minutes: 20),
    bool useTimer = true,
    String? configAssetName,
    bool requireBundledConfig = false,
    String? configAbsolutePath,
    String? configUri,
  }) async {
    // Measurement must receive EventChannel payloads; route pushes can otherwise
    // race a never-subscribed engine (see logcat: startEvaluation without any
    // CubeBridge `state` / `message` lines).
    startListening();
    final flowWatch = Stopwatch()..start();
    void ft(String m) {
      if (AppConstants.cubeVerboseLogging) {
        _cubeTrace(
          'FLOW',
          '+${flowWatch.elapsedMilliseconds}ms test=$testTypeId | $m',
        );
      } else {
        _cubeTrace('FLOW', m);
      }
    }

    ft(
      'runTestAndSubmit begin useTimer=$useTimer '
      'asset=${configAssetName ?? '-'} path=${configAbsolutePath ?? '-'} uri=${configUri ?? '-'} '
      'requireBundledConfig=$requireBundledConfig timeout=${timeout.inSeconds}s',
    );

    void emitStep(CubeMeasureStep step, String label, {int? secondsLeft}) {
      ft('step=${step.name} label=$label secs=${secondsLeft ?? '-'}');
      onStep?.call(CubeStepUpdate(step: step, label: label, secondsLeft: secondsLeft));
      onStatus?.call(label);
    }

    emitStep(CubeMeasureStep.starting, 'Starte Messung...');

    // 1. Hook into onMessage to detect Cube DLL info messages
    final previousMessageHandler = onMessage;
    final previousStateHandler = onStateChanged;
    final stateCompleter = Completer<bool>();
    Completer<bool>? dbReadCompleter;
    bool sawEvaluating = false;
    int? measurementDoneIndex;
    String? lastSdkError;

    onMessage = (msgType, msgCode, msgData) {
      previousMessageHandler?.call(msgType, msgCode, msgData);

      if (_cubeSdkMessageIsInfo(msgType, msgCode)) {
        switch (msgCode) {
          case _imConnectionEstablished:
            ft('msg INFO IM_CONNECTION_ESTABLISHED (handshake)');
            // Handshake noise; keep waiting for cassette instructions.
            break;
          case _imDeviceDisconnected:
            ft('msg INFO IM_DEVICE_DISCONNECTED → fail');
            lastSdkError = 'Cube-Gerät getrennt';
            if (!stateCompleter.isCompleted) {
              stateCompleter.complete(false);
            }
            break;
          case _imPlaceWhite:
            ft('msg INFO IM_PLACE_WHITE');
            emitStep(CubeMeasureStep.placeWhite, 'Bitte legen Sie die weiße Kassette in das Gerät ein.');
            break;
          case _imPlaceTest:
            ft('msg INFO IM_PLACE_TEST');
            emitStep(CubeMeasureStep.placeTest, 'Bitte legen Sie die Testkassette in das Gerät ein.');
            break;
          case _imTimerRunning:
            ft('msg INFO IM_TIMER_RUNNING data=$msgData');
            final secs = msgData;
            final mins = secs ~/ 60;
            final remSecs = secs % 60;
            final timeStr = mins > 0
                ? '$mins:${remSecs.toString().padLeft(2, '0')} Min'
                : '$secs Sek';
            emitStep(CubeMeasureStep.timerRunning, 'Inkubationszeit: $timeStr verbleibend', secondsLeft: secs);
            break;
          case _imEvaluationRunning:
          case _imEvaluationReadData:
            ft('msg INFO code=$msgCode (eval/read)');
            emitStep(CubeMeasureStep.evaluating, 'Messung wird ausgewertet...');
            break;
          case _imMeasurementDone:
            measurementDoneIndex = msgData;
            ft('msg INFO IM_MEASUREMENT_DONE index=$measurementDoneIndex → complete(wait)');
            if (!stateCompleter.isCompleted) {
              stateCompleter.complete(true);
            }
            emitStep(CubeMeasureStep.readingResults, 'Messung abgeschlossen. Ergebnisse werden geladen...');
            break;
          case _imMeasureCount:
            ft('msg INFO IM_MEASURE_COUNT → dbReadCompleter ok');
            final c = dbReadCompleter;
            if (c != null && !c.isCompleted) {
              c.complete(true);
            }
            break;
          case _imDbFormatted:
            ft('msg INFO IM_DB_FORMATTED');
            break;
        }
      } else if (_cubeSdkMessageIsError(msgType)) {
        ft('msg ERROR msgType=$msgType code=$msgCode data=$msgData');
        lastSdkError = _cubeMtErrorUserMessage(msgCode, msgData);
        if (!stateCompleter.isCompleted) {
          stateCompleter.complete(false);
        }
        final c = dbReadCompleter;
        if (c != null && !c.isCompleted) {
          c.complete(false);
        }
      } else {
        ft('msg unhandled msgType=$msgType msgCode=$msgCode msgData=$msgData isInfo=${_cubeSdkMessageIsInfo(msgType, msgCode)}');
      }
    };

    // Install state listener before startEvaluation to avoid missing quick transitions.
    onStateChanged = (state) {
      ft('state callback → $state sawEvaluating=$sawEvaluating completer.done=${stateCompleter.isCompleted}');
      previousStateHandler?.call(state);

      if (state == 'ST_EVALUATE' || state == 'ST_READ') {
        sawEvaluating = true;
      }

      if (sawEvaluating && state == 'ST_IDLE') {
        if (!stateCompleter.isCompleted) {
          ft('state ST_IDLE after eval → complete(wait) true');
          stateCompleter.complete(true);
        }
      }

      if (state == 'ST_DISCONNECTED' || state == 'ST_ERROR') {
        if (!stateCompleter.isCompleted) {
          ft('state $state → complete(wait) false');
          stateCompleter.complete(false);
        }
      }
    };

    try {
      // 1b. Snapshot the measurements the SDK already knows. Its local
      // database persists across sessions and is not ordered, so the new
      // measurement is identified as a UID that is not in this snapshot.
      // If the snapshot fails, knownUids stays null ("unknown"): then only a
      // single fresh measurement can be selected, never "the only one listed".
      Set<String>? knownUids;
      try {
        knownUids = (await getMeasurements(requireLoaded: true)).map((m) => m.uid).toSet();
      } catch (e) {
        ft('PHASE-1b snapshot failed: $e');
      }
      ft('PHASE-1b snapshot knownUids=${knownUids?.length ?? 'unknown'}');

      // 2. Start evaluation on the Cube device
      ft('PHASE-2 startEvaluation…');
      // Lower bound for identifying the new measurement by its device timestamp.
      final evalStartedAt = clock();
      final evalOk = await startEvaluation(
        useTimer: useTimer,
        configAssetName: configAssetName,
        requireBundledConfig: requireBundledConfig,
        configAbsolutePath: configAbsolutePath,
        configUri: configUri,
      );
      if (!evalOk) {
        ft('PHASE-2 FAILED startEvaluation returned false');
        return CubeTestResult(
          success: false,
          error: 'Messung konnte nicht gestartet werden',
        );
      }
      ft('PHASE-2 OK startEvaluation invoked on native');

      // Don't claim we're already evaluating — wait for the SDK to send
      // its first IM_PLACE_WHITE / IM_PLACE_TEST / IM_TIMER_RUNNING /
      // IM_EVALUATION_RUNNING message. Showing "Messung wird ausgewertet"
      // before the SDK has driven the device confuses users when the SDK
      // is actually still in init/handshake and not progressing.
      emitStep(
        CubeMeasureStep.starting,
        'Warte auf Cube-Gerät … Bei Aufforderung: zuerst weiße Kassette, dann Testkassette.',
      );

      // 3. Wait for SDK completion signal/state.
      ft('PHASE-3 await measurement completion (stateCompleter) timeout=$timeout');
      final ok = await stateCompleter.future.timeout(timeout, onTimeout: () {
        ft(
          'PHASE-3 TIMEOUT after ${timeout.inSeconds}s lastSdkError=$lastSdkError '
          'measurementDoneIndex=$measurementDoneIndex sawEvaluating=$sawEvaluating',
        );
        return false;
      });

      if (!ok) {
        ft('PHASE-3 failed ok=false lastSdkError=$lastSdkError');
        return CubeTestResult(
          success: false,
          error: lastSdkError ?? 'Messung fehlgeschlagen oder Zeitüberschreitung',
        );
      }
      ft('PHASE-3 OK proceeding to read device DB');

      // 4. Read measurements from device database.
      //
      // The SDK only supports a FULL read of every measurement stored on the
      // device, and only sends IM_MEASURE_COUNT once that read has finished
      // (Cube SDK manual 4.5; DeviceInterface.finishReadMeasureData). On a Cube
      // with many stored records that takes longer than our timeout, although
      // the new measurement arrives almost immediately. So we proceed as soon
      // as the new measurement is unambiguous (exactly one record whose device
      // timestamp falls inside this evaluation, stable over two polls), and
      // otherwise keep the original behaviour of waiting for the full read.
      emitStep(CubeMeasureStep.readingResults, 'Messdaten werden geladen...');
      dbReadCompleter = Completer<bool>();
      ft('PHASE-4 readDeviceDatabase…');
      await readDeviceDatabase();
      final pick = await _waitForNewMeasurementOrFullRead(
        dbReadDone: dbReadCompleter.future,
        // No early pick without a snapshot: "unknown" cannot be told apart
        // from "new" while the read is still adding records.
        allowEarlyPick: _dartIdentifiesMeasurement && knownUids != null,
        knownUids: knownUids,
        evalStartedAt: evalStartedAt,
        timeout: newMeasurementTimeout,
      );
      if (pick.failed) {
        ft('PHASE-4 failed (timeout or dbReadOk=false) lastSdkError=$lastSdkError');
        return CubeTestResult(
          success: false,
          error: lastSdkError ?? 'Auslesen der Messdaten hat zu lange gedauert',
        );
      }

      final CubeMeasurementInfo selected;
      final bool selectedEarly = pick.freshMeasurement != null;
      if (selectedEarly) {
        selected = pick.freshMeasurement!;
        ft('PHASE-4 OK new measurement identified before full DB read (fresh timestamp)');
      } else {
        ft('PHASE-4 OK full DB read; polling getMeasurements for a new UID');
        final measurements = await _waitForMeasurements(
          expectedIndex: measurementDoneIndex,
          knownUids: knownUids,
          flowWatch: flowWatch,
          // Android: keep polling until the run's measurement can be
          // identified (not just until any new UID shows up); on timeout the
          // identification below returns null and the run fails closed.
          identify: _dartIdentifiesMeasurement
              ? (listed) => identifyNewMeasurement(listed, knownUids, evalStartedAt, clock())
              : null,
        );
        ft(
          'PHASE-4 measurements count=${measurements.length} '
          '${measurements.map((m) => '[#${m.index} ${m.cfgName} ser=${m.deviceSerial}]').join(' ')}',
        );
        if (measurements.isEmpty) {
          ft('PHASE-4 ABORT empty measurements list');
          return CubeTestResult(
            success: false,
            error: lastSdkError ?? 'Keine Messdaten auf dem Gerät gefunden',
          );
        }

        // 5. Select the new measurement.
        // iOS: unchanged. The bridge pins the run's measurement itself
        // (CubeBridgeCore "wrong-measurement guard"), reports its index in
        // IM_MEASUREMENT_DONE and rejects selecting any other row.
        // Android: IM_MEASUREMENT_DONE always carries 0 and the SDK list is
        // unordered, so neither an index nor "last" is reliable; select the
        // one UID that is new since the snapshot, and fail closed otherwise.
        final CubeMeasurementInfo? identified;
        if (_dartIdentifiesMeasurement) {
          identified = identifyNewMeasurement(measurements, knownUids, evalStartedAt, clock());
        } else {
          var byIndex = measurements.last;
          if (measurementDoneIndex != null) {
            for (final m in measurements) {
              if (m.index == measurementDoneIndex) {
                byIndex = m;
                break;
              }
            }
          }
          identified = byIndex;
        }
        if (identified == null) {
          ft('PHASE-5 ABORT new measurement not identifiable (known=${knownUids?.length ?? 'unknown'} listed=${measurements.length})');
          return CubeTestResult(
            success: false,
            error: 'Messung konnte nicht ausgewählt werden',
          );
        }
        selected = identified;
      }
      ft(
        'PHASE-5 selectMeasurement index=${selected.index} uid=${selected.uid} serial=${selected.deviceSerial} early=$selectedEarly',
      );

      emitStep(CubeMeasureStep.readingResults, 'Ergebnisse werden geladen...');
      final selectedOk = await selectMeasurement(selected.index, uid: selected.uid);
      if (!selectedOk) {
        ft('PHASE-5 FAILED selectMeasurement');
        return CubeTestResult(
          success: false,
          error: 'Messung konnte nicht ausgewählt werden',
        );
      }

      // 6. Get results
      ft('PHASE-6 _waitForResults');
      final results = await _waitForResults(timeout: resultRowsTimeout, flowWatch: flowWatch);
      ft('PHASE-6 results count=${results.length} summary=${results.map((r) => '${r.name}=${r.value}').join(', ')}');
      if (results.isEmpty) {
        ft('PHASE-6 ABORT no Cube result rows');
        return CubeTestResult(
          success: false,
          error: lastSdkError ?? 'Keine Ergebnisse für diese Messung verfügbar',
        );
      }
      // Fail closed unless every row belongs to the selected measurement.
      // Android (early and full-read path): every row must carry the link.
      // iOS: the bridge sends no link; rows with a link must still match.
      final foreignRows = results.where((r) =>
          (r.measureLink == null || r.measureLink!.isEmpty)
              ? _dartIdentifiesMeasurement
              : r.measureLink != selected.uid);
      if (foreignRows.isNotEmpty) {
        ft('PHASE-6 ABORT ${foreignRows.length} result row(s) not linked to the selected measurement');
        return CubeTestResult(
          success: false,
          error: 'Keine Ergebnisse für diese Messung verfügbar',
        );
      }

      // 6b. Early pick: before submitting, wait for the full read and re-check
      // that no second fresh unknown record exists (e.g. a previous attempt's
      // record that arrived late in the read). Anything else fails closed.
      if (selectedEarly) {
        ft('PHASE-6b early pick: waiting for the full DB read to re-check');
        final readOk = await dbReadCompleter.future
            .timeout(fullReadRecheckTimeout, onTimeout: () => false)
            .catchError((Object _) => false);
        if (!readOk) {
          ft('PHASE-6b ABORT full read did not finish');
          return CubeTestResult(
            success: false,
            error: lastSdkError ?? 'Auslesen der Messdaten hat zu lange gedauert',
          );
        }
        final others = await _otherFreshUnknownAfterFullRead(
          knownUids: knownUids,
          selectedUid: selected.uid,
          evalStartedAt: evalStartedAt,
        );
        if (others > 0) {
          ft('PHASE-6b ABORT $others other fresh unknown measurement(s) after the full read');
          return CubeTestResult(
            success: false,
            error: 'Messung konnte nicht ausgewählt werden',
          );
        }
      }

      // 7. Submit to backend
      emitStep(CubeMeasureStep.submitting, 'Ergebnisse werden übermittelt...');
      final deviceSerial = selected.deviceSerial;
      final resultString = _determineResultString(results);
      ft(
        'PHASE-7 submitCubeData resultString=$resultString deviceSerial=$deviceSerial rows=${results.length}',
      );
      final response = await _apiService.submitCubeData(
        testTypeId: testTypeId,
        rapidTestId: rapidTestId,
        deviceSerial: deviceSerial,
        measurementTimestamp: DateTime.now().millisecondsSinceEpoch,
        result: resultString,
        resultData: results.map((r) => r.toApiJson()).toList(),
      );
      ft('PHASE-7 API response=$response');

      emitStep(CubeMeasureStep.done, 'Fertig');
      ft('runTestAndSubmit SUCCESS');
      return CubeTestResult.fromJson(response);
    } catch (e, st) {
      try {
        ft('EXCEPTION in runTestAndSubmit: $e');
      } catch (_) {}
      developer.log(
        'runTestAndSubmit exception: $e',
        name: _kCubeLogScope,
        error: e,
        stackTrace: st,
        level: 1000,
      );
      return CubeTestResult(
        success: false,
        error: 'Fehler während der Messung: $e',
      );
    } finally {
      ft('runTestAndSubmit finally: restore handlers');
      onStateChanged = previousStateHandler;
      onMessage = previousMessageHandler;
    }
  }

  // ── Backend submission (results already available) ──

  Future<CubeTestResult> submitResults({
    required String testTypeId,
    String? deviceSerial,
  }) async {
    final results = await getResults();
    if (results.isEmpty) {
      return CubeTestResult(
        success: false,
        error: 'No Cube results available to submit',
      );
    }

    final resultString = _determineResultString(results);
    final response = await _apiService.submitCubeData(
      testTypeId: testTypeId,
      deviceSerial: deviceSerial,
      measurementTimestamp: DateTime.now().millisecondsSinceEpoch,
      result: resultString,
      resultData: results.map((r) => r.toApiJson()).toList(),
    );

    return CubeTestResult.fromJson(response);
  }

  /// Derive overall result from Cube-provided `class` fields only.
  ///
  /// Must stay aligned with backend `CubeService.normalizeCubeResult`:
  /// no numeric thresholding, and fail closed to `INCONCLUSIVE` when class
  /// is missing/unknown (never invent POSITIVE/NEGATIVE from `value`).
  String _determineResultString(List<CubeResultData> results) {
    for (final r in results) {
      final cls = r.resultClass.toUpperCase();
      if (cls == 'POSITIVE' || cls == 'POS') return 'POSITIVE';
      if (cls == 'NEGATIVE' || cls == 'NEG') return 'NEGATIVE';
      if (cls == 'INVALID') return 'INVALID';
      if (cls == 'INCONCLUSIVE') return 'INCONCLUSIVE';
    }
    return 'INCONCLUSIVE';
  }

  /// Waits until either the full device DB read reports done/failed, or the
  /// newly recorded measurement can be identified unambiguously: exactly one
  /// record that was not in [knownUids] before the evaluation, has a device
  /// timestamp no earlier than [evalStartedAt] minus only
  /// [earlyPickLowerTolerance] (not the 2 min skew, so a previous run's
  /// record that the phone never saw cannot be picked here), and the same UID
  /// on two consecutive polls. Anything ambiguous keeps waiting and then
  /// falls back to the full-read path.
  /// Android: Dart identifies the run's measurement (UID snapshot, freshness,
  /// `measureLink`). iOS: the native bridge does (see CubeBridgeCore).
  static bool get _dartIdentifiesMeasurement =>
      defaultTargetPlatform != TargetPlatform.iOS;

  Future<_MeasurementPick> _waitForNewMeasurementOrFullRead({
    required Future<bool> dbReadDone,
    required bool allowEarlyPick,
    required Set<String>? knownUids,
    required DateTime evalStartedAt,
    required Duration timeout,
    Duration pollInterval = const Duration(milliseconds: 300),
  }) async {
    bool? dbReadOk;
    unawaited(dbReadDone.then((ok) => dbReadOk = ok, onError: (_) => dbReadOk = false));
    final deadline = clock().add(timeout);
    String? previousFreshUid;
    while (clock().isBefore(deadline)) {
      if (dbReadOk == true) return const _MeasurementPick.fullRead();
      if (dbReadOk == false) return const _MeasurementPick.failed();
      if (allowEarlyPick) {
        final now = clock();
        final fresh = (await getMeasurements())
            .where((m) =>
                m.uid.isNotEmpty &&
                !(knownUids?.contains(m.uid) ?? false) &&
                isFreshMeasurement(m, evalStartedAt, now,
                    lowerSkew: earlyPickLowerTolerance, upperSkew: earlyPickUpperTolerance))
            .toList();
        if (fresh.length == 1) {
          if (fresh.single.uid == previousFreshUid) {
            return _MeasurementPick.fresh(fresh.single);
          }
          previousFreshUid = fresh.single.uid;
        } else {
          previousFreshUid = null;
        }
      }
      await Future<void>.delayed(pollInterval);
    }
    if (dbReadOk == true) return const _MeasurementPick.fullRead();
    return const _MeasurementPick.failed();
  }

  /// After the full read: polls until [identify] picks a measurement from
  /// the list (Android). Without [identify] (iOS, unchanged behaviour): until
  /// the list is non-empty and, when [expectedIndex] is set, contains that
  /// index. Gives up after [timeout] (default [measurementListTimeout]).
  /// Returns the last list seen.
  Future<List<CubeMeasurementInfo>> _waitForMeasurements({
    int? expectedIndex,
    Set<String>? knownUids,
    CubeMeasurementInfo? Function(List<CubeMeasurementInfo> listed)? identify,
    Duration? timeout,
    Duration pollInterval = const Duration(milliseconds: 300),
    Stopwatch? flowWatch,
  }) async {
    final deadline = clock().add(timeout ?? measurementListTimeout);
    List<CubeMeasurementInfo> latest = [];
    String? previousKey;
    var poll = 0;
    while (clock().isBefore(deadline)) {
      poll++;
      latest = await getMeasurements();
      if (AppConstants.cubeVerboseLogging &&
          (poll == 1 || poll % 6 == 0 || latest.isNotEmpty)) {
        final ms = flowWatch?.elapsedMilliseconds;
        _cubeTracePoll(
          '+${ms ?? '?'}ms getMeasurements poll#$poll n=${latest.length} '
          'expectedIdx=$expectedIndex '
          '${latest.map((m) => '[${m.index}:${m.cfgName}]').take(4).join(' ')}',
        );
      }
      if (identify != null) {
        // Android: the list can lag behind the read. Accept only when the
        // identified UID and the set of new UIDs are unchanged on two
        // consecutive polls; anything else keeps polling until the timeout.
        final id = identify(latest);
        final key = id == null ? null : '${id.uid}|${_newUidKey(latest, knownUids)}';
        if (key != null && key == previousKey) return latest;
        previousKey = key;
      } else if (latest.isNotEmpty) {
        if (expectedIndex == null) return latest;
        for (final m in latest) {
          if (m.index == expectedIndex) return latest;
        }
      }
      await Future.delayed(pollInterval);
    }
    return latest;
  }

  static String _newUidKey(List<CubeMeasurementInfo> listed, Set<String>? knownUids) {
    final uids = listed
        .where((m) => m.uid.isNotEmpty && !(knownUids?.contains(m.uid) ?? false))
        .map((m) => m.uid)
        .toList()
      ..sort();
    return uids.join(',');
  }

  /// After the full read (early-pick re-check): number of unknown UIDs other
  /// than [selectedUid] that are fresh by the full-read rule (2 min skew),
  /// taken from a list that is unchanged on two consecutive polls. Returns 1
  /// when the list never settles within [measurementListTimeout] (fail
  /// closed).
  Future<int> _otherFreshUnknownAfterFullRead({
    required Set<String>? knownUids,
    required String selectedUid,
    required DateTime evalStartedAt,
    Duration pollInterval = const Duration(milliseconds: 300),
  }) async {
    final deadline = clock().add(measurementListTimeout);
    String? previousKey;
    while (clock().isBefore(deadline)) {
      final listed = await getMeasurements();
      final key = _newUidKey(listed, knownUids);
      if (key == previousKey) {
        final now = clock();
        return listed
            .where((m) =>
                m.uid.isNotEmpty &&
                m.uid != selectedUid &&
                !(knownUids?.contains(m.uid) ?? false) &&
                isFreshMeasurement(m, evalStartedAt, now))
            .length;
      }
      previousKey = key;
      await Future<void>.delayed(pollInterval);
    }
    return 1;
  }

  /// Picks the measurement recorded by this evaluation from [listed], or
  /// returns null when that is not unambiguous (callers fail closed):
  /// exactly one UID not in [knownUids] whose timestamp is readable and
  /// fresh, with the lower bound at [evalStartedAt] minus only
  /// [earlyPickLowerTolerance] (a single candidate stamped before this
  /// evaluation may be a previous attempt's record); if several are new (e.g. the local list was empty before) or
  /// [knownUids] is unknown (null), exactly one of the candidates must be
  /// fresh. An unparseable timestamp is never fresh, so a single new UID with
  /// one is rejected.
  @visibleForTesting
  static CubeMeasurementInfo? identifyNewMeasurement(
    List<CubeMeasurementInfo> listed,
    Set<String>? knownUids,
    DateTime evalStartedAt,
    DateTime now,
  ) {
    final newOnes = listed
        .where((m) => m.uid.isNotEmpty && !(knownUids?.contains(m.uid) ?? false))
        .toList();
    if (knownUids != null && newOnes.length == 1) {
      // A full read can import Cube-stored records the phone never saw, so a
      // single new UID must also have a readable, fresh timestamp.
      final only = newOnes.single;
      if (parseDeviceDateTime(only.dateTime) == null) {
        _cubeTrace('FLOW', 'identify: single new measurement has an unparseable timestamp → fail closed');
        return null;
      }
      // A single candidate must not predate the evaluation (beyond rounding):
      // a previous attempt's record, stamped before this evaluation started,
      // can be the only new UID while the list still lags behind the read.
      return isFreshMeasurement(only, evalStartedAt, now, lowerSkew: earlyPickLowerTolerance) ? only : null;
    }
    if (newOnes.isEmpty) return null;
    final fresh = newOnes.where((m) => isFreshMeasurement(m, evalStartedAt, now)).toList();
    return fresh.length == 1 ? fresh.single : null;
  }

  Future<List<CubeResultData>> _waitForResults({
    Duration timeout = const Duration(seconds: 12),
    Duration pollInterval = const Duration(milliseconds: 250),
    Stopwatch? flowWatch,
  }) async {
    final deadline = clock().add(timeout);
    List<CubeResultData> latest = [];
    List<CubeResultData>? previous;
    var poll = 0;
    while (clock().isBefore(deadline)) {
      poll++;
      latest = await getResults();
      if (AppConstants.cubeVerboseLogging &&
          (poll == 1 || poll % 5 == 0 || latest.isNotEmpty)) {
        final ms = flowWatch?.elapsedMilliseconds;
        _cubeTracePoll(
          '+${ms ?? '?'}ms getResults poll#$poll n=${latest.length}',
        );
      }
      // Rows are written one by one while the SDK stores a measurement; only
      // accept a non-empty set that is unchanged on two consecutive polls.
      if (latest.isNotEmpty && previous != null && _sameResultRows(previous, latest)) {
        return latest;
      }
      previous = latest.isNotEmpty ? latest : null;
      await Future.delayed(pollInterval);
    }
    // Never stable within the timeout: fail closed (caller reports no results).
    return const <CubeResultData>[];
  }

  static bool _sameResultRows(List<CubeResultData> a, List<CubeResultData> b) {
    if (a.length != b.length) return false;
    for (var i = 0; i < a.length; i++) {
      final x = a[i], y = b[i];
      if (x.name != y.name ||
          x.value != y.value ||
          x.unit != y.unit ||
          x.resultClass != y.resultClass ||
          x.validity != y.validity ||
          x.measureLink != y.measureLink) {
        return false;
      }
    }
    return true;
  }
}

/// Outcome of [CubeService._waitForNewMeasurementOrFullRead].
class _MeasurementPick {
  /// Set when the new measurement was identified before the full read ended.
  final CubeMeasurementInfo? freshMeasurement;
  final bool failed;

  const _MeasurementPick.fullRead() : freshMeasurement = null, failed = false;
  const _MeasurementPick.failed() : freshMeasurement = null, failed = true;
  const _MeasurementPick.fresh(CubeMeasurementInfo m) : freshMeasurement = m, failed = false;
}
