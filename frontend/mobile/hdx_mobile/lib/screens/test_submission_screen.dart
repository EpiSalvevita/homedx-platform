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

enum _SlotStatus { idle, uploading, done, failed }

class _SlotState {
  _SlotStatus status = _SlotStatus.idle;
  String? objectName;
  String? error;

  /// 0..1 while uploading; null when the total is not known yet.
  double? progress;

  /// Last picked file, kept so a failed upload can be retried as-is.
  PickedMedia? pending;
  Completer<void>? abort;
}

class _TestSubmissionScreenState extends State<TestSubmissionScreen> {
  bool _agreement = false;
  bool _submitting = false;
  String? _error;
  final Map<_Slot, _SlotState> _slots = {for (final s in _Slot.values) s: _SlotState()};

  TestService get _testService =>
      TestService(Provider.of<ApiService>(context, listen: false));

  bool get _uploading => _slots.values.any((s) => s.status == _SlotStatus.uploading);

  static MediaKind _kindOf(_Slot slot) => slot == _Slot.video ? MediaKind.video : MediaKind.image;

  Future<PickedMedia?> _pick(MediaKind kind) async {
    final custom = widget.pickMedia;
    if (custom != null) return custom(kind);
    final pick = await FilePicker.platform.pickFiles(
      type: kind == MediaKind.video ? FileType.video : FileType.image,
      withData: true,
    );
    if (pick == null || pick.files.isEmpty) return null;
    final file = pick.files.first;
    final bytes = file.bytes;
    if (bytes == null) return PickedMedia(bytes: Uint8List(0), name: file.name);
    return PickedMedia(bytes: bytes, name: file.name);
  }

  Future<void> _pickAndUpload(_Slot slot) async {
    if (_uploading || _submitting) return;
    final kind = _kindOf(slot);
    final PickedMedia? media;
    try {
      media = await _pick(kind);
    } catch (_) {
      if (!mounted) return;
      setState(() => _slots[slot]!
        ..status = _SlotStatus.failed
        ..error = context.l10n.testUploadReadFailed
        ..pending = null);
      return;
    }
    if (media == null || !mounted) return;

    final invalid = validateMedia(media.bytes, kind);
    if (invalid != null) {
      setState(() => _slots[slot]!
        ..status = _SlotStatus.failed
        ..error = _validationMessage(invalid, kind)
        ..pending = null);
      return;
    }
    await _upload(slot, media);
  }

  Future<void> _retry(_Slot slot) async {
    final media = _slots[slot]!.pending;
    if (media == null || _uploading || _submitting) return;
    await _upload(slot, media);
  }

  void _cancel(_Slot slot) {
    final abort = _slots[slot]!.abort;
    if (abort != null && !abort.isCompleted) abort.complete();
  }

  Future<void> _upload(_Slot slot, PickedMedia media) async {
    final state = _slots[slot]!;
    final abort = Completer<void>();
    setState(() {
      _error = null;
      state
        ..status = _SlotStatus.uploading
        ..progress = 0
        ..error = null
        ..pending = media
        ..abort = abort;
    });

    void onProgress(int sent, int total) {
      if (!mounted || total <= 0) return;
      setState(() => state.progress = (sent / total).clamp(0.0, 1.0));
    }

    try {
      final service = _testService;
      final String name;
      switch (slot) {
        case _Slot.photo:
          name = await service.uploadTestPhoto(widget.rapidTestId, media.bytes, media.name,
              onProgress: onProgress, abortTrigger: abort.future);
        case _Slot.video:
          name = await service.uploadTestVideo(widget.rapidTestId, media.bytes, media.name,
              onProgress: onProgress, abortTrigger: abort.future);
        case _Slot.idFront:
          name = await service.uploadIdPhoto(widget.rapidTestId, media.bytes, media.name,
              type: 'front', onProgress: onProgress, abortTrigger: abort.future);
        case _Slot.idBack:
          name = await service.uploadIdPhoto(widget.rapidTestId, media.bytes, media.name,
              type: 'back', onProgress: onProgress, abortTrigger: abort.future);
      }
      if (!mounted) return;
      setState(() => state
        ..status = _SlotStatus.done
        ..objectName = name
        ..pending = null);
    } on UploadCancelledException {
      if (!mounted) return;
      // A previously completed upload for this slot stays attached on the server.
      setState(() => state
        ..status = state.objectName != null ? _SlotStatus.done : _SlotStatus.idle
        ..error = context.l10n.testUploadCancelled);
    } catch (e) {
      if (!mounted) return;
      setState(() => state
        ..status = _SlotStatus.failed
        ..error = _uploadErrorMessage(e, _kindOf(slot)));
    } finally {
      state.abort = null;
      state.progress = null;
    }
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
    if (_submitting) return;
    if (_uploading) {
      setState(() => _error = context.l10n.testUploadWaitBeforeSubmit);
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
    } catch (e) {
      if (mounted) setState(() => _error = e.toString().replaceAll('Exception: ', ''));
    } finally {
      if (mounted) setState(() => _submitting = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final busy = _submitting || _uploading;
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
          if (_uploading) ...[
            const SizedBox(height: 12),
            Text(
              context.l10n.testUploadWaitBeforeSubmit,
              style: FigmaUi.rubik(fontSize: 13, color: AppTheme.textColorSecondary),
            ),
          ],
          const SizedBox(height: 24),
          NeumorphicPillButton(
            label: _submitting ? context.l10n.testSending : context.l10n.testSubmitButton,
            height: 52,
            onPressed: busy ? null : _submit,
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

  Widget _uploadTile(_Slot slot, String label) {
    final state = _slots[slot]!;
    final uploading = state.status == _SlotStatus.uploading;
    final failed = state.status == _SlotStatus.failed;
    final done = state.status == _SlotStatus.done;
    final canPick = !_uploading && !_submitting;

    Widget? subtitle;
    if (uploading) {
      final percent = ((state.progress ?? 0) * 100).round();
      subtitle = Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          const SizedBox(height: 6),
          LinearProgressIndicator(
            key: Key('upload-progress-${slot.name}'),
            value: state.progress,
            color: AppTheme.primaryColor,
            backgroundColor: AppTheme.primaryLight,
          ),
          const SizedBox(height: 4),
          Text(context.l10n.testUploadProgress(percent)),
        ],
      );
    } else if (state.error != null) {
      subtitle = Text(
        state.error!,
        style: TextStyle(color: failed ? AppTheme.errorColor : AppTheme.textColorSecondary),
      );
    } else if (done && state.objectName != null) {
      subtitle = Text(context.l10n.testUploadedAs(state.objectName!));
    }

    final Widget trailing;
    if (uploading) {
      trailing = IconButton(
        key: Key('upload-cancel-${slot.name}'),
        icon: const Icon(Icons.close, color: AppTheme.textColorSecondary),
        tooltip: context.l10n.testUploadCancelAction,
        onPressed: () => _cancel(slot),
      );
    } else if (failed && state.pending != null) {
      trailing = IconButton(
        key: Key('upload-retry-${slot.name}'),
        icon: const Icon(Icons.refresh, color: AppTheme.primaryColor),
        tooltip: context.l10n.testUploadRetryAction,
        onPressed: canPick ? () => _retry(slot) : null,
      );
    } else {
      trailing = Icon(
        done ? Icons.check_circle : Icons.upload_file,
        color: done ? AppTheme.successColor : AppTheme.primaryColor,
      );
    }

    return Padding(
      padding: const EdgeInsets.only(bottom: 12),
      child: ListTile(
        key: Key('upload-tile-${slot.name}'),
        tileColor: AppTheme.baseColor,
        shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(12)),
        title: Text(label),
        subtitle: subtitle,
        trailing: trailing,
        onTap: canPick ? () => _pickAndUpload(slot) : null,
      ),
    );
  }
}
