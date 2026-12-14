import 'dart:async';

import '../config/push_route.dart';

/// A push message reduced to what the app uses. Payloads are PHI-free by
/// contract (see backend PushService); we still only act on whitelisted data.
class PushMessage {
  final String? title;
  final String? body;
  final Map<String, dynamic> data;

  const PushMessage({this.title, this.body, this.data = const {}});
}

/// Thin seam over firebase_messaging so the flow can be unit tested.
abstract class PushGateway {
  /// Initialises Firebase only when it is configured. Returns false when
  /// unavailable (no config, disabled, web); the app then runs without push.
  Future<bool> initialize();

  /// Asks for notification permission (iOS prompt, Android 13+ POST_NOTIFICATIONS).
  Future<bool> requestPermission();

  Future<String?> getToken();
  Future<void> deleteToken();
  Stream<String> get onTokenRefresh;
  Stream<PushMessage> get onForegroundMessage;
  Stream<PushMessage> get onMessageOpened;
  Future<PushMessage?> getInitialMessage();
}

/// Backend calls needed for token handling.
abstract class PushTokenApi {
  Future<void> registerPushToken(String pushToken);
  Future<void> unregisterPushToken(String pushToken);
}

/// Drives the push lifecycle: permission, token registration/refresh/removal,
/// foreground notices and tap navigation.
class PushController {
  final PushGateway gateway;
  final PushTokenApi api;

  /// Called for a message that arrives while the app is in the foreground.
  final void Function(PushMessage message) onForeground;

  /// Called with a whitelisted GoRouter location after a notification tap.
  final void Function(String location) navigate;

  final bool Function() isDoctor;

  PushController({
    required this.gateway,
    required this.api,
    required this.onForeground,
    required this.navigate,
    this.isDoctor = _never,
  });

  static bool _never() => false;

  final List<StreamSubscription<dynamic>> _subs = [];
  String? _token;
  bool _started = false;

  bool get isStarted => _started;
  String? get currentToken => _token;

  /// Call after login / session restore.
  Future<void> start() async {
    if (_started) return;
    try {
      if (!await gateway.initialize()) return;
      _started = true;

      _subs.add(gateway.onForegroundMessage.listen(onForeground));
      _subs.add(gateway.onMessageOpened.listen(_handleTap));

      if (await gateway.requestPermission()) {
        final token = await gateway.getToken();
        if (token != null && token.isNotEmpty) {
          await _register(token);
        }
        _subs.add(gateway.onTokenRefresh.listen(_register));
      }

      final initial = await gateway.getInitialMessage();
      if (initial != null) _handleTap(initial);
    } catch (_) {
      // Push is best effort; in-app notifications keep working.
    }
  }

  /// Call before logout (while the session is still valid).
  Future<void> stop() async {
    if (!_started) return;
    _started = false;
    for (final sub in _subs) {
      await sub.cancel();
    }
    _subs.clear();
    final token = _token;
    _token = null;
    try {
      if (token != null) await api.unregisterPushToken(token);
      await gateway.deleteToken();
    } catch (_) {
      // Server-side invalidation of dead tokens covers a failed unregister.
    }
  }

  Future<void> _register(String token) async {
    if (token.isEmpty) return;
    try {
      await api.registerPushToken(token);
      _token = token;
    } catch (_) {
      // Retried on the next token refresh or app start.
    }
  }

  void _handleTap(PushMessage message) {
    final location = PushRoute.parse(message.data, isDoctor: isDoctor());
    if (location != null) navigate(location);
  }
}
