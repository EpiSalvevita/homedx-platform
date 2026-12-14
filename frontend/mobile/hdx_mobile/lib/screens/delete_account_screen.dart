import 'package:flutter/material.dart';
import 'package:go_router/go_router.dart';
import 'package:provider/provider.dart';
import '../config/app_theme.dart';
import '../core/api_service.dart';
import '../l10n/l10n_ext.dart';
import '../providers/auth_provider.dart';
import '../services/user_service.dart';
import '../utils/profile_field_metrics.dart';
import '../widgets/figma_ui.dart';
import '../widgets/web/adaptive_screen.dart';

/// Confirmation screen for in-app account deletion (GDPR Art. 17).
///
/// Explains what is deleted and what is retained (pseudonymised), asks for the
/// current password and an explicit confirmation, then calls
/// `delete-account`. On success the local session is cleared and the user is
/// sent to the login screen.
class DeleteAccountScreen extends StatefulWidget {
  const DeleteAccountScreen({super.key});

  @override
  State<DeleteAccountScreen> createState() => _DeleteAccountScreenState();
}

class _DeleteAccountScreenState extends State<DeleteAccountScreen> {
  final _formKey = GlobalKey<FormState>();
  final _passwordController = TextEditingController();
  bool _confirmed = false;
  bool _showConfirmError = false;
  bool _isDeleting = false;
  String? _error;

  @override
  void dispose() {
    _passwordController.dispose();
    super.dispose();
  }

  void _goBack() {
    if (context.canPop()) {
      context.pop();
    } else {
      context.go('/profile');
    }
  }

  Future<void> _submit() async {
    final formValid = _formKey.currentState!.validate();
    setState(() => _showConfirmError = !_confirmed);
    if (!formValid || !_confirmed || _isDeleting) return;

    setState(() {
      _isDeleting = true;
      _error = null;
    });

    final l10n = context.l10n;
    final messenger = ScaffoldMessenger.of(context);
    final auth = context.read<AuthProvider>();
    final userService = UserService(context.read<ApiService>());

    String? error;
    try {
      error = await userService.deleteAccount(
        password: _passwordController.text,
        lang: l10n.localeName,
      );
    } on ApiException {
      error = l10n.deleteAccountFailed;
    } catch (_) {
      error = l10n.deleteAccountFailed;
    }

    if (!mounted) return;
    if (error != null) {
      setState(() {
        _isDeleting = false;
        _error = error!.isEmpty ? l10n.deleteAccountFailed : error;
      });
      return;
    }

    _passwordController.clear();
    await auth.logout();
    messenger.showSnackBar(SnackBar(content: Text(l10n.deleteAccountSuccess)));
    if (!mounted) return;
    context.go('/login');
  }

  @override
  Widget build(BuildContext context) {
    final l10n = context.l10n;
    return AdaptiveScreen(
      title: l10n.deleteAccountTitle,
      onBack: _goBack,
      body: LayoutBuilder(
        builder: (context, constraints) {
          final width = constraints.maxWidth.clamp(0.0, 640.0);
          final metrics = ProfileFieldMetrics.fromWidth(width);
          return SingleChildScrollView(
            padding: const EdgeInsets.symmetric(
              horizontal: AppTheme.screenHorizontalPadding,
              vertical: 32,
            ),
            child: Align(
              alignment: Alignment.topCenter,
              child: ConstrainedBox(
                constraints: const BoxConstraints(maxWidth: 640),
                child: Form(
                  key: _formKey,
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.stretch,
                    children: [
                      _paragraph(l10n.deleteAccountIntro),
                      const SizedBox(height: 24),
                      _heading(l10n.deleteAccountDeletedHeading),
                      const SizedBox(height: 8),
                      _paragraph(l10n.deleteAccountDeletedBody),
                      const SizedBox(height: 20),
                      _heading(l10n.deleteAccountRetainedHeading),
                      const SizedBox(height: 8),
                      _paragraph(l10n.deleteAccountRetainedBody),
                      const SizedBox(height: 20),
                      _notice(Icons.download_outlined, l10n.deleteAccountDownloadHint),
                      const SizedBox(height: 12),
                      _notice(Icons.event_busy_outlined, l10n.deleteAccountAppointmentsWarning),
                      const SizedBox(height: 32),
                      ProfileInsetField(
                        key: const Key('deleteAccountPassword'),
                        metrics: metrics,
                        controller: _passwordController,
                        label: l10n.deleteAccountPasswordLabel,
                        icon: Icons.lock_outline,
                        obscureText: true,
                        validator: (v) =>
                            (v == null || v.isEmpty) ? l10n.deleteAccountPasswordRequired : null,
                      ),
                      const SizedBox(height: 16),
                      CheckboxListTile(
                        key: const Key('deleteAccountConfirm'),
                        value: _confirmed,
                        onChanged: _isDeleting
                            ? null
                            : (v) => setState(() {
                                  _confirmed = v ?? false;
                                  if (_confirmed) _showConfirmError = false;
                                }),
                        controlAffinity: ListTileControlAffinity.leading,
                        contentPadding: EdgeInsets.zero,
                        activeColor: AppTheme.primaryBlue,
                        title: Text(
                          l10n.deleteAccountConfirmCheckbox,
                          style: FigmaUi.rubik(
                            fontSize: 15,
                            fontWeight: FontWeight.w400,
                            color: AppTheme.textColor,
                          ),
                        ),
                      ),
                      if (_showConfirmError)
                        Text(
                          l10n.deleteAccountConfirmRequired,
                          key: const Key('deleteAccountConfirmRequired'),
                          style: FigmaUi.rubik(
                            fontSize: 13,
                            fontWeight: FontWeight.w500,
                            color: AppTheme.errorColor,
                          ),
                        ),
                      if (_error != null) ...[
                        const SizedBox(height: 16),
                        Row(
                          crossAxisAlignment: CrossAxisAlignment.start,
                          children: [
                            const Icon(Icons.error_outline, color: AppTheme.errorColor, size: 20),
                            const SizedBox(width: 8),
                            Expanded(
                              child: Text(
                                _error!,
                                key: const Key('deleteAccountError'),
                                style: FigmaUi.rubik(
                                  fontSize: 15,
                                  fontWeight: FontWeight.w400,
                                  color: AppTheme.textColor,
                                ),
                              ),
                            ),
                          ],
                        ),
                      ],
                      const SizedBox(height: 32),
                      Center(
                        child: NeumorphicPillButton(
                          key: const Key('deleteAccountSubmit'),
                          label: _isDeleting ? l10n.deleteAccountDeleting : l10n.deleteAccountSubmit,
                          leadingIcon: _isDeleting ? null : Icons.delete_outline,
                          height: AppTheme.buttonHeightLarge,
                          expanded: false,
                          loading: _isDeleting,
                          backgroundColor: AppTheme.errorColor,
                          foregroundColor: AppTheme.textColor,
                          onPressed: _isDeleting ? null : _submit,
                        ),
                      ),
                      const SizedBox(height: 12),
                      Center(
                        child: TextButton(
                          onPressed: _isDeleting ? null : _goBack,
                          child: Text(
                            l10n.deleteAccountCancel,
                            style: FigmaUi.rubik(
                              fontSize: 15,
                              fontWeight: FontWeight.w500,
                              color: AppTheme.primaryBlue,
                            ),
                          ),
                        ),
                      ),
                    ],
                  ),
                ),
              ),
            ),
          );
        },
      ),
    );
  }

  Widget _heading(String text) => Text(
        text,
        style: FigmaUi.rubik(fontSize: 18, fontWeight: FontWeight.w600, color: AppTheme.textColor),
      );

  Widget _notice(IconData icon, String text) => Row(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Icon(icon, size: 20, color: AppTheme.primaryBlue),
          const SizedBox(width: 8),
          Expanded(
            child: Text(
              text,
              style: FigmaUi.rubik(fontSize: 15, fontWeight: FontWeight.w500, color: AppTheme.textColor),
            ),
          ),
        ],
      );

  Widget _paragraph(String text) => Text(
        text,
        style: FigmaUi.rubik(fontSize: 15, fontWeight: FontWeight.w400, color: AppTheme.textColorSecondary),
      );
}
