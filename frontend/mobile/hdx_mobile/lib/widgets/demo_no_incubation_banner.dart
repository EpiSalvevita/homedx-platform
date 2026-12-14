import 'package:flutter/material.dart';

import '../config/app_theme.dart';
import '../core/constants.dart';
import '../l10n/l10n_ext.dart';

/// Fixed, non-dismissible warning shown on the Cube test progress and
/// result screens when the build skips the cassette incubation timer
/// ([AppConstants.cubeUseTimer] is false, e.g. the NAS no-incubation demo
/// APK). Results from such a build are not clinically valid.
///
/// Release builds always run the timer, so this never shows there.
class DemoNoIncubationBanner extends StatelessWidget {
  const DemoNoIncubationBanner({super.key, this.force = false});

  /// Also show the banner when this screen's own run skips the timer.
  final bool force;

  /// Whether the build runs without the incubation timer.
  static bool get isActive => !AppConstants.cubeUseTimer;

  /// [body] below the banner (when active), filling the remaining height.
  static Widget above(Widget body, {bool force = false}) => Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          DemoNoIncubationBanner(force: force),
          Expanded(child: body),
        ],
      );

  @override
  Widget build(BuildContext context) {
    if (!force && !isActive) return const SizedBox.shrink();
    final text = context.l10n.demoNoIncubationBanner;
    return Semantics(
      container: true,
      liveRegion: true,
      label: text,
      excludeSemantics: true,
      child: Container(
        key: const Key('demo-no-incubation-banner'),
        width: double.infinity,
        color: AppTheme.accentCoral,
        padding: const EdgeInsets.symmetric(
          horizontal: AppTheme.screenHorizontalPadding,
          vertical: 10,
        ),
        child: Row(
          children: [
            const Icon(Icons.warning_amber_rounded, color: AppTheme.navy),
            const SizedBox(width: 12),
            Expanded(
              child: Text(
                text,
                style: const TextStyle(
                  color: AppTheme.navy,
                  fontWeight: FontWeight.w700,
                  fontSize: 15,
                ),
              ),
            ),
          ],
        ),
      ),
    );
  }
}
