import 'dart:async';

import 'package:flutter_test/flutter_test.dart';
import 'package:hdx_mobile/config/push_route.dart';
import 'package:hdx_mobile/services/push_service.dart';

class FakeGateway implements PushGateway {
  bool available = true;
  bool permission = true;
  String? token = 'tok-1';
  PushMessage? initial;
  bool deleted = false;
  bool failInitial = false;
  int deleteCount = 0;
  Completer<void>? holdToken;
  Completer<void>? holdInitial;
  final refresh = StreamController<String>.broadcast();
  final foreground = StreamController<PushMessage>.broadcast();
  final opened = StreamController<PushMessage>.broadcast();

  @override
  Future<bool> initialize() async => available;
  @override
  Future<bool> requestPermission() async => permission;
  @override
  Future<String?> getToken() async {
    await holdToken?.future;
    return token;
  }
  @override
  Future<void> deleteToken() async {
    deleted = true;
    deleteCount++;
  }
  @override
  Stream<String> get onTokenRefresh => refresh.stream;
  @override
  Stream<PushMessage> get onForegroundMessage => foreground.stream;
  @override
  Stream<PushMessage> get onMessageOpened => opened.stream;
  @override
  Future<PushMessage?> getInitialMessage() async {
    await holdInitial?.future;
    if (failInitial) throw Exception('no launch message');
    return initial;
  }
}

class FakeApi implements PushTokenApi {
  final registered = <String>[];
  final unregistered = <String>[];
  bool failRegister = false;
  bool failUnregister = false;
  Completer<void>? holdUnregister;

  @override
  Future<void> registerPushToken(String pushToken) async {
    if (failRegister) throw Exception('offline');
    registered.add(pushToken);
  }

  @override
  Future<void> unregisterPushToken(String pushToken) async {
    await holdUnregister?.future;
    if (failUnregister) throw Exception('401');
    unregistered.add(pushToken);
  }
}

void main() {
  group('PushRoute.parse', () {
    test('accepts whitelisted keys', () {
      expect(PushRoute.parse({'route': 'appointment', 'id': 'abc-123'}),
          '/appointments/abc-123');
      expect(
          PushRoute.parse({'route': 'appointment', 'id': 'abc'}, isDoctor: true),
          '/doctor/appointments/abc');
      expect(PushRoute.parse({'route': 'certificate', 'id': 'c_1'}),
          '/certificates/c_1');
      expect(PushRoute.parse({'route': 'payment', 'id': 'p1'}), '/payments/p1');
      expect(PushRoute.parse({'route': 'notifications'}), '/notifications');
    });

    test('falls back to the list when id is missing or invalid', () {
      expect(PushRoute.parse({'route': 'certificate'}), '/certificates');
      expect(PushRoute.parse({'route': 'certificate', 'id': '../../login'}),
          '/certificates');
      expect(PushRoute.parse({'route': 'payment', 'id': 42}), '/payments');
    });

    test('rejects unknown keys and arbitrary paths', () {
      expect(PushRoute.parse({'route': '/login'}), isNull);
      expect(PushRoute.parse({'route': 'https://evil.example'}), isNull);
      expect(PushRoute.parse({'route': 'doctor/dashboard'}), isNull);
      expect(PushRoute.parse({'route': 7}), isNull);
      expect(PushRoute.parse({}), isNull);
    });
  });

  group('PushController', () {
    late FakeGateway gateway;
    late FakeApi api;
    late List<String> navigated;
    late List<PushMessage> foreground;
    late PushController controller;

    setUp(() {
      gateway = FakeGateway();
      api = FakeApi();
      navigated = [];
      foreground = [];
      controller = PushController(
        gateway: gateway,
        api: api,
        onForeground: foreground.add,
        navigate: navigated.add,
      );
    });

    test('does nothing when Firebase is unavailable', () async {
      gateway.available = false;
      await controller.start();
      expect(controller.isStarted, isFalse);
      expect(api.registered, isEmpty);
    });

    test('registers token after login and on refresh', () async {
      await controller.start();
      expect(api.registered, ['tok-1']);
      gateway.refresh.add('tok-2');
      await Future<void>.delayed(Duration.zero);
      expect(api.registered, ['tok-1', 'tok-2']);
    });

    test('does not register when permission is denied', () async {
      gateway.permission = false;
      await controller.start();
      expect(api.registered, isEmpty);
    });

    test('registration failure does not throw', () async {
      api.failRegister = true;
      await controller.start();
      expect(controller.isStarted, isTrue);
      expect(controller.currentToken, isNull);
    });

    test('unregisters on stop and ignores later refreshes', () async {
      await controller.start();
      gateway.refresh.add('tok-2');
      await Future<void>.delayed(Duration.zero);
      await controller.stop();
      expect(api.unregistered, ['tok-2']);
      expect(gateway.deleted, isTrue);
      gateway.refresh.add('tok-3');
      await Future<void>.delayed(Duration.zero);
      expect(api.registered, ['tok-1', 'tok-2']);
    });

    test('foreground messages are forwarded', () async {
      await controller.start();
      gateway.foreground.add(const PushMessage(data: {'route': 'payment'}));
      await Future<void>.delayed(Duration.zero);
      expect(foreground, hasLength(1));
    });

    test('taps navigate only to whitelisted routes', () async {
      await controller.start();
      gateway.opened.add(const PushMessage(
          data: {'route': 'appointment', 'id': 'a1'}));
      gateway.opened.add(const PushMessage(data: {'route': '/admin'}));
      await Future<void>.delayed(Duration.zero);
      expect(navigated, ['/appointments/a1']);
    });

    test('cold-start tap is handled', () async {
      gateway.initial = const PushMessage(
          data: {'route': 'certificate', 'id': 'c9'});
      await controller.start();
      expect(navigated, ['/certificates/c9']);
    });
  });

  group('PushController lifecycle races', () {
    late FakeGateway gateway;
    late FakeApi api;
    late List<String> navigated;
    late int opened;
    late PushController controller;

    setUp(() {
      gateway = FakeGateway();
      api = FakeApi();
      navigated = [];
      opened = 0;
      controller = PushController(
        gateway: gateway,
        api: api,
        onForeground: (_) {},
        navigate: navigated.add,
        onOpened: () => opened++,
      );
    });

    Future<void> pump() => Future<void>.delayed(Duration.zero);

    test('FCM token is deleted even if unregister fails (401/offline)', () async {
      await controller.start();
      api.failUnregister = true;
      await controller.stop();
      expect(gateway.deleted, isTrue);
    });

    test('FCM token is deleted even if nothing was registered', () async {
      api.failRegister = true;
      await controller.start();
      await controller.stop();
      expect(api.unregistered, isEmpty);
      expect(gateway.deleted, isTrue);
    });

    test('stop during in-flight start leaves no listener, navigation or token', () async {
      gateway.holdToken = Completer<void>();
      gateway.initial = const PushMessage(data: {'route': 'payment', 'id': 'p1'});
      final starting = controller.start();
      await pump();
      await pump();
      final stopping = controller.stop();
      gateway.holdToken!.complete();
      await starting;
      await stopping;

      // Cold-start tap was read before the permission prompt, so it navigated
      // once; nothing more happens after stop.
      expect(navigated, ['/payments/p1']);
      expect(api.registered, isEmpty);
      expect(gateway.deleted, isTrue);
      gateway.refresh.add('late');
      gateway.opened.add(const PushMessage(data: {'route': 'notifications'}));
      await pump();
      expect(api.registered, isEmpty);
      expect(navigated, ['/payments/p1']);
    });

    test('stop while getInitialMessage is pending does not navigate', () async {
      gateway.holdInitial = Completer<void>();
      gateway.initial = const PushMessage(data: {'route': 'notifications'});
      final starting = controller.start();
      await pump();
      final stopping = controller.stop();
      gateway.holdInitial!.complete();
      await starting;
      await stopping;
      expect(navigated, isEmpty);
      expect(api.registered, isEmpty);
    });

    test('late stop after re-login does not delete the next user token', () async {
      await controller.start();
      api.holdUnregister = Completer<void>();
      final stopping = controller.stop(); // slow unregister for user 1
      await pump();
      await controller.start(); // user 2 logs in
      expect(api.registered, ['tok-1', 'tok-1']);
      api.holdUnregister!.complete();
      await stopping;
      expect(gateway.deleteCount, 0);
      expect(controller.currentToken, 'tok-1');
      // New session still receives refreshes.
      gateway.refresh.add('tok-2');
      await pump();
      expect(api.registered.last, 'tok-2');
    });

    test('re-login resubscribes exactly once', () async {
      await controller.start();
      await controller.stop();
      await controller.start();
      gateway.refresh.add('tok-9');
      await pump();
      expect(api.registered.where((t) => t == 'tok-9'), hasLength(1));
    });

    test('stale in-flight start is not reused after stop + re-login', () async {
      gateway.holdToken = Completer<void>();
      final first = controller.start(); // user 1, blocked in getToken
      await pump();
      await pump();
      final stopping = controller.stop(); // timed-out logout, not awaited
      final second = controller.start(); // user 2 logs in
      gateway.holdToken!.complete();
      await Future.wait([first, second, stopping]);

      expect(gateway.deleteCount, 0);
      expect(api.registered, isNotEmpty);
      expect(controller.currentToken, 'tok-1');
      gateway.refresh.add('tok-2');
      await pump();
      expect(api.registered.last, 'tok-2');
    });

    test('a failing getInitialMessage does not skip registration', () async {
      gateway.failInitial = true;
      await controller.start();
      expect(api.registered, ['tok-1']);
    });

    test('taps refresh the unread badge', () async {
      await controller.start();
      gateway.opened.add(const PushMessage(data: {'route': 'notifications'}));
      await pump();
      expect(opened, 1);
    });
  });

  group('PushController busy flows', () {
    test('tap during an active measurement shows the notice instead of navigating', () async {
      final gateway = FakeGateway();
      final navigated = <String>[];
      final notices = <PushMessage>[];
      var busy = true;
      final controller = PushController(
        gateway: gateway,
        api: FakeApi(),
        onForeground: notices.add,
        navigate: navigated.add,
        isBusy: () => busy,
      );
      await controller.start();
      gateway.opened.add(const PushMessage(data: {'route': 'certificate', 'id': 'c1'}));
      await Future<void>.delayed(Duration.zero);
      expect(navigated, isEmpty);
      expect(notices, hasLength(1));

      busy = false;
      gateway.opened.add(const PushMessage(data: {'route': 'certificate', 'id': 'c1'}));
      await Future<void>.delayed(Duration.zero);
      expect(navigated, ['/certificates/c1']);
    });

    test('uninterruptible locations', () {
      expect(PushRoute.isUninterruptible('/tests/crp/bluetooth-check'), isTrue);
      expect(PushRoute.isUninterruptible('/tests/crp/submission'), isTrue);
      expect(PushRoute.isUninterruptible('/appointments/a1/call'), isTrue);
      expect(PushRoute.isUninterruptible('/doctor/appointments/a1/call'), isTrue);
      expect(PushRoute.isUninterruptible('/home'), isFalse);
      expect(PushRoute.isUninterruptible('/notifications'), isFalse);
    });
  });
}
