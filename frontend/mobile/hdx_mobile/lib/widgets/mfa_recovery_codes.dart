import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import '../config/app_theme.dart';
import '../l10n/l10n_ext.dart';
import 'figma_ui.dart';

/// One-time display of MFA recovery codes. Continue stays disabled until the
/// user confirms the codes were stored (they are never shown again).
class MfaRecoveryCodesView extends StatefulWidget {
  final List<String> codes;
  final Future<void> Function() onContinue;

  const MfaRecoveryCodesView({super.key, required this.codes, required this.onContinue});

  @override
  State<MfaRecoveryCodesView> createState() => _MfaRecoveryCodesViewState();
}

class _MfaRecoveryCodesViewState extends State<MfaRecoveryCodesView> {
  bool _acknowledged = false;
  bool _busy = false;

  Future<void> _copyAll() async {
    await Clipboard.setData(ClipboardData(text: widget.codes.join('\n')));
    if (!mounted) return;
    ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text(context.l10n.mfaCopied)));
  }

  @override
  Widget build(BuildContext context) {
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        Text(
          context.l10n.mfaRecoveryTitle,
          style: FigmaUi.rubik(fontSize: 24, fontWeight: FontWeight.w600, color: AppTheme.textColor),
        ),
        const SizedBox(height: 10),
        Text(
          context.l10n.mfaRecoveryBody,
          style: FigmaUi.bodyLight(fontSize: 16, color: AppTheme.textColorSecondary),
        ),
        const SizedBox(height: 20),
        Container(
          key: const ValueKey('mfa-recovery-codes'),
          padding: const EdgeInsets.all(16),
          decoration: BoxDecoration(
            color: AppTheme.cardColor,
            borderRadius: BorderRadius.circular(14),
            border: Border.all(color: AppTheme.primaryBlue.withValues(alpha: 0.25)),
          ),
          child: SelectableText(
            widget.codes.join('\n'),
            style: FigmaUi.rubik(
              fontSize: 17,
              fontWeight: FontWeight.w500,
              color: AppTheme.textColor,
              height: 1.6,
            ).copyWith(fontFamily: 'monospace', letterSpacing: 1.5),
          ),
        ),
        const SizedBox(height: 8),
        Align(
          alignment: Alignment.centerLeft,
          child: TextButton.icon(
            onPressed: _copyAll,
            icon: const Icon(Icons.copy, color: AppTheme.primaryBlue),
            label: Text(
              context.l10n.mfaRecoveryCopyAll,
              style: FigmaUi.rubik(fontSize: 15, fontWeight: FontWeight.w500, color: AppTheme.primaryBlue),
            ),
          ),
        ),
        CheckboxListTile(
          key: const ValueKey('mfa-recovery-ack'),
          contentPadding: EdgeInsets.zero,
          controlAffinity: ListTileControlAffinity.leading,
          activeColor: AppTheme.primaryBlue,
          value: _acknowledged,
          onChanged: (v) => setState(() => _acknowledged = v ?? false),
          title: Text(
            context.l10n.mfaRecoveryAcknowledge,
            style: FigmaUi.rubik(fontSize: 15, fontWeight: FontWeight.w400, color: AppTheme.textColor),
          ),
        ),
        const SizedBox(height: 16),
        NeumorphicPillButton(
          key: const ValueKey('mfa-recovery-continue'),
          label: context.l10n.mfaRecoveryContinue,
          loading: _busy,
          onPressed: !_acknowledged || _busy
              ? null
              : () async {
                  setState(() => _busy = true);
                  try {
                    await widget.onContinue();
                  } finally {
                    if (mounted) setState(() => _busy = false);
                  }
                },
        ),
      ],
    );
  }
}
