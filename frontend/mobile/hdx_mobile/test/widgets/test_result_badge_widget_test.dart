import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:hdx_mobile/config/app_theme.dart';
import 'package:hdx_mobile/models/user_test_result.dart';
import 'package:hdx_mobile/widgets/test_result_badge.dart';

/// Renders the shared result badge for every result kind and checks the
/// painted fill, text colour, label and icon (IEC 62366-1 evidence for the
/// regulated result UX change; see CHANGELOG).
void main() {
  final cases = <(UserTestResult, String, Color, Color, IconData)>[
    (const UserTestResult(id: 'p', result: 'POSITIVE'), 'Positiv',
        AppTheme.resultPositiveContainer, AppTheme.onResultPositiveContainer, Icons.error_outline),
    (const UserTestResult(id: 'n', result: 'NEGATIVE'), 'Negativ',
        AppTheme.resultNegativeContainer, AppTheme.onResultNegativeContainer, Icons.check_circle_outline),
    (const UserTestResult(id: 'u', result: 'INCONCLUSIVE'), 'Unbestimmt',
        AppTheme.resultInconclusiveContainer, AppTheme.onResultInconclusiveContainer, Icons.help_outline),
    (const UserTestResult(id: 'i', result: 'INVALID'), 'Ungültig',
        AppTheme.resultInvalidContainer, AppTheme.onResultInvalidContainer, Icons.block),
    (const UserTestResult(id: 'a', status: 'PENDING'), 'Ausstehend',
        AppTheme.resultPendingContainer, AppTheme.onResultPendingContainer, Icons.schedule),
  ];

  Future<BoxDecoration> pumpBadge(WidgetTester tester, UserTestResult r) async {
    await tester.pumpWidget(MaterialApp(
      home: Scaffold(body: Center(child: TestResultBadge(result: r))),
    ));
    final container = tester.widget<Container>(
      find.descendant(of: find.byType(TestResultBadge), matching: find.byType(Container)).first,
    );
    return container.decoration! as BoxDecoration;
  }

  for (final (result, label, fill, text, icon) in cases) {
    testWidgets('badge for "$label" paints its own fill, text colour and icon', (tester) async {
      final decoration = await pumpBadge(tester, result);

      expect(decoration.color, fill);
      expect(find.text(label), findsOneWidget);
      expect(tester.widget<Text>(find.text(label)).style?.color, text);
      expect(find.byIcon(icon), findsOneWidget);
      expect(tester.widget<Icon>(find.byIcon(icon)).color, text);
    });
  }

  testWidgets('rendered fills are pairwise distinct across the five kinds', (tester) async {
    final fills = <Color?>[];
    for (final (result, _, _, _, _) in cases) {
      fills.add((await pumpBadge(tester, result)).color);
    }
    expect(fills.toSet().length, cases.length);
  });

  testWidgets('positive badge does not use errorColor anywhere', (tester) async {
    final decoration = await pumpBadge(tester, const UserTestResult(id: 'p', result: 'POSITIVE'));
    expect(decoration.color, isNot(AppTheme.errorColor));
    expect(tester.widget<Text>(find.text('Positiv')).style?.color, isNot(AppTheme.errorColor));
    expect(tester.widget<Icon>(find.byIcon(Icons.error_outline)).color, isNot(AppTheme.errorColor));
  });

  testWidgets('only the pending badge has an outline', (tester) async {
    for (final (result, label, _, _, _) in cases) {
      final decoration = await pumpBadge(tester, result);
      if (label == 'Ausstehend') {
        expect(decoration.border, isNotNull);
      } else {
        expect(decoration.border, isNull, reason: label);
      }
    }
  });
}
