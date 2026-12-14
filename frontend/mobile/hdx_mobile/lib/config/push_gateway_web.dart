import '../services/push_service.dart';

/// Web has no FCM integration; push is native-only.
PushGateway createPushGateway() => _NoopPushGateway();

class _NoopPushGateway implements PushGateway {
  @override
  Future<bool> initialize() async => false;
  @override
  Future<bool> requestPermission() async => false;
  @override
  Future<String?> getToken() async => null;
  @override
  Future<void> deleteToken() async {}
  @override
  Stream<String> get onTokenRefresh => const Stream.empty();
  @override
  Stream<PushMessage> get onForegroundMessage => const Stream.empty();
  @override
  Stream<PushMessage> get onMessageOpened => const Stream.empty();
  @override
  Future<PushMessage?> getInitialMessage() async => null;
}
