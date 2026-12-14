import 'package:flutter_test/flutter_test.dart';
import 'package:hdx_mobile/config/sentry_scrubber.dart';
import 'package:sentry_flutter/sentry_flutter.dart';

// Synthetic data only.
void main() {
  group('scrubValue', () {
    test('redacts sensitive keys recursively and case-insensitively', () {
      final out = scrubValue({
        'ok': 'keep',
        'Result': 'POSITIVE',
        'nested': {
          'patientId': 'p1',
          'deep': [
            {'cubeClass': 2, 'safe': 1},
            {'Email': 'a@b.c'},
          ],
        },
        'authToken': 't',
        'phoneNumber': '1',
        'dateOfBirth': 'x',
        'certificateUrl': 'u',
        'password': 'pw',
        'firstName': 'A',
        'measuredValue': 5,
      })! as Map;
      expect(out['ok'], 'keep');
      expect(((out['nested'] as Map)['deep'] as List)[0]['safe'], 1);
      final json = out.toString();
      for (final needle in ['POSITIVE', 'p1', 'a@b.c', 'pw', 'dateOfBirth: x']) {
        expect(json.contains(needle), isFalse, reason: needle);
      }
      expect(out['Result'], redacted);
      expect(out['measuredValue'], redacted);
      expect(out['firstName'], redacted);
    });

    test('does not mutate input', () {
      final input = {'a': {'password': 'x'}};
      scrubValue(input);
      expect((input['a']! as Map)['password'], 'x');
    });
  });

  group('scrubEventJson', () {
    test('strips request data, user, messages, exception text, sensitive extras', () {
      final out = scrubEventJson({
        'message': {'formatted': 'result POSITIVE for patient 1'},
        'server_name': 'host',
        'request': {
          'method': 'POST',
          'url': 'https://x.test/api?token=abc',
          'query_string': 'token=abc',
          'data': {'result': 'POSITIVE'},
          'cookies': 'auth=jwt',
          'headers': {'authorization': 'Bearer abc'},
        },
        'user': {'id': '1', 'email': 'a@b.c', 'ip_address': '1.2.3.4'},
        'exception': {
          'values': [
            {'type': 'StateError', 'value': 'bad jane@x.de', 'stacktrace': {'frames': [{'filename': 'a.dart'}]}},
          ],
        },
        'extra': {'class': 3, 'fine': 'ok'},
        'tags': {'patient': 'p', 'env': 'prod'},
        'breadcrumbs': [
          {'category': 'http', 'data': {'url': 'https://x.test/a?b=1', 'body': '{}', 'status_code': 200}},
        ],
      });
      expect(out['request'], {'method': 'POST', 'url': 'https://x.test/api'});
      expect(out.containsKey('user'), isFalse);
      expect(out.containsKey('server_name'), isFalse);
      expect(out['extra']['class'], redacted);
      expect(out['extra']['fine'], 'ok');
      expect(out['tags']['env'], 'prod');
      expect(out['exception']['values'][0]['type'], 'StateError');
      expect(out['exception']['values'][0]['stacktrace']['frames'][0]['filename'], 'a.dart');
      expect(out['breadcrumbs'][0]['data'], {'url': 'https://x.test/a', 'status_code': 200});
      final json = out.toString();
      for (final needle in ['POSITIVE', 'jane@x.de', 'a@b.c', 'Bearer', '1.2.3.4', 'token=abc', 'jwt']) {
        expect(json.contains(needle), isFalse, reason: needle);
      }
    });
  });

  group('SDK hooks', () {
    test('beforeSend scrubs a real SentryEvent', () {
      final event = SentryEvent(
        message: SentryMessage('result POSITIVE'),
        user: SentryUser(email: 'a@b.c', ipAddress: '1.2.3.4'),
        request: SentryRequest(
          url: 'https://x.test/a?token=abc',
          method: 'POST',
          data: {'result': 'POSITIVE'},
          cookies: 'auth=jwt',
          headers: {'authorization': 'Bearer abc'},
          queryString: 'token=abc',
        ),
        tags: {'patient': 'p'},
        breadcrumbs: [
          Breadcrumb(message: 'x', category: 'http', data: {'url': 'https://x.test/b?c=1', 'body': 'secret'}),
        ],
      );
      final out = scrubSentryEvent(event, Hint())!;
      expect(out.user, isNull);
      expect(out.request?.data, isNull);
      expect(out.request?.cookies, isNull);
      expect(out.request?.headers, isEmpty);
      expect(out.request?.queryString, isNull);
      expect(out.request?.url, 'https://x.test/a');
      expect(out.message?.formatted, redacted);
      expect(out.tags?['patient'], redacted);
      expect(out.breadcrumbs?.first.data?['body'], isNull);
      expect(out.breadcrumbs?.first.data?['url'], 'https://x.test/b');
      final json = out.toJson().toString();
      for (final needle in ['POSITIVE', 'a@b.c', 'Bearer', '1.2.3.4', 'token=abc', 'secret']) {
        expect(json.contains(needle), isFalse, reason: needle);
      }
    });

    test('beforeBreadcrumb scrubs and passes null through', () {
      expect(scrubSentryBreadcrumb(null, Hint()), isNull);
      final c = scrubSentryBreadcrumb(
        Breadcrumb(category: 'http', data: {'url': 'https://x.test/a?b=1', 'request_body': 'x', 'email': 'e'}),
        Hint(),
      )!;
      expect(c.data, {'url': 'https://x.test/a', 'email': redacted});
    });
  });
}
