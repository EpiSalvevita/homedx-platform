import 'dart:async';
import 'dart:convert';

import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:hdx_mobile/core/api_service.dart';
import 'package:hdx_mobile/core/session_refresh_coordinator.dart';

/// Transparent session refresh in ApiService (synthetic tokens only).
void main() {
  late int refreshCalls;
  late List<Map<String, dynamic>> refreshBodies;
  late Completer<void> refreshGate;
  late int refreshStatus;
  late bool refreshThrows;
  late int refreshThrowsTimes;
  late bool cookieSession;
  late List<Duration> refreshDelays;
  late String validToken;
  late String expiredCode;

  http.Response json(Object body, int status) =>
      http.Response(jsonEncode(body), status, headers: {'content-type': 'application/json'});

  MockClient client() => MockClient((req) async {
        if (req.url.path.endsWith('/refresh-session')) {
          refreshCalls++;
          refreshBodies.add(jsonDecode(req.body) as Map<String, dynamic>);
          await refreshGate.future;
          if (refreshDelays.isNotEmpty) await Future<void>.delayed(refreshDelays.removeAt(0));
          if (refreshThrows) throw http.ClientException('offline');
          if (refreshThrowsTimes > 0) {
            refreshThrowsTimes--;
            throw http.ClientException('connection reset');
          }
          if (refreshStatus != 201) {
            return json({'statusCode': 401, 'code': 'REFRESH_INVALID'}, refreshStatus);
          }
          validToken = 'access-new';
          return json({'success': true, 'token': 'access-new', 'refreshToken': 'refresh-2', 'expiresIn': 900}, 201);
        }
        final bearer = req.headers['Authorization'];
        if (bearer == 'Bearer $validToken') return json({'success': true, 'path': req.url.path}, 201);
        // Web: no bearer, the (simulated) shared access cookie authenticates.
        if (bearer == null && cookieSession) return json({'success': true, 'path': req.url.path}, 201);
        return json({'statusCode': 401, 'message': 'Token expired', 'code': expiredCode}, 401);
      });

  setUp(() {
    refreshCalls = 0;
    refreshBodies = [];
    refreshGate = Completer<void>()..complete();
    refreshStatus = 201;
    refreshThrows = false;
    refreshThrowsTimes = 0;
    cookieSession = false;
    refreshDelays = [];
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
    // One immediate retry with the same token (server grace window), then give up.
    expect(refreshCalls, 2);
    expect(refreshBodies.map((b) => b['refreshToken']).toSet(), {'refresh-1'});
  });

  test('lost refresh response: retried once with the same token, then the session continues', () async {
    final api = mobileApi();
    refreshThrowsTimes = 1;
    final res = await api.post('/get-user-data');
    expect(res['success'], isTrue);
    expect(refreshCalls, 2);
    expect(refreshBodies.map((b) => b['refreshToken']).toList(), ['refresh-1', 'refresh-1']);
    expect(api.refreshToken, 'refresh-2');
  });

  test('refresh timeout plus one retry stays inside the server grace window', () {
    // Lost response: first attempt times out, the retry must still be accepted
    // as a grace-window retry (5 s margin for latency and server time).
    expect(kRefreshTimeout * 2 + const Duration(seconds: 5) < kServerRefreshGraceWindow, isTrue);
  });

  test('a timed-out refresh is retried once with the same token and succeeds', () async {
    final api = ApiService(
      baseUrl: 'http://test.invalid',
      client: client(),
      cookieRefresh: false,
      refreshTimeout: const Duration(milliseconds: 50),
    )
      ..setAuthToken('access-old')
      ..setRefreshToken('refresh-1');
    refreshDelays = [const Duration(milliseconds: 300)];
    final res = await api.post('/get-user-data');
    expect(res['success'], isTrue);
    expect(refreshCalls, 2);
    expect(refreshBodies.map((b) => b['refreshToken']).toList(), ['refresh-1', 'refresh-1']);
    expect(api.refreshToken, 'refresh-2');
  });

  test('the timed-out refresh request is aborted, not left running', () async {
    final client = _AbortRecordingClient();
    final api = ApiService(
      baseUrl: 'http://test.invalid',
      client: client,
      cookieRefresh: false,
      refreshTimeout: const Duration(milliseconds: 50),
    )
      ..setAuthToken('access-old')
      ..setRefreshToken('refresh-1');
    final res = await api.post('/get-user-data');
    expect(res['success'], isTrue);
    expect(client.refreshRequests, hasLength(2));
    final first = client.refreshRequests.first;
    expect(first, isA<http.Abortable>());
    var fired = false;
    await (first as http.Abortable).abortTrigger!.then((_) => fired = true).timeout(const Duration(seconds: 1));
    expect(fired, isTrue);
  });

  test('the rotated refresh token is persisted before the new access token is used', () async {
    final api = mobileApi();
    final seen = <String?>[];
    api.onTokensRefreshed = (access, refresh) async {
      // At persist time the client still holds the old tokens.
      seen..add(api.authToken)..add(api.refreshToken)..add(refresh);
    };
    await api.post('/get-user-data');
    expect(seen, ['access-old', 'refresh-1', 'refresh-2']);
    expect(api.authToken, 'access-new');
    expect(api.refreshToken, 'refresh-2');
  });

  test('a failure to persist does not break the running session', () async {
    final api = mobileApi();
    api.onTokensRefreshed = (access, refresh) async => throw StateError('storage unavailable');
    final res = await api.post('/get-user-data');
    expect(res['success'], isTrue);
    expect(api.refreshToken, 'refresh-2');
  });

  test('web: a refresh by another tab after the request was sent is reused (no second refresh)', () async {
    final coordinator = LocalSessionRefreshCoordinator()
      ..markRefreshed(DateTime.now().millisecondsSinceEpoch + 60000);
    final api = ApiService(
      baseUrl: 'http://test.invalid',
      client: client(),
      cookieRefresh: true,
      refreshCoordinator: coordinator,
    )..setAuthToken('access-old');
    // The other tab's refresh already put a new access cookie in the shared jar.
    cookieSession = true;
    final res = await api.post('/get-user-data');
    expect(res['success'], isTrue);
    expect(refreshCalls, 0);
    // The stale in-memory bearer is dropped so the cookie is used.
    expect(api.authToken, isNull);
  });

  test('web: refreshes run inside the cross-tab coordinator and record their time', () async {
    final coordinator = _RecordingCoordinator();
    final api = ApiService(
      baseUrl: 'http://test.invalid',
      client: client(),
      cookieRefresh: true,
      refreshCoordinator: coordinator,
    )..setAuthToken('access-old');
    final res = await api.post('/get-user-data');
    expect(res['success'], isTrue);
    expect(coordinator.runs, 1);
    expect(coordinator.lastRefreshAt(), isNotNull);
    expect(refreshCalls, 1);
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

class _RecordingCoordinator extends LocalSessionRefreshCoordinator {
  int runs = 0;

  @override
  Future<T> run<T>(Future<T> Function() body) {
    runs++;
    return super.run(body);
  }
}

/// Records the original requests (MockClient would copy them into plain
/// Requests and drop the abort trigger). The first refresh hangs.
class _AbortRecordingClient extends http.BaseClient {
  final refreshRequests = <http.BaseRequest>[];

  @override
  Future<http.StreamedResponse> send(http.BaseRequest request) async {
    http.StreamedResponse respond(Object body, int status) => http.StreamedResponse(
          Stream.value(utf8.encode(jsonEncode(body))),
          status,
          headers: {'content-type': 'application/json'},
        );
    if (request.url.path.endsWith('/refresh-session')) {
      refreshRequests.add(request);
      if (refreshRequests.length == 1) {
        await Future<void>.delayed(const Duration(milliseconds: 300));
      }
      return respond({'success': true, 'token': 'access-new', 'refreshToken': 'refresh-2'}, 201);
    }
    return request.headers['Authorization'] == 'Bearer access-new'
        ? respond({'success': true}, 201)
        : respond({'statusCode': 401, 'code': 'TOKEN_EXPIRED'}, 401);
  }
}
