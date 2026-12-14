import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:hdx_mobile/l10n/app_localizations.dart';
import 'package:hdx_mobile/utils/payment_status_labels.dart';

void main() {
  final de = lookupAppLocalizations(const Locale('de'));
  final en = lookupAppLocalizations(const Locale('en'));

  group('paymentStatusLabel', () {
    test('refunded and partially refunded are labelled in DE and EN', () {
      expect(paymentStatusLabel(de, 'REFUNDED'), 'Erstattet');
      expect(paymentStatusLabel(en, 'REFUNDED'), 'Refunded');
      expect(paymentStatusLabel(de, 'PARTIALLY_REFUNDED'), 'Teilweise erstattet');
      expect(paymentStatusLabel(en, 'PARTIALLY_REFUNDED'), 'Partially refunded');
    });

    test('existing statuses keep their labels', () {
      expect(paymentStatusLabel(en, 'COMPLETED'), en.statusCompleted);
      expect(paymentStatusLabel(en, 'pending'), en.statusPending);
      expect(paymentStatusLabel(en, ''), en.statusUnknown);
      expect(paymentStatusLabel(en, 'SOMETHING_NEW'), 'SOMETHING_NEW');
    });
  });

  test('partially refunded uses the refunded badge colors', () {
    expect(paymentStatusColors('PARTIALLY_REFUNDED'), paymentStatusColors('REFUNDED'));
  });

  group('paymentRefundedAmount', () {
    test('prefers refundedAmountCents', () {
      expect(paymentRefundedAmount({'refundedAmountCents': 1000, 'refundedAmount': 99}), 10.0);
    });

    test('falls back to refundedAmount, then 0', () {
      expect(paymentRefundedAmount({'refundedAmount': 4.5}), 4.5);
      expect(paymentRefundedAmount({}), 0);
    });
  });

  group('isPaymentCompletedStatus', () {
    test('only COMPLETED counts as success; PENDING stays pending', () {
      expect(isPaymentCompletedStatus('COMPLETED'), isTrue);
      expect(isPaymentCompletedStatus('PENDING'), isFalse);
      expect(isPaymentCompletedStatus('FAILED'), isFalse);
      expect(isPaymentCompletedStatus(null), isFalse);
    });

    test('processing messages exist in DE and EN', () {
      expect(de.paypalProcessing, isNotEmpty);
      expect(en.paypalProcessing, contains('processed'));
      expect(de.paypalStillProcessing, isNotEmpty);
      expect(en.paypalStillProcessing, contains('still being processed'));
    });
  });
}
