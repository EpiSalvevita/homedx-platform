import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:hdx_mobile/config/app_theme.dart';
import 'package:hdx_mobile/models/user_test_result.dart';
import 'package:hdx_mobile/widgets/test_result_badge.dart';

void main() {
  test('negative and pending use different badge colors', () {
    final negative = UserTestResult(id: '1', result: 'NEGATIVE');
    final pending = UserTestResult(id: '2');

    final negColors = TestResultBadge.colorsForKind(negative.resultKind);
    final pendingColors = TestResultBadge.colorsForKind(pending.resultKind);

    expect(negative.resultLabel, 'Negativ');
    expect(pending.resultLabel, 'Ausstehend');
    expect(negColors.$1, AppTheme.successColor);
    expect(pendingColors.$1, Colors.white);
    expect(negColors.$1, isNot(pendingColors.$1));
    expect(negColors.$2, isNot(pendingColors.$2));
    expect(negative.resultKind, TestResultKind.negative);
    expect(pending.resultKind, TestResultKind.pending);
  });

  // Previously untested (see docs/regulatory/gap-assessment.md §5): only
  // negative-vs-pending was asserted, leaving positive/invalid/inconclusive
  // badge rendering as unverified regression risk.
  test('positive result maps to the positive badge kind, color, icon, and label', () {
    final positive = UserTestResult(id: '1', result: 'POSITIVE');
    final colors = TestResultBadge.colorsForKind(positive.resultKind);

    expect(positive.resultKind, TestResultKind.positive);
    expect(positive.resultLabel, 'Positiv');
    expect(colors.$1, AppTheme.resultPositiveContainer);
    expect(colors.$2, AppTheme.onResultPositiveContainer);
    expect(TestResultBadge.iconColorForKind(TestResultKind.positive), AppTheme.resultPositive);
    expect(TestResultBadge.iconForKind(TestResultKind.positive), Icons.error_outline);
  });

  test('invalid result maps to the invalid badge kind, color, icon, and label', () {
    final invalid = UserTestResult(id: '1', result: 'INVALID');
    final colors = TestResultBadge.colorsForKind(invalid.resultKind);

    expect(invalid.resultKind, TestResultKind.invalid);
    expect(invalid.resultLabel, 'Ungültig');
    expect(colors.$1, AppTheme.navy.withValues(alpha: 0.08));
    expect(TestResultBadge.iconForKind(TestResultKind.invalid), Icons.block);
  });

  test('PENDING status without a result is Ausstehend, not Unbestimmt', () {
    final pending = UserTestResult(id: '1', status: 'PENDING');
    expect(pending.resultKind, TestResultKind.pending);
    expect(pending.resultLabel, 'Ausstehend');
  });

  test('IN_PROGRESS status without a result is Ausstehend', () {
    final inProgress = UserTestResult(id: '1', status: 'IN_PROGRESS');
    expect(inProgress.resultKind, TestResultKind.pending);
    expect(inProgress.resultLabel, 'Ausstehend');
  });

  test('COMPLETED status without a canonical result is Unbestimmt', () {
    final done = UserTestResult(id: '1', status: 'COMPLETED');
    expect(done.resultKind, TestResultKind.inconclusive);
    expect(done.resultLabel, 'Unbestimmt');
  });

  test('inconclusive result maps to the inconclusive badge kind, color, icon, and label', () {
    final inconclusive = UserTestResult(id: '1', result: 'INCONCLUSIVE');
    final colors = TestResultBadge.colorsForKind(inconclusive.resultKind);

    expect(inconclusive.resultKind, TestResultKind.inconclusive);
    expect(inconclusive.resultLabel, 'Unbestimmt');
    expect(colors.$1, const Color(0xFFE8E0F5));
    expect(TestResultBadge.iconForKind(TestResultKind.inconclusive), Icons.help_outline);
  });

  test(
    'positive and invalid/inconclusive/negative are visually distinguishable by background color',
    () {
      final positive = TestResultBadge.colorsForKind(TestResultKind.positive).$1;
      final invalid = TestResultBadge.colorsForKind(TestResultKind.invalid).$1;
      final inconclusive = TestResultBadge.colorsForKind(TestResultKind.inconclusive).$1;
      final negative = TestResultBadge.colorsForKind(TestResultKind.negative).$1;

      expect(positive, isNot(invalid));
      expect(positive, isNot(inconclusive));
      expect(positive, isNot(negative));
    },
  );

  // Formerly "KNOWN GAP: positive badge and errorColor share the same base hue
  // (accentCoral)" (docs/regulatory/gap-assessment.md §5). Closed by the
  // dedicated result tokens in AppTheme; this pins the separation.
  test('positive result colours are separate from errorColor and not alarm red', () {
    const positive = [
      AppTheme.resultPositive,
      AppTheme.resultPositiveContainer,
      AppTheme.onResultPositiveContainer,
    ];
    for (final c in positive) {
      expect(c, isNot(AppTheme.errorColor));
      expect(c, isNot(AppTheme.accentCoral));
      expect(c, isNot(const Color(0xFFFF6D60))); // old Figma alarm-red fill
    }
    final (bg, fg) = TestResultBadge.colorsForKind(TestResultKind.positive);
    expect(bg, isNot(AppTheme.errorColor));
    expect(fg, isNot(AppTheme.errorColor));
    expect(TestResultBadge.iconColorForKind(TestResultKind.positive), isNot(AppTheme.errorColor));
    expect(AppTheme.resultBadgePositive, AppTheme.resultPositiveContainer);

    // Hue of the accent and fill sits in the amber range, away from red
    // (0°/360°) and from coral errorColor (~3°).
    for (final c in [AppTheme.resultPositive, AppTheme.resultPositiveContainer]) {
      final hue = HSLColor.fromColor(c).hue;
      expect(hue, inInclusiveRange(20, 50), reason: 'hue $hue');
    }
    final errorHue = HSLColor.fromColor(AppTheme.errorColor).hue;
    final posHue = HSLColor.fromColor(AppTheme.resultPositive).hue;
    expect((posHue - errorHue).abs(), greaterThanOrEqualTo(20));
  });

  group('all five result kinds', () {
    final samples = <TestResultKind, UserTestResult>{
      TestResultKind.positive: const UserTestResult(id: 'p', result: 'POSITIVE'),
      TestResultKind.negative: const UserTestResult(id: 'n', result: 'NEGATIVE'),
      TestResultKind.inconclusive: const UserTestResult(id: 'u', result: 'INCONCLUSIVE'),
      TestResultKind.invalid: const UserTestResult(id: 'i', result: 'INVALID'),
      TestResultKind.pending: const UserTestResult(id: 'a', status: 'PENDING'),
    };

    test('samples cover every TestResultKind', () {
      expect(samples.keys.toSet(), TestResultKind.values.toSet());
      for (final e in samples.entries) {
        expect(e.value.resultKind, e.key);
      }
    });

    void expectPairwiseDistinct<T>(String what, Map<TestResultKind, T> byKind) {
      final kinds = byKind.keys.toList();
      for (var i = 0; i < kinds.length; i++) {
        for (var j = i + 1; j < kinds.length; j++) {
          expect(byKind[kinds[i]], isNot(byKind[kinds[j]]),
              reason: '$what of ${kinds[i].name} and ${kinds[j].name} must differ');
        }
      }
    }

    test('have pairwise distinct badge fills', () {
      expectPairwiseDistinct('fill', {
        for (final k in TestResultKind.values) k: TestResultBadge.colorsForKind(k).$1,
      });
    });

    test('have pairwise distinct badge text colours', () {
      expectPairwiseDistinct('text colour', {
        for (final k in TestResultKind.values) k: TestResultBadge.colorsForKind(k).$2,
      });
    });

    test('have pairwise distinct icon colours and icons', () {
      expectPairwiseDistinct('icon colour', {
        for (final k in TestResultKind.values) k: TestResultBadge.iconColorForKind(k),
      });
      expectPairwiseDistinct('icon', {
        for (final k in TestResultKind.values) k: TestResultBadge.iconForKind(k),
      });
    });

    test('have pairwise distinct labels', () {
      final labels = {for (final e in samples.entries) e.key: e.value.resultLabel};
      expect(labels, {
        TestResultKind.positive: 'Positiv',
        TestResultKind.negative: 'Negativ',
        TestResultKind.inconclusive: 'Unbestimmt',
        TestResultKind.invalid: 'Ungültig',
        TestResultKind.pending: 'Ausstehend',
      });
      expectPairwiseDistinct('label', labels);
    });

    // WCAG 2.x contrast: badge text >= 4.5:1 (AA normal text) on its fill;
    // the result icon >= 3:1 (non-text, 1.4.11) on its fill and on the
    // list-row background (AppTheme.background). Fills are composited on
    // white, the card colour they sit on.
    double contrast(Color a, Color b) {
      final la = a.computeLuminance();
      final lb = b.computeLuminance();
      final hi = la > lb ? la : lb;
      final lo = la > lb ? lb : la;
      return (hi + 0.05) / (lo + 0.05);
    }

    Color onWhite(Color c) => Color.alphaBlend(c, Colors.white);

    for (final kind in TestResultKind.values) {
      test('${kind.name}: badge text meets WCAG AA (4.5:1) on its fill', () {
        final (bg, fg) = TestResultBadge.colorsForKind(kind);
        expect(contrast(fg, onWhite(bg)), greaterThanOrEqualTo(4.5));
      });
    }

    test('positive icon meets 3:1 on its fill, on white and on the list background', () {
      final icon = TestResultBadge.iconColorForKind(TestResultKind.positive);
      expect(contrast(icon, AppTheme.resultPositiveContainer), greaterThanOrEqualTo(3));
      expect(contrast(icon, Colors.white), greaterThanOrEqualTo(4.5));
      expect(contrast(icon, AppTheme.background), greaterThanOrEqualTo(3));
    });
  });
}
