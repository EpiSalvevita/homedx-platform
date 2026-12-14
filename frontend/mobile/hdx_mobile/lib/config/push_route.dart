/// Maps the `data` payload of a push message to an in-app location.
///
/// The payload is untrusted input (anyone who can reach the FCM project could
/// craft it), so we never navigate to a path taken from it. Only the route
/// *keys* below are accepted, and the id must look like an opaque identifier.
class PushRoute {
  PushRoute._();

  static final RegExp _idPattern = RegExp(r'^[A-Za-z0-9_-]{1,64}$');

  /// Locations where a notification tap must not navigate away: an active Cube
  /// measurement/submission or a video call.
  static bool isUninterruptible(String location) {
    return location.startsWith('/tests/') ||
        location.startsWith('/bluetooth/scan') ||
        location.endsWith('/call');
  }

  /// Returns a GoRouter location, or null when the payload is not whitelisted.
  static String? parse(Map<String, dynamic> data, {bool isDoctor = false}) {
    final route = data['route'];
    if (route is! String) return null;

    final rawId = data['id'];
    final id = rawId is String && _idPattern.hasMatch(rawId) ? rawId : null;

    switch (route) {
      case 'notifications':
        return '/notifications';
      case 'appointment':
        final base = isDoctor ? '/doctor/appointments' : '/appointments';
        return id == null ? base : '$base/$id';
      case 'certificate':
        return id == null ? '/certificates' : '/certificates/$id';
      case 'payment':
        return id == null ? '/payments' : '/payments/$id';
      default:
        return null;
    }
  }
}
