import 'dart:async';
import 'dart:convert';

import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:hdx_mobile/core/api_service.dart';

/// Transparent session refresh in ApiService (synthetic tokens only).
void main() {
  late int refreshCalls;
  late List<Map<String, dynamic>> refreshBodies;
  late Completer<void> refreshGate;
  late int refreshStatus;
  late bool refreshThrows;
  late String validToken;
  late String expiredCode;

  http.Response json(Object body, int status) =>
      http.Response(jsonEncode(body), status, headers: {'content-type': 'application/json'});

  MockClient client() => MockClient((req) async {
        if (req.url.path.endsWith('/refresh-session')) {
          refreshCalls++;
          refreshBodies.add(jsonDecode(req.body) as Map<String, dynamic>);
          await refreshGate.future;
          if (refreshThrows) throw http.ClientException('offline');
          if (refreshStatus != 201) {
            return json({'statusCode': 401, 'code': 'REFRESH_INVALID'}, refreshStatus);
          }
          validToken = 'access-new';
          return json({'success': true, 'token': 'access-new', 'refreshToken': 'refresh-2', 'expiresIn': 900}, 201);
        }
        final bearer = req.headers['Authorization'];
        if (bearer == 'Bearer $validToken') return json({'success': true, 'path': req.url.path}, 201);
        return json({'statusCode': 401, 'message': 'Token expired', 'code': expiredCode}, 401);
      });

  setUp(() {
    refreshCalls = 0;
    refreshBodies = [];
    refreshGate = Completer<void>()..complete();
    refreshStatus = 201;
    refreshThrows = false;
    validToken = 'access-new';
    expiredCode = 'TOKEN_EXPIRED';
  });

  ApiService mobileApi() {
    final api = ApiService(baseUrl: 'http://test.invalid', client: client(), cookieRefresh: false)
      ..setAuthToken('access-old')
      ..setRefreshToken('refresh-1');
    return api;
  }

  test('401 TOKEN_EXPIRED: refreshes once, retries, persists the rotated token', () async {
    final api = mobileApi();
    final persisted = <String?>[];
    api.onTokensRefreshed = (access, refresh) async => persisted.add(refresh);
    var unauthorized = 0;
    api.onUnauthorized = () => unauthorized++;

    final res = await api.post('/get-user-data');
    expect(res['success'], isTrue);
    expect(refreshCalls, 1);
    expect(refreshBodies.single, {'refreshToken': 'refresh-1'});
    expect(api.authToken, 'access-new');
    expect(api.refreshToken, 'refresh-2');
    expect(persisted, ['refresh-2']);
    expect(unauthorized, 0);
  });

  test('concurrent 401s share a single refresh (queueing)', () async {
    final api = mobileApi();
    refreshGate = Completer<void>();
    final calls = [
      api.post('/a'),
      api.post('/b'),
      api.get('/c'),
      api.post('/d'),
    ];
    await Future<void>.delayed(const Duration(milliseconds: 20));
    refreshGate.complete();
    final results = await Future.wait(calls);
    expect(results.every((r) => r['success'] == true), isTrue);
    expect(refreshCalls, 1);
  });

  test('a later 401 after someone else refreshed retries without refreshing again', () async {
    final api = mobileApi();
    await api.post('/first');
    expect(refreshCalls, 1);
    // Simulate a request that was sent with the old token before the refresh.
    validToken = 'access-new';
    await api.post('/second');
    expect(refreshCalls, 1);
  });

  test('refused refresh: global 401 handler runs and the request throws', () async {
    final api = mobileApi();
    refreshStatus = 401;
    var unauthorized = 0;
    api.onUnauthorized = () => unauthorized++;
    await expectLater(api.post('/get-user-data'), throwsA(isA<ApiException>()));
    expect(unauthorized, 1);
    expect(api.refreshToken, isNull);
    expect(api.authToken, isNull);
  });

  test('TOKEN_INVALID is not refreshed (only expired tokens are)', () async {
    final api = mobileApi();
    expiredCode = 'TOKEN_INVALID';
    var unauthorized = 0;
    api.onUnauthorized = () => unauthorized++;
    await expectLater(api.post('/get-user-data'), throwsA(isA<ApiException>()));
    expect(refreshCalls, 0);
    expect(unauthorized, 1);
  });

  test('network error during refresh does not log out', () async {
    final api = mobileApi();
    refreshThrows = true;
    var unauthorized = 0;
    api.onUnauthorized = () => unauthorized++;
    await expectLater(api.post('/get-user-data'), throwsA(isA<ApiException>()));
    expect(unauthorized, 0);
    expect(api.refreshToken, 'refresh-1');
  });

  test('mobile cold start: only a refresh token, the access token is fetched first', () async {
    final api = ApiService(baseUrl: 'http://test.invalid', client: client(), cookieRefresh: false)
      ..setRefreshToken('refresh-1');
    final res = await api.post('/get-user-data');
    expect(res['success'], isTrue);
    expect(refreshCalls, 1);
  });

  test('web: refresh uses the HttpOnly cookie, the body carries no token', () async {
    final api = ApiService(baseUrl: 'http://test.invalid', client: client(), cookieRefresh: true)
      ..setAuthToken('access-old');
    final res = await api.post('/get-user-data');
    expect(res['success'], isTrue);
    expect(refreshBodies.single, isEmpty);
  });

  test('requests without auth never trigger a refresh', () async {
    final api = mobileApi();
    await expectLater(api.post('/login', includeAuth: false), throwsA(isA<ApiException>()));
    expect(refreshCalls, 0);
  });
}
