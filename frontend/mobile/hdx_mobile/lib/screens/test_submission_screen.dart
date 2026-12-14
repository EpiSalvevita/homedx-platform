import 'dart:async';

import 'package:file_picker/file_picker.dart';
import 'package:flutter/foundation.dart';
import 'package:flutter/material.dart';
import 'package:go_router/go_router.dart';
import 'package:provider/provider.dart';
import '../config/app_theme.dart';
import '../core/api_service.dart';
import '../services/test_service.dart';
import '../utils/media_upload_validation.dart';
import '../widgets/figma_ui.dart';
import '../l10n/l10n_ext.dart';

/// Picks one file of [kind]; returns null when the user cancels.
typedef MediaPicker = Future<PickedMedia?> Function(MediaKind kind);

class TestSubmissionScreen extends StatefulWidget {
  final String testTypeId;
  final String testTypeName;
  final String rapidTestId;
  final String? cubeResult;

  /// Test seam: replaces the platform file picker.
  @visibleForTesting
  final MediaPicker? pickMedia;

  const TestSubmissionScreen({
    super.key,
    required this.testTypeId,
    required this.testTypeName,
    required this.rapidTestId,
    this.cubeResult,
    this.pickMedia,
  });

  @override
  State<TestSubmissionScreen> createState() => _TestSubmissionScreenState();
}

enum _Slot { photo, video, idFront, idBack }

/// loading: first server read on open; idle: settled (shows the
/// server-confirmed object, if any); uploading; checking: re-reading the
/// server; done: a new upload confirmed by the server; failed: the last
/// attempt was not stored (server-confirmed); unknown: the server state could
/// not be established (picking and Submit blocked until re-checked).
enum _SlotStatus { loading, idle, uploading, checking, done, failed, unknown }

class _SlotState {
  _SlotStatus status = _SlotStatus.loading;

  /// Last object name the server confirmed for this slot (the baseline for
  /// reconciliation). Kept while the slot is unknown, but not displayed then.
  /// Never set from a guess: only from a 2xx upload response with a name or
  /// from a status read.
  String? confirmed;

  /// False until [confirmed] has been read from the server at least once.
  bool confirmedKnown = false;

  /// True once an upload was attempted for this slot (changes the wording for
  /// a retained earlier file).
  bool attempted = false;
  String? error;

  /// 0..1 while uploading.
  double? progress;

  /// True once the last attempt's whole request body was handed to the HTTP
  /// client; from then on the server may store the file, so cancel is disabled
  /// and an unanswered attempt is ambiguous.
  bool bodySent = false;

  /// Last picked file, kept so a failed upload can be retried as-is.
  PickedMedia? pending;
  Completer<void>? abort;
}

class _TestSubmissionScreenState extends State<TestSubmissionScreen> {
  /// Gap between the two reads of a manual re-check.
  static const Duration recheckDelay = Duration(milliseconds: 1500);

  bool _agreement = false;
  bool _submitting = false;
  bool _picking = false;
  String? _error;
  final Map<_Slot, _SlotState> _slots = {for (final s in _Slot.values) s: _SlotState()};

  TestService get _testService =>
      TestService(Provider.of<ApiService>(context, listen: false));

  bool _slotIs(Set<_SlotStatus> statuses) => _slots.values.any((s) => statuses.contains(s.status));

  bool get _uploadBusy =>
      _slotIs({_SlotStatus.loading, _SlotStatus.uploading, _SlotStatus.checking});

  bool get _hasUnknown => _slotIs({_SlotStatus.unknown});

  /// Blocks picking, retry, re-check and submit.
  bool get _busy => _picking || _submitting || _uploadBusy;

  bool _canPick(_Slot slot) => !_busy && _slots[slot]!.status != _SlotStatus.unknown;

  static MediaKind _kindOf(_Slot slot) => slot == _Slot.video ? MediaKind.video : MediaKind.image;

  static String? _serverName(TestMediaStatus status, _Slot slot) => switch (slot) {
        _Slot.photo => status.photo,
        _Slot.video => status.video,
        _Slot.idFront => status.idFront,
        _Slot.idBack => status.idBack,
      };

  @override
  void initState() {
    super.initState();
    _loadInitialStatus();
  }

  /// Initialises every slot from the server, so files attached earlier (for
  /// example before an app restart) are shown and used as the baseline.
  Future<void> _loadInitialStatus() async {
    try {
      final status = await _testService.getMediaStatus(widget.rapidTestId);
      if (!mounted) return;
      setState(() {
        for (final slot in _Slot.values) {
          _slots[slot]!
            ..confirmed = _serverName(status, slot)
            ..confirmedKnown = true
            ..status = _SlotStatus.idle;
        }
      });
    } catch (_) {
      if (!mounted) return;
      setState(() {
        for (final state in _slots.values) {
          state
            ..status = _SlotStatus.unknown
            ..error = context.l10n.testUploadStatusUnknown;
        }
      });
    }
  }

  @override
  void dispose() {
    // Leaving the screen cancels running uploads; nothing keeps running silently.
    for (final state in _slots.values) {
      final abort = state.abort;
      if (abort != null && !abort.isCompleted) abort.complete();
    }
    super.dispose();
  }

  Future<PickedMedia?> _pick(MediaKind kind) async {
    final custom = widget.pickMedia;
    if (custom != null) return custom(kind);
    final pick = await FilePicker.platform.pickFiles(
      type: kind == MediaKind.video ? FileType.video : FileType.image,
      // Mobile: path only, the file is streamed from disk. Web has no paths,
      // so the browser supplies the bytes (held in memory, max 100 MB).
      withData: kIsWeb,
    );
    if (pick == null || pick.files.isEmpty) return null;
    final file = pick.files.first;
    return PickedMedia(
      name: file.name,
      size: file.size,
      bytes: kIsWeb ? file.bytes : null,
      path: kIsWeb ? null : file.path,
    );
  }

  /// [_picking] stays true from opening the picker until the upload has
  /// started (or validation failed), so nothing else can start in between.
  Future<void> _pickAndUpload(_Slot slot) async {
    if (!_canPick(slot)) return;
    final kind = _kindOf(slot);
    setState(() => _picking = true);
    try {
      PickedMedia? media;
      try {
        media = await _pick(kind);
      } catch (_) {
        if (mounted) _setFailed(slot, context.l10n.testUploadReadFailed, keepPending: false);
        return;
      }
      if (!mounted || media == null) return;

      // Size first, from metadata only: an oversize file is never read.
      final sizeError = validateMediaSize(media.size, kind);
      if (sizeError != null) {
        _setFailed(slot, _validationMessage(sizeError, kind), keepPending: false);
        return;
      }
      if (!media.isReadable) {
        _setFailed(slot, context.l10n.testUploadReadFailed, keepPending: false);
        return;
      }
      MediaValidationError? typeError;
      try {
        typeError = validateMediaHead(await media.readHead(), kind);
      } catch (_) {
        if (mounted) _setFailed(slot, context.l10n.testUploadReadFailed, keepPending: false);
        return;
      }
      if (!mounted) return;
      if (typeError != null) {
        _setFailed(slot, _validationMessage(typeError, kind), keepPending: false);
        return;
      }
      // Hand over from "picking" to "uploading" in one frame.
      _picking = false;
      await _upload(slot, media);
    } finally {
      if (mounted && _picking) setState(() => _picking = false);
    }
  }

  void _setFailed(_Slot slot, String message, {required bool keepPending}) {
    setState(() {
      final state = _slots[slot]!;
      state
        ..status = _SlotStatus.failed
        ..error = message;
      if (!keepPending) state.pending = null;
    });
  }

  Future<void> _retry(_Slot slot) async {
    final media = _slots[slot]!.pending;
    if (media == null || !_canPick(slot)) return;
    await _upload(slot, media);
  }

  void _cancel(_Slot slot) {
    final state = _slots[slot]!;
    if (state.bodySent) return;
    final abort = state.abort;
    if (abort != null && !abort.isCompleted) abort.complete();
  }

  Future<void> _upload(_Slot slot, PickedMedia media) async {
    final state = _slots[slot]!;
    final abort = Completer<void>();
    setState(() {
      _error = null;
      state
        ..status = _SlotStatus.uploading
        ..attempted = true
        ..progress = 0
        ..bodySent = false
        ..error = null
        ..pending = media
        ..abort = abort;
    });

    void onProgress(int sent, int total) {
      if (total <= 0) return;
      // Set synchronously (before the chunk is handed on), then repaint.
      if (sent >= total) state.bodySent = true;
      state.progress = (sent / total).clamp(0.0, 1.0);
      if (mounted) setState(() {});
    }

    final service = _testService;
    try {
      final String name;
      switch (slot) {
        case _Slot.photo:
          name = await service.uploadTestPhoto(widget.rapidTestId, media,
              onProgress: onProgress, abortTrigger: abort.future);
        case _Slot.video:
          name = await service.uploadTestVideo(widget.rapidTestId, media,
              onProgress: onProgress, abortTrigger: abort.future);
        case _Slot.idFront:
          name = await service.uploadIdPhoto(widget.rapidTestId, media,
              type: 'front', onProgress: onProgress, abortTrigger: abort.future);
        case _Slot.idBack:
          name = await service.uploadIdPhoto(widget.rapidTestId, media,
              type: 'back', onProgress: onProgress, abortTrigger: abort.future);
      }
      if (!mounted) return;
      if (name.isEmpty) {
        // 2xx without an object name: the server answered after receiving the
        // body, but we cannot tell what it stored.
        state.bodySent = true;
        await _reconcile(slot, service: service, cancelled: false,
            message: context.l10n.testUploadFailed, manual: false);
        return;
      }
      setState(() => state
        ..status = _SlotStatus.done
        ..confirmed = name
        ..confirmedKnown = true
        ..error = null
        ..pending = null);
    } catch (e) {
      if (!mounted) return;
      if (_isDefinitiveRejection(e)) {
        // The server answered and refused the file: nothing new was stored.
        _setFailed(slot, _uploadErrorMessage(e, _kindOf(slot)), keepPending: true);
      } else {
        await _reconcile(
          slot,
          service: service,
          cancelled: e is UploadCancelledException,
          message: _uploadErrorMessage(e, _kindOf(slot)),
          manual: false,
        );
      }
    } finally {
      state.abort = null;
      state.progress = null;
    }
  }

  /// A server response that refused the upload (validation, 4xx, auth).
  /// Everything else (cancel, timeout, network error, 5xx) is ambiguous.
  static bool _isDefinitiveRejection(Object e) {
    if (e is UploadCancelledException) return false;
    if (e is UploadRejectedException) return true;
    return e is ApiException && e.statusCode >= 400 && e.statusCode < 500;
  }

  /// Re-reads which file the server holds for [slot] and shows that state.
  ///
  /// Rules: "done" only when the server holds an object different from the
  /// last server-confirmed baseline AND the attempt's body was fully sent.
  /// Server still on the baseline after a fully sent body: unknown (it may
  /// still be storing), except after a manual re-check with two matching
  /// reads [recheckDelay] apart, which settles it as "not stored". A read
  /// failure or two different reads: unknown. The baseline is never shown as
  /// current while unknown.
  Future<void> _reconcile(
    _Slot slot, {
    TestService? service,
    required bool cancelled,
    required String message,
    required bool manual,
  }) async {
    final state = _slots[slot]!;
    final svc = service ?? _testService;
    setState(() => state
      ..status = _SlotStatus.checking
      ..error = null);

    String? server;
    try {
      server = _serverName(await svc.getMediaStatus(widget.rapidTestId), slot);
      if (manual) {
        await Future<void>.delayed(recheckDelay);
        final again = _serverName(await svc.getMediaStatus(widget.rapidTestId), slot);
        if (again != server) throw StateError('server state still changing');
      }
    } catch (_) {
      if (!mounted) return;
      setState(() => state
        ..status = _SlotStatus.unknown
        ..error = context.l10n.testUploadStatusUnknown);
      return;
    }
    if (!mounted) return;

    setState(() {
      final baseline = state.confirmed;
      if (!state.confirmedKnown) {
        // Never had a server read (initial read failed): take it as is.
        state
          ..status = _SlotStatus.idle
          ..confirmed = server
          ..confirmedKnown = true
          ..error = null;
      } else if (server != baseline) {
        if (state.attempted && state.bodySent) {
          // The new file was stored despite the error or cancel.
          state
            ..status = _SlotStatus.done
            ..confirmed = server
            ..pending = null
            ..error = null;
        } else if (manual) {
          // Changed without our body being sent (another device?): show the
          // server's file as the current state, not as this upload.
          state
            ..status = _SlotStatus.idle
            ..confirmed = server
            ..error = null;
        } else {
          state
            ..status = _SlotStatus.unknown
            ..error = context.l10n.testUploadStatusUnknown;
        }
      } else if (state.attempted && state.bodySent && !manual) {
        // Body fully sent but nothing new yet: the server may still store it.
        state
          ..status = _SlotStatus.unknown
          ..error = context.l10n.testUploadStatusUnknown;
      } else {
        // Server confirms nothing new was stored; the baseline stays.
        state
          ..status = cancelled ? _SlotStatus.idle : _SlotStatus.failed
          ..error = cancelled ? context.l10n.testUploadCancelled : message;
      }
    });
  }

  Future<void> _recheck(_Slot slot) async {
    if (_busy) return;
    await _reconcile(
      slot,
      cancelled: false,
      message: context.l10n.testUploadFailed,
      manual: true,
    );
  }

  String _validationMessage(MediaValidationError error, MediaKind kind) {
    switch (error) {
      case MediaValidationError.empty:
        return context.l10n.testUploadReadFailed;
      case MediaValidationError.tooLarge:
        return context.l10n.testUploadTooLarge(MediaUploadLimits.maxMegabytes(kind));
      case MediaValidationError.unsupportedType:
        return context.l10n.testUploadUnsupportedType(MediaUploadLimits.allowedFormats(kind));
    }
  }

  /// Maps upload errors to localized text. Server messages are never shown raw.
  String _uploadErrorMessage(Object error, MediaKind kind) {
    final message = error is ApiException ? error.message : error.toString();
    final lower = message.toLowerCase();
    if (lower.contains('too large') || lower.contains('size exceeds')) {
      return context.l10n.testUploadTooLarge(MediaUploadLimits.maxMegabytes(kind));
    }
    if (lower.contains('file type is not allowed')) {
      return context.l10n.testUploadUnsupportedType(MediaUploadLimits.allowedFormats(kind));
    }
    if (error is ApiException &&
        error is! UnauthorizedException &&
        error.statusCode == 0 &&
        (message.startsWith('Connection timeout') || message.startsWith('Network error'))) {
      return context.l10n.testUploadNetworkError;
    }
    return context.l10n.testUploadFailed;
  }

  Future<void> _submit() async {
    if (_submitting || _picking) return;
    if (_uploadBusy) {
      setState(() => _error = context.l10n.testUploadWaitBeforeSubmit);
      return;
    }
    if (_hasUnknown) {
      setState(() => _error = context.l10n.testUploadCheckBeforeSubmit);
      return;
    }
    if (!_agreement) {
      setState(() => _error = context.l10n.testAgreeTermsError);
      return;
    }
    setState(() {
      _submitting = true;
      _error = null;
    });
    try {
      await _testService.finalizeSubmission(
        widget.rapidTestId,
        agreementGiven: true,
      );
      if (!mounted) return;
      context.go('/results');
    } catch (_) {
      if (mounted) setState(() => _error = context.l10n.testSubmitFailed);
    } finally {
      if (mounted) setState(() => _submitting = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final blocked = _busy || _hasUnknown;
    return FigmaScreen(
      header: FigmaBackHeader(
        title: context.l10n.testSubmitTitle,
        blueTopBar: true,
        onBack: () => context.go('/home'),
      ),
      body: ListView(
        padding: const EdgeInsets.all(AppTheme.screenHorizontalPadding),
        children: [
          Text(
            widget.testTypeName,
            style: FigmaUi.rubik(
              fontSize: 20,
              fontWeight: FontWeight.w600,
              color: AppTheme.textColor,
            ),
          ),
          if (widget.cubeResult != null) ...[
            const SizedBox(height: 8),
            Text(
              context.l10n.testCubeResult(widget.cubeResult!),
              style: FigmaUi.rubik(color: AppTheme.textColorSecondary),
            ),
          ],
          const SizedBox(height: 24),
          _uploadTile(_Slot.photo, context.l10n.testPhotoOptional),
          _uploadTile(_Slot.video, context.l10n.testVideoOptional),
          _uploadTile(_Slot.idFront, context.l10n.testIdFront),
          _uploadTile(_Slot.idBack, context.l10n.testIdBack),
          const SizedBox(height: 16),
          CheckboxListTile(
            value: _agreement,
            onChanged: (v) => setState(() => _agreement = v ?? false),
            title: Text(context.l10n.testAgreementText),
            controlAffinity: ListTileControlAffinity.leading,
          ),
          Padding(
            padding: const EdgeInsets.only(left: 16),
            child: Wrap(
              spacing: 16,
              children: [
                _legalLink(context, context.l10n.testTermsLink, 'TERMS_CONDITIONS'),
                _legalLink(context, context.l10n.testPrivacyLink, 'PRIVACY_POLICY'),
              ],
            ),
          ),
          if (_error != null) ...[
            const SizedBox(height: 12),
            Text(_error!, style: TextStyle(color: AppTheme.errorColor)),
          ],
          if (_uploadBusy || _hasUnknown) ...[
            const SizedBox(height: 12),
            Text(
              _uploadBusy
                  ? context.l10n.testUploadWaitBeforeSubmit
                  : context.l10n.testUploadCheckBeforeSubmit,
              style: FigmaUi.rubik(fontSize: 13, color: AppTheme.textColorSecondary),
            ),
          ],
          const SizedBox(height: 24),
          NeumorphicPillButton(
            label: _submitting ? context.l10n.testSending : context.l10n.testSubmitButton,
            height: 52,
            onPressed: blocked ? null : _submit,
          ),
        ],
      ),
    );
  }

  Widget _legalLink(BuildContext context, String label, String legalPageType) {
    return GestureDetector(
      onTap: () => context.push('/legal/$legalPageType'),
      child: Text(
        label,
        style: FigmaUi.rubik(fontSize: 12, color: AppTheme.primaryBlue)
            .copyWith(decoration: TextDecoration.underline),
      ),
    );
  }

  Widget? _subtitle(_Slot slot, _SlotState state) {
    switch (state.status) {
      case _SlotStatus.uploading:
        final percent = ((state.progress ?? 0) * 100).round();
        return Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            const SizedBox(height: 6),
            LinearProgressIndicator(
              key: Key('upload-progress-${slot.name}'),
              value: state.bodySent ? null : state.progress,
              color: AppTheme.primaryColor,
              backgroundColor: AppTheme.primaryLight,
            ),
            const SizedBox(height: 4),
            // Neutral wording: on web the browser may still be buffering.
            Text(state.bodySent
                ? context.l10n.testUploadFinishing
                : context.l10n.testUploadProgress(percent)),
          ],
        );
      case _SlotStatus.loading:
      case _SlotStatus.checking:
        return Text(context.l10n.testUploadChecking);
      case _SlotStatus.unknown:
        return Text(
          context.l10n.testUploadStatusUnknown,
          style: TextStyle(color: AppTheme.errorColor),
        );
      case _SlotStatus.idle:
      case _SlotStatus.done:
      case _SlotStatus.failed:
        final lines = <Widget>[
          if (state.error != null)
            Text(
              state.error!,
              style: TextStyle(
                color: state.status == _SlotStatus.failed
                    ? AppTheme.errorColor
                    : AppTheme.textColorSecondary,
              ),
            ),
          if (state.confirmed != null)
            Text(state.status == _SlotStatus.done || !state.attempted
                ? context.l10n.testUploadedAs(state.confirmed!)
                : context.l10n.testUploadRetained(state.confirmed!)),
        ];
        if (lines.isEmpty) return null;
        return Column(crossAxisAlignment: CrossAxisAlignment.start, children: lines);
    }
  }

  Widget _trailing(_Slot slot, _SlotState state) {
    switch (state.status) {
      case _SlotStatus.uploading:
        return IconButton(
          key: Key('upload-cancel-${slot.name}'),
          icon: const Icon(Icons.close, color: AppTheme.textColorSecondary),
          tooltip: context.l10n.testUploadCancelAction,
          onPressed: state.bodySent ? null : () => _cancel(slot),
        );
      case _SlotStatus.loading:
      case _SlotStatus.checking:
        return const SizedBox(
          width: 24,
          height: 24,
          child: CircularProgressIndicator(strokeWidth: 2),
        );
      case _SlotStatus.unknown:
        return IconButton(
          key: Key('upload-recheck-${slot.name}'),
          icon: const Icon(Icons.sync, color: AppTheme.primaryColor),
          tooltip: context.l10n.testUploadRecheckAction,
          onPressed: _busy ? null : () => _recheck(slot),
        );
      case _SlotStatus.failed when state.pending != null:
        return IconButton(
          key: Key('upload-retry-${slot.name}'),
          icon: const Icon(Icons.refresh, color: AppTheme.primaryColor),
          tooltip: context.l10n.testUploadRetryAction,
          onPressed: _busy ? null : () => _retry(slot),
        );
      default:
        final done = state.confirmed != null;
        return Icon(
          done ? Icons.check_circle : Icons.upload_file,
          color: done ? AppTheme.successColor : AppTheme.primaryColor,
        );
    }
  }

  Widget _uploadTile(_Slot slot, String label) {
    final state = _slots[slot]!;
    return Padding(
      padding: const EdgeInsets.only(bottom: 12),
      child: ListTile(
        key: Key('upload-tile-${slot.name}'),
        tileColor: AppTheme.baseColor,
        shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(12)),
        title: Text(label),
        subtitle: _subtitle(slot, state),
        trailing: _trailing(slot, state),
        onTap: _canPick(slot) ? () => _pickAndUpload(slot) : null,
      ),
    );
  }
}
