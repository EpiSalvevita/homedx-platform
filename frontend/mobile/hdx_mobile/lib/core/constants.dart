import 'package:flutter/foundation.dart';
import 'package:flutter_dotenv/flutter_dotenv.dart';

class AppConstants {
  // API Configuration — set API_BASE_URL in `.env` (LAN IP + port forwarding, or 127.0.0.1 with `adb reverse`).
  // On web, `same-origin` (or empty) uses the page host so a reverse proxy can
  // serve the API under the same hostname (e.g. http://homedx.de:8080).
  static String get apiBaseUrl {
    final fromEnv = dotenv.env['API_BASE_URL']?.trim();
    final token = fromEnv ?? '';
    final sameOrigin = token.isEmpty ||
        token == '/' ||
        token.toLowerCase() == 'same-origin';

    if (kIsWeb && sameOrigin) {
      return _stripTrailingSlash(Uri.base.origin);
    }

    var url = (!sameOrigin && token.isNotEmpty) ? token : 'http://127.0.0.1:4000';

    // Windows + WSL2: browsers resolve localhost to ::1; backend listens IPv4 only.
    if (kIsWeb) {
      final uri = Uri.tryParse(url);
      if (uri != null && uri.host == 'localhost') {
        url = uri.replace(host: '127.0.0.1').toString();
      }
    }

    return _stripTrailingSlash(url);
  }

  static String _stripTrailingSlash(String url) =>
      url.endsWith('/') ? url.substring(0, url.length - 1) : url;
  static const Duration apiTimeout = Duration(seconds: 30);
  static const String apiPath = '/gg-homedx-json/gg-api/v1';

  // Storage Keys
  static const String keyAuthToken = 'auth_token';
  static const String keyUserId = 'user_id';
  static const String keyUserEmail = 'user_email';
  static const String keyUserRole = 'user_role';

  // App Configuration
  static const String appName = 'HomeDX';
  // Keep in sync with the `version:` field in pubspec.yaml (marketing
  // version only, no build number — see CHANGELOG.md for release notes).
  static const String appVersion = '1.1.1';

  /// Verbose Cube / assay flow logs (`HDX_CUBE`, poll loops, step UI): per-
  /// measurement result rows and full API responses. See
  /// [resolveCubeVerbose] for the decision table.
  ///
  /// Regulatory note (PHI): verbose logs can contain Cube result rows. They
  /// are **never** enabled in release builds (an `.env` override is ignored
  /// there) and in profile builds only when `CUBE_VERBOSE` is explicitly
  /// true. See docs/regulatory/gap-assessment.md §6.
  static bool get cubeVerboseLogging {
    String? raw;
    try {
      raw = dotenv.env['CUBE_VERBOSE'];
    } catch (_) {
      // dotenv not loaded (e.g. unit tests): treat as unset.
      raw = null;
    }
    return resolveCubeVerbose(
      isReleaseMode: kReleaseMode,
      isDebugMode: kDebugMode,
      rawValue: raw,
    );
  }

  /// Pure decision for [cubeVerboseLogging]:
  /// - release: always `false` (`CUBE_VERBOSE` is ignored);
  /// - profile: `true` only when `CUBE_VERBOSE` is explicitly true;
  /// - debug: the explicit `CUBE_VERBOSE` value, default `true` when unset.
  @visibleForTesting
  static bool resolveCubeVerbose({
    required bool isReleaseMode,
    required bool isDebugMode,
    required String? rawValue,
  }) {
    if (isReleaseMode) return false;
    final v = rawValue?.trim().toLowerCase();
    if (v == '0' || v == 'false' || v == 'no' || v == 'off') return false;
    if (v == '1' || v == 'true' || v == 'yes' || v == 'on') return true;
    return isDebugMode;
  }

  /// When false, Cube SDK skips cassette incubation timer (not clinically valid).
  ///
  /// Release builds always use the timer (`true`), ignoring `.env`, so a
  /// misconfigured production env cannot skip assay incubation.
  static bool get cubeUseTimer {
    if (kReleaseMode) return true;
    try {
      final v = dotenv.env['CUBE_USE_TIMER']?.trim().toLowerCase();
      if (v == '0' || v == 'false' || v == 'no' || v == 'off') return false;
      if (v == '1' || v == 'true' || v == 'yes' || v == 'on') return true;
      return true;
    } catch (_) {
      return true;
    }
  }
}

