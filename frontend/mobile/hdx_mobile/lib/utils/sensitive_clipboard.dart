import 'dart:async';

import 'package:flutter/foundation.dart';
import 'package:flutter/services.dart';

/// How long MFA secrets and recovery codes may stay in the clipboard.
const Duration kSensitiveClipboardTtl = Duration(seconds: 60);

Timer? _clearTimer;

/// Copies a secret (TOTP key, otpauth link, recovery codes) and clears the
/// clipboard after [ttl] if it still holds that value. On web the clipboard
/// cannot be read without a permission prompt, so it is overwritten blindly
/// (best effort: browsers only allow it while the page has focus).
///
/// Not done: the Android 13+ "sensitive" clip flag and iOS pasteboard
/// expiry need a platform channel; until then the timed clear is the only
/// protection against clipboard history and other apps.
Future<void> copySensitive(String value, {Duration ttl = kSensitiveClipboardTtl}) async {
  await Clipboard.setData(ClipboardData(text: value));
  _clearTimer?.cancel();
  _clearTimer = Timer(ttl, () async {
    try {
      if (!kIsWeb) {
        final current = await Clipboard.getData(Clipboard.kTextPlain);
        if (current?.text != value) return;
      }
      await Clipboard.setData(const ClipboardData(text: ''));
    } catch (_) {
      // Clipboard not accessible right now: nothing else to do.
    }
  });
}
