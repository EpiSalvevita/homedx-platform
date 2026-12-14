import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:hdx_mobile/l10n/app_localizations.dart';

/// Pins every string changed by the regulated result UX change (IEC 62366-1)
/// in both locales, so any later edit is a deliberate, reviewed change.
/// The before/after table is in CHANGELOG.md (Unreleased).
void main() {
  final de = lookupAppLocalizations(const Locale('de'));
  final en = lookupAppLocalizations(const Locale('en'));

  test('specialty line on the result screen is non-directive', () {
    expect(de.testRecommended('Rheumatologie'),
        'Fachrichtung für diesen Testtyp: Rheumatologie');
    expect(en.testRecommended('Rheumatology'),
        'Specialty for this test type: Rheumatology');
  });

  test('doctor list headline and body are non-directive', () {
    expect(de.docRecommendedSpecialists('Rheumatologie'), 'Fachärzte für Rheumatologie');
    expect(en.docRecommendedSpecialists('Rheumatology'), 'Specialists in Rheumatology');
    expect(
      de.docBasedOnTest('RheumaCheck', 'Rheumatologie'),
      'Angezeigt werden Fachärzte für Rheumatologie. '
      'Diese Fachrichtung ist dem Test RheumaCheck zugeordnet.',
    );
    expect(
      en.docBasedOnTest('RheumaCheck', 'Rheumatology'),
      'Showing specialists in Rheumatology. This specialty is assigned to RheumaCheck.',
    );
    expect(de.docBasedOnTestGeneric('Rheumatologie'), 'Angezeigt werden Fachärzte für Rheumatologie.');
    expect(en.docBasedOnTestGeneric('Rheumatology'), 'Showing specialists in Rheumatology.');
    expect(de.docTestFallback, 'Ihren Test');
    expect(en.docTestFallback, 'your test');
  });

  test('pre-consent result label', () {
    expect(de.testCubeResultLabel, 'Cube-Ergebnis');
    expect(en.testCubeResultLabel, 'Cube result');
  });

  test('no directive or validity wording remains in the changed strings', () {
    final changed = [
      de.testRecommended('X'),
      de.docRecommendedSpecialists('X'),
      de.docBasedOnTest('T', 'X'),
      de.docBasedOnTestGeneric('X'),
      en.docBasedOnTestGeneric('X'),
      en.testRecommended('X'),
      en.docRecommendedSpecialists('X'),
      en.docBasedOnTest('T', 'X'),
    ];
    for (final s in changed) {
      final lower = s.toLowerCase();
      for (final word in ['empfohl', 'empfehl', 'recommend', 'positiv', 'gültig', 'valid']) {
        expect(lower.contains(word), isFalse, reason: '"$s" contains "$word"');
      }
    }
  });
}
