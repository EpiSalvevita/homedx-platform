import 'dart:io';

import 'package:flutter_test/flutter_test.dart';

/// Static guards for the PHI log gate (see lib/core/hdx_log.dart and
/// CubeAnalysisMethodChannel.kt). Limits: these are line-based regex checks,
/// not a parser. They catch the usual ways to bypass the gate (direct calls,
/// tear-offs, logger packages, native Log.* calls) but not, for example, a
/// log call reached through an alias defined in a file that never names a
/// banned identifier, or PHI passed to a Kotlin helper under a variable name
/// the heuristic below does not know.

/// Banned identifiers in lib/ (identifiers, not call shapes, so tear-offs
/// such as forEach(print) are caught too).
final forbidden = <String, RegExp>{
  'debugPrint': RegExp(r'\bdebugPrint\w*\b'),
  'print': RegExp(r'(^|[^.\w])print\b'),
  'stdout/stderr': RegExp(r'\b(stdout|stderr)\b'),
  'dumpErrorToConsole': RegExp(r'\bdumpErrorToConsole\b'),
  'Zone.current.print': RegExp(r'Zone\.current\.print'),
  'logger package': RegExp(r'package:(logger|logging)/'),
  'dart:developer': RegExp(r'''(import|export)\s+['"]dart:developer'''),
  'developer.log': RegExp(r'\bdeveloper\s*\.\s*log\b'),
};

/// Positive (must match) and negative (must not match) samples per rule.
const samples = <String, (List<String>, List<String>)>{
  'debugPrint': (
    ["  debugPrint('x');", '  final f = debugPrint;', '  debugPrintStack();'],
    ['  myDebugPrinter();'],
  ),
  'print': (
    ["  print('x');", '  list.forEach(print);', 'print(x);'],
    ["  debugPrint('x');", '  doc.print();', '  blueprint(x);', '  printer();'],
  ),
  'stdout/stderr': (
    ["  stdout.writeln('x');", '  final s = stderr;'],
    ['  stdoutLike();'],
  ),
  'dumpErrorToConsole': (
    ['  FlutterError.dumpErrorToConsole(d);'],
    ['  FlutterError.presentError(d);'],
  ),
  'Zone.current.print': (
    ["  Zone.current.print('x');"],
    ['  Zone.current.run(f);'],
  ),
  'logger package': (
    ["import 'package:logger/logger.dart';", "import 'package:logging/logging.dart';"],
    ["import 'package:loggerhead/x.dart';"],
  ),
  'dart:developer': (
    ["import 'dart:developer' as developer;", 'export "dart:developer";'],
    ["import 'dart:async';"],
  ),
  'developer.log': (
    ["  developer.log('x');", '  final f = developer.log;'],
    ["  hdxLog('x');"],
  ),
};

/// The only lines in lib/core/hdx_log.dart allowed to match [forbidden],
/// with how often each may appear. Each sits behind the gate (or prints
/// only the error type), see hdx_log.dart.
const hdxLogAllowed = <String, int>{
  "import 'dart:developer' as developer;": 1,
  'developer.log(': 2,
  r"debugPrint('${hdxErrorSummary(context, error, detailed: true)}\n$stackTrace');": 1,
  'debugPrint(hdxErrorSummary(context, error, detailed: false));': 1,
};

bool _isComment(String trimmed) => trimmed.startsWith('//');

List<String> _dartViolations(String path, List<String> lines) {
  final out = <String>[];
  for (var i = 0; i < lines.length; i++) {
    final trimmed = lines[i].trim();
    if (_isComment(trimmed)) continue;
    forbidden.forEach((label, re) {
      if (re.hasMatch(lines[i])) out.add('$path:${i + 1} [$label] $trimmed');
    });
  }
  return out;
}

/// Kotlin: Log.* only inside the helper bodies (exact lines below).
const kotlinLogAllowed = <String>{
  'Log.i(tag, msg)',
  'Log.i(tag, msg())',
  'Log.w(tag, msg)',
  'Log.w(tag, msg, e)',
  r'Log.w(tag, "$msg: ${e.javaClass.simpleName}")',
};
final kotlinLogCall = RegExp(r'\bLog\s*\.\s*[videwa]\w*\s*\(|\bprintln\s*\(|System\s*\.\s*(out|err)\b');

/// Best-effort: identifiers that carry PHI / identifiers in CubeBridge.
/// A cubeTrace(...) or cubeWarn(...) call must not mention them (use
/// cubeTraceDebug { } instead).
final kotlinPhiRef = RegExp(
  r'\.uid\b|resultValueFormatted|resultClass|\.unit\b|\.validity\b|call\.arguments|'
  r'\bd\.name\b|\bit\.name\b|deviceSerial|cfgName|cfgLotNr|\.message\b|assetName|'
  r'configUriStr|configAbsolutePathStr|sourceLabel|\bf\.name\b|getStackTraceString',
);

/// Returns (line, text) of each call to [fn], from the name to the matching
/// closing parenthesis, skipping its declaration.
List<(int, String)> _calls(String src, String fn) {
  final out = <(int, String)>[];
  final re = RegExp('\\b$fn\\s*\\(');
  for (final m in re.allMatches(src)) {
    final before = src.substring(0, m.start);
    if (RegExp(r'fun\s+$').hasMatch(before)) continue;
    var depth = 0;
    var end = m.end - 1;
    for (; end < src.length; end++) {
      final c = src[end];
      if (c == '(') depth++;
      if (c == ')') {
        depth--;
        if (depth == 0) break;
      }
    }
    final line = '\n'.allMatches(before).length + 1;
    out.add((line, src.substring(m.start, end + 1)));
  }
  return out;
}

void main() {
  group('Dart log wiring', () {
    test('every rule matches its positive and none of its negative samples', () {
      expect(samples.keys.toSet(), forbidden.keys.toSet());
      forbidden.forEach((label, re) {
        final (pos, neg) = samples[label]!;
        for (final s in pos) {
          expect(re.hasMatch(s), isTrue, reason: '[$label] should match: $s');
        }
        for (final s in neg) {
          expect(re.hasMatch(s), isFalse, reason: '[$label] should not match: $s');
        }
      });
    });

    test('lib/ uses no logging outside core/hdx_log.dart', () {
      final libDir = Directory('lib');
      expect(libDir.existsSync(), isTrue, reason: 'run from the package root');
      final violations = <String>[];
      for (final entity in libDir.listSync(recursive: true)) {
        if (entity is! File || !entity.path.endsWith('.dart')) continue;
        final path = entity.path.replaceAll(r'\', '/');
        if (path == 'lib/core/hdx_log.dart' || path.startsWith('lib/l10n/')) continue;
        violations.addAll(_dartViolations(path, entity.readAsLinesSync()));
      }
      expect(violations, isEmpty, reason: violations.join('\n'));
    });

    test('hdx_log.dart contains only the allowlisted gated log lines', () {
      final lines = File('lib/core/hdx_log.dart').readAsLinesSync();
      final seen = <String, int>{};
      final violations = <String>[];
      for (var i = 0; i < lines.length; i++) {
        final trimmed = lines[i].trim();
        if (_isComment(trimmed)) continue;
        if (!forbidden.values.any((re) => re.hasMatch(lines[i]))) continue;
        final max = hdxLogAllowed[trimmed];
        seen[trimmed] = (seen[trimmed] ?? 0) + 1;
        if (max == null || seen[trimmed]! > max) {
          violations.add('lib/core/hdx_log.dart:${i + 1} $trimmed');
        }
      }
      expect(violations, isEmpty, reason: violations.join('\n'));
    });
  });

  group('Kotlin log wiring (best effort)', () {
    final ktFiles = Directory('android/app/src/main/kotlin')
        .listSync(recursive: true)
        .whereType<File>()
        .where((f) => f.path.endsWith('.kt'))
        .toList();

    test('Kotlin sources are found', () {
      expect(ktFiles, isNotEmpty);
    });

    test('Log.* / println only inside the log helpers', () {
      final violations = <String>[];
      for (final f in ktFiles) {
        final lines = f.readAsLinesSync();
        for (var i = 0; i < lines.length; i++) {
          final trimmed = lines[i].trim();
          if (_isComment(trimmed) || trimmed.startsWith('*') || trimmed.startsWith('/*')) continue;
          if (!kotlinLogCall.hasMatch(lines[i])) continue;
          if (kotlinLogAllowed.contains(trimmed)) continue;
          violations.add('${f.path}:${i + 1} $trimmed');
        }
      }
      expect(violations, isEmpty, reason: violations.join('\n'));
    });

    test('ungated cubeTrace/cubeWarn calls mention no PHI identifiers', () {
      final violations = <String>[];
      for (final f in ktFiles) {
        final src = f.readAsStringSync();
        for (final fn in ['cubeTrace', 'cubeWarn']) {
          for (final (line, call) in _calls(src, fn)) {
            final m = kotlinPhiRef.firstMatch(call);
            if (m != null) violations.add('${f.path}:$line [$fn: ${m[0]}] $call');
          }
        }
      }
      expect(violations, isEmpty, reason: violations.join('\n'));
    });

    test('the Kotlin heuristics detect known-bad samples', () {
      expect(kotlinLogCall.hasMatch('Log.i("CubeBridge", "x")'), isTrue);
      expect(kotlinLogCall.hasMatch('android.util.Log.e("X", "y", e)'), isTrue);
      expect(kotlinLogCall.hasMatch('println(x)'), isTrue);
      expect(kotlinLogCall.hasMatch('cubeTrace("x")'), isFalse);
      final bad = _calls(
        'cubeTrace("uid=\${m.uid} v=\${r.resultValueFormatted}")\n'
        'cubeTrace("args=\${call.arguments}")\n'
        'cubeTraceDebug { "uid=\${m.uid}" }',
        'cubeTrace',
      );
      expect(bad.length, 2);
      expect(bad.every((c) => kotlinPhiRef.hasMatch(c.$2)), isTrue);
      expect(kotlinPhiRef.hasMatch('cubeTrace("state \${state.name}")'), isFalse);
    });
  });
}
