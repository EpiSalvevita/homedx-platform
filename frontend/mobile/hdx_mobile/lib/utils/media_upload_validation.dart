import 'dart:typed_data';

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

/// A file the user picked: its bytes and original name.
class PickedMedia {
  final Uint8List bytes;
  final String name;

  const PickedMedia({required this.bytes, required this.name});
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

/// Returns null when [bytes] would pass the backend checks for [kind].
MediaValidationError? validateMedia(Uint8List bytes, MediaKind kind) {
  if (bytes.isEmpty) return MediaValidationError.empty;
  if (bytes.length > MediaUploadLimits.maxBytes(kind)) return MediaValidationError.tooLarge;
  final mime = detectMediaMime(bytes);
  final prefix = kind == MediaKind.video ? 'video/' : 'image/';
  if (mime == null || !mime.startsWith(prefix)) return MediaValidationError.unsupportedType;
  return null;
}
