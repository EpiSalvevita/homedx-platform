import 'dart:async';
import 'dart:convert';
import 'dart:developer' as developer;
import 'package:flutter/foundation.dart';
import 'package:http/http.dart' as http;
import 'package:http_parser/http_parser.dart';
import 'http_client_factory.dart';
import 'constants.dart';

/// Server code on a 401 whose access token is merely expired (refreshable).
const String kTokenExpiredCode = 'TOKEN_EXPIRED';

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
  })  : baseUrl = baseUrl ?? AppConstants.apiBaseUrl,
        _authToken = authToken,
        _cookieRefresh = cookieRefresh ?? kIsWeb,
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
  /// one request, so a refresh token is never presented twice (which the
  /// server would treat as reuse and revoke the whole session).
  Future<bool> refreshSession() {
    final inFlight = _refreshInFlight;
    if (inFlight != null) return inFlight;
    final future = _performRefresh();
    _refreshInFlight = future;
    future.then((_) => null, onError: (_) => null).whenComplete(() {
      if (identical(_refreshInFlight, future)) _refreshInFlight = null;
    });
    return future;
  }

  Future<bool> _performRefresh() async {
    if (!_canRefresh) return false;
    final response = await _client
        .post(
          _apiUri('/refresh-session'),
          headers: Map<String, String>.from(defaultHeaders),
          body: jsonEncode(_cookieRefresh ? <String, dynamic>{} : {'refreshToken': _refreshToken}),
        )
        .timeout(AppConstants.apiTimeout);
    if (response.statusCode >= 200 && response.statusCode < 300) {
      final body = jsonDecode(response.body) as Map<String, dynamic>;
      final token = body['token'];
      if (body['success'] == true && token is String && token.isNotEmpty) {
        _authToken = token;
        final rotated = body['refreshToken'];
        if (rotated is String && rotated.isNotEmpty) _refreshToken = rotated;
        await onTokensRefreshed?.call(token, rotated is String ? rotated : null);
        return true;
      }
    }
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
    final response = await send();
    if (!_isTokenExpired(response)) return response;
    if (_authToken != null && _authToken != usedToken) {
      // Another request refreshed meanwhile: just retry with the new token.
      return send();
    }
    if (!_canRefresh) return response;
    final refreshed = await refreshSession();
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

