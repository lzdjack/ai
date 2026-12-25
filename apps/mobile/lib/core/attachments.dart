// Pictures a person takes along (M3d-3, 06 §13.6 item 4): a photo or a screenshot from the album, sent back with
// a review or asked about with the ticket's AI. Each one is uploaded as soon as it is picked
// (`POST …/tickets/:id/attachments`) and goes along by its id; a screenshot of the round (from the large preview)
// goes along as it is, by its evidence id. The screenshots and recordings of a new ticket (06 §17.1 第 17 条) are
// uploaded when it is created (`POST …/request-files`). A recording plays from a file: it is read once
// with the caller's token.
import 'dart:io';
import 'dart:typed_data';

import 'package:dio/dio.dart';
import 'package:flutter/services.dart' show PlatformException;
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:image_picker/image_picker.dart';

import '../api/export.dart';
import 'change.dart' show rawDioProvider;
import 'push.dart' show newUuid;
import 'session.dart';

/// at most this many pictures go with one send-back or question (core-protocol ATTACHMENTS_PER_MESSAGE)
const attachmentsPerMessage = 6;

/// at most this many pictures and recordings go with something said (core-protocol ATTACHMENTS_PER_REQUEST)
const attachmentsPerRequest = 10;

/// the largest picture and recording (core-protocol ATTACHMENT_LIMIT, RECORDING_LIMIT)
const _pictureLimit = 10 * 1024 * 1024;
const _recordingLimit = 100 * 1024 * 1024;

/// the recordings the server takes, with the extension the player tells them by (core-protocol RECORDING_TYPES)
const _recordingTypes = {'video/mp4': 'mp4', 'video/quicktime': 'mov', 'video/webm': 'webm'};

/// A picture or recording a message or a ticket took along, to open again.
typedef AttachedFile = ({String id, String name, bool recording});

extension TicketFileAttached on TicketFile {
  AttachedFile get attached => (id: id, name: name, recording: _recordingTypes.containsKey(contentType));
}

/// where a picture comes from
enum PictureSource { camera, album }

/// A picture as the phone took it: its file name, type and bytes.
typedef PickedPicture = ({String name, String type, Uint8List bytes});

/// Takes a photo or picks one from the album, as JPEG no wider than 2000 points (the camera's HEIC included).
final picturePickerProvider = Provider<Future<PickedPicture?> Function(PictureSource)>(
  (ref) => (source) async {
    final x = await ImagePicker().pickImage(
      source: source == PictureSource.camera ? ImageSource.camera : ImageSource.gallery,
      maxWidth: 2000,
      maxHeight: 2000,
      imageQuality: 85,
    );
    if (x == null) return null;
    final png = x.name.toLowerCase().endsWith('.png');
    return (name: x.name, type: png ? 'image/png' : 'image/jpeg', bytes: await x.readAsBytes());
  },
);

/// A screen recording as it is on the phone: [read] opens the file from its start, each time.
typedef PickedRecording = ({String name, String type, int size, Stream<List<int>> Function() read});

/// Picks a screen recording from the album.
final recordingPickerProvider = Provider<Future<PickedRecording?> Function()>(
  (ref) => () async {
    final x = await ImagePicker().pickVideo(source: ImageSource.gallery);
    if (x == null) return null;
    final ext = x.name.split('.').last.toLowerCase();
    final type = _recordingTypes.entries.where((e) => e.value == ext || (ext == 'm4v' && e.value == 'mp4')).firstOrNull;
    return (name: x.name, type: type?.key ?? 'video/$ext', size: await x.length(), read: x.openRead);
  },
);

/// Sends a file as the request's body; [read] is called again when the request is replayed.
Future<TicketAttachment> _send(
  Ref ref,
  String path, {
  required String name,
  required String type,
  required int size,
  required Stream<List<int>> Function() read,
  String? id,
}) async {
  final res = await ref
      .read(rawDioProvider)
      .post<Map<String, dynamic>>(
        path,
        queryParameters: {'name': name, 'file_id': ?id},
        data: read(),
        options: Options(contentType: type, headers: {Headers.contentLengthHeader: size}, extra: {'cc.body': read}),
      );
  return TicketAttachment.fromJson(res.data!);
}

/// Uploads one file of a ticket about to be made, under [id]: sent again it is kept once.
Future<void> sendRequestFile(
  Ref ref, {
  required String ws,
  required String id,
  required String name,
  required String type,
  required int size,
  required Stream<List<int>> Function() read,
}) => _send(ref, '/v1/workspaces/$ws/request-files', name: name, type: type, size: size, read: read, id: id);

/// One picture that goes along: uploaded (its bytes are here) or a screenshot of the round (by its evidence id).
class Attachment {
  const Attachment({required this.id, required this.name, this.bytes});
  final String id;
  final String name;

  /// null: a screenshot of the round, read as evidence
  final Uint8List? bytes;
}

class Attachments {
  const Attachments({this.items = const [], this.uploading = 0, this.error});
  final List<Attachment> items;

  /// pictures still on their way up
  final int uploading;

  /// the last upload that failed, as the server says it
  final ApiFailure? error;

  bool get full => items.length + uploading >= attachmentsPerMessage;
  List<String> get ids => [for (final x in items) x.id];
}

/// What one send-back or question takes along: by ticket and by what it is for (`reject`, `ai`).
final attachmentsProvider = NotifierProvider.autoDispose
    .family<AttachmentsNotifier, Attachments, ({String id, String use})>(AttachmentsNotifier.new);

class AttachmentsNotifier extends Notifier<Attachments> {
  AttachmentsNotifier(this.key);
  final ({String id, String use}) key;

  @override
  Attachments build() => const Attachments();

  /// A screenshot of the round, as it is.
  void preset(String evidenceId, String name) {
    if (state.full || state.items.any((x) => x.id == evidenceId)) return;
    state = Attachments(
      items: [
        ...state.items,
        Attachment(id: evidenceId, name: name),
      ],
      uploading: state.uploading,
    );
  }

  /// Takes or picks a picture and uploads it.
  Future<void> add(PictureSource source) async {
    if (state.full) return;
    final p = await ref.read(picturePickerProvider)(source);
    if (p == null || !ref.mounted) return;
    state = Attachments(items: state.items, uploading: state.uploading + 1);
    try {
      final ws = ref.read(authProvider).workspaceId!;
      final got = await _send(
        ref,
        '/v1/workspaces/$ws/tickets/${key.id}/attachments',
        name: p.name,
        type: p.type,
        size: p.bytes.length,
        read: () => Stream.value(p.bytes),
      );
      if (!ref.mounted) return;
      state = Attachments(
        items: [
          ...state.items,
          Attachment(id: got.id, name: got.name, bytes: p.bytes),
        ],
        uploading: state.uploading - 1,
      );
    } on Object catch (e) {
      if (!ref.mounted) return;
      state = Attachments(items: state.items, uploading: state.uploading - 1, error: ApiFailure.from(e));
    }
  }

  void remove(String id) =>
      state = Attachments(items: [...state.items.where((x) => x.id != id)], uploading: state.uploading);

  void clear() => state = const Attachments();
}

/// One screenshot or recording of a ticket about to be made.
class NewFile {
  const NewFile({
    required this.key,
    required this.name,
    required this.type,
    required this.size,
    required this.read,
    required this.id,
    this.bytes,
    this.uploaded = false,
    this.sending = false,
    this.failed,
    this.keptAs,
  });
  final int key;
  final String name;
  final String type;
  final int size;
  final Stream<List<int>> Function() read;

  /// to show it small; null: a recording
  final Uint8List? bytes;

  /// its id on the server, made here so that sending it again keeps it once
  final String id;
  final bool uploaded;
  final bool sending;

  /// why it was not uploaded
  final ApiFailure? failed;

  /// its file in the outbox's folder, when it is kept there already (去改)
  final String? keptAs;

  bool get recording => bytes == null;

  NewFile _now({bool uploaded = false, bool sending = false, ApiFailure? failed}) => NewFile(
    key: key,
    name: name,
    type: type,
    size: size,
    read: read,
    id: id,
    bytes: bytes,
    uploaded: uploaded,
    sending: sending,
    failed: failed,
    keptAs: keptAs,
  );
}

/// why a file can't go on a ticket
enum FileRefusal { type, pictureSize, recordingSize, noCamera, noAlbum, unreadable }

class NewFiles {
  const NewFiles({this.items = const [], this.refused});
  final List<NewFile> items;

  /// why the last pick was not taken
  final FileRefusal? refused;

  bool get full => items.length >= attachmentsPerRequest;
  int get failed => items.where((x) => x.failed != null).length;
  bool get sending => items.any((x) => x.sending);
}

/// The files of the ticket being made: uploaded when it is created, a failed one again by itself.
final newFilesProvider = NotifierProvider.autoDispose<NewFilesNotifier, NewFiles>(NewFilesNotifier.new);

class NewFilesNotifier extends Notifier<NewFiles> {
  var _next = 0;

  @override
  NewFiles build() => const NewFiles();

  /// The picker names its files at random: [label] and a number tell them apart on the ticket.
  String _name(String label, String picked) => '$label-${_next + 1}.${picked.split('.').last.toLowerCase()}';

  /// What the phone's picker gives back; its refusal (no permission, a file it can't read) is said under the files.
  Future<T?> _picked<T>(Future<T?> Function() pick) async {
    try {
      return await pick();
    } on Object catch (e) {
      if (ref.mounted) {
        state = NewFiles(
          items: state.items,
          refused: switch (e) {
            PlatformException(code: 'camera_access_denied' || 'camera_access_restricted') => FileRefusal.noCamera,
            PlatformException(code: 'photo_access_denied' || 'photo_access_restricted') => FileRefusal.noAlbum,
            _ => FileRefusal.unreadable,
          },
        );
      }
      return null;
    }
  }

  Future<void> addPicture(PictureSource source, String label) async {
    final p = await _picked(() => ref.read(picturePickerProvider)(source));
    if (p == null || !ref.mounted) return;
    _add(
      NewFile(
        name: _name(label, p.name),
        key: _next++,
        id: newUuid(),
        type: p.type,
        size: p.bytes.length,
        read: () => Stream.value(p.bytes),
        bytes: p.bytes,
      ),
      p.bytes.length > _pictureLimit ? FileRefusal.pictureSize : null,
    );
  }

  Future<void> addRecording(String label) async {
    final p = await _picked(ref.read(recordingPickerProvider));
    if (p == null || !ref.mounted) return;
    _add(
      NewFile(name: _name(label, p.name), key: _next++, id: newUuid(), type: p.type, size: p.size, read: p.read),
      !_recordingTypes.containsKey(p.type)
          ? FileRefusal.type
          : p.size > _recordingLimit
          ? FileRefusal.recordingSize
          : null,
    );
  }

  /// Those of one written before (去改): read from where they are kept, uploaded anew.
  void restore(
    List<({String file, String name, String type, int size, Stream<List<int>> Function() read, Uint8List? bytes})> was,
  ) => state = NewFiles(
    items: [
      for (final x in was)
        NewFile(
          name: x.name,
          key: _next++,
          id: newUuid(),
          type: x.type,
          size: x.size,
          read: x.read,
          bytes: x.bytes,
          keptAs: x.file,
        ),
    ],
  );

  void _add(NewFile x, FileRefusal? refused) =>
      state = NewFiles(items: [...state.items, if (refused == null && !state.full) x], refused: refused);

  void remove(int key) => state = NewFiles(items: [...state.items.where((x) => x.key != key)]);

  Future<void> retry(int key) async {
    final x = state.items.where((x) => x.key == key).firstOrNull;
    if (x != null && !x.sending) await _upload(x);
  }

  /// Uploads what is not there yet; null when one did not make it.
  Future<List<String>?> sendAll() async {
    final ids = await Future.wait([for (final x in state.items) _upload(x)]);
    return ids.contains(null) ? null : ids.nonNulls.toList();
  }

  Future<String?> _upload(NewFile x) async {
    if (x.uploaded) return x.id;
    _put(x._now(sending: true));
    try {
      await sendRequestFile(
        ref,
        ws: ref.read(authProvider).workspaceId!,
        id: x.id,
        name: x.name,
        type: x.type,
        size: x.size,
        read: x.read,
      );
      if (!ref.mounted) return null;
      _put(x._now(uploaded: true));
      return x.id;
    } on Object catch (e) {
      if (ref.mounted) _put(x._now(failed: ApiFailure.from(e)));
      return null;
    }
  }

  /// The files as they wait for the network with the ticket (core/outbox.dart): one the network stopped has not
  /// failed, it waits too.
  List<NewFile> toKeep() {
    state = NewFiles(
      items: [for (final x in state.items) x.failed?.offline ?? false ? x._now() : x],
      refused: state.refused,
    );
    return state.items;
  }

  void _put(NewFile x) =>
      state = NewFiles(items: [for (final y in state.items) y.key == x.key ? x : y], refused: state.refused);
}

/// A recording of a round or a ticket, as a file to play: read once with the caller's token, kept in the temporary
/// folder under the extension of its type, which the player goes by.
final videoFileProvider = FutureProvider.autoDispose.family<File, String>((ref, evidenceId) async {
  final ws = ref.watch(authProvider.select((a) => a.workspaceId));
  if (ws == null) throw ApiFailure('auth.signed_out', '');
  File at(String ext) => File('${Directory.systemTemp.path}/cc-video-$evidenceId.$ext');
  for (final ext in _recordingTypes.values) {
    final f = at(ext);
    if (f.existsSync() && f.lengthSync() > 0) return f;
  }
  try {
    final res = await ref
        .read(rawDioProvider)
        .get<List<int>>('/v1/workspaces/$ws/evidence/$evidenceId', options: Options(responseType: ResponseType.bytes));
    final f = at(_recordingTypes[res.headers.value(Headers.contentTypeHeader)?.split(';').first] ?? 'mp4');
    await f.writeAsBytes(res.data!, flush: true);
    return f;
  } on Object catch (e) {
    throw ApiFailure.from(e);
  }
});
