import 'dart:async';
import 'dart:typed_data';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:go_router/go_router.dart';
import 'package:hdx_mobile/screens/test_submission_screen.dart';
import 'package:hdx_mobile/core/api_service.dart';
import 'package:hdx_mobile/utils/media_upload_validation.dart';
import 'package:provider/provider.dart';

class _UploadCall {
  final String endpoint;
  final Map<String, String>? fields;
  final void Function(int, int)? onProgress;
  final Future<void>? abortTrigger;
  final Completer<Map<String, dynamic>> result = Completer();

  _UploadCall(this.endpoint, this.fields, this.onProgress, this.abortTrigger) {
    abortTrigger?.then((_) {
      if (!result.isCompleted) result.completeError(UploadCancelledException());
    });
  }
}

class _SubmissionMockApi extends ApiService {
  _SubmissionMockApi() : super(baseUrl: 'http://mock');

  int finalizeCalls = 0;
  Map<String, dynamic>? finalizeBody;
  Completer<void>? holdFinalize;
  final List<_UploadCall> uploads = [];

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
      return {'success': true};
    }
    return {'success': false};
  }

  @override
  Future<Map<String, dynamic>> uploadFile(
    String endpoint, {
    required Uint8List bytes,
    required String filename,
    String fieldName = 'media',
    Map<String, String>? additionalFields,
    bool includeAuth = true,
    void Function(int sent, int total)? onProgress,
    Future<void>? abortTrigger,
  }) {
    final call = _UploadCall(endpoint, additionalFields, onProgress, abortTrigger);
    uploads.add(call);
    return call.result.future;
  }
}

Uint8List _jpeg([int length = 64]) {
  final b = Uint8List(length);
  b.setRange(0, 3, [0xff, 0xd8, 0xff]);
  return b;
}

Future<void> _pump(
  WidgetTester tester,
  _SubmissionMockApi api, {
  MediaPicker? picker,
}) async {
  final router = GoRouter(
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

  await tester.binding.setSurfaceSize(const Size(800, 1400));
  addTearDown(() => tester.binding.setSurfaceSize(null));

  await tester.pumpWidget(
    Provider<ApiService>.value(
      value: api,
      child: MaterialApp.router(routerConfig: router),
    ),
  );
  await tester.pumpAndSettle();
}

Future<PickedMedia?> _pickJpeg(MediaKind _) async => PickedMedia(bytes: _jpeg(), name: 'photo.jpg');

void main() {
  testWidgets('submission screen shows steps and requires agreement', (tester) async {
    final api = _SubmissionMockApi();
    await _pump(tester, api);

    expect(find.text('Test abschließen'), findsOneWidget);
    expect(find.text('RheumaCheck'), findsOneWidget);
    expect(find.text('Cube-Ergebnis: NEGATIVE'), findsOneWidget);
    expect(find.text('Testfoto (optional)'), findsOneWidget);
    expect(find.text('Ausweis Vorderseite'), findsOneWidget);

    final submit = find.text('Test absenden');
    await tester.ensureVisible(submit);
    await tester.tap(submit);
    await tester.pumpAndSettle();
    expect(find.text('Bitte stimmen Sie den Bedingungen zu.'), findsOneWidget);
    expect(api.finalizeCalls, 0);

    await tester.tap(find.byType(Checkbox));
    await tester.pumpAndSettle();
    await tester.ensureVisible(submit);
    await tester.tap(submit);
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

    // Submit is disabled while an upload runs, and other tiles cannot start one.
    await tester.tap(find.byType(Checkbox));
    await tester.pump();
    await tester.tap(find.text('Test absenden'), warnIfMissed: false);
    await tester.tap(find.text('Ausweis Vorderseite'));
    await tester.pump();
    expect(api.finalizeCalls, 0);
    expect(api.uploads, hasLength(1));

    call.result.complete({'success': true, 'objectName': 'photos_abc.jpeg'});
    await tester.pumpAndSettle();
    expect(find.byKey(const Key('upload-progress-photo')), findsNothing);
    expect(find.text('Hochgeladen: photos_abc.jpeg'), findsOneWidget);
  });

  testWidgets('cancel aborts the upload and shows a cancelled message', (tester) async {
    final api = _SubmissionMockApi();
    await _pump(tester, api, picker: _pickJpeg);

    await tester.tap(find.text('Ausweis Vorderseite'));
    await tester.pump();
    expect(api.uploads.single.endpoint, 'add-identification-photo');
    expect(api.uploads.single.fields, {'rapidTestId': 'rt-1', 'type': 'front'});

    await tester.tap(find.byKey(const Key('upload-cancel-idFront')));
    await tester.pumpAndSettle();

    expect(find.text('Upload abgebrochen.'), findsOneWidget);
    expect(find.byKey(const Key('upload-progress-idFront')), findsNothing);
    expect(find.byKey(const Key('upload-retry-idFront')), findsNothing);
  });

  testWidgets('failed upload shows a localized error and retry re-sends the same file', (tester) async {
    final api = _SubmissionMockApi();
    var picks = 0;
    await _pump(tester, api, picker: (kind) async {
      picks++;
      return PickedMedia(bytes: _jpeg(), name: 'photo.jpg');
    });

    await tester.tap(find.text('Ausweis Rückseite'));
    await tester.pump();
    api.uploads.single.result.completeError(
      ApiException('Network error: Connection refused. Check your connection and server URL: http://mock', 0),
    );
    await tester.pumpAndSettle();

    expect(
      find.text('Upload fehlgeschlagen: keine Verbindung zum Server. '
          'Bitte prüfen Sie Ihre Verbindung und versuchen Sie es erneut.'),
      findsOneWidget,
    );
    expect(find.textContaining('Connection refused'), findsNothing);

    await tester.tap(find.byKey(const Key('upload-retry-idBack')));
    await tester.pump();
    expect(picks, 1);
    expect(api.uploads, hasLength(2));
    expect(api.uploads.last.fields, {'rapidTestId': 'rt-1', 'type': 'back'});
    api.uploads.last.result.complete({'success': true, 'objectName': 'identification_x.jpeg'});
    await tester.pumpAndSettle();
    expect(find.text('Hochgeladen: identification_x.jpeg'), findsOneWidget);
  });

  testWidgets('server rejection is mapped to a localized message', (tester) async {
    final api = _SubmissionMockApi();
    await _pump(tester, api, picker: _pickJpeg);

    await tester.tap(find.text('Testfoto (optional)'));
    await tester.pump();
    api.uploads.single.result.complete({'success': false, 'error': 'File size exceeds 10MB limit'});
    await tester.pumpAndSettle();
    expect(find.text('Die Datei ist zu groß (maximal 10 MB).'), findsOneWidget);
  });

  testWidgets('too-large file is rejected before upload', (tester) async {
    final api = _SubmissionMockApi();
    await _pump(tester, api, picker: (_) async => PickedMedia(
          bytes: _jpeg(MediaUploadLimits.maxImageBytes + 1),
          name: 'big.jpg',
        ));

    await tester.tap(find.text('Testfoto (optional)'));
    await tester.pumpAndSettle();
    expect(api.uploads, isEmpty);
    expect(find.text('Die Datei ist zu groß (maximal 10 MB).'), findsOneWidget);
  });

  testWidgets('wrong file type is rejected before upload', (tester) async {
    final api = _SubmissionMockApi();
    await _pump(tester, api, picker: (_) async => PickedMedia(
          bytes: Uint8List.fromList('%PDF-1.4 synthetic'.codeUnits),
          name: 'doc.pdf',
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
    final submit = find.text('Test absenden');
    await tester.ensureVisible(submit);
    await tester.tap(submit);
    await tester.pump();
    expect(find.text('Wird gesendet…'), findsOneWidget);
    await tester.tap(find.text('Wird gesendet…'), warnIfMissed: false);
    await tester.pump();
    expect(api.finalizeCalls, 1);

    api.holdFinalize!.complete();
    await tester.pumpAndSettle();
    expect(api.finalizeCalls, 1);
    expect(find.text('Results'), findsOneWidget);
  });
}
