import 'package:flutter/foundation.dart';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:go_router/go_router.dart';
import 'package:provider/provider.dart';
import 'package:url_launcher/url_launcher.dart';
import '../config/app_theme.dart';
import '../config/auth_routes.dart';
import '../l10n/l10n_ext.dart';
import '../providers/auth_provider.dart';
import '../services/auth_service.dart';
import '../utils/mfa_codes.dart';
import '../widgets/figma_ui.dart';
import '../widgets/mfa_recovery_codes.dart';
import '../widgets/web/adaptive_screen.dart';
import 'mfa_verify_screen.dart';

/// TOTP enrolment. [atLogin]: forced at login (MFA_ENROLMENT_REQUIRED); the
/// session starts only after the recovery codes were acknowledged.
/// Otherwise: voluntary set-up from the profile (ADMIN / DOCTOR).
///
/// No QR package is bundled (none is a dependency yet, adding one needs a
/// SOUP entry): the secret and the otpauth link are shown as text, and on
/// mobile the link can be opened directly in an authenticator app.
class MfaEnrolScreen extends StatefulWidget {
  final bool atLogin;
  final bool isDoctor;

  const MfaEnrolScreen({super.key, required this.atLogin, this.isDoctor = false});

  @override
  State<MfaEnrolScreen> createState() => _MfaEnrolScreenState();
}

class _MfaEnrolScreenState extends State<MfaEnrolScreen> {
  final _formKey = GlobalKey<FormState>();
  final _codeController = TextEditingController();
  bool _loading = true;
  bool _confirming = false;
  MfaStatus? _status;
  MfaEnrolmentStart? _start;
  List<String>? _recoveryCodes;
  String? _error;

  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addPostFrameCallback((_) => _load());
  }

  @override
  void dispose() {
    _codeController.dispose();
    super.dispose();
  }

  Future<void> _load() async {
    final auth = context.read<AuthProvider>();
    if (widget.atLogin && !auth.hasPendingMfa) {
      setState(() => _loading = false);
      return;
    }
    setState(() {
      _loading = true;
      _error = null;
      _start = null;
    });
    if (!widget.atLogin) {
      final status = await context.read<AuthService>().getMfaStatus();
      if (!mounted) return;
      if (status?.enabled == true) {
        setState(() {
          _status = status;
          _loading = false;
        });
        return;
      }
    }
    final start = await auth.startMfaEnrolment(atLogin: widget.atLogin);
    if (!mounted) return;
    setState(() {
      _start = start;
      _error = start.success ? null : localizeMfaError(start.error, context.l10n);
      _loading = false;
    });
  }

  Future<void> _confirm() async {
    if (!_formKey.currentState!.validate()) return;
    setState(() {
      _confirming = true;
      _error = null;
    });
    final result = await context
        .read<AuthProvider>()
        .confirmMfaEnrolment(_codeController.text.replaceAll(' ', ''), atLogin: widget.atLogin);
    if (!mounted) return;
    setState(() {
      _confirming = false;
      if (result.success) {
        _recoveryCodes = result.recoveryCodes;
      } else {
        _codeController.clear();
        _error = localizeMfaError(result.error, context.l10n);
      }
    });
  }

  Future<void> _finish() async {
    final auth = context.read<AuthProvider>();
    if (widget.atLogin) {
      final ok = await auth.finishMfaEnrolmentLogin();
      if (!mounted) return;
      context.go(ok ? homeRouteForRole(auth.userRole) : _loginRoute);
    } else {
      context.go('/profile');
    }
  }

  String get _loginRoute => widget.isDoctor ? '/login/doctor' : '/login';

  Future<void> _copy(String value) async {
    await Clipboard.setData(ClipboardData(text: value));
    if (!mounted) return;
    ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text(context.l10n.mfaCopied)));
  }

  Future<void> _openInApp(String uri) async {
    try {
      await launchUrl(Uri.parse(uri), mode: LaunchMode.externalApplication);
    } catch (_) {
      // No authenticator app registered: the key can still be typed in.
    }
  }

  static String _groupSecret(String secret) {
    final buffer = StringBuffer();
    for (var i = 0; i < secret.length; i += 4) {
      if (i > 0) buffer.write(' ');
      buffer.write(secret.substring(i, i + 4 > secret.length ? secret.length : i + 4));
    }
    return buffer.toString();
  }

  Widget _copyRow(String label, String value, {required String display, Key? key}) {
    return Container(
      key: key,
      padding: const EdgeInsets.fromLTRB(16, 12, 4, 12),
      decoration: BoxDecoration(
        color: AppTheme.cardColor,
        borderRadius: BorderRadius.circular(14),
        border: Border.all(color: AppTheme.primaryBlue.withValues(alpha: 0.25)),
      ),
      child: Row(
        children: [
          Expanded(
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Text(label, style: FigmaUi.rubik(fontSize: 13, fontWeight: FontWeight.w500, color: AppTheme.textColorSecondary)),
                const SizedBox(height: 4),
                SelectableText(
                  display,
                  style: FigmaUi.rubik(fontSize: 16, fontWeight: FontWeight.w500, color: AppTheme.textColor)
                      .copyWith(fontFamily: 'monospace'),
                ),
              ],
            ),
          ),
          IconButton(
            tooltip: context.l10n.mfaCopy,
            icon: const Icon(Icons.copy, color: AppTheme.primaryBlue),
            onPressed: () => _copy(value),
          ),
        ],
      ),
    );
  }

  Widget _buildContent() {
    final auth = context.watch<AuthProvider>();
    if (widget.atLogin && !auth.hasPendingMfa && _recoveryCodes == null) {
      return MfaExpiredNotice(onBack: () => context.go(_loginRoute));
    }
    if (_loading) {
      return Column(
        children: [
          const CircularProgressIndicator(),
          const SizedBox(height: 16),
          Text(context.l10n.mfaEnrolLoading, style: FigmaUi.bodyLight(fontSize: 16, color: AppTheme.textColorSecondary)),
        ],
      );
    }
    final codes = _recoveryCodes;
    if (codes != null) {
      return MfaRecoveryCodesView(codes: codes, onContinue: _finish);
    }
    final status = _status;
    if (status != null && status.enabled) {
      return Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Row(
            children: [
              const Icon(Icons.verified_user, color: AppTheme.primaryBlue),
              const SizedBox(width: 12),
              Expanded(
                child: Text(
                  context.l10n.mfaStatusEnabledTitle,
                  style: FigmaUi.rubik(fontSize: 20, fontWeight: FontWeight.w600, color: AppTheme.textColor),
                ),
              ),
            ],
          ),
          const SizedBox(height: 12),
          Text(
            context.l10n.mfaStatusRemaining(status.recoveryCodesRemaining),
            style: FigmaUi.bodyLight(fontSize: 16, color: AppTheme.textColorSecondary),
          ),
        ],
      );
    }

    final start = _start;
    return Form(
      key: _formKey,
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          Text(
            context.l10n.mfaEnrolTitle,
            style: FigmaUi.rubik(fontSize: 26, fontWeight: FontWeight.w600, color: AppTheme.textColor),
          ),
          const SizedBox(height: 10),
          Text(
            widget.atLogin ? context.l10n.mfaEnrolRequiredBody : context.l10n.mfaEnrolIntro,
            style: FigmaUi.bodyLight(fontSize: 17, color: AppTheme.textColorSecondary),
          ),
          const SizedBox(height: 24),
          if (start != null && start.success) ...[
            Text(context.l10n.mfaEnrolStep1, style: FigmaUi.rubik(fontSize: 16, fontWeight: FontWeight.w500, color: AppTheme.textColor)),
            const SizedBox(height: 12),
            _copyRow(
              context.l10n.mfaEnrolSecretLabel,
              start.secret!,
              display: _groupSecret(start.secret!),
              key: const ValueKey('mfa-secret'),
            ),
            const SizedBox(height: 12),
            _copyRow(context.l10n.mfaEnrolUriLabel, start.otpauthUri!, display: start.otpauthUri!),
            if (!kIsWeb) ...[
              const SizedBox(height: 8),
              Align(
                alignment: Alignment.centerLeft,
                child: TextButton.icon(
                  onPressed: () => _openInApp(start.otpauthUri!),
                  icon: const Icon(Icons.open_in_new, color: AppTheme.primaryBlue),
                  label: Text(
                    context.l10n.mfaEnrolOpenApp,
                    style: FigmaUi.rubik(fontSize: 15, fontWeight: FontWeight.w500, color: AppTheme.primaryBlue),
                  ),
                ),
              ),
            ],
            const SizedBox(height: 20),
            Text(context.l10n.mfaEnrolStep2, style: FigmaUi.rubik(fontSize: 16, fontWeight: FontWeight.w500, color: AppTheme.textColor)),
            const SizedBox(height: 16),
            NeumorphicInsetField(
              key: const ValueKey('mfa-enrol-code-field'),
              controller: _codeController,
              label: context.l10n.mfaCodeLabel,
              prefixIcon: Icons.pin_outlined,
              keyboardType: TextInputType.number,
              autofillHints: const [AutofillHints.oneTimeCode],
              onFieldSubmitted: _confirm,
              validator: (v) =>
                  RegExp(r'^\d{6}$').hasMatch((v ?? '').replaceAll(' ', '')) ? null : context.l10n.mfaCodeRequired,
            ),
          ],
          if (_error != null) ...[
            const SizedBox(height: 16),
            NeumorphicFieldError(text: _error),
          ],
          const SizedBox(height: 28),
          if (start != null && start.success)
            NeumorphicPillButton(
              key: const ValueKey('mfa-enrol-confirm'),
              label: context.l10n.mfaEnrolConfirmButton,
              loading: _confirming,
              onPressed: _confirming ? null : _confirm,
            )
          else
            NeumorphicPillButton(label: context.l10n.mfaRestart, onPressed: _load),
          if (widget.atLogin) ...[
            const SizedBox(height: 12),
            TextButton(
              onPressed: () {
                context.read<AuthProvider>().cancelPendingMfa();
                context.go(_loginRoute);
              },
              child: Text(
                context.l10n.mfaBackToLogin,
                style: FigmaUi.rubik(fontSize: 16, fontWeight: FontWeight.w400, color: AppTheme.textColorSecondary),
              ),
            ),
          ],
        ],
      ),
    );
  }

  @override
  Widget build(BuildContext context) {
    if (widget.atLogin) {
      return MfaPageScaffold(child: _buildContent());
    }
    return AdaptiveScreen(
      title: context.l10n.mfaProfileEntry,
      onBack: () => context.go('/profile'),
      body: SingleChildScrollView(
        padding: const EdgeInsets.all(AppTheme.screenHorizontalPadding),
        child: Center(
          child: ConstrainedBox(
            constraints: const BoxConstraints(maxWidth: 560),
            child: _buildContent(),
          ),
        ),
      ),
    );
  }
}
