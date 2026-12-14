import 'dart:async';
import 'dart:convert';
import 'dart:developer' as developer;
import 'package:flutter/foundation.dart';
import 'package:http/http.dart' as http;
import 'package:http_parser/http_parser.dart';
import 'http_client_factory.dart';
import 'constants.dart';
import 'session_refresh_coordinator.dart';

/// Server code on a 401 whose access token is merely expired (refreshable).
const String kTokenExpiredCode = 'TOKEN_EXPIRED';

/// Timeout of one `refresh-session` request. It is shorter than the general
/// API timeout on purpose: a refresh whose response was lost is retried once
/// with the same token, and that retry must reach the server inside its reuse
/// grace window ([kServerRefreshGraceWindow]). Keep
/// 2 x kRefreshTimeout + margin < kServerRefreshGraceWindow (asserted in
/// test/core/api_refresh_test.dart and backend test/auth-refresh-mfa.e2e-spec.ts).
const Duration kRefreshTimeout = Duration(seconds: 10);

/// Mirror of the backend's SessionService.REUSE_GRACE_MS (30 s).
const Duration kServerRefreshGraceWindow = Duration(seconds: 30);

class ApiService {
  final String baseUrl;
  final Map<String, String> defaultHeaders;
  final http.Client _client;
  String? _authToken;
  String? _refreshToken;
  VoidCallback? onUnauthorized;
  bool _suppressUnauthorizedCallback = false;

  /// Web: the refresh token is an HttpOnly cookie the app never sees.
  /// Mobile: the refresh token is held here (persisted by [onTokensRefreshed]).
  final bool _cookieRefresh;

  /// One refresh at a time: concurrent 401s wait for the same refresh.
  Future<bool>? _refreshInFlight;

  /// Cross-tab single flight on web (Web Locks), in-memory elsewhere.
  final SessionRefreshCoordinator _refreshCoordinator;

  /// Per-request refresh timeout ([kRefreshTimeout]; injectable for tests).
  final Duration _refreshTimeout;

  /// Called after every successful refresh so the caller can persist the
  /// rotated refresh token (mobile secure storage). [refreshToken] is null on web.
  Future<void> Function(String accessToken, String? refreshToken)? onTokensRefreshed;

  ApiService({
    String? baseUrl,
    Map<String, String>? headers,
    String? authToken,
    // Test seam only: lets tests inject a mock HTTP client. Production code
    // never passes it, so behavior is unchanged (platform client is used).
    @visibleForTesting http.Client? client,
    // Test seam: defaults to kIsWeb (cookie-based refresh on web).
    @visibleForTesting bool? cookieRefresh,
    @visibleForTesting SessionRefreshCoordinator? refreshCoordinator,
    @visibleForTesting Duration? refreshTimeout,
  })  : baseUrl = baseUrl ?? AppConstants.apiBaseUrl,
        _refreshTimeout = refreshTimeout ?? kRefreshTimeout,
        _authToken = authToken,
        _cookieRefresh = cookieRefresh ?? kIsWeb,
        _refreshCoordinator = refreshCoordinator ??
            ((cookieRefresh ?? kIsWeb) ? SessionRefreshCoordinator() : LocalSessionRefreshCoordinator()),
        defaultHeaders = headers ?? {
          'Content-Type': 'application/json',
          'Accept': 'application/json',
        },
        _client = client ?? createPlatformHttpClient();

  void dispose() {
    _client.close();
  }

  void setAuthToken(String? token) {
    _authToken = token;
  }

  /// Prevents [onUnauthorized] during login profile fetch or server logout calls.
  void setSuppressUnauthorizedCallback(bool suppress) {
    _suppressUnauthorizedCallback = suppress;
  }

  String? get authToken => _authToken;

  /// Mobile refresh token (memory copy of the secure-storage value).
  void setRefreshToken(String? token) {
    _refreshToken = token;
  }

  String? get refreshToken => _refreshToken;

  bool get _canRefresh => _cookieRefresh || (_refreshToken?.isNotEmpty ?? false);

  /// Rotates the session. Returns true with a new access token, false when
  /// the server refused the refresh token (session over). Network errors are
  /// thrown, so being offline never logs anyone out. Concurrent callers share
  /// one request (and on web one tab at a time, see
  /// [SessionRefreshCoordinator]), so a refresh token is normally never
  /// presented twice.
  ///
  /// [staleSince] (epoch ms): when the failed request was sent. On web, a
  /// refresh by another tab after that moment makes this one unnecessary.
  Future<bool> refreshSession({int? staleSince}) {
    final inFlight = _refreshInFlight;
    if (inFlight != null) return inFlight;
    final future = _cookieRefresh ? _performWebRefresh(staleSince) : _performMobileRefresh();
    _refreshInFlight = future;
    future.then((_) => null, onError: (_) => null).whenComplete(() {
      if (identical(_refreshInFlight, future)) _refreshInFlight = null;
    });
    return future;
  }

  /// One refresh request with its own deadline ([_refreshTimeout]). On
  /// timeout the request is aborted (`AbortableRequest`), so a request still
  /// waiting for a connection is never sent late. Known limitation: a request
  /// that already left the device can still reach the server after the retry;
  /// the server then treats it as a grace-window retry and retires the token
  /// this client just stored, and the next refresh after 30 s ends the session
  /// (fail closed, the user signs in again).
  Future<http.Response> _postRefresh(Map<String, dynamic> body) async {
    final abort = Completer<void>();
    final request = http.AbortableRequest('POST', _apiUri('/refresh-session'), abortTrigger: abort.future)
      ..headers.addAll(defaultHeaders)
      ..body = jsonEncode(body);
    Future<http.Response> send() async => http.Response.fromStream(await _client.send(request));
    try {
      return await send().timeout(_refreshTimeout);
    } on TimeoutException {
      if (!abort.isCompleted) abort.complete();
      rethrow;
    } on http.RequestAbortedException {
      throw TimeoutException('Session refresh aborted', _refreshTimeout);
    }
  }

  /// Web: the refresh token is the HttpOnly cookie; one tab at a time. No
  /// automatic retry on timeout here (unlike mobile): the next request that
  /// gets TOKEN_EXPIRED starts a new refresh, inside the grace window if it
  /// comes within 30 s.
  Future<bool> _performWebRefresh(int? staleSince) {
    return _refreshCoordinator.run(() async {
      final last = _refreshCoordinator.lastRefreshAt();
      if (staleSince != null && last != null && last >= staleSince) {
        // Another tab refreshed after our request left: the shared access
        // cookie is new. Drop the stale in-memory token (the server prefers
        // the Authorization header) so the retry authenticates by cookie.
        _authToken = null;
        return true;
      }
      final response = await _postRefresh(<String, dynamic>{});
      final token = _successToken(response);
      if (token != null) {
        _authToken = token;
        _refreshCoordinator.markRefreshed(DateTime.now().millisecondsSinceEpoch);
        await onTokensRefreshed?.call(token, null);
        return true;
      }
      return _refused(response);
    });
  }

  /// Mobile: the rotated refresh token is persisted before the new access
  /// token is used. A timeout or connection error is retried once right away
  /// with the same token: if the server had rotated (response lost), the
  /// server's 30 s grace window answers the retry with a fresh successor
  /// instead of treating it as reuse. If the app is killed between the
  /// server's rotation and persisting, the stored token is the retired one;
  /// within 30 s it still works, later the session ends (fail closed: the
  /// user signs in again).
  Future<bool> _performMobileRefresh() async {
    final presented = _refreshToken;
    if (presented == null || presented.isEmpty) return false;
    final body = <String, dynamic>{'refreshToken': presented};
    http.Response response;
    try {
      response = await _postRefresh(body);
    } on TimeoutException {
      response = await _postRefresh(body);
    } on http.ClientException {
      response = await _postRefresh(body);
    }
    final token = _successToken(response);
    if (token != null) {
      final decoded = jsonDecode(response.body) as Map<String, dynamic>;
      final rotated = decoded['refreshToken'];
      final newRefresh = rotated is String && rotated.isNotEmpty ? rotated : null;
      try {
        // Persist first: after this point the old token is retired server-side.
        await onTokensRefreshed?.call(token, newRefresh);
      } catch (e) {
        developer.log('Persisting the rotated session failed: ${e.runtimeType}', name: 'ApiService');
      }
      if (newRefresh != null) _refreshToken = newRefresh;
      _authToken = token;
      return true;
    }
    return _refused(response);
  }

  static String? _successToken(http.Response response) {
    if (response.statusCode < 200 || response.statusCode >= 300) return null;
    try {
      final body = jsonDecode(response.body);
      final token = body is Map ? body['token'] : null;
      return body is Map && body['success'] == true && token is String && token.isNotEmpty ? token : null;
    } catch (_) {
      return null;
    }
  }

  bool _refused(http.Response response) {
    if (response.statusCode == 401 || response.statusCode == 403 || response.statusCode < 300) {
      _authToken = null;
      _refreshToken = null;
      return false;
    }
    throw ApiException('Session refresh failed', response.statusCode);
  }

  static bool _isTokenExpired(http.Response response) {
    if (response.statusCode != 401) return false;
    try {
      final body = jsonDecode(response.body);
      return body is Map && body['code'] == kTokenExpiredCode;
    } catch (_) {
      return false;
    }
  }

  /// Sends a request; on 401 TOKEN_EXPIRED refreshes once and retries once.
  /// [send] rebuilds the request so the retry carries the new token.
  Future<http.Response> _sendWithRefresh(
    Future<http.Response> Function() send, {
    required bool includeAuth,
  }) async {
    if (!includeAuth) return send();
    // Mobile cold start: refresh token stored, access token only in memory.
    if (!_cookieRefresh && (_authToken == null || _authToken!.isEmpty) && _canRefresh) {
      await refreshSession();
    }
    final usedToken = _authToken;
    final sentAt = DateTime.now().millisecondsSinceEpoch;
    final response = await send();
    if (!_isTokenExpired(response)) return response;
    if (_authToken != null && _authToken != usedToken) {
      // Another request refreshed meanwhile: just retry with the new token.
      return send();
    }
    if (!_canRefresh) return response;
    final refreshed = await refreshSession(staleSince: sentAt);
    return refreshed ? send() : response;
  }

  Map<String, String> _buildHeaders({Map<String, String>? additionalHeaders, bool includeAuth = true}) {
    final headers = Map<String, String>.from(defaultHeaders);
    
    if (includeAuth && _authToken != null && _authToken!.isNotEmpty) {
      // Support both Authorization Bearer and x-auth-token header
      headers['Authorization'] = 'Bearer $_authToken';
      headers['x-auth-token'] = _authToken!;
    }
    
    if (additionalHeaders != null) {
      headers.addAll(additionalHeaders);
    }
    
    return headers;
  }

  String _apiEndpoint(String endpoint) {
    if (endpoint.startsWith('/')) return endpoint;
    return '/$endpoint';
  }

  Uri _apiUri(String endpoint) {
    return Uri.parse('$baseUrl${AppConstants.apiPath}${_apiEndpoint(endpoint)}');
  }

  Future<Map<String, dynamic>> get(
    String endpoint, {
    Map<String, String>? headers,
    Map<String, dynamic>? queryParameters,
    bool includeAuth = true,
  }) async {
    try {
      final uri = _apiUri(endpoint).replace(
        queryParameters: queryParameters?.map(
          (key, value) => MapEntry(key, value.toString()),
        ),
      );

      final response = await _sendWithRefresh(
        () => _client
            .get(
              uri,
              headers: _buildHeaders(additionalHeaders: headers, includeAuth: includeAuth),
            )
            .timeout(AppConstants.apiTimeout),
        includeAuth: includeAuth,
      );

      return _handleResponse(response);
    } on TimeoutException {
      throw ApiException(
        'Connection timeout: Unable to reach the server at $baseUrl. '
        'Please check if the backend is running and accessible. '
        'If using WSL2, ensure port forwarding is set up from Windows to WSL2.',
        0,
      );
    } on http.ClientException catch (e) {
      throw ApiException('Network error: ${e.message}. Check your connection and server URL: $baseUrl', 0);
    } on FormatException catch (e) {
      throw ApiException('Invalid response format: ${e.message}', 0);
    } catch (e) {
      throw ApiException('Unexpected error: $e', 0);
    }
  }

  Future<Map<String, dynamic>> post(
    String endpoint, {
    Map<String, String>? headers,
    Map<String, dynamic>? body,
    bool includeAuth = true,
  }) async {
    try {
      final uri = _apiUri(endpoint);

      final response = await _sendWithRefresh(
        () => _client
            .post(
              uri,
              headers: _buildHeaders(additionalHeaders: headers, includeAuth: includeAuth),
              body: body != null ? jsonEncode(body) : null,
            )
            .timeout(AppConstants.apiTimeout),
        includeAuth: includeAuth,
      );

      return _handleResponse(response);
    } on TimeoutException {
      throw ApiException(
        'Connection timeout: Unable to reach the server at $baseUrl. '
        'Please check if the backend is running and accessible. '
        'If using WSL2, ensure port forwarding is set up from Windows to WSL2.',
        0,
      );
    } on http.ClientException catch (e) {
      throw ApiException('Network error: ${e.message}. Check your connection and server URL: $baseUrl', 0);
    } on FormatException catch (e) {
      throw ApiException('Invalid response format: ${e.message}', 0);
    } catch (e) {
      throw ApiException('Unexpected error: $e', 0);
    }
  }

  Future<Map<String, dynamic>> uploadFile(
    String endpoint, {
    required Uint8List bytes,
    required String filename,
    String fieldName = 'media',
    Map<String, String>? additionalFields,
    bool includeAuth = true,
  }) async {
    try {
      final uri = _apiUri(endpoint);
      final fileExtension = filename.split('.').last;
      final contentType = _getContentType(fileExtension);

      Future<http.Response> send() async {
        final request = http.MultipartRequest('POST', uri);
        final headers = _buildHeaders(includeAuth: includeAuth);
        request.headers.addAll(headers);
        // Remove Content-Type from headers for multipart request
        request.headers.remove('Content-Type');
        request.files.add(
          http.MultipartFile.fromBytes(
            fieldName,
            bytes,
            filename: filename,
            contentType: contentType,
          ),
        );
        if (additionalFields != null) {
          request.fields.addAll(additionalFields);
        }
        final streamedResponse = await _client.send(request).timeout(AppConstants.apiTimeout);
        return http.Response.fromStream(streamedResponse);
      }

      final response = await _sendWithRefresh(send, includeAuth: includeAuth);
      
      return _handleResponse(response);
    } on TimeoutException {
      throw ApiException(
        'Connection timeout: Unable to reach the server at $baseUrl. '
        'Please check if the backend is running and accessible. '
        'If using WSL2, ensure port forwarding is set up from Windows to WSL2.',
        0,
      );
    } on http.ClientException catch (e) {
      throw ApiException('Network error: ${e.message}. Check your connection and server URL: $baseUrl', 0);
    } on FormatException catch (e) {
      throw ApiException('Invalid response format: ${e.message}', 0);
    } catch (e) {
      throw ApiException('Unexpected error: $e', 0);
    }
  }

  MediaType _getContentType(String extension) {
    switch (extension.toLowerCase()) {
      case 'jpg':
      case 'jpeg':
        return MediaType('image', 'jpeg');
      case 'png':
        return MediaType('image', 'png');
      case 'mp4':
        return MediaType('video', 'mp4');
      case 'mov':
        return MediaType('video', 'quicktime');
      default:
        return MediaType('application', 'octet-stream');
    }
  }

  /// Submit Cube device data/results to the backend.
  Future<Map<String, dynamic>> submitCubeData({
    required String testTypeId,
    String? rapidTestId,
    List<int>? rawData,
    String? deviceSerial,
    int? measurementTimestamp,
    String? result,
    List<Map<String, dynamic>>? resultData,
  }) async {
    final authPresent = _authToken != null && _authToken!.isNotEmpty;
    if (!kReleaseMode) {
      developer.log(
        'POST submit-cube-data testTypeId=$testTypeId hasAuth=$authPresent',
        name: 'HDX_CUBE_API',
      );
    }
    if (!kReleaseMode && AppConstants.cubeVerboseLogging && resultData != null && resultData.isNotEmpty) {
      final n = resultData.length;
      for (var i = 0; i < n && i < 16; i++) {
        developer.log(
          'submit-cube-data row[$i]=$resultData[i]',
          name: 'HDX_CUBE_API',
        );
      }
      if (n > 16) {
        developer.log(
          'submit-cube-data … ${n - 16} more row(s) omitted',
          name: 'HDX_CUBE_API',
        );
      }
    }
    try {
      final map = await post(
        '/submit-cube-data',
        body: {
          'testTypeId': testTypeId,
          'rapidTestId': ?rapidTestId,
          'rawData': ?rawData,
          'deviceSerial': ?deviceSerial,
          'measurementTimestamp': ?measurementTimestamp,
          'result': ?result,
          'resultData': ?resultData,
        },
        includeAuth: true,
      );
      if (!kReleaseMode) {
        developer.log('submit-cube-data OK', name: 'HDX_CUBE_API');
      }
      return map;
    } catch (e, st) {
      if (!kReleaseMode) {
        developer.log(
          'submit-cube-data FAILED: $e',
          name: 'HDX_CUBE_API',
          error: e,
          stackTrace: st,
          level: 1000,
        );
      }
      rethrow;
    }
  }

  Map<String, dynamic> _handleResponse(http.Response response) {
    // Handle authentication errors
    if (response.statusCode == 401 || response.statusCode == 403) {
      if (!_suppressUnauthorizedCallback) {
        onUnauthorized?.call();
      }
      // Reached only when a refresh was impossible or refused (see
      // _sendWithRefresh): the session is over, so the global handler logs out.
      throw UnauthorizedException('Authentication required or token expired');
    }

    if (response.statusCode >= 200 && response.statusCode < 300) {
      if (response.body.isEmpty) {
        return {'success': true};
      }
      
      try {
        return jsonDecode(response.body) as Map<String, dynamic>;
      } catch (e) {
        throw ApiException('Invalid JSON response: $e', response.statusCode);
      }
    } else {
      String errorMessage = 'API error: ${response.statusCode}';
      try {
        final errorBody = jsonDecode(response.body) as Map<String, dynamic>;
        errorMessage = errorBody['error']?.toString() ?? 
                      errorBody['message']?.toString() ?? 
                      errorMessage;
      } catch (_) {
        errorMessage = response.body.isNotEmpty 
            ? response.body 
            : errorMessage;
      }
      throw ApiException(errorMessage, response.statusCode);
    }
  }
}

class ApiException implements Exception {
  final String message;
  final int statusCode;

  ApiException(this.message, this.statusCode);

  @override
  String toString() => message;
}

class UnauthorizedException extends ApiException {
  UnauthorizedException(String message) : super(message, 401);
}

