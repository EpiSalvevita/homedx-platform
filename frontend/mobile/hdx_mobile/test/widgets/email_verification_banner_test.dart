import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:hdx_mobile/core/api_service.dart';
import 'package:hdx_mobile/providers/auth_provider.dart';
import 'package:hdx_mobile/services/auth_service.dart';
import 'package:hdx_mobile/widgets/email_verification_banner.dart';
import 'package:provider/provider.dart';

class _BannerMockApi extends ApiService {
  _BannerMockApi() : super(baseUrl: 'http://mock');

  final List<Map<String, dynamic>> resendBodies = [];

  @override
  Future<Map<String, dynamic>> post(
    String endpoint, {
    Map<String, String>? headers,
    Map<String, dynamic>? body,
    bool includeAuth = true,
  }) async {
    if (endpoint == '/resend-verification-email') {
      resendBodies.add(Map<String, dynamic>.from(body ?? {}));
      return {'success': true, 'message': 'Gesendet (synthetisch)'};
    }
    return {'success': false};
  }
}

Widget _harness(
  _BannerMockApi api, {
  required bool? emailVerified,
  String email = 'synthetic@example.test',
}) {
  final authService = AuthService(api);
  return MultiProvider(
    providers: [
      Provider<AuthService>.value(value: authService),
      ChangeNotifierProvider<AuthProvider>.value(value: AuthProvider(authService)),
    ],
    child: MaterialApp(
      home: Scaffold(
        body: EmailVerificationBanner(
          emailVerified: emailVerified,
          email: email,
        ),
      ),
    ),
  );
}

const _bannerKey = ValueKey('email-verification-banner');

void main() {
  testWidgets('hidden for verified accounts and when the flag is unknown', (tester) async {
    await tester.pumpWidget(_harness(_BannerMockApi(), emailVerified: true));
    expect(find.byKey(_bannerKey), findsNothing);

    await tester.pumpWidget(_harness(_BannerMockApi(), emailVerified: null));
    expect(find.byKey(_bannerKey), findsNothing);
  });

  testWidgets('shown for unverified accounts and dismissible', (tester) async {
    await tester.pumpWidget(_harness(_BannerMockApi(), emailVerified: false));
    expect(find.byKey(_bannerKey), findsOneWidget);
    expect(find.text('Bitte E-Mail bestätigen'), findsOneWidget);

    await tester.tap(find.byTooltip('Hinweis schließen'));
    await tester.pump();
    expect(find.byKey(_bannerKey), findsNothing);
  });

  testWidgets('hides resend when the email is unknown', (tester) async {
    await tester.pumpWidget(_harness(_BannerMockApi(), emailVerified: false, email: ''));
    expect(find.byKey(_bannerKey), findsOneWidget);
    expect(find.text('E-Mail erneut senden'), findsNothing);
  });

  testWidgets('resend calls resend-verification-email with the account email', (tester) async {
    final api = _BannerMockApi();
    await tester.pumpWidget(_harness(api, emailVerified: false));

    await tester.tap(find.text('E-Mail erneut senden'));
    await tester.pumpAndSettle();

    expect(api.resendBodies.single['email'], 'synthetic@example.test');
    expect(find.text('Gesendet (synthetisch)'), findsOneWidget);
  });
}
