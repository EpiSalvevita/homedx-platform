import 'package:flutter_dotenv/flutter_dotenv.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:hdx_mobile/config/sentry_init.dart';
import 'package:hdx_mobile/config/sentry_scrubber.dart';
import 'package:sentry_flutter/sentry_flutter.dart';

// Synthetic data only.
const uuid = '123e4567-e89b-12d3-a456-426614174000';
const cuid = 'cjld2cjxh0000qzrmn831i7rn';

void main() {
  group('runWithErrorTracking', () {
    test('no DSN: runner runs once, SDK init is not called', () async {
      dotenv.loadFromString(envString: 'SENTRY_DSN=');
      var runs = 0, inits = 0;
      await runWithErrorTracking(() => runs++, initAndRun: (_, _) async => inits++);
      expect([runs, inits], [1, 0]);
    });

    test('init fails before the runner: app runs once without tracking', () async {
      dotenv.loadFromString(envString: 'SENTRY_DSN=not a dsn');
      var runs = 0, inits = 0;
      await runWithErrorTracking(
        () => runs++,
        initAndRun: (_, _) async {
          inits++;
          throw ArgumentError('bad dsn');
        },
      );
      expect([runs, inits], [1, 1]);
    });

    test('real SDK with an invalid DSN falls back to running the app once', () async {
      dotenv.loadFromString(envString: 'SENTRY_DSN=not a dsn');
      var runs = 0;
      await runWithErrorTracking(() => runs++);
      expect(runs, 1);
    });

    test('errors thrown by the started app are rethrown, runner not run twice', () async {
      dotenv.loadFromString(envString: 'SENTRY_DSN=https://k@example.invalid/1');
      var runs = 0;
      await expectLater(
        runWithErrorTracking(
          () {
            runs++;
            throw StateError('bootstrap failed');
          },
          initAndRun: (_, runner) async => await runner(),
        ),
        throwsStateError,
      );
      expect(runs, 1);
    });
  });

  test('paths and urls', () {
    expect(scrubPath('/a/$uuid/b/$cuid/c/12345/d/123'), '/a/:id/b/:id/c/:id/d/123');
    expect(scrubUrl('https://u:p@x.test/gg-homedx-json/gg-api/v1/get-certificate/Max-Mustermann?token=abc#f'),
        'https://x.test/gg-homedx-json/gg-api/v1/get-certificate/:x');
    expect(scrubUrl(42), isNull);
    expect(scrubUrl('certificate-DE-2026-000123'), ':x');
    expect(scrubUrl('tel:+4915112345678'), ':x');
    expect(scrubUrl('POSITIVE/detail'), ':x/detail');
    expect(scrubUrl('/results/detail'), '/results/detail');
    expect(scrubUrl('jane.doe.example/login'), ':x/login');
    expect(scrubTransactionName('GET /api/tests/$uuid/x'), 'GET /api/tests/:x/:x');
  });

  test('exception values are redacted, types must look like class names, chained errors too', () {
    Map<String, dynamic> one(String type, String value) =>
        (scrubEventJson({'exception': {'values': [{'type': type, 'value': value}]}})['exception']['values'][0]) as Map<String, dynamic>;
    for (final v in [
      "Unique constraint failed on 'jane@x.de'",
      'Invalid invocation: { result: "POSITIVE", dob: "1980-01-02" }',
      'Versichertennr A123456789 Max Mustermann',
      'short abc',
    ]) {
      expect(one('StateError', v), {'type': 'StateError', 'value': redacted});
    }
    expect(one('Jane Doe', 'x')['type'], redacted);
    final chained = scrubEventJson({'exception': {'values': [{'type': 'Error', 'value': 'outer'}, {'type': 'Error', 'value': 'cause: Jane 1980-01-02'}]}});
    expect(chained.toString().contains('Jane'), isFalse);
  });

  test('event JSON is rebuilt from an allowlist', () {
    final out = scrubEventJson({
      'event_id': 'e1',
      'level': 'error',
      'server_name': 'host',
      'fingerprint': ['jane@x.de'],
      'extra': {
        'class': 3,
        '__serialized__': {'body': 'POSITIVE'},
        'nested': [[{'patient': 'p'}]],
      },
      'user': {'id': '1', 'email': 'a@b.c', 'ip_address': '1.2.3.4'},
      'request': {
        'method': 'POST',
        'url': 'https://x.test/gg/$uuid?token=abc',
        'query_string': 'token=abc',
        'data': {'result': 'POSITIVE'},
        'cookies': 'auth=jwt',
        'headers': {'authorization': 'Bearer abc'},
      },
      'transaction': 'POST /api/tests/$cuid/12345',
      'contexts': {
        'runtime': {'name': 'Dart', 'version': '3', 'secret': 'x'},
        'os': {'name': 'Android', 'version': '14', 'kernel_version': 'k'},
        'device': {'model': 'Pixel', 'family': 'Android', 'name': 'Jane Phone', 'device_unique_identifier': 'u'},
        'flutter_error_details': {'library': 'widgets', 'context': 'building Text(POSITIVE)'},
      },
      'tags': {'environment': 'prod', 'patient': 'p', 'email': 'a@b.c'},
      'exception': {
        'values': [
          {
            'type': 'StateError',
            'value': "Unique 'jane@x.de' row 123456",
            'mechanism': {'type': 'generic', 'handled': false, 'data': {'raw': 'POSITIVE'}},
            'stacktrace': {
              'frames': [
                {'filename': 'a.dart', 'function': 'f', 'lineno': 1, 'vars': {'result': 'POSITIVE'}, 'context_line': 'secret()'},
              ],
            },
          },
        ],
      },
      'breadcrumbs': [
        {'category': 'console', 'message': 'x', 'data': {'arguments': [{'body': 'POSITIVE', 'raw': 'x', 'headers': {'a': 'b'}}]}},
        {'category': 'http', 'message': 'GET', 'data': {'url': 'https://x.test/a/12345?b=1', 'method': 'GET', 'status_code': 200, 'http.query': 'token=abc', 'http.fragment': 'f', 'body': 'x'}},
        {'category': 'navigation', 'data': {'from': '/a/55555', 'to': '/b/$uuid?x=1'}},
        {'category': 'ui.click', 'message': 'Button Jane'},
      ],
    });
    expect(out.keys.toSet(), {'breadcrumbs', 'contexts', 'event_id', 'exception', 'level', 'request', 'tags', 'transaction'});
    expect(out['request'], {'method': 'POST', 'url': 'https://x.test/:x/:x'});
    expect(out['transaction'], 'POST /api/tests/:x/:x');
    expect(out['contexts'], {
      'runtime': {'name': 'Dart', 'version': '3'},
      'os': {'name': 'Android', 'version': '14'},
      'device': {'model': 'Pixel', 'family': 'Android'},
    });
    expect(out['tags'], {'environment': 'prod'});
    expect(out['exception']['values'][0]['mechanism'], {'type': 'generic', 'handled': false});
    expect(out['exception']['values'][0]['stacktrace']['frames'][0], {'filename': 'a.dart', 'function': 'f', 'lineno': 1});
    expect(out['breadcrumbs'], [
      {'category': 'http', 'data': {'method': 'GET', 'status_code': 200, 'url': 'https://x.test/:x/:x'}},
      {'category': 'navigation', 'data': {'from': '/:x/:x', 'to': '/:x/:x'}},
    ]);
    final json = out.toString();
    for (final n in ['POSITIVE', 'jane@x.de', 'a@b.c', 'Bearer', '1.2.3.4', 'token=abc', 'jwt', '123456', uuid, cuid, 'secret()', 'Jane']) {
      expect(json.contains(n), isFalse, reason: n);
    }
  });

  group('SDK hooks', () {
    test('beforeSend scrubs a real SentryEvent', () {
      final event = SentryEvent(
        message: SentryMessage('result POSITIVE for 1234567'),
        user: SentryUser(email: 'a@b.c', ipAddress: '1.2.3.4'),
        request: SentryRequest(
          url: 'https://x.test/a/12345?token=abc',
          method: 'POST',
          data: {'result': 'POSITIVE'},
          cookies: 'auth=jwt',
          headers: {'authorization': 'Bearer abc'},
          queryString: 'token=abc',
        ),
        tags: {'patient': 'p', 'environment': 'prod'},
        // ignore: deprecated_member_use
        extra: {'result': 'POSITIVE'},
        breadcrumbs: [
          Breadcrumb(message: 'x', category: 'http', data: {'url': 'https://x.test/b?c=1', 'body': 'secret'}),
          Breadcrumb(message: 'print', category: 'console'),
        ],
      );
      final out = scrubSentryEvent(event, Hint())!;
      expect(out.user, isNull);
      expect(out.request?.data, isNull);
      expect(out.request?.cookies, isNull);
      expect(out.request?.headers, isEmpty);
      expect(out.request?.queryString, isNull);
      expect(out.request?.url, 'https://x.test/:x/:x');
      expect(out.tags, {'environment': 'prod'});
      expect(out.breadcrumbs?.length, 1);
      expect(out.breadcrumbs?.first.data?['url'], 'https://x.test/:x');
      final json = out.toJson().toString();
      for (final n in ['POSITIVE', 'a@b.c', 'Bearer', '1.2.3.4', 'token=abc', 'secret', '1234567']) {
        expect(json.contains(n), isFalse, reason: n);
      }
    });

    test('beforeBreadcrumb: allowlist, null passthrough, console dropped', () {
      expect(scrubSentryBreadcrumb(null, Hint()), isNull);
      expect(scrubSentryBreadcrumb(Breadcrumb(category: 'console', message: 'payload'), Hint()), isNull);
      final c = scrubSentryBreadcrumb(
        Breadcrumb(category: 'http', data: {'url': 'https://x.test/a?b=1', 'request_body': 'x', 'status_code': 200}),
        Hint(),
      )!;
      expect(c.data, {'url': 'https://x.test/:x', 'status_code': 200});
    });
  });
}
