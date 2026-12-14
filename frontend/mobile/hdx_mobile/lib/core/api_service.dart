import 'dart:async';
import 'dart:convert';
import 'dart:developer' as developer;
import 'package:flutter/foundation.dart';
import 'package:http/http.dart' as http;
import 'package:http_parser/http_parser.dart';
import 'http_client_factory.dart';
import 'constants.dart';

class ApiService {
  final String baseUrl;
  final Map<String, String> defaultHeaders;
  final http.Client _client;
  String? _authToken;
  VoidCallback? onUnauthorized;
  bool _suppressUnauthorizedCallback = false;

  ApiService({
    String? baseUrl,
    Map<String, String>? headers,
    String? authToken,
    // Test seam only: lets tests inject a mock HTTP client. Production code
    // never passes it, so behavior is unchanged (platform client is used).
    @visibleForTesting http.Client? client,
  })  : baseUrl = baseUrl ?? AppConstants.apiBaseUrl,
        _authToken = authToken,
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

      final response = await _client
          .get(
            uri,
            headers: _buildHeaders(additionalHeaders: headers, includeAuth: includeAuth),
          )
          .timeout(AppConstants.apiTimeout);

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

      final response = await _client
          .post(
            uri,
            headers: _buildHeaders(additionalHeaders: headers, includeAuth: includeAuth),
            body: body != null ? jsonEncode(body) : null,
          )
          .timeout(AppConstants.apiTimeout);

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

  /// Multipart upload of [bytes] (web) or a [stream] of [length] bytes (mobile,
  /// read from disk). Optional [onProgress] reports request-body bytes handed
  /// to the HTTP client (sent, total); on web the browser client buffers the
  /// body first, so progress can jump to 100% before the server answers.
  /// Completing [abortTrigger] cancels the request and throws
  /// [UploadCancelledException]. The multipart fields and file part are the
  /// same as before; only progress, cancel and the longer upload timeout are new.
  Future<Map<String, dynamic>> uploadFile(
    String endpoint, {
    Uint8List? bytes,
    Stream<List<int>>? stream,
    int? length,
    required String filename,
    String fieldName = 'media',
    Map<String, String>? additionalFields,
    bool includeAuth = true,
    void Function(int sent, int total)? onProgress,
    Future<void>? abortTrigger,
  }) async {
    final abort = Completer<void>();
    var timedOut = false;
    var cancelled = false;
    abortTrigger?.then((_) {
      cancelled = true;
      if (!abort.isCompleted) abort.complete();
    });
    final timer = Timer(AppConstants.uploadTimeout, () {
      timedOut = true;
      if (!abort.isCompleted) abort.complete();
    });
    try {
      final uri = _apiUri(endpoint);
      final multipart = http.MultipartRequest('POST', uri);

      // Add file
      final fileExtension = filename.split('.').last;
      final contentType = _getContentType(fileExtension);
      if (bytes != null) {
        multipart.files.add(
          http.MultipartFile.fromBytes(
            fieldName,
            bytes,
            filename: filename,
            contentType: contentType,
          ),
        );
      } else if (stream != null && length != null) {
        // Streamed from disk (mobile): the file is never held in memory.
        multipart.files.add(
          http.MultipartFile(
            fieldName,
            stream,
            length,
            filename: filename,
            contentType: contentType,
          ),
        );
      } else {
        throw ArgumentError('uploadFile needs bytes, or a stream with its length');
      }

      // Add additional fields
      if (additionalFields != null) {
        multipart.fields.addAll(additionalFields);
      }

      final total = multipart.contentLength;
      final body = multipart.finalize();

      final request = http.AbortableStreamedRequest(
        'POST',
        uri,
        abortTrigger: abort.future,
      );
      // Same headers as before; Content-Type is the multipart boundary header.
      final headers = _buildHeaders(includeAuth: includeAuth)..remove('Content-Type');
      request.headers.addAll(headers);
      request.headers['content-type'] = multipart.headers['content-type']!;
      request.contentLength = total;
      unawaited(
        request.sink
            .addStream(_countedChunks(body, total, onProgress, () => abort.isCompleted))
            .whenComplete(request.sink.close)
            .catchError((Object _) {}),
      );

      final streamedResponse = await _client.send(request);
      final response = await http.Response.fromStream(streamedResponse);

      return _handleResponse(response);
    } on http.RequestAbortedException {
      if (cancelled) throw UploadCancelledException();
      if (timedOut) throw _uploadTimeoutException();
      throw ApiException('Network error: upload aborted', 0);
    } on TimeoutException {
      throw _uploadTimeoutException();
    } on http.ClientException catch (e) {
      if (cancelled) throw UploadCancelledException();
      throw ApiException('Network error: ${e.message}. Check your connection and server URL: $baseUrl', 0);
    } on FormatException catch (e) {
      throw ApiException('Invalid response format: ${e.message}', 0);
    } on ApiException {
      rethrow;
    } catch (e) {
      if (cancelled) throw UploadCancelledException();
      throw ApiException('Unexpected error: $e', 0);
    } finally {
      timer.cancel();
    }
  }

  ApiException _uploadTimeoutException() => ApiException(
        'Connection timeout: Unable to reach the server at $baseUrl. '
        'Please check if the backend is running and accessible. '
        'If using WSL2, ensure port forwarding is set up from Windows to WSL2.',
        0,
      );

  static const int _uploadChunkBytes = 64 * 1024;

  /// Re-chunks the multipart body so progress can be reported while it is
  /// consumed (MultipartFile.fromBytes emits the file as one chunk).
  static Stream<List<int>> _countedChunks(
    Stream<List<int>> source,
    int total,
    void Function(int sent, int total)? onProgress,
    bool Function() isAborted,
  ) async* {
    var sent = 0;
    await for (final data in source) {
      for (var i = 0; i < data.length; i += _uploadChunkBytes) {
        if (isAborted()) return;
        final end = i + _uploadChunkBytes < data.length ? i + _uploadChunkBytes : data.length;
        // Report before yielding: once the final chunk is handed on, the
        // caller must already treat the body as sent (cancel disabled).
        sent += end - i;
        onProgress?.call(sent, total);
        yield data is Uint8List ? Uint8List.sublistView(data, i, end) : data.sublist(i, end);
      }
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

/// Thrown by [ApiService.uploadFile] when the caller cancels the upload.
class UploadCancelledException extends ApiException {
  UploadCancelledException() : super('Upload cancelled', 0);
}

class UnauthorizedException extends ApiException {
  UnauthorizedException(String message) : super(message, 401);
}

