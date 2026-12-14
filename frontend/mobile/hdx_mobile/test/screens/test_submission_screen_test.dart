import 'dart:async';
import 'dart:typed_data';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:go_router/go_router.dart';
import 'package:hdx_mobile/screens/test_submission_screen.dart';
import 'package:hdx_mobile/core/api_service.dart';
import 'package:hdx_mobile/utils/media_upload_validation.dart';
import 'package:hdx_mobile/widgets/figma_ui.dart';
import 'package:provider/provider.dart';

class _UploadCall {
  final String endpoint;
  final Map<String, String>? fields;
  final Uint8List? bytes;
  final int? length;
  final void Function(int, int)? onProgress;
  final Future<void>? abortTrigger;
  final Completer<Map<String, dynamic>> result = Completer();
  bool aborted = false;

  _UploadCall(this.endpoint, this.fields, this.bytes, this.length, this.onProgress, this.abortTrigger) {
    abortTrigger?.then((_) {
      aborted = true;
      if (!result.isCompleted) result.completeError(UploadCancelledException());
    });
  }
}

class _SubmissionMockApi extends ApiService {
  _SubmissionMockApi() : super(baseUrl: 'http://mock');

  int finalizeCalls = 0;
  Map<String, dynamic>? finalizeBody;
  Completer<void>? holdFinalize;
  Object? finalizeError;
  final List<_UploadCall> uploads = [];

  /// Responses for get-test-media-status, in order: a media map or an error.
  /// What the server holds when the screen opens (first status read), or an
  /// exception to make that read fail.
  Object initialMedia = _media();
  bool initialRead = false;

  /// Later get-test-media-status responses, in order: a media map or an
  /// exception. When empty, the server reports nothing attached.
  final List<Object> mediaStatus = [];

  /// Status reads after the initial one.
  int mediaStatusCalls = 0;

  @override
  Future<Map<String, dynamic>> post(
    String endpoint, {
    Map<String, String>? headers,
    Map<String, dynamic>? body,
    bool includeAuth = true,
  }) async {
    if (endpoint == 'finalize-test-submission') {
      finalizeCalls++;
      finalizeBody = body;
      if (holdFinalize != null) await holdFinalize!.future;
      if (finalizeError != null) throw finalizeError!;
      return {'success': true};
    }
    if (endpoint == 'get-test-media-status') {
      expect(body, {'rapidTestId': 'rt-1'});
      final Object next;
      if (!initialRead) {
        initialRead = true;
        next = initialMedia;
      } else {
        mediaStatusCalls++;
        next = mediaStatus.isEmpty ? _media() : mediaStatus.removeAt(0);
      }
      if (next is Exception) throw next;
      return {'success': true, 'media': next};
    }
    return {'success': false};
  }

  @override
  Future<Map<String, dynamic>> uploadFile(
    String endpoint, {
    Uint8List? bytes,
    Stream<List<int>>? stream,
    int? length,
    required String filename,
    String fieldName = 'media',
    Map<String, String>? additionalFields,
    bool includeAuth = true,
    void Function(int sent, int total)? onProgress,
    Future<void>? abortTrigger,
  }) {
    final call = _UploadCall(endpoint, additionalFields, bytes, length, onProgress, abortTrigger);
    uploads.add(call);
    return call.result.future;
  }
}

Map<String, String?> _media({String? photo, String? video, String? idFront, String? idBack}) =>
    {'photo': photo, 'video': video, 'idFront': idFront, 'idBack': idBack};

Uint8List _jpeg([int length = 64]) {
  final b = Uint8List(length);
  b.setRange(0, 3, [0xff, 0xd8, 0xff]);
  return b;
}

ApiException _timeout() => ApiException(
      'Connection timeout: Unable to reach the server at http://mock. Please check ...',
      0,
    );

late GoRouter _router;

Future<void> _pump(
  WidgetTester tester,
  _SubmissionMockApi api, {
  MediaPicker? picker,
}) async {
  _router = GoRouter(
    initialLocation: '/submission',
    routes: [
      GoRoute(
        path: '/submission',
        builder: (_, _) => TestSubmissionScreen(
          testTypeId: 'rheumacheck',
          testTypeName: 'RheumaCheck',
          rapidTestId: 'rt-1',
          cubeResult: 'NEGATIVE',
          pickMedia: picker,
        ),
      ),
      GoRoute(
        path: '/results',
        builder: (_, _) => const Scaffold(body: Text('Results')),
      ),
    ],
  );

  await tester.binding.setSurfaceSize(const Size(800, 1600));
  addTearDown(() => tester.binding.setSurfaceSize(null));

  await tester.pumpWidget(
    Provider<ApiService>.value(
      value: api,
      child: MaterialApp.router(routerConfig: _router),
    ),
  );
  await tester.pumpAndSettle();
}

Future<PickedMedia?> _pickJpeg(MediaKind _) async => PickedMedia.fromBytes(_jpeg(), 'photo.jpg');

bool _submitEnabled(WidgetTester tester) {
  return tester.widget<NeumorphicPillButton>(find.byType(NeumorphicPillButton)).onPressed != null;
}

Future<void> _tapSubmit(WidgetTester tester) async {
  final submit = find.text('Test absenden');
  await tester.ensureVisible(submit);
  await tester.tap(submit, warnIfMissed: false);
  await tester.pump();
}

IconButton _iconButton(WidgetTester tester, String key) =>
    tester.widget<IconButton>(find.byKey(Key(key)));

const _unknownText = 'Status unklar – bitte erneut prüfen';

/// Taps re-check and waits past the delay between its two status reads.
Future<void> _recheck(WidgetTester tester, String slot) async {
  await tester.tap(find.byKey(Key('upload-recheck-$slot')));
  await tester.pump();
  await tester.pump(const Duration(seconds: 2));
  await tester.pumpAndSettle();
}

/// Uploads [name] successfully into the photo slot.
Future<void> _attachPhoto(WidgetTester tester, _SubmissionMockApi api, String name) async {
  await tester.tap(find.text('Testfoto (optional)'));
  await tester.pump();
  api.uploads.last.onProgress!(100, 100);
  api.uploads.last.result.complete({'success': true, 'objectName': name});
  await tester.pumpAndSettle();
}

/// Starts a photo upload whose body is fully sent and then times out.
Future<void> _photoTimesOutAfterBody(WidgetTester tester, _SubmissionMockApi api) async {
  await tester.tap(find.text('Testfoto (optional)'));
  await tester.pump();
  api.uploads.last.onProgress!(100, 100);
  api.uploads.last.result.completeError(_timeout());
  await tester.pumpAndSettle();
}

void main() {
  testWidgets('submission screen shows steps and requires agreement', (tester) async {
    final api = _SubmissionMockApi();
    await _pump(tester, api);

    expect(find.text('Test abschließen'), findsOneWidget);
    expect(find.text('RheumaCheck'), findsOneWidget);
    expect(find.text('Cube-Ergebnis: NEGATIVE'), findsOneWidget);
    expect(find.text('Testfoto (optional)'), findsOneWidget);
    expect(find.text('Ausweis Vorderseite'), findsOneWidget);

    await _tapSubmit(tester);
    await tester.pumpAndSettle();
    expect(find.text('Bitte stimmen Sie den Bedingungen zu.'), findsOneWidget);
    expect(api.finalizeCalls, 0);

    await tester.tap(find.byType(Checkbox));
    await tester.pumpAndSettle();
    await _tapSubmit(tester);
    await tester.pumpAndSettle();

    expect(api.finalizeCalls, 1);
    expect(api.finalizeBody, {'rapidTestId': 'rt-1', 'agreementGiven': true});
    expect(find.text('Results'), findsOneWidget);
  });

  testWidgets('upload shows progress, blocks submit, then shows the uploaded name', (tester) async {
    final api = _SubmissionMockApi();
    await _pump(tester, api, picker: _pickJpeg);

    await tester.tap(find.text('Testfoto (optional)'));
    await tester.pump();

    expect(api.uploads, hasLength(1));
    final call = api.uploads.single;
    expect(call.endpoint, 'add-rapid-test-photo');
    expect(call.fields, {'rapidTestId': 'rt-1'});

    call.onProgress!(50, 100);
    await tester.pump();
    expect(find.byKey(const Key('upload-progress-photo')), findsOneWidget);
    expect(find.text('Wird hochgeladen … 50 %'), findsOneWidget);
    expect(find.text('Bitte warten Sie, bis der Upload abgeschlossen ist.'), findsOneWidget);

    await tester.tap(find.byType(Checkbox));
    await tester.pump();
    await _tapSubmit(tester);
    await tester.tap(find.text('Ausweis Vorderseite'));
    await tester.pump();
    expect(api.finalizeCalls, 0);
    expect(api.uploads, hasLength(1));

    call.result.complete({'success': true, 'objectName': 'photos_abc.jpeg'});
    await tester.pumpAndSettle();
    expect(find.byKey(const Key('upload-progress-photo')), findsNothing);
    expect(find.text('Hochgeladen: photos_abc.jpeg'), findsOneWidget);
  });

  testWidgets('mobile file (path only) is checked by size and streamed, not read into memory',
      (tester) async {
    final api = _SubmissionMockApi();
    // Size-only file: no bytes and no path. An oversize file must be rejected
    // from its size alone; reading it would throw.
    await _pump(tester, api, picker: (_) async => const PickedMedia(
          name: 'big.mp4',
          size: MediaUploadLimits.maxVideoBytes + 1,
        ));
    await tester.tap(find.text('Testvideo (optional)'));
    await tester.pumpAndSettle();
    expect(api.uploads, isEmpty);
    expect(find.text('Die Datei ist zu groß (maximal 100 MB).'), findsOneWidget);
  });

  testWidgets('a size-only file within limits that cannot be read shows a read error', (tester) async {
    final api = _SubmissionMockApi();
    await _pump(tester, api, picker: (_) async => const PickedMedia(name: 'x.jpg', size: 1000));
    await tester.tap(find.text('Testfoto (optional)'));
    await tester.pumpAndSettle();
    expect(api.uploads, isEmpty);
    expect(
      find.text('Die Datei konnte nicht gelesen werden. Bitte wählen Sie sie erneut aus.'),
      findsOneWidget,
    );
  });

  testWidgets('while the picker is open, submit and other tiles are disabled', (tester) async {
    final api = _SubmissionMockApi();
    final pick = Completer<PickedMedia?>();
    var picks = 0;
    await _pump(tester, api, picker: (_) {
      picks++;
      return pick.future;
    });
    await tester.tap(find.byType(Checkbox));
    await tester.pump();

    await tester.tap(find.text('Testfoto (optional)'));
    await tester.pump();
    expect(picks, 1);
    expect(_submitEnabled(tester), isFalse);
    await _tapSubmit(tester);
    await tester.tap(find.text('Ausweis Vorderseite'));
    await tester.pump();
    expect(picks, 1);
    expect(api.finalizeCalls, 0);

    pick.complete(PickedMedia.fromBytes(_jpeg(), 'photo.jpg'));
    await tester.pump();
    await tester.pump();
    expect(api.uploads, hasLength(1));
    expect(_submitEnabled(tester), isFalse);
    api.uploads.single.result.complete({'success': true, 'objectName': 'photos_1.jpeg'});
    await tester.pumpAndSettle();
    expect(_submitEnabled(tester), isTrue);
  });

  testWidgets('leaving the screen aborts a running upload', (tester) async {
    final api = _SubmissionMockApi();
    await _pump(tester, api, picker: _pickJpeg);
    await tester.tap(find.text('Testfoto (optional)'));
    await tester.pump();
    final call = api.uploads.single;

    _router.go('/results');
    await tester.pumpAndSettle();
    expect(find.text('Results'), findsOneWidget);
    expect(call.aborted, isTrue);
  });

  testWidgets('early cancel aborts, reconciles with the server and shows cancelled', (tester) async {
    final api = _SubmissionMockApi()..mediaStatus.add(_media());
    await _pump(tester, api, picker: _pickJpeg);

    await tester.tap(find.text('Ausweis Vorderseite'));
    await tester.pump();
    expect(api.uploads.single.endpoint, 'add-identification-photo');
    expect(api.uploads.single.fields, {'rapidTestId': 'rt-1', 'type': 'front'});
    api.uploads.single.onProgress!(10, 100);
    await tester.pump();

    await tester.tap(find.byKey(const Key('upload-cancel-idFront')));
    await tester.pumpAndSettle();

    expect(api.uploads.single.aborted, isTrue);
    expect(api.mediaStatusCalls, 1);
    expect(find.text('Upload abgebrochen.'), findsOneWidget);
    expect(find.byKey(const Key('upload-progress-idFront')), findsNothing);
  });

  testWidgets('cancel is disabled once the body is fully sent (late cancel)', (tester) async {
    final api = _SubmissionMockApi();
    await _pump(tester, api, picker: _pickJpeg);
    await tester.tap(find.text('Testfoto (optional)'));
    await tester.pump();
    final call = api.uploads.single;

    call.onProgress!(100, 100);
    await tester.pump();
    expect(_iconButton(tester, 'upload-cancel-photo').onPressed, isNull);
    expect(find.text('Upload wird abgeschlossen …'), findsOneWidget);
    await tester.tap(find.byKey(const Key('upload-cancel-photo')), warnIfMissed: false);
    await tester.pump();
    expect(call.aborted, isFalse);

    call.result.complete({'success': true, 'objectName': 'photos_late.jpeg'});
    await tester.pumpAndSettle();
    expect(find.text('Hochgeladen: photos_late.jpeg'), findsOneWidget);
  });

  testWidgets('timeout after the body was sent: server has the new file -> shows it', (tester) async {
    final api = _SubmissionMockApi()..mediaStatus.add(_media(photo: 'photos_new.jpeg'));
    await _pump(tester, api, picker: _pickJpeg);
    await tester.tap(find.text('Testfoto (optional)'));
    await tester.pump();
    api.uploads.single.onProgress!(100, 100);
    api.uploads.single.result.completeError(_timeout());
    await tester.pumpAndSettle();

    expect(api.mediaStatusCalls, 1);
    expect(find.text('Hochgeladen: photos_new.jpeg'), findsOneWidget);
    expect(find.text(_unknownText), findsNothing);
  });

  testWidgets(
      'timeout after the body was sent: nothing new yet -> status unknown, submit blocked, '
      'recheck shows the server state', (tester) async {
    final api = _SubmissionMockApi()
      ..mediaStatus.addAll([
        _media(),
        _media(photo: 'photos_late.jpeg'),
        _media(photo: 'photos_late.jpeg'),
      ]);
    await _pump(tester, api, picker: _pickJpeg);
    await tester.tap(find.byType(Checkbox));
    await tester.pump();
    await tester.tap(find.text('Testfoto (optional)'));
    await tester.pump();
    api.uploads.single.onProgress!(100, 100);
    api.uploads.single.result.completeError(_timeout());
    await tester.pumpAndSettle();

    expect(find.text(_unknownText), findsOneWidget);
    expect(find.text('Bitte prüfen Sie zuerst den Status aller Uploads.'), findsOneWidget);
    expect(_submitEnabled(tester), isFalse);
    await _tapSubmit(tester);
    expect(api.finalizeCalls, 0);

    await _recheck(tester, 'photo');
    expect(api.mediaStatusCalls, 3);
    expect(find.text('Hochgeladen: photos_late.jpeg'), findsOneWidget);
    expect(_submitEnabled(tester), isTrue);
  });

  testWidgets('reconciliation failure: never shows the old file as current, blocks submit',
      (tester) async {
    final api = _SubmissionMockApi()..mediaStatus.add(Exception('offline'));
    await _pump(tester, api, picker: _pickJpeg);

    // First upload succeeds: A is attached.
    await tester.tap(find.text('Testfoto (optional)'));
    await tester.pump();
    api.uploads.first.result.complete({'success': true, 'objectName': 'photos_A.jpeg'});
    await tester.pumpAndSettle();
    expect(find.text('Hochgeladen: photos_A.jpeg'), findsOneWidget);

    // Replacement B times out after its body was sent; status check fails.
    await tester.tap(find.text('Testfoto (optional)'));
    await tester.pump();
    api.uploads.last.onProgress!(100, 100);
    api.uploads.last.result.completeError(_timeout());
    await tester.pumpAndSettle();

    expect(find.text(_unknownText), findsOneWidget);
    expect(find.text('Hochgeladen: photos_A.jpeg'), findsNothing);
    expect(find.text('Upload abgebrochen.'), findsNothing);
    expect(_submitEnabled(tester), isFalse);
  });

  testWidgets('network error before the body was sent: server confirms nothing new -> retry',
      (tester) async {
    final api = _SubmissionMockApi()..mediaStatus.add(_media());
    var picks = 0;
    await _pump(tester, api, picker: (kind) async {
      picks++;
      return PickedMedia.fromBytes(_jpeg(), 'photo.jpg');
    });

    await tester.tap(find.text('Ausweis Rückseite'));
    await tester.pump();
    api.uploads.single.result.completeError(
      ApiException('Network error: Connection refused. Check your connection and server URL: http://mock', 0),
    );
    await tester.pumpAndSettle();

    expect(api.mediaStatusCalls, 1);
    expect(
      find.text('Upload fehlgeschlagen: keine Verbindung zum Server. '
          'Bitte prüfen Sie Ihre Verbindung und versuchen Sie es erneut.'),
      findsOneWidget,
    );
    expect(find.textContaining('http://mock'), findsNothing);

    await tester.tap(find.byKey(const Key('upload-retry-idBack')));
    await tester.pump();
    expect(picks, 1);
    expect(api.uploads, hasLength(2));
    expect(api.uploads.last.fields, {'rapidTestId': 'rt-1', 'type': 'back'});
    api.uploads.last.result.complete({'success': true, 'objectName': 'identification_x.jpeg'});
    await tester.pumpAndSettle();
    expect(find.text('Hochgeladen: identification_x.jpeg'), findsOneWidget);
  });

  testWidgets('server rejection is definitive: localized message, no status check', (tester) async {
    final api = _SubmissionMockApi();
    await _pump(tester, api, picker: _pickJpeg);

    await tester.tap(find.text('Testfoto (optional)'));
    await tester.pump();
    api.uploads.single.result.complete({'success': false, 'error': 'File size exceeds 10MB limit'});
    await tester.pumpAndSettle();
    expect(find.text('Die Datei ist zu groß (maximal 10 MB).'), findsOneWidget);
    expect(api.mediaStatusCalls, 0);
  });

  testWidgets('too-large file is rejected before upload', (tester) async {
    final api = _SubmissionMockApi();
    await _pump(tester, api, picker: (_) async => PickedMedia.fromBytes(
          _jpeg(MediaUploadLimits.maxImageBytes + 1),
          'big.jpg',
        ));

    await tester.tap(find.text('Testfoto (optional)'));
    await tester.pumpAndSettle();
    expect(api.uploads, isEmpty);
    expect(find.text('Die Datei ist zu groß (maximal 10 MB).'), findsOneWidget);
  });

  testWidgets('wrong file type is rejected before upload', (tester) async {
    final api = _SubmissionMockApi();
    await _pump(tester, api, picker: (_) async => PickedMedia.fromBytes(
          Uint8List.fromList('%PDF-1.4 synthetic'.codeUnits),
          'doc.pdf',
        ));

    await tester.tap(find.text('Testvideo (optional)'));
    await tester.pumpAndSettle();
    expect(api.uploads, isEmpty);
    expect(
      find.text('Dieses Dateiformat wird nicht unterstützt. Erlaubt: MP4, MOV, WebM.'),
      findsOneWidget,
    );
  });

  testWidgets('double tap on submit finalizes only once', (tester) async {
    final api = _SubmissionMockApi()..holdFinalize = Completer<void>();
    await _pump(tester, api);

    await tester.tap(find.byType(Checkbox));
    await tester.pump();
    await _tapSubmit(tester);
    expect(find.text('Wird gesendet…'), findsOneWidget);
    await tester.tap(find.text('Wird gesendet…'), warnIfMissed: false);
    await tester.pump();
    expect(api.finalizeCalls, 1);

    api.holdFinalize!.complete();
    await tester.pumpAndSettle();
    expect(api.finalizeCalls, 1);
    expect(find.text('Results'), findsOneWidget);
  });

  testWidgets('finalize failure shows a localized message, not the raw error', (tester) async {
    final api = _SubmissionMockApi()..finalizeError = _timeout();
    await _pump(tester, api);
    await tester.tap(find.byType(Checkbox));
    await tester.pump();
    await _tapSubmit(tester);
    await tester.pumpAndSettle();
    expect(
      find.text('Der Test konnte nicht abgeschlossen werden. '
          'Bitte prüfen Sie Ihre Verbindung und versuchen Sie es erneut.'),
      findsOneWidget,
    );
    expect(find.textContaining('http://mock'), findsNothing);
  });

  group('round 2: baseline and unknown state', () {
    testWidgets('A attached, B ends unknown: tile tap and retry are blocked, A is not shown as current',
        (tester) async {
      final api = _SubmissionMockApi();
      var picks = 0;
      await _pump(tester, api, picker: (_) async {
        picks++;
        return PickedMedia.fromBytes(_jpeg(), 'photo.jpg');
      });
      await _attachPhoto(tester, api, 'photos_A.jpeg');
      expect(find.text('Hochgeladen: photos_A.jpeg'), findsOneWidget);

      // B: body sent, timeout; the server still returns A.
      api.mediaStatus.add(_media(photo: 'photos_A.jpeg'));
      await _photoTimesOutAfterBody(tester, api);
      expect(find.text(_unknownText), findsOneWidget);
      expect(find.text('Hochgeladen: photos_A.jpeg'), findsNothing);
      expect(find.byKey(const Key('upload-retry-photo')), findsNothing);
      expect(_submitEnabled(tester), isFalse);

      await tester.tap(find.text('Testfoto (optional)'));
      await tester.pumpAndSettle();
      expect(picks, 2);
      expect(api.uploads, hasLength(2));
    });

    testWidgets(
        'manual re-check still showing A settles as not stored; a later failure with the server '
        'still on A never renders done', (tester) async {
      final api = _SubmissionMockApi();
      await _pump(tester, api, picker: _pickJpeg);
      await tester.tap(find.byType(Checkbox));
      await tester.pump();
      await _attachPhoto(tester, api, 'photos_A.jpeg');

      api.mediaStatus.add(_media(photo: 'photos_A.jpeg'));
      await _photoTimesOutAfterBody(tester, api);
      expect(find.text(_unknownText), findsOneWidget);

      // Manual re-check: two reads, both still A -> B was not stored.
      api.mediaStatus.addAll([_media(photo: 'photos_A.jpeg'), _media(photo: 'photos_A.jpeg')]);
      await _recheck(tester, 'photo');
      expect(find.text(_unknownText), findsNothing);
      expect(find.text('Upload fehlgeschlagen. Bitte versuchen Sie es erneut.'), findsOneWidget);
      expect(find.text('Weiterhin gespeichert: photos_A.jpeg'), findsOneWidget);
      expect(find.text('Hochgeladen: photos_A.jpeg'), findsNothing);
      expect(_submitEnabled(tester), isTrue);

      // C: body sent, timeout, server still returns A -> unknown again, never done.
      api.mediaStatus.add(_media(photo: 'photos_A.jpeg'));
      await _photoTimesOutAfterBody(tester, api);
      expect(find.text(_unknownText), findsOneWidget);
      expect(find.textContaining('photos_A.jpeg'), findsNothing);
      expect(find.byIcon(Icons.check_circle), findsNothing);
      expect(_submitEnabled(tester), isFalse);
    });

    testWidgets('replacement after a status read failure: server returns A -> still unknown, not done',
        (tester) async {
      final api = _SubmissionMockApi();
      await _pump(tester, api, picker: _pickJpeg);
      await _attachPhoto(tester, api, 'photos_A.jpeg');

      // B: timeout and the status read fails -> unknown, baseline A kept.
      api.mediaStatus.add(Exception('offline'));
      await _photoTimesOutAfterBody(tester, api);
      expect(find.text(_unknownText), findsOneWidget);

      // Re-check now returns A twice: B not stored; A is still the baseline.
      api.mediaStatus.addAll([_media(photo: 'photos_A.jpeg'), _media(photo: 'photos_A.jpeg')]);
      await _recheck(tester, 'photo');
      expect(find.text('Hochgeladen: photos_A.jpeg'), findsNothing);
      expect(find.text('Weiterhin gespeichert: photos_A.jpeg'), findsOneWidget);
    });

    testWidgets('manual re-check with two different reads stays unknown', (tester) async {
      final api = _SubmissionMockApi();
      await _pump(tester, api, picker: _pickJpeg);
      api.mediaStatus.add(_media());
      await _photoTimesOutAfterBody(tester, api);
      expect(find.text(_unknownText), findsOneWidget);

      api.mediaStatus.addAll([_media(), _media(photo: 'photos_B.jpeg')]);
      await _recheck(tester, 'photo');
      expect(find.text(_unknownText), findsOneWidget);
      expect(_submitEnabled(tester), isFalse);
    });

    testWidgets('a 2xx without an object name is reconciled with the server', (tester) async {
      final api = _SubmissionMockApi();
      await _pump(tester, api, picker: _pickJpeg);
      api.mediaStatus.add(_media(photo: 'photos_srv.jpeg'));
      await tester.tap(find.text('Testfoto (optional)'));
      await tester.pump();
      api.uploads.single.result.complete({'success': true});
      await tester.pumpAndSettle();
      expect(api.mediaStatusCalls, 1);
      expect(find.text('Hochgeladen: photos_srv.jpeg'), findsOneWidget);
    });

    testWidgets('slots are initialised from the server when the screen opens', (tester) async {
      final api = _SubmissionMockApi()..initialMedia = _media(idFront: 'identification_old.jpeg');
      await _pump(tester, api, picker: _pickJpeg);
      expect(find.text('Hochgeladen: identification_old.jpeg'), findsOneWidget);
      expect(_submitEnabled(tester), isTrue);
    });

    testWidgets('initial status read failure: all slots unknown, picking and submit blocked',
        (tester) async {
      var picks = 0;
      final api = _SubmissionMockApi()..initialMedia = Exception('offline');
      await _pump(tester, api, picker: (_) async {
        picks++;
        return null;
      });
      expect(find.text(_unknownText), findsWidgets);
      expect(_submitEnabled(tester), isFalse);
      await tester.tap(find.text('Testfoto (optional)'));
      await tester.pumpAndSettle();
      expect(picks, 0);

      api.mediaStatus.addAll([_media(photo: 'photos_X.jpeg'), _media(photo: 'photos_X.jpeg')]);
      await _recheck(tester, 'photo');
      expect(find.text('Hochgeladen: photos_X.jpeg'), findsOneWidget);
    });

    testWidgets('validation of a picked file keeps other tiles and submit blocked', (tester) async {
      final api = _SubmissionMockApi();
      final head = Completer<void>();
      await _pump(tester, api, picker: (_) async => _SlowHeadMedia(head.future));
      await tester.tap(find.byType(Checkbox));
      await tester.pump();
      await tester.tap(find.text('Testfoto (optional)'));
      await tester.pump();
      await tester.pump();
      expect(_submitEnabled(tester), isFalse);
      await tester.tap(find.text('Ausweis Vorderseite'));
      await tester.pump();
      head.complete();
      await tester.pumpAndSettle();
      expect(api.uploads, hasLength(1));
      expect(api.uploads.single.endpoint, 'add-rapid-test-photo');
    });
  });
}

/// A picked file whose header read waits for [gate].
class _SlowHeadMedia extends PickedMedia {
  final Future<void> gate;
  _SlowHeadMedia(this.gate) : super(name: 'slow.jpg', size: 64, bytes: _jpeg());

  @override
  Future<Uint8List> readHead([int count = kMediaHeadBytes]) async {
    await gate;
    return super.readHead(count);
  }
}
