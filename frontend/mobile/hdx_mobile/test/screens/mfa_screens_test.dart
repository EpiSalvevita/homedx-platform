import 'package:flutter/material.dart';
import 'package:flutter_secure_storage/flutter_secure_storage.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:go_router/go_router.dart';
import 'package:hdx_mobile/core/api_service.dart';
import 'package:hdx_mobile/providers/auth_provider.dart';
import 'package:hdx_mobile/screens/login_screen.dart';
import 'package:hdx_mobile/screens/mfa_enrol_screen.dart';
import 'package:hdx_mobile/screens/mfa_verify_screen.dart';
import 'package:hdx_mobile/services/auth_service.dart';
import 'package:provider/provider.dart';
import 'package:shared_preferences/shared_preferences.dart';

/// Synthetic data only.
class _MfaMockApi extends ApiService {
  _MfaMockApi(this.loginResponse) : super(baseUrl: 'http://mock');

  final Map<String, dynamic> loginResponse;
  final List<(String, Map<String, dynamic>)> calls = [];
  Map<String, dynamic> verifyResponse = {
    'success': true,
    'token': 'synthetic-access',
    'refreshToken': 'synthetic-refresh',
  };

  @override
  Future<Map<String, dynamic>> post(
    String endpoint, {
    Map<String, String>? headers,
    Map<String, dynamic>? body,
    bool includeAuth = true,
  }) async {
    calls.add((endpoint, Map<String, dynamic>.from(body ?? {})));
    switch (endpoint) {
      case '/login':
        return loginResponse;
      case '/verify-mfa':
        return verifyResponse;
      case '/mfa-login-enrol-start':
        return {
          'success': true,
          'secret': 'JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP',
          'otpauthUri': 'otpauth://totp/homeDX%3Asynthetic?secret=JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP',
        };
      case '/mfa-login-enrol-confirm':
        return {
          'success': true,
          'token': 'synthetic-access',
          'refreshToken': 'synthetic-refresh',
          'recoveryCodes': List.generate(10, (i) => 'AAAA$i-BBBB$i'),
        };
      case '/get-mfa-status':
        return {'success': true, 'mfa': mfaStatus};
      case '/mfa-enrol-start':
        return body?['password'] == 'Synthetic-Pass1!'
            ? {
                'success': true,
                'secret': 'JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP',
                'otpauthUri': 'otpauth://totp/homeDX%3Asynthetic?secret=JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP',
              }
            : {'success': false, 'error': 'MFA_PASSWORD_INVALID'};
      case '/mfa-enrol-confirm':
        return {
          'success': true,
          'token': 'synthetic-access-after-enrol',
          'expiresIn': 900,
          'recoveryCodes': List.generate(10, (i) => 'CCCC-DDDD-EEEE-FFF$i'),
        };
      case '/mfa-recovery-codes-regenerate':
        return {'success': true, 'recoveryCodes': List.generate(10, (i) => 'GGGG-HHHH-JJJJ-KKK$i')};
      case '/get-user-data':
        return {
          'success': true,
          'userdata': {'id': 'u-1', 'email': 'synthetic@example.test', 'role': 'ADMIN'},
        };
    }
    return {'success': false};
  }

  Map<String, dynamic> mfaStatus = {'enabled': false, 'eligible': true, 'required': false, 'recoveryCodesRemaining': 0};

  List<String> get endpoints => calls.map((c) => c.$1).toList();
}

Widget _settingsHarness(_MfaMockApi api) {
  final authService = AuthService(api);
  final auth = AuthProvider(authService);
  final router = GoRouter(
    initialLocation: '/security/mfa',
    routes: [
      GoRoute(path: '/security/mfa', builder: (_, _) => const MfaEnrolScreen(atLogin: false)),
      GoRoute(path: '/profile', builder: (_, _) => const Scaffold(body: Text('PROFILE'))),
    ],
  );
  return MultiProvider(
    providers: [
      Provider<ApiService>.value(value: api),
      Provider<AuthService>.value(value: authService),
      ChangeNotifierProvider<AuthProvider>.value(value: auth),
    ],
    child: MaterialApp.router(routerConfig: router),
  );
}

late GoRouter _router;
late AuthProvider _auth;

Widget _harness(_MfaMockApi api) {
  final authService = AuthService(api);
  _auth = AuthProvider(authService);
  _router = GoRouter(
    initialLocation: '/login',
    routes: [
      GoRoute(path: '/login', builder: (_, _) => const LoginScreen()),
      GoRoute(path: '/login/mfa', builder: (_, _) => const MfaVerifyScreen()),
      GoRoute(path: '/login/mfa/enrol', builder: (_, _) => const MfaEnrolScreen(atLogin: true)),
      GoRoute(path: '/home', builder: (_, _) => const Scaffold(body: Text('HOME'))),
    ],
  );
  return MultiProvider(
    providers: [
      Provider<ApiService>.value(value: api),
      Provider<AuthService>.value(value: authService),
      ChangeNotifierProvider<AuthProvider>.value(value: _auth),
    ],
    child: MaterialApp.router(routerConfig: _router),
  );
}

Future<void> _login(WidgetTester tester) async {
  tester.view.physicalSize = const Size(800, 2400);
  tester.view.devicePixelRatio = 1.0;
  addTearDown(tester.view.reset);
  await tester.pumpAndSettle();
  final fields = find.byType(TextField);
  await tester.enterText(fields.at(0), 'synthetic@example.test');
  await tester.enterText(fields.at(1), 'Synthetic-Pass1!');
  await tester.tap(find.text('Anmelden').last);
  await tester.pumpAndSettle();
}

String _location() => _router.routerDelegate.currentConfiguration.uri.toString();

void main() {
  setUp(() {
    FlutterSecureStorage.setMockInitialValues({});
    SharedPreferences.setMockInitialValues({});
  });

  testWidgets('MFA_REQUIRED: code screen, challenge never in the URL, code gives the session', (tester) async {
    final api = _MfaMockApi({'success': false, 'error': 'MFA_REQUIRED', 'mfaToken': 'synthetic-challenge'});
    await tester.pumpWidget(_harness(api));
    await _login(tester);

    expect(_location(), '/login/mfa');
    expect(_location(), isNot(contains('synthetic-challenge')));
    expect(_auth.isAuthenticated, isFalse);
    expect(find.text('Bestätigungscode eingeben'), findsOneWidget);
    expect(api.calls.first.$2['client'], 'mobile');

    // Client-side validation: 6 digits.
    await tester.enterText(find.byType(TextField).first, '12');
    await tester.tap(find.byKey(const ValueKey('mfa-verify-button')));
    await tester.pumpAndSettle();
    expect(find.text('Bitte geben Sie den 6-stelligen Code ein.'), findsOneWidget);
    expect(api.endpoints.contains('/verify-mfa'), isFalse);

    await tester.enterText(find.byType(TextField).first, '123 456');
    await tester.tap(find.byKey(const ValueKey('mfa-verify-button')));
    await tester.pumpAndSettle();

    final verify = api.calls.firstWhere((c) => c.$1 == '/verify-mfa').$2;
    expect(verify['mfaToken'], 'synthetic-challenge');
    expect(verify['code'], '123456');
    expect(verify.containsKey('recoveryCode'), isFalse);
    expect(_auth.isAuthenticated, isTrue);
    expect(_location(), '/home');
  });

  testWidgets('wrong code shows the error and stays; recovery code mode sends recoveryCode', (tester) async {
    final api = _MfaMockApi({'success': false, 'error': 'MFA_REQUIRED', 'mfaToken': 'synthetic-challenge'})
      ..verifyResponse = {'success': false, 'error': 'MFA_INVALID_CODE'};
    await tester.pumpWidget(_harness(api));
    await _login(tester);

    await tester.enterText(find.byType(TextField).first, '000000');
    await tester.tap(find.byKey(const ValueKey('mfa-verify-button')));
    await tester.pumpAndSettle();
    expect(find.textContaining('Der Code stimmt nicht'), findsOneWidget);
    expect(_auth.isAuthenticated, isFalse);
    expect(_location(), '/login/mfa');

    api.verifyResponse = {'success': false, 'error': 'MFA_LOCKED'};
    await tester.tap(find.text('Stattdessen Wiederherstellungscode verwenden'));
    await tester.pumpAndSettle();
    await tester.enterText(find.byType(TextField).first, 'abcde-fghij');
    await tester.tap(find.byKey(const ValueKey('mfa-verify-button')));
    await tester.pumpAndSettle();
    final last = api.calls.lastWhere((c) => c.$1 == '/verify-mfa').$2;
    expect(last['recoveryCode'], 'abcde-fghij');
    expect(last.containsKey('code'), isFalse);
    expect(find.textContaining('15 Minuten gesperrt'), findsOneWidget);
  });

  testWidgets('MFA screen without a pending challenge offers the way back to login', (tester) async {
    final api = _MfaMockApi({'success': false});
    await tester.pumpWidget(_harness(api));
    await tester.pumpAndSettle();
    _router.go('/login/mfa');
    await tester.pumpAndSettle();
    expect(find.text('Die Anmeldung ist abgelaufen. Bitte melden Sie sich erneut an.'), findsOneWidget);
    await tester.tap(find.text('Zurück zur Anmeldung'));
    await tester.pumpAndSettle();
    expect(_location(), '/login');
  });

  testWidgets('MFA_ENROLMENT_REQUIRED: secret shown, recovery codes must be acknowledged before the session starts',
      (tester) async {
    final api = _MfaMockApi({'success': false, 'error': 'MFA_ENROLMENT_REQUIRED', 'mfaToken': 'synthetic-enrol'});
    await tester.pumpWidget(_harness(api));
    await _login(tester);

    expect(_location(), '/login/mfa/enrol');
    expect(api.calls.firstWhere((c) => c.$1 == '/mfa-login-enrol-start').$2['mfaToken'], 'synthetic-enrol');
    expect(find.text('JBSW Y3DP EHPK 3PXP JBSW Y3DP EHPK 3PXP'), findsOneWidget);

    await tester.enterText(find.byType(TextField).first, '654321');
    await tester.tap(find.byKey(const ValueKey('mfa-enrol-confirm')));
    await tester.pumpAndSettle();

    final confirm = api.calls.firstWhere((c) => c.$1 == '/mfa-login-enrol-confirm').$2;
    expect(confirm['code'], '654321');
    expect(confirm['client'], 'mobile');
    expect(find.text('Ihre Wiederherstellungscodes'), findsOneWidget);
    expect(find.textContaining('AAAA0-BBBB0'), findsOneWidget);
    // Not signed in yet: the codes must be acknowledged first.
    expect(_auth.isAuthenticated, isFalse);
    final button = tester.widget(find.byKey(const ValueKey('mfa-recovery-continue')));
    expect((button as dynamic).onPressed, isNull);

    await tester.tap(find.byKey(const ValueKey('mfa-recovery-ack')));
    await tester.pumpAndSettle();
    await tester.tap(find.byKey(const ValueKey('mfa-recovery-continue')));
    await tester.pumpAndSettle();
    expect(_auth.isAuthenticated, isTrue);
    expect(_location(), '/home');
  });

  testWidgets('settings enrolment asks for the password first and switches to the new access token', (tester) async {
    tester.view.physicalSize = const Size(800, 2400);
    tester.view.devicePixelRatio = 1.0;
    addTearDown(tester.view.reset);
    final api = _MfaMockApi({'success': false})..setAuthToken('synthetic-access-before');
    await tester.pumpWidget(_settingsHarness(api));
    await tester.pumpAndSettle();

    expect(api.endpoints, isNot(contains('/mfa-enrol-start')));
    expect(find.byKey(const ValueKey('mfa-password-field')), findsOneWidget);
    await tester.enterText(find.byType(TextField).first, 'wrong-synthetic');
    await tester.tap(find.byKey(const ValueKey('mfa-password-continue')));
    await tester.pumpAndSettle();
    expect(find.text('Das Passwort ist nicht korrekt.'), findsOneWidget);
    expect(find.byKey(const ValueKey('mfa-password-field')), findsOneWidget);

    await tester.enterText(find.byType(TextField).first, 'Synthetic-Pass1!');
    await tester.tap(find.byKey(const ValueKey('mfa-password-continue')));
    await tester.pumpAndSettle();
    expect(find.text('JBSW Y3DP EHPK 3PXP JBSW Y3DP EHPK 3PXP'), findsOneWidget);

    await tester.enterText(find.byType(TextField).first, '123456');
    await tester.tap(find.byKey(const ValueKey('mfa-enrol-confirm')));
    await tester.pumpAndSettle();
    expect(find.textContaining('CCCC-DDDD-EEEE-FFF0'), findsOneWidget);
    // Other sessions were ended server-side; this one continues with the new token.
    expect(api.authToken, 'synthetic-access-after-enrol');
  });

  testWidgets('with MFA on, recovery codes can be replaced with password and a current code', (tester) async {
    tester.view.physicalSize = const Size(800, 2400);
    tester.view.devicePixelRatio = 1.0;
    addTearDown(tester.view.reset);
    final api = _MfaMockApi({'success': false})
      ..mfaStatus = {'enabled': true, 'eligible': true, 'required': false, 'recoveryCodesRemaining': 3};
    await tester.pumpWidget(_settingsHarness(api));
    await tester.pumpAndSettle();

    await tester.enterText(find.byKey(const ValueKey('mfa-regen-password-field')), 'Synthetic-Pass1!');
    await tester.enterText(find.byKey(const ValueKey('mfa-regen-code-field')), '123456');
    await tester.tap(find.byKey(const ValueKey('mfa-regen-button')));
    await tester.pumpAndSettle();

    final call = api.calls.firstWhere((c) => c.$1 == '/mfa-recovery-codes-regenerate').$2;
    expect(call, {'password': 'Synthetic-Pass1!', 'code': '123456'});
    expect(find.textContaining('GGGG-HHHH-JJJJ-KKK0'), findsOneWidget);
  });
}
