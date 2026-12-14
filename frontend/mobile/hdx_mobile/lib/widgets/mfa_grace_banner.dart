import 'package:flutter/material.dart';
import 'package:go_router/go_router.dart';
import 'package:provider/provider.dart';
import '../config/app_theme.dart';
import '../l10n/l10n_ext.dart';
import '../services/auth_service.dart';
import 'figma_ui.dart';

/// Rollout grace period: eligible accounts (doctors) whose role is not yet in
/// MFA_REQUIRED_ROLES are reminded to set up two-factor sign-in. Hidden once
/// MFA is enabled, when it is already enforced (then login requires it), or
/// when the status cannot be loaded. Dismissal lasts for this screen visit.
class MfaGraceBanner extends StatefulWidget {
  const MfaGraceBanner({super.key});

  @override
  State<MfaGraceBanner> createState() => _MfaGraceBannerState();
}

class _MfaGraceBannerState extends State<MfaGraceBanner> {
  MfaStatus? _status;
  bool _dismissed = false;

  @override
  void initState() {
    super.initState();
    context.read<AuthService>().getMfaStatus().then((status) {
      if (mounted) setState(() => _status = status);
    });
  }

  @override
  Widget build(BuildContext context) {
    final status = _status;
    if (_dismissed || status == null || !status.eligible || status.enabled || status.required) {
      return const SizedBox.shrink();
    }
    return Padding(
      padding: const EdgeInsets.only(bottom: 16),
      child: Container(
        key: const ValueKey('mfa-grace-banner'),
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
              child: Icon(Icons.verified_user_outlined, color: AppTheme.primaryBlue),
            ),
            const SizedBox(width: 12),
            Expanded(
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Text(
                    context.l10n.mfaGraceBannerTitle,
                    style: FigmaUi.rubik(fontSize: 16, fontWeight: FontWeight.w600, color: AppTheme.textColor),
                  ),
                  const SizedBox(height: 4),
                  Text(
                    context.l10n.mfaGraceBannerBody,
                    style: FigmaUi.bodyLight(fontSize: 14, color: AppTheme.textColorSecondary),
                  ),
                  TextButton(
                    onPressed: () => context.go('/security/mfa'),
                    style: TextButton.styleFrom(padding: EdgeInsets.zero, foregroundColor: AppTheme.primaryBlue),
                    child: Text(
                      context.l10n.mfaGraceBannerAction,
                      style: FigmaUi.rubik(fontSize: 15, fontWeight: FontWeight.w500, color: AppTheme.primaryBlue),
                    ),
                  ),
                ],
              ),
            ),
            IconButton(
              tooltip: context.l10n.mfaGraceBannerDismiss,
              icon: const Icon(Icons.close, color: AppTheme.textColorSecondary),
              onPressed: () => setState(() => _dismissed = true),
            ),
          ],
        ),
      ),
    );
  }
}
