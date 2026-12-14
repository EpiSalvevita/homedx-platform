import 'package:sentry_flutter/sentry_flutter.dart';

/// PHI scrubber for error tracking (Sentry / GlitchTip).
///
/// Error tracking must never receive PHI (result payloads, patient
/// identifiers, certificate contents, credentials). Pure functions so they can
/// be unit-tested; see test/config/sentry_scrubber_test.dart.

/// Keys whose values are always replaced (case-insensitive, recursive).
final RegExp sensitiveKeyPattern = RegExp(
  r'result|value|class|patient|name|email|phone|birth|certificate|token|password',
  caseSensitive: false,
);

const String redacted = '[Filtered]';
const int _maxDepth = 8;

/// Removes query string and fragment from a URL or path.
Object? stripQuery(Object? url) {
  if (url is! String) return url;
  return url.split(RegExp(r'[?#]')).first;
}

/// Recursively replaces values of sensitive keys. Does not mutate the input.
Object? scrubValue(Object? input, [int depth = 0]) {
  if (input is Map) {
    if (depth >= _maxDepth) return redacted;
    return {
      for (final e in input.entries)
        e.key: sensitiveKeyPattern.hasMatch(e.key.toString())
            ? redacted
            : scrubValue(e.value, depth + 1),
    };
  }
  if (input is List) {
    if (depth >= _maxDepth) return redacted;
    return input.map((v) => scrubValue(v, depth + 1)).toList();
  }
  return input;
}

/// Scrubs a breadcrumb JSON map (http bodies/headers dropped, URLs without query).
Map<String, dynamic> scrubBreadcrumbJson(Map<String, dynamic> crumb) {
  final out = Map<String, dynamic>.from(crumb);
  final data = out['data'];
  if (data is Map) {
    final d = Map<String, dynamic>.from(scrubValue(data)! as Map);
    for (final k in const [
      'body',
      'request_body',
      'response_body',
      'headers',
      'cookies',
    ]) {
      d.remove(k);
    }
    for (final k in const ['url', 'to', 'from']) {
      if (d.containsKey(k)) d[k] = stripQuery(d[k]);
    }
    out['data'] = d;
  }
  if (out['category'] == 'console') out['message'] = redacted;
  return out;
}

/// Scrubs a full event JSON map: no request body/cookies/headers/query, no user,
/// no free-text message or exception text; extra/contexts/tags scrubbed recursively.
/// Stack frames are kept.
Map<String, dynamic> scrubEventJson(Map<String, dynamic> event) {
  final out = Map<String, dynamic>.from(event);

  final request = out['request'];
  if (request is Map) {
    out['request'] = {
      'method': request['method'],
      'url': stripQuery(request['url']),
    }..removeWhere((_, v) => v == null);
  }

  out.remove('user');
  out.remove('server_name');
  if (out.containsKey('message')) out['message'] = {'formatted': redacted};
  if (out.containsKey('logentry')) out['logentry'] = {'formatted': redacted};

  Object? scrubExceptionList(Object? list) {
    if (list is! List) return list;
    return list.map((v) {
      if (v is! Map) return v;
      final m = Map<String, dynamic>.from(v);
      if (m.containsKey('value')) m['value'] = redacted;
      return m;
    }).toList();
  }

  final exception = out['exception'];
  if (exception is Map) {
    out['exception'] = {...exception, 'values': scrubExceptionList(exception['values'])};
  } else if (exception is List) {
    out['exception'] = scrubExceptionList(exception);
  }

  for (final key in const ['extra', 'contexts', 'tags']) {
    if (out[key] != null) out[key] = scrubValue(out[key]);
  }

  final crumbs = out['breadcrumbs'];
  if (crumbs is List) {
    out['breadcrumbs'] = crumbs
        .map((b) => b is Map ? scrubBreadcrumbJson(Map<String, dynamic>.from(b)) : b)
        .toList();
  } else if (crumbs is Map && crumbs['values'] is List) {
    out['breadcrumbs'] = {
      ...crumbs,
      'values': (crumbs['values'] as List)
          .map((b) => b is Map ? scrubBreadcrumbJson(Map<String, dynamic>.from(b)) : b)
          .toList(),
    };
  }
  return out;
}

/// SentryOptions.beforeSend
SentryEvent? scrubSentryEvent(SentryEvent event, Hint hint) =>
    SentryEvent.fromJson(scrubEventJson(event.toJson()));

/// SentryOptions.beforeBreadcrumb
Breadcrumb? scrubSentryBreadcrumb(Breadcrumb? crumb, Hint hint) =>
    crumb == null ? null : Breadcrumb.fromJson(scrubBreadcrumbJson(crumb.toJson()));
