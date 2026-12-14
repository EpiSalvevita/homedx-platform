import 'package:flutter_test/flutter_test.dart';
import 'package:hdx_mobile/models/user_test_result.dart';

/// Pins the UserTestResult label and kind mapping used by the Ergebnisse list
/// and detail. This is result display logic (regulated surface): if any
/// expectation here changes, that is a deliberate, reviewed change, not a
/// refactor. Values are synthetic.
void main() {
  // (result, status, resultData class) -> (label, kind)
  final cases = <(String?, String?, String?, String, TestResultKind)>[
    // Canonical results win over status.
    ('POSITIVE', 'COMPLETED', null, 'Positiv', TestResultKind.positive),
    ('NEGATIVE', 'COMPLETED', null, 'Negativ', TestResultKind.negative),
    ('INCONCLUSIVE', 'COMPLETED', null, 'Unbestimmt', TestResultKind.inconclusive),
    ('INVALID', 'COMPLETED', null, 'Ungültig', TestResultKind.invalid),
    ('POSITIVE', 'PENDING', null, 'Positiv', TestResultKind.positive),
    ('NEGATIVE', 'FAILED', null, 'Negativ', TestResultKind.negative),
    ('INVALID', null, null, 'Ungültig', TestResultKind.invalid),
    // Prefix and case handling.
    ('POS', 'COMPLETED', null, 'Positiv', TestResultKind.positive),
    ('neg', 'COMPLETED', null, 'Negativ', TestResultKind.negative),
    (' positive ', 'COMPLETED', null, 'Positiv', TestResultKind.positive),
    // Unknown result string: falls back to status.
    ('UNKNOWN', 'COMPLETED', null, 'Unbestimmt', TestResultKind.inconclusive),
    ('UNKNOWN', 'PENDING', null, 'Ausstehend', TestResultKind.pending),
    // No result: status decides between pending and inconclusive.
    (null, 'PENDING', null, 'Ausstehend', TestResultKind.pending),
    (null, 'IN_PROGRESS', null, 'Ausstehend', TestResultKind.pending),
    (null, null, null, 'Ausstehend', TestResultKind.pending),
    (null, '', null, 'Ausstehend', TestResultKind.pending),
    (null, 'COMPLETED', null, 'Unbestimmt', TestResultKind.inconclusive),
    (null, 'FAILED', null, 'Unbestimmt', TestResultKind.inconclusive),
    ('', 'COMPLETED', null, 'Unbestimmt', TestResultKind.inconclusive),
    // No result: Cube resultData class is used.
    (null, 'COMPLETED', 'POSITIVE', 'Positiv', TestResultKind.positive),
    (null, 'COMPLETED', 'NEGATIVE', 'Negativ', TestResultKind.negative),
    (null, 'COMPLETED', 'INCONCLUSIVE', 'Unbestimmt', TestResultKind.inconclusive),
    (null, 'COMPLETED', 'INVALID', 'Ungültig', TestResultKind.invalid),
    (null, 'PENDING', 'pos', 'Positiv', TestResultKind.positive),
    (null, 'COMPLETED', 'OTHER', 'Unbestimmt', TestResultKind.inconclusive),
    (null, 'PENDING', 'OTHER', 'Ausstehend', TestResultKind.pending),
    // Result column wins over resultData class.
    ('NEGATIVE', 'COMPLETED', 'POSITIVE', 'Negativ', TestResultKind.negative),
  ];

  for (final (result, status, cls, label, kind) in cases) {
    test('result=$result status=$status class=$cls -> $label / $kind', () {
      final item = UserTestResult(
        id: 'synthetic',
        result: result,
        status: status,
        resultData: cls == null ? const [] : [{'class': cls}],
      );
      expect(item.resultLabel, label);
      expect(item.resultKind, kind);
      expect(item.isPositive, kind == TestResultKind.positive);
    });
  }

  test('get-test-history item JSON parses to the same labels as get-last-test', () {
    // Identical shape from both endpoints (see backend e2e test-history).
    final json = {
      'id': 'hist-1',
      'testTypeId': 'crp',
      'result': null,
      'status': 'PENDING',
      'testDate': DateTime.utc(2026, 6, 1, 10).millisecondsSinceEpoch,
      'resultData': [
        {'name': 'CRP', 'value': '1', 'unit': 'mg/L', 'class': 'NEGATIVE'},
      ],
    };
    final item = UserTestResult.fromJson(json);
    expect(item.resultLabel, 'Negativ');
    expect(item.resultKind, TestResultKind.negative);
    expect(item.testDate, DateTime.fromMillisecondsSinceEpoch(json['testDate'] as int));
  });
}
