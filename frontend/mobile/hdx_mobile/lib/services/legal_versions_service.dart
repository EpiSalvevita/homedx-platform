import '../core/api_service.dart';

/// Terms / privacy versions the server currently requires at signup.
class LegalVersions {
  final String terms;
  final String privacy;

  const LegalVersions({required this.terms, required this.privacy});

  static LegalVersions? fromJson(Object? json) {
    if (json is! Map) return null;
    final terms = json['terms']?.toString().trim() ?? '';
    final privacy = json['privacy']?.toString().trim() ?? '';
    if (terms.isEmpty || privacy.isEmpty) return null;
    return LegalVersions(terms: terms, privacy: privacy);
  }
}

/// Reads the current legal versions from the public `get-be-status-flags`
/// endpoint, so the app never sends a version it was not told about.
class LegalVersionsService {
  final ApiService _apiService;

  LegalVersionsService(this._apiService);

  /// Returns null when the versions cannot be loaded; signup then stays blocked.
  Future<LegalVersions?> fetch() async {
    try {
      final response = await _apiService.post(
        '/get-be-status-flags',
        body: const {},
        includeAuth: false,
      );
      if (response['success'] != true) return null;
      return LegalVersions.fromJson(response['legalVersions']);
    } catch (_) {
      return null;
    }
  }
}
