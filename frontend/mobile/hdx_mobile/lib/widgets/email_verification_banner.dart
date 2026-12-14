import 'package:flutter/material.dart';
import 'package:provider/provider.dart';
import '../config/app_theme.dart';
import '../l10n/l10n_ext.dart';
import '../providers/auth_provider.dart';
import '../services/auth_service.dart';
import 'figma_ui.dart';

/// Dismissible reminder for accounts that have not confirmed their email.
///
/// Shown only when [emailVerified] is explicitly false. Dismissal lasts for the
/// session (kept in [AuthProvider], reset on logout). Resend uses the existing
/// `resend-verification-email` endpoint.
class EmailVerificationBanner extends StatefulWidget {
  final bool? emailVerified;
  final String email;

  const EmailVerificationBanner({
    super.key,
    required this.emailVerified,
    required this.email,
  });

  @override
  State<EmailVerificationBanner> createState() =>
      _EmailVerificationBannerState();
}

class _EmailVerificationBannerState extends State<EmailVerificationBanner> {
  bool _sending = false;
  String? _message;

  Future<void> _resend() async {
    if (_sending || widget.email.trim().isEmpty) return;
    setState(() {
      _sending = true;
      _message = null;
    });
    final result = await context.read<AuthService>().resendVerificationEmail(
      widget.email,
    );
    if (!mounted) return;
    setState(() {
      _sending = false;
      _message = result.success ? result.message : result.error;
    });
  }

  @override
  Widget build(BuildContext context) {
    final dismissed = context.watch<AuthProvider>().emailBannerDismissed;
    if (widget.emailVerified != false || dismissed) {
      return const SizedBox.shrink();
    }

    return Container(
      key: const ValueKey('email-verification-banner'),
      width: double.infinity,
      padding: const EdgeInsets.fromLTRB(16, 12, 4, 12),
      decoration: BoxDecoration(
        color: AppTheme.primaryLight,
        borderRadius: BorderRadius.circular(14),
        border: Border.all(color: AppTheme.primaryBlue.withValues(alpha: 0.25)),
      ),
      child: Row(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          const Padding(
            padding: EdgeInsets.only(top: 2),
            child: Icon(
              Icons.mark_email_unread_outlined,
              color: AppTheme.primaryBlue,
            ),
          ),
          const SizedBox(width: 12),
          Expanded(
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Text(
                  context.l10n.authVerifyBannerTitle,
                  style: FigmaUi.rubik(
                    fontSize: 16,
                    fontWeight: FontWeight.w600,
                    color: AppTheme.textColor,
                  ),
                ),
                const SizedBox(height: 4),
                Text(
                  context.l10n.authVerifyBannerBody,
                  style: FigmaUi.bodyLight(
                    fontSize: 14,
                    color: AppTheme.textColorSecondary,
                  ),
                ),
                if (_message != null) ...[
                  const SizedBox(height: 6),
                  Text(
                    _message!,
                    style: FigmaUi.bodyLight(
                      fontSize: 13,
                      color: AppTheme.textColorSecondary,
                    ),
                  ),
                ],
                if (widget.email.trim().isNotEmpty)
                  TextButton(
                    onPressed: _sending ? null : _resend,
                    style: TextButton.styleFrom(
                      padding: EdgeInsets.zero,
                      foregroundColor: AppTheme.primaryBlue,
                    ),
                    child: Text(
                      _sending
                          ? context.l10n.authSendingEmail
                          : context.l10n.authResendEmail,
                      style: FigmaUi.rubik(
                        fontSize: 15,
                        fontWeight: FontWeight.w500,
                        color: AppTheme.primaryBlue,
                      ),
                    ),
                  ),
              ],
            ),
          ),
          IconButton(
            tooltip: context.l10n.authVerifyBannerDismiss,
            icon: const Icon(Icons.close, color: AppTheme.textColorSecondary),
            onPressed: () => context.read<AuthProvider>().dismissEmailBanner(),
          ),
        ],
      ),
    );
  }
}
