import 'dart:math' as math;

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:go_router/go_router.dart';
import 'package:hdx_mobile/config/app_theme.dart';
import 'package:hdx_mobile/core/api_service.dart';
import 'package:hdx_mobile/providers/auth_provider.dart';
import 'package:hdx_mobile/screens/delete_account_screen.dart';
import 'package:hdx_mobile/services/auth_service.dart';
import 'package:provider/provider.dart';

/// Synthetic API double: records delete-account calls and answers with
/// [response].
class _DeleteMockApi extends ApiService {
  _DeleteMockApi(this.response) : super(baseUrl: 'http://mock');

  final Map<String, dynamic> response;
  final List<Map<String, dynamic>?> deleteCalls = [];

  @override
  Future<Map<String, dynamic>> post(
    String endpoint, {
    Map<String, String>? headers,
    Map<String, dynamic>? body,
    bool includeAuth = true,
  }) async {
    if (endpoint == '/delete-account') {
      deleteCalls.add(body);
      return response;
    }
    return {'success': true};
  }
}

/// Session double: records logout and clears the API token like the real one,
/// without touching secure storage.
class _FakeAuthService extends AuthService {
  _FakeAuthService(this.api) : super(api);

  final ApiService api;
  int logoutCalls = 0;

  @override
  Future<LoginResult> login(String email, String password) async =>
      LoginResult.success('synthetic-token');

  @override
  Future<void> applySessionToken(String token) async => api.setAuthToken(token);

  @override
  Future<String?> getStoredUserId() async => 'synthetic-user';

  @override
  Future<String?> getStoredUserEmail() async => 'synthetic@example.test';

  @override
  Future<String?> getStoredUserRole() async => 'USER';

  @override
  Future<void> logout() async {
    logoutCalls++;
    api.setAuthToken(null);
  }
}

/// WCAG relative luminance (Color channels are 0..1 doubles).
double _luminance(Color c) {
  double ch(double v) => v <= 0.03928 ? v / 12.92 : math.pow((v + 0.055) / 1.055, 2.4).toDouble();
  return 0.2126 * ch(c.r) + 0.7152 * ch(c.g) + 0.0722 * ch(c.b);
}

double _contrast(Color a, Color b) {
  final la = _luminance(a);
  final lb = _luminance(b);
  final hi = la > lb ? la : lb;
  final lo = la > lb ? lb : la;
  return (hi + 0.05) / (lo + 0.05);
}

late _FakeAuthService _auth;
late AuthProvider _provider;

Future<void> _pump(WidgetTester tester, _DeleteMockApi api) async {
  tester.view.physicalSize = const Size(1080, 2400);
  tester.view.devicePixelRatio = 1.0;
  addTearDown(tester.view.reset);

  _auth = _FakeAuthService(api);
  _provider = AuthProvider(_auth);
  await _provider.login('synthetic@example.test', 'Synthetic-Pass-1!');
  expect(_provider.isAuthenticated, isTrue);
  expect(api.authToken, 'synthetic-token');

  final router = GoRouter(
    initialLocation: '/profile/delete-account',
    routes: [
      GoRoute(
        path: '/profile',
        builder: (context, state) => const Scaffold(body: Text('PROFILE')),
        routes: [
          GoRoute(
            path: 'delete-account',
            builder: (context, state) => const DeleteAccountScreen(),
          ),
        ],
      ),
      GoRoute(
        path: '/login',
        builder: (context, state) => const Scaffold(body: Text('LOGIN')),
      ),
    ],
  );

  await tester.pumpWidget(
    MultiProvider(
      providers: [
        Provider<ApiService>.value(value: api),
        ChangeNotifierProvider<AuthProvider>.value(value: _provider),
      ],
      child: MaterialApp.router(routerConfig: router),
    ),
  );
  await tester.pumpAndSettle();
}

Future<void> _tapSubmit(WidgetTester tester) async {
  final submit = find.byKey(const Key('deleteAccountSubmit'));
  await tester.ensureVisible(submit);
  await tester.tap(submit);
  await tester.pumpAndSettle();
}

void main() {
  testWidgets('explains what is deleted and retained', (tester) async {
    await _pump(tester, _DeleteMockApi({'success': true}));

    expect(find.text('Was gelöscht wird'), findsOneWidget);
    expect(find.text('Was aufbewahrt wird'), findsOneWidget);
    expect(find.textContaining('pseudonymisiert'), findsOneWidget);
  });

  testWidgets('requires password and confirmation before calling the API', (tester) async {
    final api = _DeleteMockApi({'success': true});
    await _pump(tester, api);

    await _tapSubmit(tester);

    expect(find.text('Bitte geben Sie Ihr Passwort ein'), findsOneWidget);
    expect(find.text('Bitte bestätigen Sie die Löschung.'), findsOneWidget);
    final hint = tester.widget<Text>(find.byKey(const Key('deleteAccountConfirmRequired')));
    expect(hint.style?.color, AppTheme.errorColor);
    expect(api.deleteCalls, isEmpty);

    // Password alone is not enough.
    await tester.enterText(
      find.descendant(of: find.byKey(const Key('deleteAccountPassword')), matching: find.byType(TextField)),
      'Synthetic-Pass-1!',
    );
    await _tapSubmit(tester);
    expect(api.deleteCalls, isEmpty);
  });

  testWidgets('shows the server error and stays on the screen', (tester) async {
    final api = _DeleteMockApi({
      'success': false,
      'error': 'Das Passwort ist falsch. Ihr Konto wurde nicht gelöscht.',
    });
    await _pump(tester, api);

    await tester.enterText(
      find.descendant(of: find.byKey(const Key('deleteAccountPassword')), matching: find.byType(TextField)),
      'wrong',
    );
    await tester.tap(find.byKey(const Key('deleteAccountConfirm')));
    await tester.pumpAndSettle();
    await _tapSubmit(tester);

    expect(api.deleteCalls, hasLength(1));
    expect(find.text('Das Passwort ist falsch. Ihr Konto wurde nicht gelöscht.'), findsOneWidget);
    expect(find.byType(DeleteAccountScreen), findsOneWidget);
    expect(find.text('LOGIN'), findsNothing);
    // Session untouched on failure.
    expect(_auth.logoutCalls, 0);
    expect(_provider.isAuthenticated, isTrue);
    expect(api.authToken, 'synthetic-token');
  });

  testWidgets('on success sends the password and navigates to login', (tester) async {
    final api = _DeleteMockApi({'success': true});
    await _pump(tester, api);

    await tester.enterText(
      find.descendant(of: find.byKey(const Key('deleteAccountPassword')), matching: find.byType(TextField)),
      'Synthetic-Pass-1!',
    );
    await tester.tap(find.byKey(const Key('deleteAccountConfirm')));
    await tester.pumpAndSettle();
    await _tapSubmit(tester);

    expect(api.deleteCalls, hasLength(1));
    expect(api.deleteCalls.single?['password'], 'Synthetic-Pass-1!');
    expect(api.deleteCalls.single?['lang'], 'de');
    expect(find.text('LOGIN'), findsOneWidget);
    expect(find.text('Ihr Konto wurde gelöscht.'), findsOneWidget);
    // Session and token cleared.
    expect(_auth.logoutCalls, 1);
    expect(_provider.isAuthenticated, isFalse);
    expect(api.authToken, isNull);
  });

  testWidgets('shows the certificate download hint and the appointment warning', (tester) async {
    await _pump(tester, _DeleteMockApi({'success': true}));
    expect(find.textContaining('PDFs vor der Löschung herunter'), findsOneWidget);
    expect(find.textContaining('nach einem positiven Ergebnis'), findsOneWidget);
    expect(find.textContaining('vergangene Termine'), findsOneWidget);
  });

  test('delete button colours meet WCAG AA contrast (AppTheme tokens)', () {
    // Button: AppTheme.textColor on AppTheme.errorColor.
    expect(_contrast(AppTheme.textColor, AppTheme.errorColor), greaterThanOrEqualTo(4.5));
  });
}
