import 'package:firebase_core/firebase_core.dart';
import 'package:firebase_messaging/firebase_messaging.dart';
import 'package:flutter_dotenv/flutter_dotenv.dart';

import '../services/push_service.dart';

PushGateway createPushGateway() => _FirebasePushGateway();

/// FCM gateway. Firebase is only initialised when FIREBASE_ENABLED=true in
/// .env, which must only be set for builds that bundle google-services.json
/// (Android) / GoogleService-Info.plist (iOS): on iOS a missing plist aborts
/// natively and cannot be caught from Dart. Without it the app starts normally.
class _FirebasePushGateway implements PushGateway {
  bool _ready = false;

  FirebaseMessaging get _messaging => FirebaseMessaging.instance;

  @override
  Future<bool> initialize() async {
    if (dotenv.env['FIREBASE_ENABLED']?.toLowerCase() != 'true') return false;
    try {
      if (Firebase.apps.isEmpty) await Firebase.initializeApp();
      // The in-app notice replaces the system banner while in the foreground.
      await _messaging.setForegroundNotificationPresentationOptions(
        alert: false,
        badge: false,
        sound: false,
      );
      _ready = true;
    } catch (_) {
      _ready = false;
    }
    return _ready;
  }

  @override
  Future<bool> requestPermission() async {
    final settings = await _messaging.requestPermission();
    return settings.authorizationStatus == AuthorizationStatus.authorized ||
        settings.authorizationStatus == AuthorizationStatus.provisional;
  }

  @override
  Future<String?> getToken() => _messaging.getToken();

  @override
  Future<void> deleteToken() => _messaging.deleteToken();

  @override
  Stream<String> get onTokenRefresh => _messaging.onTokenRefresh;

  @override
  Stream<PushMessage> get onForegroundMessage =>
      FirebaseMessaging.onMessage.map(_map);

  @override
  Stream<PushMessage> get onMessageOpened =>
      FirebaseMessaging.onMessageOpenedApp.map(_map);

  @override
  Future<PushMessage?> getInitialMessage() async {
    final message = await _messaging.getInitialMessage();
    return message == null ? null : _map(message);
  }

  PushMessage _map(RemoteMessage m) => PushMessage(
        title: m.notification?.title,
        body: m.notification?.body,
        data: Map<String, dynamic>.from(m.data),
      );
}
