import 'dart:typed_data';

Future<Uint8List> readFileHead(String path, int count) =>
    throw UnsupportedError('File paths are not available on this platform');

Stream<List<int>> openFileStream(String path) =>
    throw UnsupportedError('File paths are not available on this platform');
