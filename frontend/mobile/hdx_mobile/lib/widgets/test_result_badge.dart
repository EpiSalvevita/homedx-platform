import 'package:flutter/material.dart';
import '../config/app_theme.dart';
import '../models/user_test_result.dart';
import 'figma_ui.dart';

/// Pill badge for test results — same palette logic as [AppointmentStatusBadge].
class TestResultBadge extends StatelessWidget {
  final UserTestResult result;

  const TestResultBadge({
    super.key,
    required this.result,
    this.showIcon = true,
    this.wrapLabel = false,
  });

  /// When true, the label may wrap onto more lines instead of overflowing.
  /// Only for parents that give the badge a bounded width (for example a
  /// Wrap or Column); inside an unbounded Row it must stay false.
  final bool wrapLabel;

  /// When false, the leading status icon is hidden (use where an adjacent icon
  /// already conveys the status, to avoid duplication).
  final bool showIcon;

  @override
  Widget build(BuildContext context) {
    final kind = result.resultKind;
    final (background, foreground) = colorsForKind(kind);

    return Container(
      padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 6),
      decoration: BoxDecoration(
        color: background,
        borderRadius: BorderRadius.circular(AppTheme.resultBadgeRadius),
        border: kind == TestResultKind.pending
            ? Border.all(color: AppTheme.resultPending, width: 1.5)
            : null,
      ),
      child: Row(
        mainAxisSize: MainAxisSize.min,
        children: [
          if (showIcon) ...[
            Icon(iconForKind(kind), size: 16, color: foreground),
            const SizedBox(width: 6),
          ],
          if (wrapLabel)
            Flexible(child: _label(foreground))
          else
            _label(foreground),
        ],
      ),
    );
  }

  Widget _label(Color foreground) => Text(
        result.resultLabel,
        style: FigmaUi.rubik(
          fontSize: 14,
          fontWeight: FontWeight.w600,
          color: foreground,
        ),
      );

  /// Badge fill and text colour per result kind. Uses the dedicated result
  /// tokens in [AppTheme]; POSITIVE never uses [AppTheme.errorColor].
  static (Color background, Color foreground) colorsForKind(TestResultKind kind) {
    switch (kind) {
      case TestResultKind.positive:
        return (AppTheme.resultPositiveContainer, AppTheme.onResultPositiveContainer);
      case TestResultKind.negative:
        return (AppTheme.resultNegativeContainer, AppTheme.onResultNegativeContainer);
      case TestResultKind.pending:
        return (AppTheme.resultPendingContainer, AppTheme.onResultPendingContainer);
      case TestResultKind.inconclusive:
        return (AppTheme.resultInconclusiveContainer, AppTheme.onResultInconclusiveContainer);
      case TestResultKind.invalid:
        return (AppTheme.resultInvalidContainer, AppTheme.onResultInvalidContainer);
    }
  }

  static IconData iconForKind(TestResultKind kind) {
    switch (kind) {
      case TestResultKind.positive:
        return Icons.error_outline;
      case TestResultKind.negative:
        return Icons.check_circle_outline;
      case TestResultKind.pending:
        return Icons.schedule;
      case TestResultKind.inconclusive:
        return Icons.help_outline;
      case TestResultKind.invalid:
        return Icons.block;
    }
  }

  static Color iconColorForKind(TestResultKind kind) {
    switch (kind) {
      case TestResultKind.positive:
        return AppTheme.resultPositive;
      case TestResultKind.negative:
        return AppTheme.resultNegative;
      case TestResultKind.pending:
        return AppTheme.resultPending;
      case TestResultKind.inconclusive:
        return AppTheme.resultInconclusive;
      case TestResultKind.invalid:
        return AppTheme.resultInvalid;
    }
  }
}
