import 'dart:io';

import 'package:flutter_test/flutter_test.dart';

/// Guards the PHI log gate wiring: every log call in `lib/` must go through
/// `lib/core/hdx_log.dart` (`hdxLog` / `hdxLogError`), which never logs in
/// release builds. A direct `developer.log`, `debugPrint`, `print` or
/// stdout/stderr write elsewhere would bypass that gate.
void main() {
  const allowlist = {'lib/core/hdx_log.dart'};
  final forbidden = <String, RegExp>{
    'dart:developer import': RegExp(r'''import\s+['"]dart:developer['"]'''),
    'developer.log': RegExp(r'\bdeveloper\s*\.\s*log\s*\('),
    'debugPrint': RegExp(r'\bdebugPrint\s*\('),
    'print': RegExp(r'(^|[^A-Za-z0-9_.])print\s*\('),
    'stdout/stderr': RegExp(r'\b(stdout|stderr)\s*\.\s*write'),
  };

  test('lib/ logs only through the gated helpers in core/hdx_log.dart', () {
    final libDir = Directory('lib');
    expect(libDir.existsSync(), isTrue, reason: 'run from the package root');
    final violations = <String>[];
    for (final entity in libDir.listSync(recursive: true)) {
      if (entity is! File || !entity.path.endsWith('.dart')) continue;
      final path = entity.path.replaceAll(r'\', '/');
      if (allowlist.contains(path) || path.startsWith('lib/l10n/')) continue;
      final lines = entity.readAsLinesSync();
      for (var i = 0; i < lines.length; i++) {
        final line = lines[i];
        final trimmed = line.trimLeft();
        if (trimmed.startsWith('//')) continue;
        forbidden.forEach((label, re) {
          if (re.hasMatch(line)) violations.add('$path:${i + 1} [$label] $trimmed');
        });
      }
    }
    expect(violations, isEmpty, reason: violations.join('\n'));
  });

  test('the wiring check itself detects a bypass', () {
    final re = RegExp(r'\bdebugPrint\s*\(');
    expect(re.hasMatch("  debugPrint('x');"), isTrue);
    final p = RegExp(r'(^|[^A-Za-z0-9_.])print\s*\(');
    expect(p.hasMatch("  print('x');"), isTrue);
    expect(p.hasMatch("  debugPrint('x');"), isFalse);
  });
}
