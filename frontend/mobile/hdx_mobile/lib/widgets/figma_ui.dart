import 'package:flutter/foundation.dart';
import 'package:flutter/material.dart';
import 'package:google_fonts/google_fonts.dart';
import '../config/app_theme.dart';
import '../l10n/l10n_ext.dart';
import '../utils/app_assets.dart';
import '../utils/profile_field_metrics.dart';
import 'neumorphic_inset.dart';
import 'responsive_layout.dart';

/// Shared UI primitives matching the homeDX Figma "Final" page.
///
/// Implementation is split across `figma/*.dart` parts for navigation;
/// import this library as before: `import '.../widgets/figma_ui.dart'`.

part 'figma/figma_typography.dart';
part 'figma/figma_shell.dart';
part 'figma/figma_info.dart';
part 'figma/figma_fields.dart';
part 'figma/figma_buttons.dart';
part 'figma/figma_auth.dart';
part 'figma/figma_cards.dart';
part 'figma/figma_result_badge.dart';
part 'figma/figma_empty_state.dart';
part 'figma/figma_tabs.dart';

