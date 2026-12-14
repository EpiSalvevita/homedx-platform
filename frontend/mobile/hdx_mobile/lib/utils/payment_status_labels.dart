import 'package:flutter/material.dart';

import '../config/app_theme.dart';
import '../l10n/app_localizations.dart';

/// Localized label for a backend `PaymentStatus` wire value. Shared by the
/// payment history list and the payment detail screen.
String paymentStatusLabel(AppLocalizations l10n, String status) {
  switch (status.toUpperCase()) {
    case 'COMPLETED':
      return l10n.statusCompleted;
    case 'PENDING':
      return l10n.statusPending;
    case 'FAILED':
      return l10n.statusFailed;
    case 'REFUNDED':
      return l10n.statusRefunded;
    case 'PARTIALLY_REFUNDED':
      return l10n.statusPartiallyRefunded;
    case 'CANCELLED':
      return l10n.statusCancelled;
    default:
      return status.isEmpty ? l10n.statusUnknown : status;
  }
}

/// Badge (background, foreground) colors for a payment status.
(Color, Color) paymentStatusColors(String status) {
  switch (status.toUpperCase()) {
    case 'COMPLETED':
      return (AppTheme.successColor, AppTheme.navy);
    case 'PENDING':
      return (AppTheme.primaryLight, AppTheme.primaryBlue);
    case 'FAILED':
    case 'CANCELLED':
      return (AppTheme.accentCoral.withValues(alpha: 0.55), AppTheme.navy);
    case 'REFUNDED':
    case 'PARTIALLY_REFUNDED':
      return (const Color(0xFFE8E0F5), const Color(0xFF5B4B8A));
    default:
      return (AppTheme.navy.withValues(alpha: 0.08), AppTheme.textColorSecondary);
  }
}

/// Refunded amount in major units from a payment map, or 0 when absent.
double paymentRefundedAmount(Map<String, dynamic> payment) {
  final cents = payment['refundedAmountCents'];
  if (cents is num) return cents / 100;
  final amount = payment['refundedAmount'];
  if (amount is num) return amount.toDouble();
  return 0;
}

/// true only for a confirmed payment. PENDING (for example a PayPal capture
/// under review) is never shown as a success.
bool isPaymentCompletedStatus(String? status) => status == 'COMPLETED';
