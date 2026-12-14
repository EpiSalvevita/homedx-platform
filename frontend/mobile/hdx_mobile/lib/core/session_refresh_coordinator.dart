import 'session_refresh_coordinator_stub.dart'
    if (dart.library.js_interop) 'session_refresh_coordinator_web.dart' as impl;

/// Coordinates web session refreshes across browser tabs.
///
/// The refresh cookie is shared by all tabs. Without coordination two tabs
/// whose access token expired at the same moment would both present the same
/// refresh token; the server tolerates that for 30 s (grace window) but the
/// cookie jar can end up with the retired token. So on web:
///
/// * [run] holds the Web Locks API lock "homedx-session-refresh", so only one
///   tab refreshes at a time.
/// * [lastRefreshAt] / [markRefreshed] share the time of the last successful
///   refresh through localStorage; a tab that waited for the lock and sees a
///   refresh newer than its failed request just retries with the new cookie.
///
/// Fallback (browsers without Web Locks, e.g. Safari before 15.4): no lock,
/// only the timestamp check; the server grace window covers the rest. If
/// localStorage is unavailable as well, every tab refreshes on its own.
/// Mobile (one app instance) uses the in-memory stub.
abstract class SessionRefreshCoordinator {
  Future<T> run<T>(Future<T> Function() body);
  int? lastRefreshAt();
  void markRefreshed(int epochMs);

  factory SessionRefreshCoordinator() => impl.createCoordinator();
}

/// Process-local coordinator (mobile, tests).
class LocalSessionRefreshCoordinator implements SessionRefreshCoordinator {
  int? _last;

  @override
  Future<T> run<T>(Future<T> Function() body) => body();

  @override
  int? lastRefreshAt() => _last;

  @override
  void markRefreshed(int epochMs) => _last = epochMs;
}
