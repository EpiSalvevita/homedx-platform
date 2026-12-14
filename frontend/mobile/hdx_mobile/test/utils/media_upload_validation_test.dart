import 'dart:typed_data';

import 'package:flutter_test/flutter_test.dart';
import 'package:hdx_mobile/utils/media_upload_validation.dart';

Uint8List _withHead(List<int> head, int length) {
  final b = Uint8List(length);
  b.setRange(0, head.length, head);
  return b;
}

final _jpeg = [0xff, 0xd8, 0xff, 0xe0];
final _png = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
final _gif = 'GIF89a'.codeUnits;
final _webm = [0x1a, 0x45, 0xdf, 0xa3];
List<int> _ftyp(String brand) => [0, 0, 0, 0x18, ...'ftyp'.codeUnits, ...brand.codeUnits];

void main() {
  test('limits match the backend (10 MB images, 100 MB video)', () {
    expect(MediaUploadLimits.maxImageBytes, 10 * 1024 * 1024);
    expect(MediaUploadLimits.maxVideoBytes, 100 * 1024 * 1024);
  });

  test('detects the same types as the backend', () {
    expect(detectMediaMime(_withHead(_jpeg, 16)), 'image/jpeg');
    expect(detectMediaMime(_withHead(_png, 16)), 'image/png');
    expect(detectMediaMime(_withHead(_gif, 16)), 'image/gif');
    expect(detectMediaMime(_withHead(_webm, 16)), 'video/webm');
    expect(detectMediaMime(_withHead(_ftyp('qt  '), 16)), 'video/quicktime');
    expect(detectMediaMime(_withHead(_ftyp('isom'), 16)), 'video/mp4');
    expect(detectMediaMime(_withHead(_ftyp('heic'), 16)), isNull);
    expect(detectMediaMime(Uint8List.fromList('%PDF-1.4'.codeUnits)), isNull);
  });

  test('accepts images for image slots and videos for the video slot only', () {
    expect(validateMedia(_withHead(_jpeg, 100), MediaKind.image), isNull);
    expect(validateMedia(_withHead(_ftyp('mp42'), 100), MediaKind.video), isNull);
    expect(validateMedia(_withHead(_jpeg, 100), MediaKind.video), MediaValidationError.unsupportedType);
    expect(validateMedia(_withHead(_ftyp('mp42'), 100), MediaKind.image), MediaValidationError.unsupportedType);
    expect(validateMedia(Uint8List.fromList('hello world!'.codeUnits), MediaKind.image),
        MediaValidationError.unsupportedType);
  });

  test('size limits are inclusive, like the backend', () {
    expect(validateMedia(_withHead(_jpeg, MediaUploadLimits.maxImageBytes), MediaKind.image), isNull);
    expect(validateMedia(_withHead(_jpeg, MediaUploadLimits.maxImageBytes + 1), MediaKind.image),
        MediaValidationError.tooLarge);
  });

  test('empty file is rejected', () {
    expect(validateMedia(Uint8List(0), MediaKind.image), MediaValidationError.empty);
  });

  test('size is checked from metadata before any read (size-only file)', () async {
    const oversize = PickedMedia(name: 'big.mp4', size: MediaUploadLimits.maxVideoBytes + 1);
    expect(await validatePickedMedia(oversize, MediaKind.video), MediaValidationError.tooLarge);
    const empty = PickedMedia(name: 'e.jpg', size: 0);
    expect(await validatePickedMedia(empty, MediaKind.image), MediaValidationError.empty);
    // Within limits, the head must be read; a file without bytes or path fails.
    const unreadable = PickedMedia(name: 'x.jpg', size: 10);
    expect(unreadable.isReadable, isFalse);
    await expectLater(validatePickedMedia(unreadable, MediaKind.image), throwsStateError);
  });

  test('readHead returns at most 16 bytes', () async {
    final media = PickedMedia.fromBytes(_withHead(_jpeg, 1000), 'a.jpg');
    expect((await media.readHead()).length, kMediaHeadBytes);
    expect(await validatePickedMedia(media, MediaKind.image), isNull);
  });
}
