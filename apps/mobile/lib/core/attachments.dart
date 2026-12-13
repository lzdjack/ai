// Pictures a person takes along (M3d-3, 06 §13.6 item 4): a photo or a screenshot from the album, sent back with
// a review or asked about with the ticket's AI. Each one is uploaded as soon as it is picked
// (`POST …/tickets/:id/attachments`) and goes along by its id; a screenshot of the round (from the large preview)
// goes along as it is, by its evidence id. A recording plays from a file: it is read once with the caller's token.
import 'dart:convert';
import 'dart:io';
import 'dart:typed_data';

import 'package:dio/dio.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:image_picker/image_picker.dart';

import '../api/export.dart';
import 'change.dart' show rawDioProvider;
import 'session.dart';

/// at most this many pictures go with one send-back or question (core-protocol ATTACHMENTS_PER_MESSAGE)
const attachmentsPerMessage = 6;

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
    state = Attachments(items: [...state.items, Attachment(id: evidenceId, name: name)], uploading: state.uploading);
  }

  /// Takes or picks a picture and uploads it.
  Future<void> add(PictureSource source) async {
    if (state.full) return;
    final p = await ref.read(picturePickerProvider)(source);
    if (p == null || !ref.mounted) return;
    state = Attachments(items: state.items, uploading: state.uploading + 1);
    try {
      final ws = ref.read(authProvider).workspaceId!;
      final got = await ref.read(apiProvider).tickets.postWorkspacesTicketsByIdAttachments(
        ws: ws,
        id: key.id,
        body: UploadAttachmentRequest(
          name: p.name,
          contentType: UploadAttachmentRequestContentType.fromJson(p.type),
          dataBase64: base64Encode(p.bytes),
        ),
      );
      if (!ref.mounted) return;
      state = Attachments(
        items: [...state.items, Attachment(id: got.id, name: got.name, bytes: p.bytes)],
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

/// A recording of a round, as a file to play: read once with the caller's token, kept in the temporary folder.
final videoFileProvider = FutureProvider.autoDispose.family<File, String>((ref, evidenceId) async {
  final ws = ref.watch(authProvider.select((a) => a.workspaceId));
  if (ws == null) throw ApiFailure('auth.signed_out', '');
  final f = File('${Directory.systemTemp.path}/cc-video-$evidenceId.mp4');
  if (f.existsSync() && f.lengthSync() > 0) return f;
  try {
    final res = await ref
        .read(rawDioProvider)
        .get<List<int>>('/v1/workspaces/$ws/evidence/$evidenceId', options: Options(responseType: ResponseType.bytes));
    await f.writeAsBytes(res.data!, flush: true);
    return f;
  } on Object catch (e) {
    throw ApiFailure.from(e);
  }
});
