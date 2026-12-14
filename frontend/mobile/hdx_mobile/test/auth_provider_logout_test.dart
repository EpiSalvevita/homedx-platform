import 'dart:async';

import 'package:fake_async/fake_async.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:hdx_mobile/providers/auth_provider.dart';
import 'package:hdx_mobile/services/auth_service.dart';

class FakeAuthService implements AuthService {
  final List<String> events;
  FakeAuthService(this.events);

  @override
  Future<LoginResult> login(String email, String password) async =>
      LoginResult.success(null);
  @override
  Future<String?> getStoredUserId() async => 'u1';
  @override
  Future<String?> getStoredUserEmail() async => 'u@example.test';
  @override
  Future<String?> getStoredUserRole() async => 'USER';
  @override
  Future<void> logout() async => events.add('service.logout');

  @override
  dynamic noSuchMethod(Invocation invocation) => super.noSuchMethod(invocation);
}

void main() {
  late List<String> events;
  late AuthProvider auth;

  setUp(() async {
    events = [];
    auth = AuthProvider(FakeAuthService(events));
    await auth.login('u@example.test', 'x');
    expect(auth.isAuthenticated, isTrue);
  });

  test('beforeLogout runs while still authenticated, before the session is cleared', () async {
    auth.beforeLogout = () async {
      events.add('hook authenticated=${auth.isAuthenticated}');
    };
    await auth.logout();
    expect(events, ['hook authenticated=true', 'service.logout']);
    expect(auth.isAuthenticated, isFalse);
  });

  test('a hook that throws does not block logout', () async {
    auth.beforeLogout = () async => throw Exception('boom');
    await auth.logout();
    expect(auth.isAuthenticated, isFalse);
    expect(events, ['service.logout']);
  });

  test('a hanging hook is abandoned after 3 seconds', () {
    fakeAsync((async) {
      auth.beforeLogout = () => Future<void>.delayed(const Duration(minutes: 5));
      var done = false;
      auth.logout().then((_) => done = true);
      async.elapse(const Duration(seconds: 2));
      async.flushMicrotasks();
      expect(done, isFalse);
      expect(auth.isAuthenticated, isTrue);
      async.elapse(const Duration(seconds: 2));
      async.flushMicrotasks();
      expect(done, isTrue);
      expect(auth.isAuthenticated, isFalse);
    });
  });

  test('re-entrant logout (401 during unregister) does not deadlock or re-run the hook', () async {
    var calls = 0;
    Future<void>? inner;
    auth.beforeLogout = () async {
      calls++;
      inner = auth.logout(); // what apiService.onUnauthorized does: not awaited
    };
    final outer = auth.logout();
    await outer.timeout(const Duration(seconds: 5));
    expect(calls, 1);
    expect(identical(inner, outer), isTrue);
    expect(events, ['service.logout']);
  });

  test('a second logout() awaits the first and the service logs out once', () async {
    final gate = Completer<void>();
    auth.beforeLogout = () => gate.future;
    var firstDone = false;
    var secondDone = false;
    final first = auth.logout().then((_) => firstDone = true);
    final second = auth.logout().then((_) => secondDone = true);
    await Future<void>.delayed(Duration.zero);
    expect(secondDone, isFalse);
    gate.complete();
    await Future.wait([first, second]);
    expect(firstDone && secondDone, isTrue);
    expect(events, ['service.logout']);
  });
}
