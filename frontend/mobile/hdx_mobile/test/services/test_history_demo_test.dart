import 'package:flutter_test/flutter_test.dart';
import 'package:hdx_mobile/core/api_service.dart';
import 'package:hdx_mobile/services/test_service.dart';

class _Api extends ApiService {
  _Api(this.respond) : super(baseUrl: 'http://mock');
  final Future<Map<String, dynamic>> Function() respond;

  @override
  Future<Map<String, dynamic>> post(
    String endpoint, {
    Map<String, String>? headers,
    Map<String, dynamic>? body,
    bool includeAuth = true,
  }) =>
      respond();
}

void main() {
  test('default (non-demo) build never returns samples for empty or failed pages', () async {
    final empty = TestService(_Api(() async => {'success': true, 'tests': [], 'nextCursor': null}));
    expect((await empty.getTestHistoryPage()).items, isEmpty);
    final failing = TestService(_Api(() async => throw ApiException('Network error: x', 0)));
    await expectLater(failing.getTestHistoryPage(), throwsA(isA<ApiException>()));
  });

  test('demo build: samples for an empty or failed first page, never for 401', () async {
    final empty = TestService(
      _Api(() async => {'success': true, 'tests': [], 'nextCursor': null}),
      demoSamples: true,
    );
    expect((await empty.getTestHistoryPage()).items, isNotEmpty);
    final failing = TestService(
      _Api(() async => throw ApiException('Network error: x', 0)),
      demoSamples: true,
    );
    expect((await failing.getTestHistoryPage()).items, isNotEmpty);
    final unauthorized = TestService(
      _Api(() async => throw UnauthorizedException('expired')),
      demoSamples: true,
    );
    await expectLater(unauthorized.getTestHistoryPage(), throwsA(isA<UnauthorizedException>()));
    // Later pages never get samples.
    final later = TestService(
      _Api(() async => throw ApiException('Network error: x', 0)),
      demoSamples: true,
    );
    await expectLater(later.getTestHistoryPage(cursor: 'c'), throwsA(isA<ApiException>()));
  });
}
