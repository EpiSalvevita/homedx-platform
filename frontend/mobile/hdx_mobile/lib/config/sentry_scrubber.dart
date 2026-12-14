import 'package:sentry_flutter/sentry_flutter.dart';

/// PHI scrubber for error tracking (Sentry / GlitchTip): ALLOWLIST based.
///
/// Events and breadcrumbs are rebuilt from scratch: only fields listed here
/// survive; everything else (extra, request body/cookies/headers/query, user,
/// non-listed contexts and tags such as flutter_error_details, frame
/// variables, mechanism data, fingerprints, free-text and console breadcrumbs)
/// is dropped. Exception messages are redacted unless they are a known static
/// message; exception types must look like class names; URL path segments
/// outside a static route-word list become ':x'. Both hooks fail CLOSED: on any
/// error the event or breadcrumb is dropped. Native crash/ANR reporting is
/// disabled (see sentry_init.dart) because native events bypass these hooks.

const String redacted = '[Filtered]';

final RegExp _uuid = RegExp(r'^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$', caseSensitive: false);
final RegExp _cuid = RegExp(r'^c[a-z0-9]{24}$', caseSensitive: false);
final RegExp _digits = RegExp(r'^\d{4,}$');
final RegExp _longHex = RegExp(r'^[0-9a-f]{16,}$', caseSensitive: false);
final RegExp _typeName = RegExp(r'^[A-Za-z_$][A-Za-z0-9_$.]{0,80}$');

/// Known route words (API endpoints, app routes, probes). Every other URL path segment becomes ':x'.
const Set<String> _routeWords = {'gg-homedx-json', 'gg-api', 'v1', 'health', 'ready', 'api', 'envelope', 'store', 'security', 'add-identification-photo', 'add-rapid-test-photo', 'add-rapid-test-video', 'add-test', 'book-appointment', 'cancel-appointment', 'capture-paypal-order', 'confirm-stripe-payment', 'create-payment', 'create-paypal-order', 'create-stripe-payment-intent', 'export-questionnaire-submissions', 'finalize-test-submission', 'get-appointment', 'get-be-status-flags', 'get-certificate', 'get-certificate-pdf', 'get-doctor-availability', 'get-doctor-slots', 'get-doctors', 'get-last-test', 'get-legal-page', 'get-payment', 'get-payment-amount', 'get-questionnaire-definition', 'get-questionnaire-modules', 'get-questionnaire-submission', 'get-test-type-list', 'get-unread-notification-count', 'get-user-data', 'get-video-call-token', 'init-authentication', 'list-appointments', 'list-certificates', 'list-notifications', 'list-payments', 'login', 'mark-all-notifications-read', 'mark-notification-read', 'paypal', 'register-account', 'register-push-token', 'request-password-reset', 'resend-verification-email', 'reset-password', 'save-questionnaire-draft', 'set-doctor-availability', 'stripe', 'submit-cube-data', 'submit-questionnaire', 'unset-authentication', 'update-payment', 'update-user-data', 'verify-email', 'about', 'appointments', 'call', 'bluetooth', 'scan', 'certificates', 'doctor', 'dashboard', 'availability', 'questionnaires', 'doctors', 'appointment', 'forgot-password', 'home', 'legal', 'notifications', 'payments', 'profile', 'results', 'shop', 'signup', 'confirmation', 'tests', 'bluetooth-check', 'submission', 'cart', 'checkout', 'detail', 'done', 'product', 'webhooks'};

/// Exception types whose message is static (no interpolated data) and may be sent verbatim.
const Map<String, List<String>> _staticMessages = {};

const Set<String> _allowedTags = {
  'environment', 'release', 'level', 'handled', 'runtime', 'runtime.name', 'os.name', 'mechanism',
};
const Set<String> _httpMethods = {'GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS'};
const Set<String> _allowedCrumbCategories = {'navigation', 'http'};

bool _isIdSegment(String s) =>
    _uuid.hasMatch(s) || _cuid.hasMatch(s) || _digits.hasMatch(s) || _longHex.hasMatch(s);

String _decodeSafe(String s) {
  try {
    return Uri.decodeComponent(s);
  } catch (_) {
    return s;
  }
}

/// Replaces ID-like segments of a file path (stack frame file names) with ':id'.
String scrubPath(String path) => path
    .split('/')
    .map((s) => s.isNotEmpty && _isIdSegment(_decodeSafe(s)) ? ':id' : s)
    .join('/');

/// URL path: every segment not in the static route-word list becomes ':x'.
String scrubUrlPath(String path) =>
    path.split('/').map((s) => s.isEmpty || _routeWords.contains(s) ? s : ':x').join('/');

/// URL without query/fragment/userinfo. The host is kept only when a "scheme://" is present; anything else
/// (relative paths, tokens, "tel:...") is treated as a path whose segments must be known route words.
String? scrubUrl(Object? url) {
  if (url is! String) return null;
  final noQuery = url.split(RegExp(r'[?#]')).first;
  final m = RegExp(r'^([a-zA-Z][a-zA-Z0-9+.-]*://)([^/]*)(/.*)?$').firstMatch(noQuery);
  if (m == null) return scrubUrlPath(noQuery);
  final host = (m.group(2) ?? '').replaceFirst(RegExp(r'^.*@'), '');
  return '${m.group(1)}${_safeStr(host, _hostChars) ?? redacted}${scrubUrlPath(m.group(3) ?? '')}';
}

final RegExp _hostChars = RegExp(r'^[A-Za-z0-9.:\[\]-]{1,100}$');
final RegExp _valueChars = RegExp(r'^[A-Za-z0-9._@+:/ -]{1,100}$');
final RegExp _symbolChars = RegExp(r'^[A-Za-z0-9_$.<>:@ -]{1,120}$');

/// Returns [v] only if it is a string matching [re] (default: plain value characters, max 100), else null.
String? _safeStr(Object? v, [RegExp? re]) => v is String && (re ?? _valueChars).hasMatch(v) ? v : null;

/// Transaction/route names: path-like tokens are scrubbed like URLs.
String? scrubTransactionName(Object? name) {
  if (name is! String) return null;
  final out = name
      .split(RegExp(r'(\s+)'))
      .map((tok) => _httpMethods.contains(tok) ? tok : (scrubUrl(tok) ?? redacted))
      .join(' ');
  return out.length > 200 ? out.substring(0, 200) : out;
}

Map<String, dynamic>? _pick(Object? src, List<String> keys) {
  if (src is! Map) return null;
  final out = <String, dynamic>{};
  for (final k in keys) {
    final v = src[k];
    if (v is String) {
      if (_valueChars.hasMatch(v)) out[k] = v;
    } else if (v is num || v is bool) {
      out[k] = v;
    }
  }
  return out.isEmpty ? null : out;
}

Map<String, dynamic>? _scrubFrame(Object? f) {
  final out = _pick(f, ['filename', 'function', 'module', 'lineno', 'colno', 'in_app', 'package', 'platform']);
  if (out == null) return null;
  if (out['filename'] is String) out['filename'] = scrubPath(out['filename'] as String);
  for (final k in const ['function', 'module']) {
    final raw = (f as Map)[k];
    if (raw is String) {
      if (_symbolChars.hasMatch(raw)) {
        out[k] = raw;
      } else {
        out.remove(k);
      }
    }
  }
  return out; // vars, context lines, abs_path dropped
}

Map<String, dynamic>? _scrubException(Object? ex) {
  final values = ex is List ? ex : (ex is Map ? ex['values'] : null);
  if (values is! List) return null;
  return {
    'values': [
      for (final v in values.whereType<Map>())
        () {
          final out = <String, dynamic>{};
          // type: class name only if it looks like one; value: redacted unless a known static message.
          // Chained errors (cause, aggregate members) are separate values and get the same treatment.
          final type = v['type'];
          out['type'] = type is String && _typeName.hasMatch(type) ? type : redacted;
          final value = v['value'];
          out['value'] = type is String && value is String && (_staticMessages[type]?.contains(value) ?? false)
              ? value
              : redacted;
          final mech = _pick(v['mechanism'], ['type', 'handled', 'synthetic']);
          if (mech != null) out['mechanism'] = mech; // mechanism.data dropped
          final st = v['stacktrace'];
          if (st is Map && st['frames'] is List) {
            out['stacktrace'] = {
              'frames': [
                for (final f in st['frames'] as List) ?_scrubFrame(f),
              ],
            };
          }
          return out;
        }(),
    ],
  };
}

Map<String, dynamic>? _scrubContexts(Object? ctx) {
  if (ctx is! Map) return null;
  final out = <String, dynamic>{};
  final runtime = _pick(ctx['runtime'], ['name', 'version']);
  final os = _pick(ctx['os'], ['name', 'version']);
  final app = _pick(ctx['app'], ['app_version', 'app_build', 'app_identifier']);
  final device = _pick(ctx['device'], ['model', 'family', 'simulator']);
  if (runtime != null) out['runtime'] = runtime;
  if (os != null) out['os'] = os;
  if (app != null) out['app'] = app;
  if (device != null) out['device'] = device;
  return out.isEmpty ? null : out;
}

Map<String, dynamic>? _scrubTags(Object? tags) {
  if (tags is! Map) return null;
  final out = <String, dynamic>{};
  for (final e in tags.entries) {
    if (_allowedTags.contains(e.key) && (e.value is String || e.value is bool)) {
      final v = e.value;
      out[e.key as String] = v is String && v.length > 100 ? v.substring(0, 100) : v;
    }
  }
  return out.isEmpty ? null : out;
}

/// Breadcrumb JSON filter: only allowlisted categories, allowlisted fields. Null = drop.
Map<String, dynamic>? scrubBreadcrumbJson(Map<String, dynamic> crumb) {
  final cat = crumb['category'];
  if (cat is! String || !_allowedCrumbCategories.contains(cat)) return null;
  final out = <String, dynamic>{};
  for (final k in const ['category', 'level', 'timestamp', 'type']) {
    final v = crumb[k];
    if (v is String || v is num) out[k] = v;
  }
  final d = crumb['data'] is Map ? crumb['data'] as Map : const {};
  final data = <String, dynamic>{};
  if (cat == 'navigation') {
    for (final k in const ['from', 'to']) {
      if (d[k] is String) data[k] = scrubUrl(d[k]);
    }
  } else {
    if (d['method'] is String) {
      final m = d['method'] as String;
      data['method'] = m.length > 10 ? m.substring(0, 10) : m;
    }
    if (d['status_code'] is num) data['status_code'] = d['status_code'];
    if (d['url'] is String) data['url'] = scrubUrl(d['url']); // http.query / http.fragment dropped
  }
  if (data.isNotEmpty) out['data'] = data;
  return out;
}

/// Event JSON filter: rebuilt from allowlisted fields only.
Map<String, dynamic> scrubEventJson(Map<String, dynamic> event) {
  final out = <String, dynamic>{};
  for (final k in const ['event_id', 'timestamp', 'platform', 'level', 'environment', 'release', 'dist', 'type']) {
    final v = event[k];
    if (v is num) out[k] = v;
    if (v is String && _valueChars.hasMatch(v)) out[k] = v;
  }
  final sdk = _pick(event['sdk'], ['name', 'version']);
  if (sdk != null) out['sdk'] = sdk;
  final dm = event['debug_meta'];
  if (dm is Map && dm['images'] is List) {
    // debug ids only: code/debug file paths and any other field are dropped
    final images = [
      for (final i in dm['images'] as List) ?_pick(i, ['type', 'debug_id', 'code_id', 'image_addr', 'image_size']),
    ];
    if (images.isNotEmpty) out['debug_meta'] = {'images': images};
  }
  final tx = scrubTransactionName(event['transaction']);
  if (tx != null) out['transaction'] = tx;

  final req = event['request'];
  if (req is Map) {
    final r = <String, dynamic>{};
    if (req['method'] is String) {
      final m = req['method'] as String;
      r['method'] = m.length > 10 ? m.substring(0, 10) : m;
    }
    final url = scrubUrl(req['url']);
    if (url != null) r['url'] = url; // data, cookies, headers, query_string, env dropped
    if (r.isNotEmpty) out['request'] = r;
  }
  final exception = _scrubException(event['exception']);
  if (exception != null) out['exception'] = exception;
  final contexts = _scrubContexts(event['contexts']);
  if (contexts != null) out['contexts'] = contexts;
  final tags = _scrubTags(event['tags']);
  if (tags != null) out['tags'] = tags;

  final crumbs = event['breadcrumbs'];
  final list = crumbs is List ? crumbs : (crumbs is Map ? crumbs['values'] : null);
  if (list is List) {
    out['breadcrumbs'] = [
      for (final b in list.whereType<Map>()) ?scrubBreadcrumbJson(Map<String, dynamic>.from(b)),
    ];
  }
  // Dropped by omission: message/logentry (never used), user, extra, server_name, fingerprint, modules, threads, spans, measurements.
  return out;
}

/// SentryOptions.beforeSend. Fails closed: any error drops the event.
SentryEvent? scrubSentryEvent(SentryEvent event, Hint hint) {
  try {
    return SentryEvent.fromJson(scrubEventJson(event.toJson()));
  } catch (_) {
    return null;
  }
}

/// SentryOptions.beforeSendTransaction: tracing is off; any transaction is dropped.
SentryTransaction? dropSentryTransaction(SentryTransaction transaction) => null;

/// SentryOptions.beforeBreadcrumb. Fails closed: any error drops the breadcrumb.
Breadcrumb? scrubSentryBreadcrumb(Breadcrumb? crumb, Hint hint) {
  try {
    if (crumb == null) return null;
    final j = scrubBreadcrumbJson(crumb.toJson());
    return j == null ? null : Breadcrumb.fromJson(j);
  } catch (_) {
    return null;
  }
}
