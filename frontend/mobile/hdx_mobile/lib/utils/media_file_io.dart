// File access for picked media: dart:io on mobile/desktop, unsupported on
// web (the web picker provides bytes instead of a path).
export 'media_file_io_stub.dart' if (dart.library.io) 'media_file_io_io.dart';
