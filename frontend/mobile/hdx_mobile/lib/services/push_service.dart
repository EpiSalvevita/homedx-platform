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
///
/// Every await in [start] is followed by an epoch check so a logout (or a
/// logout plus re-login) during start-up cannot leave listeners, tokens or
/// navigation behind. [stop] waits for an in-flight [start] and only touches
/// the server session and the FCM token if no newer [start] began meanwhile.
class PushController {
  final PushGateway gateway;
  final PushTokenApi api;

  /// Called for a message that arrives while the app is in the foreground.
  final void Function(PushMessage message) onForeground;

  /// Called with a whitelisted GoRouter location after a notification tap.
  final void Function(String location) navigate;

  /// True while an uninterruptible flow (Cube measurement, submission, video
  /// call) is on screen. A tap then shows the in-app notice via [onForeground]
  /// instead of navigating away.
  final bool Function() isBusy;

  /// Called when a tap opened the app, so the unread badge can refresh.
  final void Function()? onOpened;

  final bool Function() isDoctor;

  PushController({
    required this.gateway,
    required this.api,
    required this.onForeground,
    required this.navigate,
    this.onOpened,
    this.isBusy = _never,
    this.isDoctor = _never,
  });

  static bool _never() => false;

  final List<StreamSubscription<dynamic>> _subs = [];
  String? _token;
  bool _started = false;
  int _epoch = 0;
  Future<void>? _starting;
  int _startingEpoch = -1;

  bool get isStarted => _started;
  String? get currentToken => _token;

  bool _stale(int epoch) => epoch != _epoch;

  /// Call after login / session restore.
  Future<void> start() {
    if (_started) return Future.value();
    // Only share an in-flight run that belongs to the current epoch; a run
    // cancelled by stop() must not stand in for the new session's start.
    final running = _starting;
    if (running != null && _startingEpoch == _epoch) return running;
    final epoch = ++_epoch;
    late final Future<void> run;
    run = _start(epoch).whenComplete(() {
      if (identical(_starting, run)) _starting = null;
    });
    _starting = run;
    _startingEpoch = epoch;
    return run;
  }

  Future<void> _start(int epoch) async {
    try {
      if (!await gateway.initialize() || _stale(epoch)) return;
      _started = true;

      _subs.add(gateway.onForegroundMessage.listen(onForeground));
      _subs.add(gateway.onMessageOpened.listen(_handleTap));

      // Read the launch message before the permission prompt so a cold-start
      // tap is not delayed by it.
      PushMessage? initial;
      try {
        initial = await gateway.getInitialMessage();
      } catch (_) {
        // A failing launch-message lookup must not skip permission/registration.
      }
      if (_stale(epoch)) return;
      if (initial != null) _handleTap(initial);

      final granted = await gateway.requestPermission();
      if (_stale(epoch) || !granted) return;
      final token = await gateway.getToken();
      if (_stale(epoch)) return;
      if (token != null && token.isNotEmpty) {
        await _register(token);
        if (_stale(epoch)) return;
      }
      _subs.add(gateway.onTokenRefresh.listen(_register));
    } catch (_) {
      // Push is best effort; in-app notifications keep working.
    }
  }

  /// Call before logout (while the session is still valid).
  Future<void> stop() async {
    if (!_started && _starting == null) return;
    _started = false;
    final epoch = ++_epoch;
    final inFlight = _starting; // captured before any await

    final subs = List<StreamSubscription<dynamic>>.of(_subs);
    _subs.clear();
    for (final sub in subs) {
      await sub.cancel();
    }

    if (inFlight != null) {
      try {
        await inFlight;
      } catch (_) {}
    }

    // A newer start() (re-login) owns the session and the FCM token now.
    if (!_stale(epoch)) {
      final token = _token;
      _token = null;
      if (token != null) {
        try {
          await api.unregisterPushToken(token);
        } catch (_) {
          // Server-side invalidation of dead tokens covers a failed unregister.
        }
      }
      if (!_stale(epoch)) {
        try {
          await gateway.deleteToken();
        } catch (_) {}
      }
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
    onOpened?.call();
    final location = PushRoute.parse(message.data, isDoctor: isDoctor());
    if (location == null) return;
    if (isBusy()) {
      onForeground(message);
      return;
    }
    navigate(location);
  }
}
