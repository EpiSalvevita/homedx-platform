import 'package:flutter/material.dart';
import 'package:go_router/go_router.dart';
import 'package:provider/provider.dart';
import '../config/app_theme.dart';
import '../config/auth_routes.dart';
import '../l10n/l10n_ext.dart';
import '../providers/auth_provider.dart';
import '../utils/mfa_codes.dart';
import '../widgets/figma_ui.dart';

/// Second login step: TOTP code from the authenticator app, or a one-time
/// recovery code. The challenge from the password step lives in
/// [AuthProvider] only (never in the URL).
class MfaVerifyScreen extends StatefulWidget {
  final bool isDoctor;

  const MfaVerifyScreen({super.key, this.isDoctor = false});

  @override
  State<MfaVerifyScreen> createState() => _MfaVerifyScreenState();
}

class _MfaVerifyScreenState extends State<MfaVerifyScreen> {
  final _formKey = GlobalKey<FormState>();
  final _codeController = TextEditingController();
  bool _useRecovery = false;
  String? _error;

  String get _loginRoute => widget.isDoctor ? '/login/doctor' : '/login';

  @override
  void dispose() {
    _codeController.dispose();
    super.dispose();
  }

  Future<void> _submit() async {
    if (!_formKey.currentState!.validate()) return;
    setState(() => _error = null);
    final auth = context.read<AuthProvider>();
    final input = _codeController.text.trim();
    final ok = _useRecovery
        ? await auth.verifyMfa(recoveryCode: input)
        : await auth.verifyMfa(code: input.replaceAll(' ', ''));
    if (!mounted) return;
    if (ok) {
      context.go(homeRouteForRole(auth.userRole));
    } else {
      _codeController.clear();
      setState(() => _error = localizeMfaError(auth.errorCode, context.l10n));
    }
  }

  void _backToLogin() {
    context.read<AuthProvider>().cancelPendingMfa();
    context.go(_loginRoute);
  }

  @override
  Widget build(BuildContext context) {
    final auth = context.watch<AuthProvider>();
    return MfaPageScaffold(
      child: !auth.hasPendingMfa
          ? MfaExpiredNotice(onBack: _backToLogin)
          : Form(
              key: _formKey,
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.stretch,
                children: [
                  Text(
                    context.l10n.mfaVerifyTitle,
                    style: FigmaUi.rubik(fontSize: 26, fontWeight: FontWeight.w600, color: AppTheme.textColor),
                  ),
                  const SizedBox(height: 10),
                  Text(
                    context.l10n.mfaVerifyBody,
                    style: FigmaUi.bodyLight(fontSize: 17, color: AppTheme.textColorSecondary),
                  ),
                  const SizedBox(height: 32),
                  NeumorphicInsetField(
                    key: const ValueKey('mfa-code-field'),
                    controller: _codeController,
                    label: _useRecovery ? context.l10n.mfaRecoveryCodeLabel : context.l10n.mfaCodeLabel,
                    prefixIcon: _useRecovery ? Icons.vpn_key_outlined : Icons.pin_outlined,
                    keyboardType: _useRecovery ? TextInputType.text : TextInputType.number,
                    autofillHints: _useRecovery ? null : const [AutofillHints.oneTimeCode],
                    textInputAction: TextInputAction.done,
                    onFieldSubmitted: _submit,
                    validator: (v) {
                      final value = (v ?? '').replaceAll(' ', '');
                      if (_useRecovery) {
                        return value.isEmpty ? context.l10n.mfaRecoveryCodeRequired : null;
                      }
                      return RegExp(r'^\d{6}$').hasMatch(value) ? null : context.l10n.mfaCodeRequired;
                    },
                  ),
                  if (_error != null) ...[
                    const SizedBox(height: 16),
                    NeumorphicFieldError(text: _error),
                  ],
                  const SizedBox(height: 32),
                  NeumorphicPillButton(
                    key: const ValueKey('mfa-verify-button'),
                    label: context.l10n.mfaVerifyButton,
                    loading: auth.isLoading,
                    onPressed: auth.isLoading ? null : _submit,
                  ),
                  const SizedBox(height: 16),
                  TextButton(
                    onPressed: () => setState(() {
                      _useRecovery = !_useRecovery;
                      _codeController.clear();
                      _error = null;
                    }),
                    child: Text(
                      _useRecovery ? context.l10n.mfaUseAuthenticatorCode : context.l10n.mfaUseRecoveryCode,
                      style: FigmaUi.rubik(fontSize: 16, fontWeight: FontWeight.w500, color: AppTheme.primaryBlue),
                    ),
                  ),
                  TextButton(
                    onPressed: _backToLogin,
                    child: Text(
                      context.l10n.mfaBackToLogin,
                      style: FigmaUi.rubik(fontSize: 16, fontWeight: FontWeight.w400, color: AppTheme.textColorSecondary),
                    ),
                  ),
                ],
              ),
            ),
    );
  }
}

/// Centered card layout shared by the MFA login screens.
class MfaPageScaffold extends StatelessWidget {
  final Widget child;

  const MfaPageScaffold({super.key, required this.child});

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      backgroundColor: AppTheme.background,
      body: SafeArea(
        child: Center(
          child: SingleChildScrollView(
            padding: const EdgeInsets.all(AppTheme.screenHorizontalPadding),
            child: ConstrainedBox(
              constraints: const BoxConstraints(maxWidth: 480),
              child: child,
            ),
          ),
        ),
      ),
    );
  }
}

/// Shown when the challenge is gone (reload, expiry): back to the password step.
class MfaExpiredNotice extends StatelessWidget {
  final VoidCallback onBack;

  const MfaExpiredNotice({super.key, required this.onBack});

  @override
  Widget build(BuildContext context) {
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        Text(
          context.l10n.mfaErrorChallengeExpired,
          style: FigmaUi.rubik(fontSize: 18, fontWeight: FontWeight.w500, color: AppTheme.textColor),
        ),
        const SizedBox(height: 24),
        NeumorphicPillButton(label: context.l10n.mfaBackToLogin, onPressed: onBack),
      ],
    );
  }
}
