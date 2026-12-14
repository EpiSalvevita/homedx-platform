import 'dart:io';
import 'dart:typed_data';

/// Reads at most [count] bytes from the start of the file.
Future<Uint8List> readFileHead(String path, int count) async {
  final builder = BytesBuilder(copy: false);
  await for (final chunk in File(path).openRead(0, count)) {
    builder.add(chunk);
  }
  return builder.takeBytes();
}

/// Streams the file from disk without loading it into memory.
Stream<List<int>> openFileStream(String path) => File(path).openRead();
