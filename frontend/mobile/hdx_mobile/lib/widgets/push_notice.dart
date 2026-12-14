import 'package:flutter/material.dart';

import '../l10n/app_localizations.dart';

/// In-app notice for a push received in the foreground. The text is generic
/// (never taken from the payload); [location] is an already whitelisted route.
void showPushForegroundNotice(
  ScaffoldMessengerState messenger,
  AppLocalizations l10n, {
  String? location,
  required void Function(String location) onView,
}) {
  messenger
    ..hideCurrentSnackBar()
    ..showSnackBar(
      SnackBar(
        content: Text(l10n.pushForegroundNotice),
        action: location == null
            ? null
            : SnackBarAction(
                label: l10n.pushForegroundView,
                onPressed: () => onView(location),
              ),
      ),
    );
}
