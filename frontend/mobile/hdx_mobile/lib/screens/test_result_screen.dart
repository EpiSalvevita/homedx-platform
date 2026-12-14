import 'package:flutter/foundation.dart';
import 'package:flutter/material.dart';
import 'package:go_router/go_router.dart';
import '../config/app_theme.dart';
import '../models/user_test_result.dart';
import '../features/cube/cube_service.dart';
import '../utils/test_specialization_mapping.dart';
import '../widgets/demo_no_incubation_banner.dart';
import '../widgets/figma_ui.dart';
import '../widgets/test_result_badge.dart';
import '../widgets/web/adaptive_screen.dart';
import '../l10n/l10n_ext.dart';

/// Full-screen display of a single Cube test result.
class TestResultScreen extends StatelessWidget {
  final String testTypeName;
  final CubeTestResult result;
  final String? testTypeId;
  final DateTime? testDate;

  const TestResultScreen({
    super.key,
    required this.testTypeName,
    required this.result,
    this.testTypeId,
    this.testDate,
  });

  /// Same classifier as the Ergebnisse list ([UserTestResult]), so a pending
  /// test cannot show as "Ausstehend" in the list and "Unbestimmt" on tap.
  UserTestResult get _classified => UserTestResult(
        id: result.testId ?? '',
        result: result.result,
        status: result.status,
        resultData: result.resultData
                ?.map(
                  (row) => {
                    'class': row.resultClass,
                    'name': row.name,
                    'value': row.value,
                    'unit': row.unit,
                  },
                )
                .toList() ??
            const [],
      );

  TestResultKind get _resultKind => _classified.resultKind;

  String get _resultLabel => _classified.resultLabel;

  @override
  Widget build(BuildContext context) {
    final kind = _resultKind;
    final isPositive = kind == TestResultKind.positive;
    final (badgeBg, badgeFg) = TestResultBadge.colorsForKind(kind);
    final badgeIcon = TestResultBadge.iconForKind(kind);
    final badgeIconColor = TestResultBadge.iconColorForKind(kind);
    final when = testDate ?? DateTime.now();

    return AdaptiveScreen(
      title: context.l10n.testResultTitle,
      onBack: () => context.canPop() ? context.pop() : context.go('/results'),
      body: DemoNoIncubationBanner.above(SingleChildScrollView(
        padding: EdgeInsets.fromLTRB(
          kIsWeb ? 32 : AppTheme.screenHorizontalPadding,
          8,
          kIsWeb ? 32 : AppTheme.screenHorizontalPadding,
          24,
        ),
        child: Align(
          alignment: Alignment.topCenter,
          child: ConstrainedBox(
            constraints: const BoxConstraints(maxWidth: 800),
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.stretch,
              children: [
                NeumorphicRaisedCard(
                  height: null,
                  padding: const EdgeInsets.symmetric(horizontal: 22, vertical: 28),
                  child: Column(
                    children: [
                      Container(
                        width: 80,
                        height: 80,
                        decoration: BoxDecoration(
                          color: badgeBg,
                          shape: BoxShape.circle,
                        ),
                        child: Icon(badgeIcon, size: 40, color: badgeIconColor),
                      ),
                      const SizedBox(height: 20),
                      Container(
                        padding: const EdgeInsets.symmetric(horizontal: 16, vertical: 8),
                        decoration: BoxDecoration(
                          color: badgeBg,
                          borderRadius: BorderRadius.circular(AppTheme.resultBadgeRadius),
                          border: kind == TestResultKind.pending
                              ? Border.all(color: AppTheme.primaryBlue, width: 1.5)
                              : null,
                        ),
                        child: Text(
                          _resultLabel,
                          style: FigmaUi.rubik(
                            fontSize: 17,
                            fontWeight: FontWeight.w600,
                            color: badgeFg,
                          ),
                        ),
                      ),
                      const SizedBox(height: 16),
                      Text(
                        testTypeName,
                        textAlign: TextAlign.center,
                        style: FigmaUi.rubik(
                          fontSize: 24,
                          fontWeight: FontWeight.w600,
                          color: AppTheme.textColor,
                        ),
                      ),
                      const SizedBox(height: 8),
                      Text(
                        _formatDate(when),
                        textAlign: TextAlign.center,
                        style: FigmaUi.bodyLight(
                          fontSize: 17,
                          color: AppTheme.textColorSecondary,
                        ),
                      ),
                      if (kind == TestResultKind.pending) ...[
                        const SizedBox(height: 12),
                        Text(
                          context.l10n.testResultPending,
                          textAlign: TextAlign.center,
                          style: FigmaUi.bodyLight(
                            fontSize: 17,
                            color: AppTheme.textColorSecondary,
                          ),
                        ),
                      ],
                    ],
                  ),
                ),
                if (result.resultData != null && result.resultData!.isNotEmpty) ...[
                  const SizedBox(height: 32),
                  Text(
                    context.l10n.testDetailedResults,
                    style: FigmaUi.rubik(
                      fontSize: 20,
                      fontWeight: FontWeight.w600,
                      color: AppTheme.textColor,
                    ),
                  ),
                  const SizedBox(height: 16),
                  ...result.resultData!.map(_buildResultRow),
                ],
                const SizedBox(height: 32),
                if (isPositive) ...[
                  _buildBookSpecialistCta(context),
                  Padding(
                    padding: const EdgeInsets.only(top: 12, bottom: 16),
                    child: Text(
                      context.l10n.testRecommended(TestSpecializationMapping.primarySpecialization(testTypeId)),
                      textAlign: TextAlign.center,
                      style: FigmaUi.bodyLight(fontSize: 17),
                    ),
                  ),
                ],
                if (result.testId != null && result.testId!.isNotEmpty) ...[
                  NeumorphicPillButton(
                    label: context.l10n.testUsabilityQuestionnaire,
                    leadingIcon: Icons.quiz_outlined,
                    height: AppTheme.buttonHeightLarge,
                    backgroundColor: AppTheme.surface,
                    foregroundColor: AppTheme.textColor,
                    onPressed: () {
                      final returnPath = Uri.encodeComponent('/results');
                      context.push(
                        '/questionnaires/C?rapidTestId=${result.testId}&return=$returnPath',
                      );
                    },
                  ),
                  const SizedBox(height: 16),
                ],
                NeumorphicPillButton(
                  label: context.l10n.testBackToResults,
                  leadingIcon: Icons.arrow_back,
                  height: AppTheme.buttonHeightLarge,
                  backgroundColor: isPositive ? AppTheme.surface : AppTheme.primaryBlue,
                  foregroundColor: isPositive ? AppTheme.textColor : Colors.white,
                  onPressed: () => context.canPop() ? context.pop() : context.go('/results'),
                ),
                const SizedBox(height: 16),
                NeumorphicPillButton(
                  label: context.l10n.btGoToHome,
                  leadingIcon: Icons.home_outlined,
                  height: AppTheme.buttonHeightLarge,
                  backgroundColor: AppTheme.accentMint,
                  foregroundColor: AppTheme.onMint,
                  onPressed: () => context.go('/home'),
                ),
              ],
            ),
          ),
        ),
      )),
    );
  }

  Widget _buildBookSpecialistCta(BuildContext context) {
    return NeumorphicPillButton(
      key: const Key('book-specialist-cta'),
      label: context.l10n.testBookSpecialist,
      leadingIcon: Icons.calendar_today_outlined,
      height: AppTheme.buttonHeightLarge,
      backgroundColor: AppTheme.primaryBlue,
      foregroundColor: Colors.white,
      onPressed: () {
        final query = <String, String>{};
        if (testTypeId != null && testTypeId!.isNotEmpty) {
          query['testTypeId'] = testTypeId!;
        }
        if (testTypeName.isNotEmpty) {
          query['testTypeName'] = testTypeName;
        }
        context.push(Uri(path: '/doctors', queryParameters: query).toString());
      },
    );
  }

  Widget _buildResultRow(CubeResultData data) {
    final validityColor = switch (data.validity) {
      0 => AppTheme.successColor,
      1 || 2 => AppTheme.accentBlue,
      3 || 4 => AppTheme.accentCoral,
      _ => AppTheme.textColorSecondary,
    };

    return Padding(
      padding: const EdgeInsets.only(bottom: AppTheme.testResultCardSpacing),
      child: NeumorphicRaisedCard(
        height: null,
        padding: const EdgeInsets.all(22),
        child: Row(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Expanded(
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Text(
                    data.name,
                    style: FigmaUi.rubik(
                      fontSize: 17,
                      fontWeight: FontWeight.w500,
                      color: AppTheme.textColor,
                    ),
                  ),
                  const SizedBox(height: 10),
                  Row(
                    crossAxisAlignment: CrossAxisAlignment.baseline,
                    textBaseline: TextBaseline.alphabetic,
                    children: [
                      Text(
                        data.value,
                        style: FigmaUi.rubik(
                          fontSize: 26,
                          fontWeight: FontWeight.w600,
                          color: AppTheme.primaryBlue,
                        ),
                      ),
                      if (data.unit.isNotEmpty) ...[
                        const SizedBox(width: 8),
                        Text(
                          data.unit,
                          style: FigmaUi.bodyLight(fontSize: 17),
                        ),
                      ],
                    ],
                  ),
                ],
              ),
            ),
            Container(
              padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 6),
              decoration: BoxDecoration(
                color: validityColor.withValues(alpha: 0.18),
                borderRadius: BorderRadius.circular(AppTheme.resultBadgeRadius),
              ),
              child: Text(
                data.validityLabel,
                style: FigmaUi.rubik(
                  fontSize: 14,
                  fontWeight: FontWeight.w600,
                  color: validityColor,
                ),
              ),
            ),
          ],
        ),
      ),
    );
  }

  String _formatDate(DateTime dt) {
    return '${dt.day.toString().padLeft(2, '0')}.'
        '${dt.month.toString().padLeft(2, '0')}.'
        '${dt.year}  '
        '${dt.hour.toString().padLeft(2, '0')}:'
        '${dt.minute.toString().padLeft(2, '0')}';
  }
}
