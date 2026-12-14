import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:hdx_mobile/l10n/app_localizations.dart';
import 'package:hdx_mobile/widgets/push_notice.dart';

void main() {
  Future<void> pumpHost(WidgetTester tester, void Function(BuildContext) onTap) {
    return tester.pumpWidget(MaterialApp(
      locale: const Locale('en'),
      supportedLocales: AppLocalizations.supportedLocales,
      localizationsDelegates: AppLocalizations.localizationsDelegates,
      home: Scaffold(
        body: Builder(
          builder: (context) => TextButton(
            onPressed: () => onTap(context),
            child: const Text('go'),
          ),
        ),
      ),
    ));
  }

  testWidgets('shows generic notice with a View action for a whitelisted route', (tester) async {
    String? opened;
    await pumpHost(tester, (context) {
      showPushForegroundNotice(
        ScaffoldMessenger.of(context),
        AppLocalizations.of(context),
        location: '/certificates/c1',
        onView: (l) => opened = l,
      );
    });
    await tester.tap(find.text('go'));
    await tester.pump();
    expect(find.text('You have a new notification'), findsOneWidget);
    await tester.pump(const Duration(milliseconds: 750));
    await tester.tap(find.text('View'));
    await tester.pump();
    expect(opened, '/certificates/c1');
  });

  testWidgets('no action without a whitelisted route', (tester) async {
    await pumpHost(tester, (context) {
      showPushForegroundNotice(
        ScaffoldMessenger.of(context),
        AppLocalizations.of(context),
        onView: (_) {},
      );
    });
    await tester.tap(find.text('go'));
    await tester.pump();
    expect(find.text('You have a new notification'), findsOneWidget);
    expect(find.text('View'), findsNothing);
  });
}
