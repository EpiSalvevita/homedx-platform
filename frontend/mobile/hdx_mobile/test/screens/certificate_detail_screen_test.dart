import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:go_router/go_router.dart';
import 'package:hdx_mobile/core/api_service.dart';
import 'package:hdx_mobile/l10n/app_localizations.dart';
import 'package:hdx_mobile/screens/certificate_detail_screen.dart';
import 'package:provider/provider.dart';

/// Synthetic certificate only. Pins that the detail screen shows the issue
/// date and no validity period ("Gültigkeit" / "Valid until"), which could be
/// read as clinical validity of the result (IEC 62366-1; see CHANGELOG).
class _CertificateDetailMockApi extends ApiService {
  _CertificateDetailMockApi() : super(baseUrl: 'http://mock');

  @override
  Future<Map<String, dynamic>> post(
    String endpoint, {
    Map<String, String>? headers,
    Map<String, dynamic>? body,
    bool includeAuth = true,
  }) async {
    if (endpoint == 'get-certificate') {
      return {
        'success': true,
        'certificate': {
          'id': 'cert-1',
          'certificateNumber': 'HDX-TEST-1',
          'type': 'TEST_RESULT',
          'status': 'ISSUED',
          'rapidTestId': 'rt-1',
          'testTypeId': 'rheumacheck',
          'testResult': 'NEGATIVE',
          'issuedAt': '2026-01-15T10:00:00.000Z',
          'validFrom': '2026-01-15T10:00:00.000Z',
          'validUntil': '2026-07-14T10:00:00.000Z',
        },
      };
    }
    return {'success': false};
  }
}

void main() {
  for (final (locale, issuedLabel, forbidden) in [
    (const Locale('de'), 'Ausgestellt am', ['Gültig', 'gültig']),
    (const Locale('en'), 'Issued on', ['Valid', 'valid']),
  ]) {
    testWidgets('detail shows issue date and no validity period (${locale.languageCode})',
        (tester) async {
      final router = GoRouter(
        initialLocation: '/certificates/cert-1',
        routes: [
          GoRoute(
            path: '/certificates/:id',
            builder: (_, state) =>
                CertificateDetailScreen(certificateId: state.pathParameters['id']!),
          ),
        ],
      );

      await tester.pumpWidget(
        Provider<ApiService>.value(
          value: _CertificateDetailMockApi(),
          child: MaterialApp.router(
            locale: locale,
            localizationsDelegates: AppLocalizations.localizationsDelegates,
            supportedLocales: AppLocalizations.supportedLocales,
            routerConfig: router,
          ),
        ),
      );
      await tester.pumpAndSettle();

      expect(find.text('HDX-TEST-1'), findsOneWidget);
      expect(find.text(issuedLabel), findsOneWidget);
      expect(find.text('15.01.2026'), findsOneWidget);
      // validUntil (14.07.2026) is not rendered, alone or as a range.
      expect(find.textContaining('14.07.2026'), findsNothing);
      expect(find.textContaining('–'), findsNothing);
      for (final word in forbidden) {
        expect(find.textContaining(word), findsNothing, reason: word);
      }
    });
  }
}
