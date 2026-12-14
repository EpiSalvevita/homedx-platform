import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:go_router/go_router.dart';
import 'package:hdx_mobile/config/app_theme.dart';
import 'package:hdx_mobile/screens/test_submission_screen.dart';
import 'package:hdx_mobile/widgets/test_result_badge.dart';
import 'package:hdx_mobile/core/api_service.dart';
import 'package:hdx_mobile/l10n/app_localizations.dart';
import 'package:provider/provider.dart';

class _SubmissionMockApi extends ApiService {
  _SubmissionMockApi() : super(baseUrl: 'http://mock');

  int finalizeCalls = 0;

  @override
  Future<Map<String, dynamic>> post(
    String endpoint, {
    Map<String, String>? headers,
    Map<String, dynamic>? body,
    bool includeAuth = true,
  }) async {
    if (endpoint == 'finalize-test-submission') {
      finalizeCalls++;
      return {'success': true};
    }
    return {'success': false};
  }
}

void main() {
  testWidgets('submission screen shows steps and requires agreement', (tester) async {
    final api = _SubmissionMockApi();
    final router = GoRouter(
      initialLocation: '/submission',
      routes: [
        GoRoute(
          path: '/submission',
          builder: (_, _) => const TestSubmissionScreen(
            testTypeId: 'rheumacheck',
            testTypeName: 'RheumaCheck',
            rapidTestId: 'rt-1',
            cubeResult: 'NEGATIVE',
          ),
        ),
        GoRoute(
          path: '/results',
          builder: (_, _) => const Scaffold(body: Text('Results')),
        ),
      ],
    );

    await tester.binding.setSurfaceSize(const Size(800, 1200));
    addTearDown(() => tester.binding.setSurfaceSize(null));

    await tester.pumpWidget(
      Provider<ApiService>.value(
        value: api,
        child: MaterialApp.router(routerConfig: router),
      ),
    );
    await tester.pumpAndSettle();

    expect(find.text('Test abschließen'), findsOneWidget);
    expect(find.text('RheumaCheck'), findsOneWidget);
    // Pre-consent result uses the shared styled badge, not plain text.
    expect(find.text('Cube-Ergebnis'), findsOneWidget);
    expect(find.text('Cube-Ergebnis: NEGATIVE'), findsNothing);
    expect(find.text('NEGATIVE'), findsNothing);
    expect(
      find.descendant(of: find.byType(TestResultBadge), matching: find.text('Negativ')),
      findsOneWidget,
    );
    expect(find.text('Testfoto (optional)'), findsOneWidget);
    expect(find.text('Ausweis Vorderseite'), findsOneWidget);

    final submit = find.text('Test absenden');
    await tester.ensureVisible(submit);
    await tester.tap(submit);
    await tester.pumpAndSettle();
    expect(find.text('Bitte stimmen Sie den Bedingungen zu.'), findsOneWidget);
    expect(api.finalizeCalls, 0);

    await tester.tap(find.byType(Checkbox));
    await tester.pumpAndSettle();
    await tester.ensureVisible(submit);
    await tester.tap(submit);
    await tester.pumpAndSettle();

    expect(api.finalizeCalls, 1);
    expect(find.text('Results'), findsOneWidget);
  });

  Future<void> pumpWithResult(
    WidgetTester tester,
    String cubeResult, {
    Locale? locale,
    Size size = const Size(800, 1200),
    double textScale = 1.0,
  }) async {
    final router = GoRouter(
      initialLocation: '/submission',
      routes: [
        GoRoute(
          path: '/submission',
          builder: (_, _) => TestSubmissionScreen(
            testTypeId: 'rheumacheck',
            testTypeName: 'RheumaCheck',
            rapidTestId: 'rt-1',
            cubeResult: cubeResult,
          ),
        ),
      ],
    );
    await tester.binding.setSurfaceSize(size);
    addTearDown(() => tester.binding.setSurfaceSize(null));
    await tester.pumpWidget(
      Provider<ApiService>.value(
        value: _SubmissionMockApi(),
        child: MaterialApp.router(
          locale: locale,
          localizationsDelegates: AppLocalizations.localizationsDelegates,
          supportedLocales: AppLocalizations.supportedLocales,
          routerConfig: router,
          builder: (context, child) => MediaQuery(
            data: MediaQuery.of(context).copyWith(textScaler: TextScaler.linear(textScale)),
            child: child!,
          ),
        ),
      ),
    );
    await tester.pumpAndSettle();
  }

  for (final (raw, label) in [
    ('POSITIVE', 'Positiv'),
    ('NEGATIVE', 'Negativ'),
    ('INCONCLUSIVE', 'Unbestimmt'),
    ('INVALID', 'Ungültig'),
    // Unknown or empty class after a finished measurement fails closed to
    // Unbestimmt (never Ausstehend, never the raw string).
    ('SOMETHING_ELSE', 'Unbestimmt'),
    ('', 'Unbestimmt'),
    // Padded and lowercase input: the shared classifier trims and uppercases.
    ('  positive  ', 'Positiv'),
    ('negative', 'Negativ'),
    (' Invalid ', 'Ungültig'),
    ('inconclusive', 'Unbestimmt'),
  ]) {
    testWidgets('pre-consent badge for cubeResult "$raw" reads "$label"', (tester) async {
      await pumpWithResult(tester, raw);
      final badge = find.byType(TestResultBadge);
      expect(badge, findsOneWidget);
      expect(find.descendant(of: badge, matching: find.text(label)), findsOneWidget);
      expect(find.text('Ausstehend'), findsNothing);
      if (raw.trim().isNotEmpty) expect(find.text(raw), findsNothing);
    });
  }

  testWidgets('pre-consent positive badge uses the positive token, not errorColor', (tester) async {
    await pumpWithResult(tester, 'POSITIVE');
    final container = tester.widget<Container>(
      find.descendant(of: find.byType(TestResultBadge), matching: find.byType(Container)).first,
    );
    final color = (container.decoration! as BoxDecoration).color;
    expect(color, AppTheme.resultPositiveContainer);
    expect(color, isNot(AppTheme.errorColor));
  });

  testWidgets('pre-consent badge in the EN locale: English label, same badge', (tester) async {
    await pumpWithResult(tester, 'POSITIVE', locale: const Locale('en'));
    expect(find.text('Cube result'), findsOneWidget);
    expect(find.text('Cube-Ergebnis'), findsNothing);
    // Badge labels come from UserTestResult and are German in every locale
    // (existing behaviour, listed as an open item in CHANGELOG).
    expect(
      find.descendant(of: find.byType(TestResultBadge), matching: find.text('Positiv')),
      findsOneWidget,
    );
  });

  testWidgets('pre-consent label and badge do not overflow at 320 px with text scale 2.0',
      (tester) async {
    await pumpWithResult(
      tester,
      'INCONCLUSIVE',
      locale: const Locale('de'),
      size: const Size(320, 1400),
      textScale: 2.0,
    );
    expect(tester.takeException(), isNull);
    expect(find.text('Cube-Ergebnis'), findsOneWidget);
    expect(
      find.descendant(of: find.byType(TestResultBadge), matching: find.text('Unbestimmt')),
      findsOneWidget,
    );
    final badgeRect = tester.getRect(find.byType(TestResultBadge));
    expect(badgeRect.right, lessThanOrEqualTo(320));
  });
}
