import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:go_router/go_router.dart';
import 'package:hdx_mobile/config/app_router.dart' show confirmationEmail;
import 'package:hdx_mobile/core/api_service.dart';
import 'package:hdx_mobile/providers/auth_provider.dart';
import 'package:hdx_mobile/screens/login_screen.dart';
import 'package:hdx_mobile/screens/registration_confirmation_screen.dart';
import 'package:hdx_mobile/services/auth_service.dart';
import 'package:provider/provider.dart';

/// Synthetic data only.
class _LoginMockApi extends ApiService {
  _LoginMockApi(this.loginResponse) : super(baseUrl: 'http://mock');

  final Map<String, dynamic> loginResponse;

  @override
  Future<Map<String, dynamic>> post(
    String endpoint, {
    Map<String, String>? headers,
    Map<String, dynamic>? body,
    bool includeAuth = true,
  }) async {
    if (endpoint == '/login') return loginResponse;
    return {'success': false};
  }
}

late GoRouter _router;
late AuthProvider _auth;

Widget _harness(ApiService api, {bool isDoctor = false}) {
  final authService = AuthService(api);
  final auth = AuthProvider(authService);
  _auth = auth;
  Widget confirmation(GoRouterState state, {bool doctor = false}) => RegistrationConfirmationScreen(
        email: confirmationEmail(state),
        isDoctor: doctor,
        emailNotVerified: state.uri.queryParameters['reason'] == 'unverified',
      );
  _router = GoRouter(
    initialLocation: isDoctor ? '/login/doctor' : '/login',
    routes: [
      GoRoute(path: '/login', builder: (_, _) => const LoginScreen()),
      GoRoute(path: '/login/doctor', builder: (_, _) => const LoginScreen(isDoctor: true)),
      GoRoute(path: '/signup/confirmation', builder: (_, state) => confirmation(state)),
      GoRoute(
        path: '/signup/doctor/confirmation',
        builder: (_, state) => confirmation(state, doctor: true),
      ),
    ],
  );
  return MultiProvider(
    providers: [
      Provider<ApiService>.value(value: api),
      Provider<AuthService>.value(value: authService),
      ChangeNotifierProvider<AuthProvider>.value(value: auth),
    ],
    child: MaterialApp.router(routerConfig: _router),
  );
}

Future<void> _submitLogin(WidgetTester tester) async {
  tester.view.physicalSize = const Size(800, 2000);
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
  testWidgets('EMAIL_NOT_VERIFIED routes a patient to the verify/resend screen', (tester) async {
    final api = _LoginMockApi({'success': false, 'error': 'EMAIL_NOT_VERIFIED'});
    await tester.pumpWidget(_harness(api));
    await _submitLogin(tester);

    final uri = Uri.parse(_location());
    expect(uri.path, '/signup/confirmation');
    expect(uri.queryParameters['reason'], 'unverified');
    // The email is passed via GoRouter extra, never in the URL (web history).
    expect(uri.queryParameters.containsKey('email'), isFalse);
    expect(_location(), isNot(contains('synthetic')));
    expect(find.text('synthetic@example.test'), findsOneWidget);
    // No session was established.
    expect(api.authToken, isNull);
    expect(_auth.isAuthenticated, isFalse);
    expect(find.text('Bitte E-Mail bestätigen'), findsOneWidget);
    expect(find.text('Registrierung erfolgreich'), findsNothing);
    expect(find.text('E-Mail erneut senden'), findsOneWidget);
  });

  testWidgets('EMAIL_NOT_VERIFIED routes a doctor to the doctor verify/resend screen', (tester) async {
    await tester.pumpWidget(
      _harness(_LoginMockApi({'success': false, 'error': 'EMAIL_NOT_VERIFIED'}), isDoctor: true),
    );
    await _submitLogin(tester);

    expect(Uri.parse(_location()).path, '/signup/doctor/confirmation');
    expect(find.text('Bitte E-Mail bestätigen'), findsOneWidget);
  });

  testWidgets('wrong credentials stay on the login screen with the generic error', (tester) async {
    const generic =
        'E-Mail oder Passwort ist falsch. Bitte prüfen Sie Ihre Eingaben und versuchen Sie es erneut.';
    await tester.pumpWidget(_harness(_LoginMockApi({'success': false, 'error': generic})));
    await _submitLogin(tester);

    expect(_location(), '/login');
    expect(find.text(generic), findsOneWidget);
  });
}
