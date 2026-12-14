import 'package:flutter/foundation.dart';
import 'package:flutter/material.dart';
import '../models/test_type.dart';
import '../models/user_test_result.dart';
import '../core/api_service.dart' show ApiService, ApiException, UnauthorizedException;
import '../utils/media_upload_validation.dart' show PickedMedia;

/// Web demo builds only (`--dart-define=HDX_RESULTS_DEMO=true`): show
/// synthetic sample results when the history is empty or fails to load.
const bool kResultsDemoBuild = bool.fromEnvironment('HDX_RESULTS_DEMO');

class TestService {
  final ApiService _apiService;

  /// Whether synthetic samples may replace an empty or failed first page.
  /// Only web demo builds; overridable in tests.
  final bool _demoSamples;

  TestService(this._apiService, {@visibleForTesting bool? demoSamples})
      : _demoSamples = demoSamples ?? (kIsWeb && kResultsDemoBuild);

  /// Get list of available test types from backend
  Future<List<TestType>> getTestTypes() async {
    try {
      final response = await _apiService.post(
        '/get-test-type-list',
        body: {},
        includeAuth: false,
      );

      if (response['success'] == true && response['testTypes'] != null) {
        final testTypesList = response['testTypes'] as List;
        return testTypesList
            .map((item) => TestType.fromJson(item as Map<String, dynamic>))
            .toList();
      } else {
        // Return default test types if backend doesn't return any
        return _getDefaultTestTypes();
      }
    } catch (e) {
      // If API call fails, return default test types
      return _getDefaultTestTypes();
    }
  }

  /// Get default test types (fallback)
  List<TestType> _getDefaultTestTypes() {
    return [
      TestType(
        id: 'rheumacheck',
        name: 'RheumaCheck',
        description: 'Rheumatoid arthritis screening test',
        icon: 'healing',
        color: Colors.red,
      ),
      TestType(
        id: 'crp',
        name: 'CRP (C-reaktives Protein)',
        description: 'Schnelltest für C-reaktives Protein (Entzündungsmarker)',
        icon: 'monitor_heart',
        color: Colors.pink,
      ),
      TestType(
        id: 'vitamind',
        name: 'Vitamin D',
        description: 'Vitamin D deficiency screening test',
        icon: 'wb_sunny',
        color: Colors.orange,
      ),
      TestType(
        id: 'covid-rapid',
        name: 'COVID-19 Rapid Test',
        description: 'Rapid antigen test for COVID-19',
        icon: 'coronavirus',
        color: Colors.blue,
      ),
      TestType(
        id: 'antigen',
        name: 'Antigen Test',
        description: 'General antigen test',
        icon: 'science',
        color: Colors.green,
      ),
      TestType(
        id: 'pcr',
        name: 'PCR Test',
        description: 'Polymerase Chain Reaction test',
        icon: 'biotech',
        color: Colors.purple,
      ),
    ];
  }

  /// Default page size for [getTestHistoryPage] (backend allows 1-50).
  static const int historyPageSize = 20;

  /// One page of the logged-in user's tests from `get-test-history`, newest
  /// first. Pass the previous page's [TestHistoryPage.nextCursor] to continue.
  /// Items are parsed with [UserTestResult.fromJson], exactly as for
  /// `get-last-test`.
  Future<TestHistoryPage> getTestHistoryPage({String? cursor, int limit = historyPageSize}) async {
    final isFirstPage = cursor == null;
    try {
      final response = await _apiService.post(
        '/get-test-history',
        body: {'limit': limit, 'cursor': ?cursor},
        includeAuth: true,
      );

      if (response['success'] != true) {
        throw ApiException(
          response['error']?.toString() ?? 'Failed to load test results',
          0,
        );
      }

      final raw = response['tests'];
      final next = response['nextCursor'];
      final nextCursor = next is String && next.isNotEmpty ? next : null;
      if (raw is! List) {
        if (_demoSamples && isFirstPage) return TestHistoryPage(mockUserTestResults(), null);
        return const TestHistoryPage([], null);
      }

      final results = raw
          .whereType<Map>()
          .map((item) => UserTestResult.fromJson(Map<String, dynamic>.from(item)))
          .toList();

      // Sample data only in an explicit web demo build; a real user's empty
      // first page shows the empty state.
      if (results.isEmpty && _demoSamples && isFirstPage) {
        return TestHistoryPage(mockUserTestResults(), null);
      }
      return TestHistoryPage(results, nextCursor);
    } on UnauthorizedException {
      // Never mask an auth failure with samples (the 401 handler logs out).
      rethrow;
    } on ApiException {
      if (_demoSamples && isFirstPage) return TestHistoryPage(mockUserTestResults(), null);
      rethrow;
    }
  }

  /// Synthetic sample results, shown only in web demo builds
  /// (`--dart-define=HDX_RESULTS_DEMO=true`), never for a real user.
  static List<UserTestResult> mockUserTestResults() {
    final now = DateTime.now();
    return [
      UserTestResult(
        id: 'mock-rheuma-1',
        testTypeId: 'rheumacheck',
        result: 'NEGATIVE',
        status: 'COMPLETED',
        testDate: now.subtract(const Duration(days: 2, hours: 4)),
        resultData: [
          {'class': 'NEGATIVE', 'label': 'RheumaCheck', 'value': 'Negativ'},
        ],
      ),
      UserTestResult(
        id: 'mock-crp-1',
        testTypeId: 'crp',
        result: 'POSITIVE',
        status: 'COMPLETED',
        testDate: now.subtract(const Duration(days: 5, hours: 2)),
        resultData: [
          {'class': 'POSITIVE', 'label': 'CRP', 'value': '12 mg/L'},
        ],
      ),
      UserTestResult(
        id: 'mock-covid-1',
        testTypeId: 'covid-rapid',
        result: 'NEGATIVE',
        status: 'COMPLETED',
        testDate: now.subtract(const Duration(days: 12)),
      ),
      UserTestResult(
        id: 'mock-vitd-1',
        testTypeId: 'vitamind',
        status: 'PENDING',
        testDate: now.subtract(const Duration(hours: 3)),
      ),
      UserTestResult(
        id: 'mock-antigen-1',
        testTypeId: 'antigen',
        result: 'INCONCLUSIVE',
        status: 'COMPLETED',
        testDate: now.subtract(const Duration(days: 20)),
      ),
    ];
  }

  /// Add a new test (create test instance). Returns rapid test id when successful.
  Future<String?> addTest(String testTypeId) async {
    try {
      final response = await _apiService.post(
        '/add-test',
        body: {'testTypeId': testTypeId},
        includeAuth: true,
      );

      if (response['success'] == true) {
        return response['rapidTestId'] as String?;
      }
      return null;
    } on ApiException {
      rethrow;
    } catch (e) {
      throw ApiException('Failed to add test: $e', 0);
    }
  }

  /// Uploads [media] for [rapidTestId] to [endpoint]. Returns the stored
  /// object name. Throws [UploadRejectedException] when the server answered
  /// and refused the file (nothing stored), other exceptions otherwise.
  Future<String> _uploadMedia(
    String endpoint,
    String rapidTestId,
    PickedMedia media,
    Map<String, String> extraFields,
    void Function(int sent, int total)? onProgress,
    Future<void>? abortTrigger,
  ) async {
    final bytes = media.bytes;
    final response = await _apiService.uploadFile(
      endpoint,
      bytes: bytes,
      stream: bytes == null ? media.openRead() : null,
      length: bytes == null ? media.size : null,
      filename: media.name,
      additionalFields: {'rapidTestId': rapidTestId, ...extraFields},
      onProgress: onProgress,
      abortTrigger: abortTrigger,
    );
    if (response['success'] != true) {
      throw UploadRejectedException(response['error']?.toString() ?? 'Upload failed');
    }
    return response['objectName'] as String? ?? '';
  }

  Future<String> uploadTestPhoto(
    String rapidTestId,
    PickedMedia media, {
    void Function(int sent, int total)? onProgress,
    Future<void>? abortTrigger,
  }) =>
      _uploadMedia('add-rapid-test-photo', rapidTestId, media, const {}, onProgress, abortTrigger);

  Future<String> uploadTestVideo(
    String rapidTestId,
    PickedMedia media, {
    void Function(int sent, int total)? onProgress,
    Future<void>? abortTrigger,
  }) =>
      _uploadMedia('add-rapid-test-video', rapidTestId, media, const {}, onProgress, abortTrigger);

  Future<String> uploadIdPhoto(
    String rapidTestId,
    PickedMedia media, {
    required String type,
    void Function(int sent, int total)? onProgress,
    Future<void>? abortTrigger,
  }) =>
      _uploadMedia('add-identification-photo', rapidTestId, media, {'type': type}, onProgress,
          abortTrigger);

  /// Media the server currently holds for the caller's test (object names,
  /// null per slot when nothing is attached). Throws on any failure.
  Future<TestMediaStatus> getMediaStatus(String rapidTestId) async {
    final response = await _apiService.post(
      'get-test-media-status',
      body: {'rapidTestId': rapidTestId},
      includeAuth: true,
    );
    final media = response['media'];
    if (response['success'] != true || media is! Map) {
      throw ApiException(response['error']?.toString() ?? 'Media status failed', 0);
    }
    String? name(String key) {
      final v = media[key];
      return v is String && v.isNotEmpty ? v : null;
    }

    return TestMediaStatus(
      photo: name('photo'),
      video: name('video'),
      idFront: name('idFront'),
      idBack: name('idBack'),
    );
  }

  Future<void> finalizeSubmission(String rapidTestId, {required bool agreementGiven}) async {
    final response = await _apiService.post(
      'finalize-test-submission',
      body: {'rapidTestId': rapidTestId, 'agreementGiven': agreementGiven},
      includeAuth: true,
    );
    if (response['success'] != true) {
      throw ApiException(
        response['error']?.toString() ?? 'Finalize failed',
        0,
      );
    }
  }
}


/// One page of test history.
class TestHistoryPage {
  final List<UserTestResult> items;

  /// Opaque cursor for the next page; null when this is the last page.
  final String? nextCursor;

  const TestHistoryPage(this.items, this.nextCursor);

  bool get hasMore => nextCursor != null;
}

/// The server answered an upload and refused the file; nothing was stored.
class UploadRejectedException extends ApiException {
  UploadRejectedException(String message) : super(message, 0);
}

/// Stored object name per media slot (null = nothing attached).
class TestMediaStatus {
  final String? photo;
  final String? video;
  final String? idFront;
  final String? idBack;

  const TestMediaStatus({this.photo, this.video, this.idFront, this.idBack});
}
