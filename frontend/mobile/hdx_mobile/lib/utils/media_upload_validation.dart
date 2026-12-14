import 'dart:typed_data';

import 'media_file_io.dart';

/// Client-side pre-checks for media uploads. They mirror the backend
/// (backend/src/config/media-upload.config.ts and
/// backend/src/services/file-upload.service.ts) so obvious rejections are
/// caught before any bytes are sent. The backend stays authoritative.
enum MediaKind { image, video }

enum MediaValidationError { empty, tooLarge, unsupportedType }

class MediaUploadLimits {
  MediaUploadLimits._();

  static const int maxImageBytes = 10 * 1024 * 1024;
  static const int maxVideoBytes = 100 * 1024 * 1024;

  static int maxBytes(MediaKind kind) =>
      kind == MediaKind.video ? maxVideoBytes : maxImageBytes;

  static int maxMegabytes(MediaKind kind) => maxBytes(kind) ~/ (1024 * 1024);

  /// User-facing list of accepted formats.
  static String allowedFormats(MediaKind kind) =>
      kind == MediaKind.video ? 'MP4, MOV, WebM' : 'JPEG, PNG, GIF';
}

/// Number of leading bytes needed for magic-byte detection (as the backend).
const int kMediaHeadBytes = 16;

/// A file the user picked. On mobile only [path] and [size] are set, so the
/// file is never read into memory (only its first 16 bytes for the type check,
/// then streamed for the upload). On web the picker supplies [bytes].
class PickedMedia {
  final String name;
  final int size;
  final Uint8List? bytes;
  final String? path;

  const PickedMedia({required this.name, required this.size, this.bytes, this.path});

  factory PickedMedia.fromBytes(Uint8List bytes, String name) =>
      PickedMedia(name: name, size: bytes.length, bytes: bytes);

  bool get isReadable => bytes != null || path != null;

  /// First [count] bytes, for magic-byte detection.
  Future<Uint8List> readHead([int count = kMediaHeadBytes]) async {
    final b = bytes;
    if (b != null) return Uint8List.sublistView(b, 0, b.length < count ? b.length : count);
    final p = path;
    if (p != null) return readFileHead(p, count);
    throw StateError('Picked file has neither bytes nor a path');
  }

  /// Opens the content for upload; can be called again for a retry.
  Stream<List<int>> openRead() {
    final b = bytes;
    if (b != null) return Stream<List<int>>.value(b);
    final p = path;
    if (p != null) return openFileStream(p);
    throw StateError('Picked file has neither bytes nor a path');
  }
}

const _mp4Brands = ['isom', 'iso2', 'mp41', 'mp42', 'avc1', 'M4V '];

/// Detects the media type from magic bytes, like the backend does.
/// Returns 'image/jpeg', 'image/png', 'image/gif', 'video/webm',
/// 'video/quicktime', 'video/mp4' or null.
String? detectMediaMime(Uint8List b) {
  if (b.length >= 3 && b[0] == 0xff && b[1] == 0xd8 && b[2] == 0xff) return 'image/jpeg';
  if (b.length >= 8 && b[0] == 0x89 && b[1] == 0x50 && b[2] == 0x4e && b[3] == 0x47) {
    return 'image/png';
  }
  if (b.length >= 6 && b[0] == 0x47 && b[1] == 0x49 && b[2] == 0x46) return 'image/gif';
  if (b.length >= 4 && b[0] == 0x1a && b[1] == 0x45 && b[2] == 0xdf && b[3] == 0xa3) {
    return 'video/webm';
  }
  if (b.length >= 12 && String.fromCharCodes(b.sublist(4, 8)) == 'ftyp') {
    final brand = String.fromCharCodes(b.sublist(8, 12));
    if (brand == 'qt  ') return 'video/quicktime';
    if (_mp4Brands.contains(brand)) return 'video/mp4';
  }
  return null;
}

/// Size check only; run it before reading any content.
MediaValidationError? validateMediaSize(int size, MediaKind kind) {
  if (size <= 0) return MediaValidationError.empty;
  if (size > MediaUploadLimits.maxBytes(kind)) return MediaValidationError.tooLarge;
  return null;
}

/// Type check on the first bytes of the file.
MediaValidationError? validateMediaHead(Uint8List head, MediaKind kind) {
  final mime = detectMediaMime(head);
  final prefix = kind == MediaKind.video ? 'video/' : 'image/';
  if (mime == null || !mime.startsWith(prefix)) return MediaValidationError.unsupportedType;
  return null;
}

/// Size first (no read), then the type from the first 16 bytes only.
Future<MediaValidationError?> validatePickedMedia(PickedMedia media, MediaKind kind) async {
  final sizeError = validateMediaSize(media.size, kind);
  if (sizeError != null) return sizeError;
  return validateMediaHead(await media.readHead(), kind);
}

/// Returns null when [bytes] would pass the backend checks for [kind].
MediaValidationError? validateMedia(Uint8List bytes, MediaKind kind) {
  final sizeError = validateMediaSize(bytes.length, kind);
  if (sizeError != null) return sizeError;
  final mime = detectMediaMime(bytes);
  final prefix = kind == MediaKind.video ? 'video/' : 'image/';
  if (mime == null || !mime.startsWith(prefix)) return MediaValidationError.unsupportedType;
  return null;
}
