import 'package:flutter/foundation.dart';
import '../services/auth_service.dart';
import '../utils/mfa_codes.dart';

class AuthProvider with ChangeNotifier {
  final AuthService _authService;
  bool _isAuthenticated = false;
  bool _isLoading = false;
  String? _error;
  String? _userId;
  String? _userEmail;
  String? _userRole;
  String? _displayName;
  String? _errorCode;
  bool _emailBannerDismissed = false;

  /// Second-factor challenge after a correct password (memory only, never in the URL).
  String? _pendingMfaToken;
  /// Login-time enrolment: session held back until the recovery codes are acknowledged.
  Map<String, dynamic>? _pendingSession;

  AuthProvider(this._authService);

  /// True while a password was accepted and a second factor is still needed.
  bool get hasPendingMfa => _pendingMfaToken != null;
  bool get hasPendingSession => _pendingSession != null;

  /// Machine-readable code of the last failed login/registration, if any.
  String? get errorCode => _errorCode;

  /// Session-scoped: the "please confirm your email" banner was dismissed.
  bool get emailBannerDismissed => _emailBannerDismissed;

  void dismissEmailBanner() {
    if (_emailBannerDismissed) return;
    _emailBannerDismissed = true;
    notifyListeners();
  }

  bool get isAuthenticated => _isAuthenticated;
  bool get isLoading => _isLoading;
  String? get error => _error;
  String? get userId => _userId;
  String? get userEmail => _userEmail;
  String? get userRole => _userRole;
  bool get isDoctor => _userRole == 'DOCTOR';

  /// Full name, populated lazily once any screen loads the user's profile
  /// (see [UserService.getUserData]). Falls back to the email prefix in the UI
  /// until then, so this is cache-only — never fetched here directly.
  String? get displayName => _displayName;

  void setDisplayName(String name) {
    final trimmed = name.trim();
    if (trimmed.isEmpty || trimmed == _displayName) return;
    _displayName = trimmed;
    notifyListeners();
  }
  bool get isEstablishingSession => _isEstablishingSession;

  bool _isEstablishingSession = false;

  Future<void> initialize() async {
    _setLoading(true);
    try {
      final isLoggedIn = await _authService.isLoggedIn();
      if (isLoggedIn) {
        await _authService.restoreSession();
        _userId = await _authService.getStoredUserId();
        _userEmail = await _authService.getStoredUserEmail();
        _userRole = await _authService.getStoredUserRole();
        _isAuthenticated = true;
      }
    } catch (e) {
      _setError('Failed to restore session: $e');
    } finally {
      _setLoading(false);
    }
  }

  Future<bool> login(String email, String password) async {
    _isEstablishingSession = true;
    _errorCode = null;
    _setLoading(true);
    _setError(null);

    try {
      final result = await _authService.login(email, password);

      if (result.success) {
        if (result.token != null) {
          await _authService.applySessionToken(result.token!);
        }
        _userId = await _authService.getStoredUserId();
        _userEmail = await _authService.getStoredUserEmail();
        _userRole = await _authService.getStoredUserRole();
        _isAuthenticated = true;
        notifyListeners();
        Future.microtask(() => _isEstablishingSession = false);
        return true;
      } else {
        _isEstablishingSession = false;
        _errorCode = result.code;
        if (result.code != null && isMfaLoginCode(result.code!) && result.mfaToken != null) {
          _pendingMfaToken = result.mfaToken;
          _setError(null);
          return false;
        }
        _setError(result.error ?? 'Login failed');
        return false;
      }
    } catch (e) {
      _isEstablishingSession = false;
      _setError('Unexpected error: $e');
      return false;
    } finally {
      _setLoading(false);
    }
  }

  Future<void> _adoptSession() async {
    _pendingMfaToken = null;
    _pendingSession = null;
    _userId = await _authService.getStoredUserId();
    _userEmail = await _authService.getStoredUserEmail();
    _userRole = await _authService.getStoredUserRole();
    _isAuthenticated = true;
    notifyListeners();
    Future.microtask(() => _isEstablishingSession = false);
  }

  /// Second login step with a TOTP code or a recovery code.
  Future<bool> verifyMfa({String? code, String? recoveryCode}) async {
    final token = _pendingMfaToken;
    _errorCode = null;
    if (token == null) {
      _errorCode = kMfaChallengeInvalidCode;
      notifyListeners();
      return false;
    }
    _isEstablishingSession = true;
    _setLoading(true);
    try {
      final result = await _authService.verifyMfa(
        mfaToken: token,
        code: code,
        recoveryCode: recoveryCode,
      );
      if (result.success) {
        await _adoptSession();
        return true;
      }
      _isEstablishingSession = false;
      _errorCode = result.code ?? kMfaInvalidCode;
      if (_errorCode == kMfaChallengeInvalidCode) _pendingMfaToken = null;
      notifyListeners();
      return false;
    } finally {
      _setLoading(false);
    }
  }

  /// Enrolment forced at login (MFA_ENROLMENT_REQUIRED) or from the profile.
  Future<MfaEnrolmentStart> startMfaEnrolment({bool atLogin = false, String? password}) {
    return _authService.startMfaEnrolment(mfaToken: atLogin ? _pendingMfaToken : null, password: password);
  }

  Future<MfaEnrolmentConfirm> confirmMfaEnrolment(String code, {bool atLogin = false}) async {
    final result = await _authService.confirmMfaEnrolment(
      code: code,
      mfaToken: atLogin ? _pendingMfaToken : null,
    );
    if (result.success && atLogin) {
      _pendingSession = result.pendingSession;
    }
    return result;
  }

  /// After the recovery codes were acknowledged: start the held-back session.
  Future<bool> finishMfaEnrolmentLogin() async {
    final session = _pendingSession;
    if (session == null) return false;
    _isEstablishingSession = true;
    final result = await _authService.applyPendingSession(session);
    if (!result.success) {
      _isEstablishingSession = false;
      return false;
    }
    await _adoptSession();
    return true;
  }

  void cancelPendingMfa() {
    _pendingMfaToken = null;
    _pendingSession = null;
    notifyListeners();
  }

  Future<bool> register({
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
    _errorCode = null;
    _setLoading(true);
    _setError(null);
    
    try {
      final result = await _authService.register(
        email: email,
        password: password,
        firstName: firstName,
        lastName: lastName,
        registerAsDoctor: registerAsDoctor,
        specialization: specialization,
        clinicAddress: clinicAddress,
        acceptedTermsVersion: acceptedTermsVersion,
        acceptedPrivacyVersion: acceptedPrivacyVersion,
      );
      
      if (result.success) {
        _setLoading(false);
        return true;
      } else {
        _errorCode = result.code;
        _setError(result.error ?? 'Registration failed');
        return false;
      }
    } catch (e) {
      _setError('Unexpected error: $e');
      return false;
    } finally {
      _setLoading(false);
    }
  }

  Future<void> logout() async {
    _pendingMfaToken = null;
    _pendingSession = null;
    if (!_isAuthenticated) return;

    _isAuthenticated = false;
    _userId = null;
    _userEmail = null;
    _userRole = null;
    _displayName = null;
    _emailBannerDismissed = false;
    notifyListeners();

    _setLoading(true);
    try {
      await _authService.logout();
    } catch (e) {
      _setError('Logout error: $e');
    } finally {
      _setLoading(false);
    }
  }

  void _setLoading(bool value) {
    _isLoading = value;
    notifyListeners();
  }

  void _setError(String? value) {
    _error = value;
    notifyListeners();
  }

  void clearError() {
    _error = null;
    notifyListeners();
  }
}

