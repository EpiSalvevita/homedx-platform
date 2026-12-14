import 'package:flutter/foundation.dart';
import 'package:flutter_secure_storage/flutter_secure_storage.dart';
import 'package:shared_preferences/shared_preferences.dart';
import '../core/constants.dart';
import '../utils/registration_errors.dart';
import '../utils/login_errors.dart';
import '../utils/mfa_codes.dart';
import '../core/api_service.dart';

class AuthService {
  final ApiService _apiService;
  SharedPreferences? _prefs;
  static const _secureStorage = FlutterSecureStorage(
    aOptions: AndroidOptions(encryptedSharedPreferences: true),
  );

  // Web session metadata lives in memory only (cookie persists the session;
  // nothing sensitive is written to localStorage).
  String? _webUserId;
  String? _webUserEmail;
  String? _webUserRole;

  AuthService(this._apiService) {
    // Persist every rotated refresh token (mobile); web keeps it in a cookie.
    _apiService.onTokensRefreshed = (accessToken, refreshToken) async {
      if (kIsWeb || refreshToken == null) return;
      await _secureStorage.write(key: AppConstants.keyRefreshToken, value: refreshToken);
    };
  }

  /// Session type sent to login / verify-mfa: web gets HttpOnly cookies,
  /// mobile gets the refresh token in the body.
  static String get sessionClient => kIsWeb ? 'web' : 'mobile';

  /// Removes any legacy web auth data previously written to localStorage.
  Future<void> clearLegacyWebAuthStorage() async {
    if (!kIsWeb) return;
    await _initPrefs();
    await _prefs?.remove(AppConstants.keyAuthToken);
    await _prefs?.remove(AppConstants.keyUserId);
    await _prefs?.remove(AppConstants.keyUserEmail);
    await _prefs?.remove(AppConstants.keyUserRole);
  }

  Future<void> _initPrefs() async {
    _prefs ??= await SharedPreferences.getInstance();
  }

  Future<String?> getStoredToken() async {
    if (kIsWeb) {
      return _apiService.authToken;
    }

    final secureToken = await _secureStorage.read(key: AppConstants.keyAuthToken);
    if (secureToken != null) {
      return secureToken;
    }

    await _initPrefs();
    final legacyToken = _prefs?.getString(AppConstants.keyAuthToken);
    if (legacyToken != null) {
      await _storeToken(legacyToken);
      return legacyToken;
    }
    return null;
  }

  Future<String?> getStoredUserId() async {
    if (kIsWeb) {
      return _webUserId;
    }

    final secure = await _secureStorage.read(key: AppConstants.keyUserId);
    if (secure != null) return secure;
    await _initPrefs();
    return _prefs?.getString(AppConstants.keyUserId);
  }

  Future<String?> getStoredUserEmail() async {
    if (kIsWeb) {
      return _webUserEmail;
    }

    final secure = await _secureStorage.read(key: AppConstants.keyUserEmail);
    if (secure != null) return secure;
    await _initPrefs();
    return _prefs?.getString(AppConstants.keyUserEmail);
  }

  Future<String?> getStoredUserRole() async {
    if (kIsWeb) {
      return _webUserRole;
    }

    final secure = await _secureStorage.read(key: AppConstants.keyUserRole);
    if (secure != null) return secure;
    await _initPrefs();
    return _prefs?.getString(AppConstants.keyUserRole);
  }

  Future<void> _storeToken(String token, {String? refreshToken}) async {
    _apiService.setAuthToken(token);

    if (kIsWeb) {
      // Web: httpOnly cookies persist the session; JWT stays in memory only (not localStorage).
      return;
    }

    await _initPrefs();
    await _prefs?.remove(AppConstants.keyAuthToken);
    if (refreshToken != null && refreshToken.isNotEmpty) {
      // Access token in memory only; the refresh token goes to secure storage.
      _apiService.setRefreshToken(refreshToken);
      await _secureStorage.write(key: AppConstants.keyRefreshToken, value: refreshToken);
      await _secureStorage.delete(key: AppConstants.keyAuthToken);
      return;
    }
    // Legacy server without refresh tokens: keep the old behaviour.
    await _secureStorage.write(key: AppConstants.keyAuthToken, value: token);
  }

  Future<void> _storeUserData(
    String userId,
    String email, {
    String? role,
  }) async {
    if (kIsWeb) {
      _webUserId = userId;
      _webUserEmail = email;
      if (role != null) {
        _webUserRole = role;
      }
      return;
    }

    await _secureStorage.write(key: AppConstants.keyUserId, value: userId);
    await _secureStorage.write(key: AppConstants.keyUserEmail, value: email);
    if (role != null) {
      await _secureStorage.write(key: AppConstants.keyUserRole, value: role);
    }

    await _initPrefs();
    await _prefs?.remove(AppConstants.keyUserId);
    await _prefs?.remove(AppConstants.keyUserEmail);
    await _prefs?.remove(AppConstants.keyUserRole);
  }

  Future<void> _clearStoredData() async {
    _apiService.setAuthToken(null);

    if (kIsWeb) {
      _webUserId = null;
      _webUserEmail = null;
      _webUserRole = null;
      return;
    }

    _apiService.setRefreshToken(null);
    await _secureStorage.delete(key: AppConstants.keyAuthToken);
    await _secureStorage.delete(key: AppConstants.keyRefreshToken);
    await _secureStorage.delete(key: AppConstants.keyUserId);
    await _secureStorage.delete(key: AppConstants.keyUserEmail);
    await _secureStorage.delete(key: AppConstants.keyUserRole);

    await _initPrefs();
    await _prefs?.remove(AppConstants.keyAuthToken);
    await _prefs?.remove(AppConstants.keyUserId);
    await _prefs?.remove(AppConstants.keyUserEmail);
    await _prefs?.remove(AppConstants.keyUserRole);
  }

  Future<LoginResult> login(String email, String password) async {
    try {
      final response = await _apiService.post(
        '/login',
        body: {
          'user': email,
          'pw': password,
          'lang': 'de',
          'client': sessionClient,
        },
        includeAuth: false,
      );

      if (response['success'] == true && response['token'] != null) {
        return _completeLogin(response, fallbackEmail: email);
      }
      final raw = response['error']?.toString() ?? 'Anmeldung fehlgeschlagen';
      if (isMfaLoginCode(raw) && response['mfaToken'] is String) {
        // Password accepted, second factor still needed: no session yet.
        return LoginResult.failure(null, code: raw, mfaToken: response['mfaToken'] as String);
      }
      return LoginResult.failure(
        localizeLoginError(raw),
        code: raw == kEmailNotVerifiedCode ? raw : null,
      );
    } on UnauthorizedException catch (e) {
      return LoginResult.failure(localizeLoginError(e.message));
    } on ApiException catch (e) {
      return LoginResult.failure(localizeLoginError(e.message));
    } catch (e) {
      return LoginResult.failure('Unexpected error: $e');
    }
  }

  /// Stores the tokens of a successful login / MFA step and loads the profile.
  Future<LoginResult> _completeLogin(Map<String, dynamic> response, {String fallbackEmail = ''}) async {
    final token = response['token'] as String;
    final refreshToken = response['refreshToken'] as String?;
    await _storeToken(token, refreshToken: refreshToken);

    _apiService.setSuppressUnauthorizedCallback(true);
    try {
      try {
        final userDataResponse = await _apiService.post('/get-user-data');
        if (userDataResponse['success'] == true && userDataResponse['userdata'] != null) {
          final userData = userDataResponse['userdata'] as Map<String, dynamic>;
          await _storeUserData(
            userData['id']?.toString() ?? '',
            userData['email']?.toString() ?? fallbackEmail,
            role: userData['role']?.toString(),
          );
        }
      } catch (_) {
        // Keep the session even if profile fetch fails (e.g. inactive account).
        await _storeToken(token, refreshToken: refreshToken);
        await _storeUserData('', fallbackEmail);
      }
    } finally {
      _apiService.setSuppressUnauthorizedCallback(false);
    }

    return LoginResult.success(token);
  }

  /// Second login step: challenge plus a TOTP code or a recovery code.
  Future<LoginResult> verifyMfa({
    required String mfaToken,
    String? code,
    String? recoveryCode,
  }) async {
    try {
      final response = await _apiService.post(
        '/verify-mfa',
        body: {
          'mfaToken': mfaToken,
          'code': ?code,
          'recoveryCode': ?recoveryCode,
          'client': sessionClient,
          'lang': 'de',
        },
        includeAuth: false,
      );
      if (response['success'] == true && response['token'] != null) {
        return _completeLogin(response);
      }
      final raw = response['error']?.toString() ?? kMfaInvalidCode;
      return LoginResult.failure(raw, code: raw);
    } on ApiException catch (e) {
      return LoginResult.failure(e.message, code: e.statusCode == 429 ? kMfaRateLimitedCode : null);
    } catch (e) {
      return LoginResult.failure('Unexpected error: $e');
    }
  }

  /// Enrolment start, either forced at login ([mfaToken]) or from a session.
  /// Starts enrolment. At login the challenge [mfaToken] proves the password;
  /// from a signed-in session the [password] must be entered again.
  Future<MfaEnrolmentStart> startMfaEnrolment({String? mfaToken, String? password}) async {
    try {
      final response = mfaToken != null
          ? await _apiService.post('/mfa-login-enrol-start', body: {'mfaToken': mfaToken}, includeAuth: false)
          : await _apiService.post('/mfa-enrol-start', body: {'password': password ?? ''});
      if (response['success'] == true && response['secret'] is String) {
        return MfaEnrolmentStart.success(
          response['secret'] as String,
          response['otpauthUri']?.toString() ?? '',
        );
      }
      return MfaEnrolmentStart.failure(response['error']?.toString() ?? kMfaChallengeInvalidCode);
    } on ApiException catch (e) {
      return MfaEnrolmentStart.failure(e.message);
    } catch (e) {
      return MfaEnrolmentStart.failure('Unexpected error: $e');
    }
  }

  /// Enrolment confirm. At login the response also carries the session,
  /// which is applied only after the user acknowledged the recovery codes
  /// ([applyPendingSession]).
  Future<MfaEnrolmentConfirm> confirmMfaEnrolment({required String code, String? mfaToken}) async {
    try {
      final response = mfaToken != null
          ? await _apiService.post(
              '/mfa-login-enrol-confirm',
              body: {'mfaToken': mfaToken, 'code': code, 'client': sessionClient},
              includeAuth: false,
            )
          : await _apiService.post('/mfa-enrol-confirm', body: {'code': code});
      final codes = response['recoveryCodes'];
      if (response['success'] == true && codes is List) {
        final token = response['token'];
        if (mfaToken == null && token is String && token.isNotEmpty) {
          // Session enrolment: the server signed out every other session and
          // bumped the token version; this session continues with this token.
          _apiService.setAuthToken(token);
        }
        return MfaEnrolmentConfirm.success(
          codes.map((c) => c.toString()).toList(),
          pendingSession: mfaToken != null && token != null ? response : null,
        );
      }
      final raw = response['error']?.toString() ?? kMfaInvalidCode;
      return MfaEnrolmentConfirm.failure(raw);
    } on ApiException catch (e) {
      return MfaEnrolmentConfirm.failure(e.statusCode == 429 ? kMfaRateLimitedCode : e.message);
    } catch (e) {
      return MfaEnrolmentConfirm.failure('Unexpected error: $e');
    }
  }

  /// Replaces the recovery codes; needs the password and a current code.
  Future<MfaEnrolmentConfirm> regenerateRecoveryCodes({required String password, required String code}) async {
    try {
      final response = await _apiService.post(
        '/mfa-recovery-codes-regenerate',
        body: {'password': password, 'code': code},
      );
      final codes = response['recoveryCodes'];
      if (response['success'] == true && codes is List) {
        return MfaEnrolmentConfirm.success(codes.map((c) => c.toString()).toList());
      }
      return MfaEnrolmentConfirm.failure(response['error']?.toString() ?? kMfaInvalidCode);
    } on ApiException catch (e) {
      return MfaEnrolmentConfirm.failure(e.statusCode == 429 ? kMfaRateLimitedCode : e.message);
    } catch (e) {
      return MfaEnrolmentConfirm.failure('Unexpected error: $e');
    }
  }

  Future<LoginResult> applyPendingSession(Map<String, dynamic> session) => _completeLogin(session);

  /// MFA state of the signed-in account, null when unavailable.
  Future<MfaStatus?> getMfaStatus() async {
    try {
      final response = await _apiService.post('/get-mfa-status');
      final mfa = response['mfa'];
      if (response['success'] == true && mfa is Map) {
        return MfaStatus(
          enabled: mfa['enabled'] == true,
          eligible: mfa['eligible'] == true,
          required: mfa['required'] == true,
          recoveryCodesRemaining: (mfa['recoveryCodesRemaining'] as num?)?.toInt() ?? 0,
        );
      }
    } catch (_) {}
    return null;
  }

  Future<RegisterResult> register({
    required String email,
    required String password,
    required String firstName,
    required String lastName,
    bool registerAsDoctor = false,
    String? specialization,
    String? clinicAddress,
    required String acceptedTermsVersion,
    required String acceptedPrivacyVersion,
  }) async {
    try {
      final body = <String, dynamic>{
        'email': email,
        'password': password,
        'firstname': firstName,
        'lastname': lastName,
        'lang': 'de',
        'acceptedTermsVersion': acceptedTermsVersion,
        'acceptedPrivacyVersion': acceptedPrivacyVersion,
      };
      if (registerAsDoctor) {
        body['role'] = 'DOCTOR';
        if (specialization != null) body['specialization'] = specialization;
        if (clinicAddress != null) body['clinic_address'] = clinicAddress;
      }

      final response = await _apiService.post(
        '/register-account',
        body: body,
        includeAuth: false,
      );

      if (response['success'] == true) {
        return RegisterResult.success();
      } else {
        String error = 'Registrierung fehlgeschlagen';
        String? code;
        if (response['error'] != null) {
          final raw = response['error'].toString();
          if (raw == kLegalAcceptanceRequiredCode || raw == kLegalVersionMismatchCode) {
            code = raw;
          }
          error = localizeRegistrationError(raw);
        } else if (response['validation'] != null) {
          if (response['validation'] is List) {
            error = (response['validation'] as List).map((e) => localizeRegistrationError(e.toString())).join(', ');
          } else {
            error = localizeRegistrationError(response['validation'].toString());
          }
        }
        return RegisterResult.failure(error, code: code);
      }
    } on UnauthorizedException catch (e) {
      return RegisterResult.failure(localizeRegistrationError(e.message));
    } on ApiException catch (e) {
      return RegisterResult.failure(localizeRegistrationError(e.message));
    } catch (e) {
      return RegisterResult.failure('Unexpected error: $e');
    }
  }

  /// Re-applies the JWT after login (guards against races that clear in-memory auth).
  Future<void> applySessionToken(String token) async {
    await _storeToken(token);
  }

  Future<void> refreshUserProfileFromServer() async {
    _apiService.setSuppressUnauthorizedCallback(true);
    try {
      final userDataResponse = await _apiService.post('/get-user-data');
      if (userDataResponse['success'] == true && userDataResponse['userdata'] != null) {
        final userData = userDataResponse['userdata'] as Map<String, dynamic>;
        await _storeUserData(
          userData['id']?.toString() ?? '',
          userData['email']?.toString() ?? '',
          role: userData['role']?.toString(),
        );
      }
    } catch (_) {
      // Profile refresh is optional; keep the session.
    } finally {
      _apiService.setSuppressUnauthorizedCallback(false);
    }
  }

  Future<void> logout() async {
    _apiService.setSuppressUnauthorizedCallback(true);
    try {
      try {
        if (kIsWeb) {
          // Revokes the session family and clears both HttpOnly cookies.
          await _apiService.post('/unset-authentication');
        } else {
          // Revokes the refresh token family (works with an expired access token).
          await _apiService.post(
            '/logout',
            body: {'refreshToken': ?_apiService.refreshToken},
          );
        }
      } catch (_) {
        // Clear local state even if the server call fails.
      }
      await _clearStoredData();
    } finally {
      _apiService.setSuppressUnauthorizedCallback(false);
    }
  }

  Future<bool> isLoggedIn() async {
    if (kIsWeb) {
      try {
        final response = await _apiService.post('/init-authentication');
        return response['success'] == true;
      } catch (_) {
        return false;
      }
    }

    final refreshToken = await _secureStorage.read(key: AppConstants.keyRefreshToken);
    if (refreshToken != null && refreshToken.isNotEmpty) {
      _apiService.setRefreshToken(refreshToken);
      return true;
    }
    final token = await getStoredToken();
    if (token != null) {
      _apiService.setAuthToken(token);
      return true;
    }
    return false;
  }

  Future<void> restoreSession() async {
    if (kIsWeb) {
      final loggedIn = await isLoggedIn();
      if (!loggedIn) {
        _apiService.setAuthToken(null);
        return;
      }
      await refreshUserProfileFromServer();
      return;
    }

    final refreshToken = await _secureStorage.read(key: AppConstants.keyRefreshToken);
    if (refreshToken != null && refreshToken.isNotEmpty) {
      // The access token is fetched lazily by ApiService on the first request.
      _apiService.setRefreshToken(refreshToken);
      return;
    }
    final token = await getStoredToken();
    if (token != null) {
      _apiService.setAuthToken(token);
    }
  }

  Future<PasswordResetRequestResult> requestPasswordReset(String email) async {
    try {
      final response = await _apiService.post(
        '/request-password-reset',
        body: {
          'email': email.trim(),
          'lang': 'de',
        },
        includeAuth: false,
      );

      if (response['success'] == true) {
        return PasswordResetRequestResult.success(
          response['message']?.toString() ??
              'Falls ein Konto mit dieser E-Mail existiert, erhalten Sie in Kürze eine E-Mail mit einem Link zum Zurücksetzen Ihres Passworts.',
        );
      }

      return PasswordResetRequestResult.failure(
        localizeLoginError(response['error']?.toString() ?? 'Anfrage fehlgeschlagen'),
      );
    } on ApiException catch (e) {
      return PasswordResetRequestResult.failure(localizeLoginError(e.message));
    } catch (e) {
      return PasswordResetRequestResult.failure('Unexpected error: $e');
    }
  }

  Future<PasswordResetResult> resetPassword({
    required String token,
    required String password,
  }) async {
    try {
      final response = await _apiService.post(
        '/reset-password',
        body: {
          'token': token,
          'password': password,
          'lang': 'de',
        },
        includeAuth: false,
      );

      if (response['success'] == true) {
        return PasswordResetResult.success(
          response['message']?.toString() ??
              'Ihr Passwort wurde erfolgreich geändert. Sie können sich jetzt anmelden.',
        );
      }

      String error = 'Passwort zurücksetzen fehlgeschlagen';
      if (response['error'] != null) {
        error = localizeLoginError(response['error'].toString());
      } else if (response['validation'] != null) {
        if (response['validation'] is List) {
          error = (response['validation'] as List).map((e) => e.toString()).join(', ');
        } else {
          error = response['validation'].toString();
        }
      }
      return PasswordResetResult.failure(error);
    } on ApiException catch (e) {
      return PasswordResetResult.failure(localizeLoginError(e.message));
    } catch (e) {
      return PasswordResetResult.failure('Unexpected error: $e');
    }
  }

  Future<VerifyEmailResult> verifyEmail(String token) async {
    try {
      final response = await _apiService.post(
        '/verify-email',
        body: {
          'token': token.trim(),
          'lang': 'de',
        },
        includeAuth: false,
      );

      if (response['success'] == true) {
        return VerifyEmailResult.success(
          response['message']?.toString() ??
              'Ihre E-Mail-Adresse wurde bestätigt. Sie können sich jetzt anmelden.',
        );
      }

      return VerifyEmailResult.failure(
        localizeLoginError(
          response['error']?.toString() ?? 'E-Mail-Bestätigung fehlgeschlagen',
        ),
      );
    } on ApiException catch (e) {
      return VerifyEmailResult.failure(localizeLoginError(e.message));
    } catch (e) {
      return VerifyEmailResult.failure('Unexpected error: $e');
    }
  }

  Future<PasswordResetRequestResult> resendVerificationEmail(String email) async {
    try {
      final response = await _apiService.post(
        '/resend-verification-email',
        body: {
          'email': email.trim(),
          'lang': 'de',
        },
        includeAuth: false,
      );

      if (response['success'] == true) {
        return PasswordResetRequestResult.success(
          response['message']?.toString() ??
              'Falls ein Konto mit dieser E-Mail existiert, erhalten Sie in Kürze eine Nachricht mit einem Bestätigungslink.',
        );
      }

      return PasswordResetRequestResult.failure(
        localizeLoginError(response['error']?.toString() ?? 'Anfrage fehlgeschlagen'),
      );
    } on ApiException catch (e) {
      return PasswordResetRequestResult.failure(localizeLoginError(e.message));
    } catch (e) {
      return PasswordResetRequestResult.failure('Unexpected error: $e');
    }
  }
}

class LoginResult {
  final bool success;
  final String? token;
  final String? error;

  /// Machine-readable server code when the UI must react (e.g. [kEmailNotVerifiedCode]).
  final String? code;

  /// Challenge for the second factor (with [kMfaRequiredCode] / [kMfaEnrolmentRequiredCode]).
  final String? mfaToken;

  LoginResult.success(this.token)
      : success = true,
        error = null,
        code = null,
        mfaToken = null;

  LoginResult.failure(this.error, {this.code, this.mfaToken})
      : success = false,
        token = null;
}

class MfaEnrolmentStart {
  final bool success;
  final String? secret;
  final String? otpauthUri;
  final String? error;

  MfaEnrolmentStart.success(this.secret, this.otpauthUri)
      : success = true,
        error = null;

  MfaEnrolmentStart.failure(this.error)
      : success = false,
        secret = null,
        otpauthUri = null;
}

class MfaEnrolmentConfirm {
  final bool success;
  final List<String> recoveryCodes;
  final String? error;

  /// Login-time enrolment: the session, applied after the codes are acknowledged.
  final Map<String, dynamic>? pendingSession;

  MfaEnrolmentConfirm.success(this.recoveryCodes, {this.pendingSession})
      : success = true,
        error = null;

  MfaEnrolmentConfirm.failure(this.error)
      : success = false,
        recoveryCodes = const [],
        pendingSession = null;
}

class MfaStatus {
  final bool enabled;
  final bool eligible;
  final bool required;
  final int recoveryCodesRemaining;

  const MfaStatus({
    required this.enabled,
    required this.eligible,
    required this.required,
    required this.recoveryCodesRemaining,
  });
}

class RegisterResult {
  final bool success;
  final String? error;

  /// Machine-readable server code (e.g. [kLegalVersionMismatchCode]).
  final String? code;

  RegisterResult.success()
      : success = true,
        error = null,
        code = null;

  RegisterResult.failure(this.error, {this.code})
      : success = false;
}

class PasswordResetRequestResult {
  final bool success;
  final String? message;
  final String? error;

  PasswordResetRequestResult.success(this.message)
      : success = true,
        error = null;

  PasswordResetRequestResult.failure(this.error)
      : success = false,
        message = null;
}

class PasswordResetResult {
  final bool success;
  final String? message;
  final String? error;

  PasswordResetResult.success(this.message)
      : success = true,
        error = null;

  PasswordResetResult.failure(this.error)
      : success = false,
        message = null;
}

class VerifyEmailResult {
  final bool success;
  final String? message;
  final String? error;

  VerifyEmailResult.success(this.message)
      : success = true,
        error = null;

  VerifyEmailResult.failure(this.error)
      : success = false,
        message = null;
}
