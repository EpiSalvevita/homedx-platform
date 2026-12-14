import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter_dotenv/flutter_dotenv.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:hdx_mobile/screens/test_progress_screen.dart';
import 'package:hdx_mobile/core/api_service.dart';
import 'package:hdx_mobile/features/cube/cube_service.dart';

class _FakeApiService extends ApiService {
  _FakeApiService() : super(baseUrl: 'http://test', authToken: 'tok');
}

/// Subclassed CubeService that captures the onStep callback and exposes a
/// completer for the test to resolve runTestAndSubmit on demand.
class _FakeCubeService extends CubeService {
  _FakeCubeService(super.api);

  Completer<CubeTestResult> nextResult = Completer<CubeTestResult>();
  void Function(CubeStepUpdate step)? capturedOnStep;
  int runCount = 0;
  bool? lastUseTimer;
  String? lastConfigAssetName;
  int listenCount = 0;

  /// The screen subscribes to the native Cube event channel on start. Tests
  /// have no native plugin, so the real subscription throws a
  /// MissingPluginException asynchronously and can fail whichever test is
  /// running when it lands. The fake never needs native events.
  @override
  void startListening() {
    listenCount++;
  }

  @override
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
  }) {
    runCount++;
    lastUseTimer = useTimer;
    lastConfigAssetName = configAssetName;
    capturedOnStep = onStep;
    return nextResult.future;
  }
}

void main() {
  late _FakeCubeService fake;

  setUp(() {
    fake = _FakeCubeService(_FakeApiService());
  });

  Widget wrap(Widget child) =>
      MaterialApp(home: Scaffold(body: child));

  testWidgets('renders the starting label on initial frame', (tester) async {
    await tester.pumpWidget(wrap(TestProgressScreen(
      cubeService: fake,
      testTypeId: 'rheumacheck',
      testTypeName: 'RheumaCheck',
    )));

    // initState fires _startMeasurement which awaits the fake completer; the
    // first frame still shows the placeholder set in state init.
    expect(find.text('Messung wird vorbereitet...'), findsOneWidget);
    expect(find.text('RheumaCheck'), findsOneWidget); // AppBar title
  });

  testWidgets('forwards useTimer flag to CubeService', (tester) async {
    await tester.pumpWidget(wrap(TestProgressScreen(
      cubeService: fake,
      testTypeId: 't',
      testTypeName: 'X',
      useTimer: false,
    )));

    expect(fake.runCount, 1);
    expect(fake.lastUseTimer, false);
  });

  testWidgets('crp test forwards bundled CRP asset to CubeService',
      (tester) async {
    await tester.pumpWidget(wrap(TestProgressScreen(
      cubeService: fake,
      testTypeId: 'crp',
      testTypeName: 'CRP',
    )));
    await tester.pump();

    expect(fake.runCount, 1);
    expect(fake.lastConfigAssetName, 'CRP_250702_216.bin');
  });

  testWidgets('picked config path overrides bundled asset for crp',
      (tester) async {
    await tester.pumpWidget(wrap(TestProgressScreen(
      cubeService: fake,
      testTypeId: 'crp',
      testTypeName: 'CRP',
      cubeConfigAbsolutePath: '/storage/foo.bin',
    )));
    await tester.pump();

    expect(fake.lastConfigAssetName, isNull);
  });

  testWidgets('placeWhite step swaps active label and icon', (tester) async {
    await tester.pumpWidget(wrap(TestProgressScreen(
      cubeService: fake,
      testTypeId: 'rheumacheck',
      testTypeName: 'RheumaCheck',
    )));

    // Wait for initState's microtask to install capturedOnStep.
    await tester.pump();
    expect(fake.capturedOnStep, isNotNull);

    fake.capturedOnStep!(const CubeStepUpdate(
      step: CubeMeasureStep.placeWhite,
      label: 'Bitte legen Sie die weiße Kassette in das Gerät ein.',
    ));
    await tester.pump();

    expect(
      find.text('Bitte legen Sie die weiße Kassette in das Gerät ein.'),
      findsOneWidget,
    );
    expect(find.byIcon(Icons.credit_card), findsOneWidget);
  });

  testWidgets('timerRunning step formats and displays MM:SS', (tester) async {
    await tester.pumpWidget(wrap(TestProgressScreen(
      cubeService: fake,
      testTypeId: 'rheumacheck',
      testTypeName: 'RheumaCheck',
    )));
    await tester.pump();

    fake.capturedOnStep!(const CubeStepUpdate(
      step: CubeMeasureStep.timerRunning,
      label: 'Inkubationszeit: 1:30 Min verbleibend',
      secondsLeft: 90,
    ));
    await tester.pump();

    expect(find.text('01:30'), findsOneWidget);
    expect(find.text('verbleibend'), findsOneWidget);
    expect(find.text('Inkubationszeit: 1:30 Min verbleibend'), findsNothing);
    expect(find.byIcon(Icons.timer), findsOneWidget);
  });

  testWidgets('failure result switches to error UI with retry button',
      (tester) async {
    await tester.pumpWidget(wrap(TestProgressScreen(
      cubeService: fake,
      testTypeId: 'rheumacheck',
      testTypeName: 'RheumaCheck',
    )));
    await tester.pump();

    fake.nextResult.complete(CubeTestResult(
      success: false,
      error: 'Cube SDK Fehler: Code 42',
    ));
    // The pulse animation keeps scheduling frames, so pumpAndSettle would
    // deadlock. Use runAsync to actually let the awaited future resume,
    // then pump one frame to render the resulting setState.
    await tester.runAsync(() => Future<void>.delayed(Duration.zero));
    await tester.pump();

    expect(find.text('Messung fehlgeschlagen'), findsOneWidget);
    expect(find.text('Cube SDK Fehler: Code 42'), findsOneWidget);
    expect(find.text('Erneut versuchen'), findsOneWidget);
    expect(find.byIcon(Icons.error_outline), findsOneWidget);
  });

  testWidgets('tapping "Erneut versuchen" re-runs the measurement',
      (tester) async {
    await tester.pumpWidget(wrap(TestProgressScreen(
      cubeService: fake,
      testTypeId: 'rheumacheck',
      testTypeName: 'RheumaCheck',
    )));
    await tester.pump();
    expect(fake.runCount, 1);

    fake.nextResult.complete(CubeTestResult(success: false, error: 'boom'));
    await tester.runAsync(() => Future<void>.delayed(Duration.zero));
    await tester.pump();

    // Replace the completer so the second run can be tracked independently.
    fake.nextResult = Completer<CubeTestResult>();

    await tester.tap(find.text('Erneut versuchen'));
    await tester.pump();

    expect(fake.runCount, 2);
    // After the retry, the screen should be back in the in-progress UI.
    expect(find.text('Messung fehlgeschlagen'), findsNothing);
    expect(find.text('Messung wird vorbereitet...'), findsOneWidget);
  });

  group('DEMO no-incubation banner', () {
    const banner = Key('demo-no-incubation-banner');
    tearDown(() => dotenv.loadFromString(envString: '', isOptional: true));

    testWidgets('shows when CUBE_USE_TIMER=false (timer off)', (tester) async {
      dotenv.loadFromString(envString: 'CUBE_USE_TIMER=false');
      await tester.pumpWidget(wrap(TestProgressScreen(
        cubeService: fake,
        testTypeId: 'rheumacheck',
        testTypeName: 'RheumaCheck',
      )));

      expect(find.byKey(banner), findsOneWidget);
      expect(find.text('DEMO – ohne Inkubation, kein gültiges Ergebnis'), findsOneWidget);
      // Non-dismissible: no close control inside the banner.
      expect(
        find.descendant(of: find.byKey(banner), matching: find.byType(IconButton)),
        findsNothing,
      );
    });

    testWidgets('hidden when the timer is on', (tester) async {
      dotenv.loadFromString(envString: 'CUBE_USE_TIMER=true');
      await tester.pumpWidget(wrap(TestProgressScreen(
        cubeService: fake,
        testTypeId: 'rheumacheck',
        testTypeName: 'RheumaCheck',
      )));

      expect(find.byKey(banner), findsNothing);
      expect(find.text('DEMO – ohne Inkubation, kein gültiges Ergebnis'), findsNothing);
    });

    testWidgets('shows when this run skips the timer (useTimer: false)', (tester) async {
      dotenv.loadFromString(envString: 'CUBE_USE_TIMER=true');
      await tester.pumpWidget(wrap(TestProgressScreen(
        cubeService: fake,
        testTypeId: 'rheumacheck',
        testTypeName: 'RheumaCheck',
        useTimer: false,
      )));

      expect(find.byKey(banner), findsOneWidget);
    });

    testWidgets('stays visible on the measurement error state', (tester) async {
      dotenv.loadFromString(envString: 'CUBE_USE_TIMER=false');
      await tester.pumpWidget(wrap(TestProgressScreen(
        cubeService: fake,
        testTypeId: 'rheumacheck',
        testTypeName: 'RheumaCheck',
      )));
      await tester.pump();
      fake.nextResult.complete(CubeTestResult(success: false, error: 'boom'));
      await tester.runAsync(() => Future<void>.delayed(Duration.zero));
      await tester.pump();

      expect(find.text('Messung fehlgeschlagen'), findsOneWidget);
      expect(find.byKey(banner), findsOneWidget);
    });
  });

  group('orientation layout (tablet landscape vs portrait)', () {
    Future<void> pumpAt(WidgetTester tester, Size size, double textScale) async {
      tester.view.physicalSize = size;
      tester.view.devicePixelRatio = 1.0;
      addTearDown(tester.view.reset);
      await tester.pumpWidget(MaterialApp(
        builder: (context, child) => MediaQuery(
          data: MediaQuery.of(context)
              .copyWith(textScaler: TextScaler.linear(textScale)),
          child: child!,
        ),
        home: Scaffold(
          body: TestProgressScreen(
            cubeService: fake,
            testTypeId: 'rheumacheck',
            testTypeName: 'RheumaCheck',
          ),
        ),
      ));
      await tester.pump();
    }

    // Layout only: what is shown must be identical; nothing may overflow.
    for (final textScale in [1.0, 1.3]) {
      testWidgets('timer step: card and step list scroll together at textScale $textScale',
          (tester) async {
        await pumpAt(tester, const Size(1280, 800), textScale);
        fake.capturedOnStep!(const CubeStepUpdate(
          step: CubeMeasureStep.timerRunning,
          label: 'Inkubationszeit: 1:30 Min verbleibend',
          secondsLeft: 90,
        ));
        await tester.pump();

        expect(tester.takeException(), isNull);
        expect(find.text('01:30'), findsOneWidget);
        final list = tester.widget<ListView>(find.byType(ListView));
        expect(list.shrinkWrap, isTrue);
        expect(list.physics, isA<NeverScrollableScrollPhysics>());
      });
    }

    testWidgets('rotating mid-measurement keeps step, timer and the single run',
        (tester) async {
      await pumpAt(tester, const Size(800, 1280), 1.0);
      final listensBefore = fake.listenCount;
      fake.capturedOnStep!(const CubeStepUpdate(
        step: CubeMeasureStep.timerRunning,
        label: 'Inkubationszeit: 1:30 Min verbleibend',
        secondsLeft: 90,
      ));
      await tester.pump();
      expect(find.text('01:30'), findsOneWidget);

      // Rotate to landscape and back.
      for (final size in const [Size(1280, 800), Size(800, 1280)]) {
        tester.view.physicalSize = size;
        await tester.pump();
        expect(tester.takeException(), isNull);
        expect(find.text('01:30'), findsOneWidget);
        expect(find.byIcon(Icons.timer), findsOneWidget);
      }
      // No restart of the measurement and no second event subscription.
      expect(fake.runCount, 1);
      expect(fake.listenCount, listensBefore);
    });

    testWidgets('portrait keeps the original Expanded step list', (tester) async {
      await pumpAt(tester, const Size(400, 860), 1.0);
      expect(tester.takeException(), isNull);
      final list = tester.widget<ListView>(find.byType(ListView));
      expect(list.shrinkWrap, isFalse);
    });

    testWidgets('error state with a long SDK message scrolls instead of overflowing',
        (tester) async {
      await pumpAt(tester, const Size(1280, 800), 1.3);
      final longError = List.filled(30, 'Cube SDK Fehler: Code 42.').join(' ');
      fake.nextResult.complete(CubeTestResult(success: false, error: longError));
      await tester.runAsync(() => Future<void>.delayed(Duration.zero));
      await tester.pump();

      expect(tester.takeException(), isNull);
      expect(find.text('Messung fehlgeschlagen'), findsOneWidget);
      expect(find.text(longError), findsOneWidget);
      await tester.scrollUntilVisible(find.text('Erneut versuchen'), 100);
      expect(find.text('Erneut versuchen'), findsOneWidget);
    });
  });
}
