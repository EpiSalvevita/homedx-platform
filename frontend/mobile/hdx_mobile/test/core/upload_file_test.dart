import 'dart:async';
import 'dart:convert';
import 'dart:typed_data';

import 'package:flutter_test/flutter_test.dart';
import 'package:hdx_mobile/core/api_service.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';

/// Holds the request open until [release] completes and honours abortTrigger,
/// like the platform clients do.
class _HoldingClient extends http.BaseClient {
  final Completer<void> release = Completer<void>();

  @override
  Future<http.StreamedResponse> send(http.BaseRequest request) async {
    final trigger = request is http.Abortable ? request.abortTrigger : null;
    final body = request.finalize().toBytes();
    final aborted = trigger?.then((_) => true) ?? Completer<bool>().future;
    final first = await Future.any([release.future.then((_) => false), aborted]);
    if (first) throw http.RequestAbortedException(request.url);
    await body;
    return http.StreamedResponse(
      Stream.value(utf8.encode('{"success":true,"objectName":"photos_x.jpeg"}')),
      201,
    );
  }
}

/// Reads the request body chunk by chunk and calls [onChunk] on each.
class _RecordingClient extends http.BaseClient {
  _RecordingClient(this.onChunk);
  final void Function(int chunkIndex) onChunk;
  int totalBytes = 0;

  @override
  Future<http.StreamedResponse> send(http.BaseRequest request) async {
    var i = 0;
    await for (final chunk in request.finalize()) {
      totalBytes += chunk.length;
      onChunk(i++);
    }
    return http.StreamedResponse(
      Stream.value(utf8.encode('{"success":true,"objectName":"photos_x.jpeg"}')),
      201,
    );
  }
}

void main() {
  final bytes = Uint8List.fromList(List<int>.generate(200 * 1024, (i) => i % 256));

  test('upload sends the same multipart fields and reports progress up to total', () async {
    late http.Request captured;
    final client = MockClient((req) async {
      captured = req;
      return http.Response('{"success":true,"objectName":"photos_x.jpeg"}', 201);
    });
    final api = ApiService(baseUrl: 'http://mock', authToken: 'tok', client: client);
    final progress = <(int, int)>[];

    final res = await api.uploadFile(
      'add-rapid-test-photo',
      bytes: bytes,
      filename: 'test.jpg',
      additionalFields: {'rapidTestId': 'rt-1'},
      onProgress: (s, t) => progress.add((s, t)),
    );

    expect(res['success'], true);
    expect(captured.method, 'POST');
    expect(captured.url.path, '/gg-homedx-json/gg-api/v1/add-rapid-test-photo');
    expect(captured.headers['content-type'], startsWith('multipart/form-data; boundary='));
    expect(captured.headers['Authorization'], 'Bearer tok');
    final body = latin1.decode(captured.bodyBytes);
    expect(body, contains('name="media"; filename="test.jpg"'));
    expect(body, contains('name="rapidTestId"'));
    expect(body, contains('rt-1'));
    expect(captured.bodyBytes.length, progress.last.$2);
    expect(progress.length, greaterThan(1));
    expect(progress.last.$1, progress.last.$2);
    for (var i = 1; i < progress.length; i++) {
      expect(progress[i].$1, greaterThanOrEqualTo(progress[i - 1].$1));
    }
  });

  test('streamed upload (mobile path) sends the same multipart parts', () async {
    late http.Request captured;
    final client = MockClient((req) async {
      captured = req;
      return http.Response('{"success":true,"objectName":"videos_x.mp4"}', 201);
    });
    final api = ApiService(baseUrl: 'http://mock', client: client);
    final chunks = [bytes.sublist(0, 1000), bytes.sublist(1000)];
    var last = (0, 0);
    final res = await api.uploadFile(
      'add-rapid-test-video',
      stream: Stream<List<int>>.fromIterable(chunks),
      length: bytes.length,
      filename: 'clip.mp4',
      additionalFields: {'rapidTestId': 'rt-1'},
      onProgress: (s, t) => last = (s, t),
    );
    expect(res['objectName'], 'videos_x.mp4');
    final body = latin1.decode(captured.bodyBytes);
    expect(body, contains('name="media"; filename="clip.mp4"'));
    expect(body, contains('content-type: video/mp4'));
    expect(body, contains('rt-1'));
    expect(last.$1, last.$2);
    expect(captured.bodyBytes.length, last.$2);
  });

  test('progress reaches total before the final chunk is handed to the client', () async {
    final seenAtChunk = <int>[];
    var lastSent = 0;
    final client = _RecordingClient((chunkIndex) => seenAtChunk.add(lastSent));
    final api = ApiService(baseUrl: 'http://mock', client: client);
    await api.uploadFile(
      'add-rapid-test-photo',
      bytes: bytes,
      filename: 'test.jpg',
      onProgress: (s, t) => lastSent = s,
    );
    // When the client receives the last chunk, the caller already knows the
    // whole body was sent (so cancel can be disabled in time).
    expect(seenAtChunk.last, client.totalBytes);
  });

  test('completing abortTrigger throws UploadCancelledException', () async {
    final client = _HoldingClient();
    final api = ApiService(baseUrl: 'http://mock', client: client);
    final abort = Completer<void>();
    final future = api.uploadFile(
      'add-rapid-test-photo',
      bytes: bytes,
      filename: 'test.jpg',
      additionalFields: {'rapidTestId': 'rt-1'},
      abortTrigger: abort.future,
    );
    abort.complete();
    await expectLater(future, throwsA(isA<UploadCancelledException>()));
  });

  test('network failure is an ApiException with a network message, not a cancel', () async {
    final client = MockClient((_) async => throw http.ClientException('boom'));
    final api = ApiService(baseUrl: 'http://mock', client: client);
    await expectLater(
      api.uploadFile('add-rapid-test-photo', bytes: bytes, filename: 'a.jpg'),
      throwsA(isA<ApiException>()
          .having((e) => e, 'type', isNot(isA<UploadCancelledException>()))
          .having((e) => e.message, 'message', startsWith('Network error'))),
    );
  });
}
