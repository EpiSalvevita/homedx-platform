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

  test('re-entrant logout (e.g. 401 during unregister) runs the hook once', () async {
    var calls = 0;
    auth.beforeLogout = () async {
      calls++;
      await auth.logout(); // what apiService.onUnauthorized would trigger
    };
    await auth.logout();
    expect(calls, 1);
    expect(events, ['service.logout']);
  });
}
