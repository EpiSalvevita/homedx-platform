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
  final refresh = StreamController<String>.broadcast();
  final foreground = StreamController<PushMessage>.broadcast();
  final opened = StreamController<PushMessage>.broadcast();

  @override
  Future<bool> initialize() async => available;
  @override
  Future<bool> requestPermission() async => permission;
  @override
  Future<String?> getToken() async => token;
  @override
  Future<void> deleteToken() async => deleted = true;
  @override
  Stream<String> get onTokenRefresh => refresh.stream;
  @override
  Stream<PushMessage> get onForegroundMessage => foreground.stream;
  @override
  Stream<PushMessage> get onMessageOpened => opened.stream;
  @override
  Future<PushMessage?> getInitialMessage() async => initial;
}

class FakeApi implements PushTokenApi {
  final registered = <String>[];
  final unregistered = <String>[];
  bool failRegister = false;

  @override
  Future<void> registerPushToken(String pushToken) async {
    if (failRegister) throw Exception('offline');
    registered.add(pushToken);
  }

  @override
  Future<void> unregisterPushToken(String pushToken) async =>
      unregistered.add(pushToken);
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
}
