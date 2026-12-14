import 'dart:js_interop';

import 'session_refresh_coordinator.dart';

const _lockName = 'homedx-session-refresh';
const _storageKey = 'homedx_session_refreshed_at';

@JS('navigator')
external _Navigator get _navigator;

@JS('localStorage')
external _Storage? get _localStorage;

extension type _Navigator._(JSObject _) implements JSObject {
  external _LockManager? get locks;
}

extension type _LockManager._(JSObject _) implements JSObject {
  external JSPromise<JSAny?> request(JSString name, JSFunction callback);
}

extension type _Storage._(JSObject _) implements JSObject {
  external JSString? getItem(JSString key);
  external void setItem(JSString key, JSString value);
}

SessionRefreshCoordinator createCoordinator() => _WebSessionRefreshCoordinator();

class _WebSessionRefreshCoordinator implements SessionRefreshCoordinator {
  @override
  Future<T> run<T>(Future<T> Function() body) async {
    _LockManager? locks;
    try {
      locks = _navigator.locks;
    } catch (_) {
      locks = null;
    }
    if (locks == null) return body();

    late T result;
    Object? error;
    StackTrace? stack;
    Future<JSAny?> inside() async {
      try {
        result = await body();
      } catch (e, s) {
        error = e;
        stack = s;
      }
      return null;
    }

    await locks.request(_lockName.toJS, ((JSAny? _) => inside().toJS).toJS).toDart;
    if (error != null) Error.throwWithStackTrace(error!, stack ?? StackTrace.current);
    return result;
  }

  @override
  int? lastRefreshAt() {
    try {
      final raw = _localStorage?.getItem(_storageKey.toJS)?.toDart;
      return raw == null ? null : int.tryParse(raw);
    } catch (_) {
      return null;
    }
  }

  @override
  void markRefreshed(int epochMs) {
    try {
      _localStorage?.setItem(_storageKey.toJS, epochMs.toString().toJS);
    } catch (_) {
      // Storage disabled (private mode): fall back to lock only.
    }
  }
}
