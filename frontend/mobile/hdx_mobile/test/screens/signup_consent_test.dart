import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:go_router/go_router.dart';
import 'package:hdx_mobile/core/api_service.dart';
import 'package:hdx_mobile/providers/auth_provider.dart';
import 'package:hdx_mobile/screens/signup_screen.dart';
import 'package:hdx_mobile/services/auth_service.dart';
import 'package:hdx_mobile/widgets/figma_ui.dart';
import 'package:provider/provider.dart';

/// Synthetic data only.
class _SignupMockApi extends ApiService {
  _SignupMockApi() : super(baseUrl: 'http://mock');

  Map<String, dynamic> legalVersions = {'terms': '2027-01', 'privacy': '2027-02'};
  Map<String, dynamic> registerResponse = {'success': true};
  final List<Map<String, dynamic>> registerBodies = [];
  int versionFetches = 0;

  @override
  Future<Map<String, dynamic>> post(
    String endpoint, {
    Map<String, String>? headers,
    Map<String, dynamic>? body,
    bool includeAuth = true,
  }) async {
    if (endpoint == '/get-be-status-flags') {
      versionFetches++;
      return {'success': true, 'online': true, 'legalVersions': legalVersions};
    }
    if (endpoint == '/register-account') {
      registerBodies.add(Map<String, dynamic>.from(body ?? {}));
      return registerResponse;
    }
    return {'success': false};
  }
}

late GoRouter _router;

Widget _harness(_SignupMockApi api, {bool isDoctor = false}) {
  final auth = AuthProvider(AuthService(api));
  _router = GoRouter(
    initialLocation: isDoctor ? '/signup/doctor' : '/signup',
    routes: [
      GoRoute(path: '/signup', builder: (_, _) => const SignupScreen()),
      GoRoute(path: '/signup/doctor', builder: (_, _) => const SignupScreen(isDoctor: true)),
      GoRoute(
        path: '/signup/confirmation',
        builder: (_, state) => Text(
          'confirmation:${(state.extra as Map?)?['email']}|query:${state.uri.query}',
        ),
      ),
      GoRoute(
        path: '/legal/:type',
        builder: (_, state) => Text('legal:${state.pathParameters['type']}'),
      ),
    ],
  );
  return MultiProvider(
    providers: [
      Provider<ApiService>.value(value: api),
      ChangeNotifierProvider<AuthProvider>.value(value: auth),
    ],
    child: MaterialApp.router(routerConfig: _router),
  );
}

void _useTallSurface(WidgetTester tester) {
  tester.view.physicalSize = const Size(800, 2600);
  tester.view.devicePixelRatio = 1.0;
  addTearDown(tester.view.reset);
}

bool _submitEnabled(WidgetTester tester) {
  final button = tester.widget<NeumorphicPillButton>(find.byKey(const ValueKey('signup-submit')));
  return button.onPressed != null;
}

bool _checked(WidgetTester tester, String key) =>
    tester.widget<Checkbox>(find.byKey(ValueKey(key))).value == true;

void main() {
  for (final isDoctor in [false, true]) {
    final who = isDoctor ? 'doctor' : 'patient';

    testWidgets('$who signup: both boxes unchecked by default and submit disabled', (tester) async {
      _useTallSurface(tester);
      await tester.pumpWidget(_harness(_SignupMockApi(), isDoctor: isDoctor));
      await tester.pumpAndSettle();

      expect(_checked(tester, 'signup-accept-terms'), isFalse);
      expect(_checked(tester, 'signup-accept-privacy'), isFalse);
      expect(_submitEnabled(tester), isFalse);
      // The versions the server requires are shown next to the links.
      expect(find.text('Version 2027-01'), findsOneWidget);
      expect(find.text('Version 2027-02'), findsOneWidget);
    });

    testWidgets('$who signup: submit enabled only when both boxes are checked', (tester) async {
      _useTallSurface(tester);
      await tester.pumpWidget(_harness(_SignupMockApi(), isDoctor: isDoctor));
      await tester.pumpAndSettle();

      await tester.tap(find.byKey(const ValueKey('signup-accept-terms')));
      await tester.pump();
      expect(_submitEnabled(tester), isFalse);

      await tester.tap(find.byKey(const ValueKey('signup-accept-privacy')));
      await tester.pump();
      expect(_submitEnabled(tester), isTrue);

      await tester.tap(find.byKey(const ValueKey('signup-accept-terms')));
      await tester.pump();
      expect(_submitEnabled(tester), isFalse);
    });
  }

  testWidgets('links open the terms and privacy legal pages via GoRouter', (tester) async {
    _useTallSurface(tester);
    await tester.pumpWidget(_harness(_SignupMockApi()));
    await tester.pumpAndSettle();

    await tester.tap(find.text('Nutzungsbedingungen lesen'));
    await tester.pumpAndSettle();
    expect(find.text('legal:TERMS_CONDITIONS'), findsOneWidget);

    _router.pop();
    await tester.pumpAndSettle();
    await tester.tap(find.text('Datenschutzhinweise lesen'));
    await tester.pumpAndSettle();
    expect(find.text('legal:PRIVACY_POLICY'), findsOneWidget);
  });

  Future<void> fillPatientForm(WidgetTester tester) async {
    final fields = find.byType(TextField);
    await tester.enterText(fields.at(0), 'synthetic@example.test');
    await tester.enterText(fields.at(1), 'Synth');
    await tester.enterText(fields.at(2), 'Etic');
    await tester.enterText(fields.at(3), 'Synthetic-Pass1!');
    await tester.enterText(fields.at(4), 'Synthetic-Pass1!');
    await tester.tap(find.byKey(const ValueKey('signup-accept-terms')));
    await tester.tap(find.byKey(const ValueKey('signup-accept-privacy')));
    await tester.pump();
  }

  testWidgets('sends the versions fetched from the server and routes to confirmation', (tester) async {
    _useTallSurface(tester);
    final api = _SignupMockApi();
    await tester.pumpWidget(_harness(api));
    await tester.pumpAndSettle();
    expect(api.versionFetches, 1);

    await fillPatientForm(tester);
    await tester.tap(find.byKey(const ValueKey('signup-submit')));
    await tester.pumpAndSettle();

    expect(api.registerBodies, hasLength(1));
    expect(api.registerBodies.single['acceptedTermsVersion'], '2027-01');
    expect(api.registerBodies.single['acceptedPrivacyVersion'], '2027-02');
    // Email travels in GoRouter extra, not in the URL.
    expect(find.text('confirmation:synthetic@example.test|query:'), findsOneWidget);
  });

  testWidgets('on LEGAL_VERSION_MISMATCH the boxes are cleared and versions reloaded', (tester) async {
    _useTallSurface(tester);
    final api = _SignupMockApi()
      ..registerResponse = {'success': false, 'error': 'LEGAL_VERSION_MISMATCH'};
    await tester.pumpWidget(_harness(api));
    await tester.pumpAndSettle();

    await fillPatientForm(tester);
    await tester.tap(find.byKey(const ValueKey('signup-submit')));
    await tester.pumpAndSettle();

    expect(_checked(tester, 'signup-accept-terms'), isFalse);
    expect(_checked(tester, 'signup-accept-privacy'), isFalse);
    expect(_submitEnabled(tester), isFalse);
    expect(api.versionFetches, 2);
    expect(
      find.text(
        'Die Nutzungsbedingungen oder die Datenschutzhinweise wurden aktualisiert. '
        'Bitte lesen und bestätigen Sie sie erneut.',
      ),
      findsOneWidget,
    );
  });

  testWidgets('consent stays disabled and nothing registers while versions are unavailable', (tester) async {
    _useTallSurface(tester);
    final api = _SignupMockApi()..legalVersions = {};
    await tester.pumpWidget(_harness(api));
    await tester.pumpAndSettle();

    final terms = tester.widget<Checkbox>(find.byKey(const ValueKey('signup-accept-terms')));
    final privacy = tester.widget<Checkbox>(find.byKey(const ValueKey('signup-accept-privacy')));
    expect(terms.onChanged, isNull);
    expect(privacy.onChanged, isNull);

    await tester.tap(find.byKey(const ValueKey('signup-accept-terms')));
    await tester.tap(find.text('Ich akzeptiere die Nutzungsbedingungen.'));
    await tester.pump();
    expect(_checked(tester, 'signup-accept-terms'), isFalse);
    expect(_submitEnabled(tester), isFalse);
    expect(api.registerBodies, isEmpty);
  });

}
