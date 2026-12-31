// Pictures and recordings on the phone (M3d-3): the strip of pictures a send-back or a question takes along (拍照,
// 相册, each one with ×), the pictures a message took along, one picture full screen, and a round's recording
// played from where the check is about. The screenshots and recordings of something about to be said
// (定稿图 `移动端-新建工单-说一句` screen 1).
import 'dart:async';
import 'dart:io';

import 'package:cupertino_ui/cupertino_ui.dart' hide Visibility;
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:video_player/video_player.dart';

import '../core/attachments.dart';
import '../core/evidence.dart' show clock;
import '../core/session.dart' show ApiFailure;
import '../core/theme.dart';
import '../gen/tokens.dart';
import '../l10n/app_localizations.dart';
import '../ui/page_parts.dart';
import '../ui/widgets.dart';
import '../tabs/common/evidence_parts.dart' show EvidenceImage;

/// The pictures a send-back or question takes along, and 拍照 / 相册 to add one.
class AttachmentStrip extends ConsumerWidget {
  const AttachmentStrip({super.key, required this.of, this.compact = false});
  final ({String id, String use}) of;

  /// in the AI composer: the thumbnails only; the buttons are the composer's paperclip
  final bool compact;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final l = L.of(context);
    final c = context.cc;
    final a = ref.watch(attachmentsProvider(of));
    final n = ref.read(attachmentsProvider(of).notifier);
    if (compact && a.items.isEmpty && a.uploading == 0 && a.error == null) return const SizedBox.shrink();
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        SizedBox(
          height: 64,
          child: ListView(
            scrollDirection: Axis.horizontal,
            children: [
              for (final x in a.items) ...[
                _Thumb(
                  onRemove: () => n.remove(x.id),
                  child: x.bytes != null
                      ? Image.memory(x.bytes!, fit: BoxFit.cover, gaplessPlayback: true)
                      : EvidenceImage(x.id),
                ),
                const SizedBox(width: 8),
              ],
              for (var i = 0; i < a.uploading; i++) ...[
                Container(
                  width: 64,
                  decoration: BoxDecoration(color: c.fill, borderRadius: BorderRadius.circular(12)),
                  alignment: Alignment.center,
                  child: const CupertinoActivityIndicator(radius: 9),
                ),
                const SizedBox(width: 8),
              ],
              if (!compact && !a.full) ...[
                _AddButton(icon: CupertinoIcons.camera, label: l.mAttCamera, onTap: () => n.add(PictureSource.camera)),
                const SizedBox(width: 8),
                _AddButton(
                  icon: CupertinoIcons.photo_on_rectangle,
                  label: l.mAttAlbum,
                  onTap: () => n.add(PictureSource.album),
                ),
              ],
            ],
          ),
        ),
        if (a.error != null) CcErrorText(a.error!.offline ? l.mLoginServerDown : a.error!.message),
      ],
    );
  }
}

class _Thumb extends StatelessWidget {
  const _Thumb({required this.child, required this.onRemove, this.name, this.size = 64});
  final Widget child;
  final double size;

  /// said by 「去掉」
  final String? name;

  /// null: it is on its way up
  final VoidCallback? onRemove;

  @override
  Widget build(BuildContext context) {
    final l = L.of(context);
    final c = context.cc;
    return SizedBox(
      width: size,
      height: size,
      child: Stack(
        children: [
          Positioned.fill(
            child: ClipRRect(borderRadius: BorderRadius.circular(12), child: child),
          ),
          if (onRemove != null)
            Positioned(
              top: 2,
              right: 2,
              child: GestureDetector(
                onTap: onRemove,
                child: Semantics(
                  label: name == null ? l.mAttRemove : l.wbNewFilesRemove(name!),
                  button: true,
                  child: Container(
                    width: 22,
                    height: 22,
                    decoration: BoxDecoration(color: tint(c.terminalBg, .72), shape: BoxShape.circle),
                    child: const Icon(CupertinoIcons.xmark, size: 12, color: Color(0xFFFFFFFF)),
                  ),
                ),
              ),
            ),
        ],
      ),
    );
  }
}

class _AddButton extends StatelessWidget {
  const _AddButton({required this.icon, required this.label, required this.onTap});
  final IconData icon;
  final String label;
  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) {
    final c = context.cc;
    return GestureDetector(
      behavior: HitTestBehavior.opaque,
      onTap: onTap,
      child: Container(
        width: 64,
        height: 64,
        decoration: BoxDecoration(
          color: c.fill,
          borderRadius: BorderRadius.circular(12),
          border: Border.all(color: c.stroke),
        ),
        child: Column(
          mainAxisAlignment: MainAxisAlignment.center,
          children: [
            Icon(icon, size: 20, color: c.text2),
            const SizedBox(height: 3),
            Text(label, style: TextStyle(fontSize: 11, color: c.text2)),
          ],
        ),
      ),
    );
  }
}

/// 拍照 / 相册 for the AI composer's paperclip.
Future<void> pickAttachment(BuildContext context, WidgetRef ref, ({String id, String use}) of) async {
  final l = L.of(context);
  final source = await showCupertinoModalPopup<PictureSource>(
    context: context,
    builder: (ctx) => CupertinoActionSheet(
      actions: [
        CupertinoActionSheetAction(
          onPressed: () => Navigator.of(ctx).pop(PictureSource.camera),
          child: Text(l.mAttCamera),
        ),
        CupertinoActionSheetAction(
          onPressed: () => Navigator.of(ctx).pop(PictureSource.album),
          child: Text(l.mAttAlbum),
        ),
      ],
      cancelButton: CupertinoActionSheetAction(onPressed: () => Navigator.of(ctx).pop(), child: Text(l.mkCancel)),
    ),
  );
  if (source != null) await ref.read(attachmentsProvider(of).notifier).add(source);
}

/// 截图和录屏 of something about to be said: what is picked, small, inside the box it is written in.
class NewFileThumbs extends ConsumerWidget {
  const NewFileThumbs({super.key, required this.busy});

  /// it is being handed over: nothing changes meanwhile
  final bool busy;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final l = L.of(context);
    final c = context.cc;
    final s = ref.watch(newFilesProvider);
    final n = ref.read(newFilesProvider.notifier);
    if (s.items.isEmpty) return const SizedBox.shrink();
    return Padding(
      padding: const EdgeInsets.only(top: 14),
      child: Wrap(
        spacing: 8,
        runSpacing: 8,
        children: [
          for (final x in s.items)
            Semantics(
              container: true,
              label: x.name,
              child: _Thumb(
                size: 72,
                name: x.name,
                onRemove: busy || x.sending ? null : () => n.remove(x.key),
                child: Stack(
                  fit: StackFit.expand,
                  children: [
                    if (x.bytes != null)
                      Image.memory(x.bytes!, fit: BoxFit.cover, gaplessPlayback: true)
                    else
                      const _RecordingThumb(),
                    if (x.sending)
                      Container(
                        color: tint(c.terminalBg, .45),
                        alignment: Alignment.center,
                        child: const CupertinoActivityIndicator(radius: 9, color: Color(0xFFFFFFFF)),
                      )
                    else if (x.failed != null)
                      GestureDetector(
                        behavior: HitTestBehavior.opaque,
                        onTap: busy ? null : () => n.retry(x.key),
                        child: Container(
                          color: tint(c.btnDangerBg, .72),
                          child: Column(
                            mainAxisAlignment: MainAxisAlignment.center,
                            children: [
                              const Icon(CupertinoIcons.arrow_2_circlepath, size: 16, color: Color(0xFFFFFFFF)),
                              const SizedBox(height: 2),
                              Text(
                                l.wbNewFilesRetry,
                                style: const TextStyle(
                                  fontSize: 12,
                                  fontWeight: FontWeight.w600,
                                  color: Color(0xFFFFFFFF),
                                ),
                              ),
                            ],
                          ),
                        ),
                      ),
                  ],
                ),
              ),
            ),
        ],
      ),
    );
  }
}

/// 拍照 / 截图 / 录屏 under that box, and why a file did not go along.
class NewFileTools extends ConsumerWidget {
  const NewFileTools({super.key, required this.busy});
  final bool busy;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final l = L.of(context);
    final s = ref.watch(newFilesProvider);
    final n = ref.read(newFilesProvider.notifier);
    // what the server says about one it turned down; without network the line under them says enough
    final why = s.items.map((x) => x.failed).nonNulls.where((x) => !x.offline).firstOrNull?.message;
    final off = busy || s.full;
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        Row(
          spacing: 8,
          children: [
            for (final (icon, label, add) in [
              (CupertinoIcons.camera, l.mAttCamera, () => n.addPicture(PictureSource.camera, l.mAttCamera)),
              (CupertinoIcons.photo, l.mNewShot, () => n.addPicture(PictureSource.album, l.mNewShot)),
              (CupertinoIcons.videocam, l.mNewRecording, () => n.addRecording(l.mNewRecording)),
            ])
              Expanded(
                child: _Tool(icon: icon, label: label, onTap: off ? null : add),
              ),
          ],
        ),
        if (s.full) CcErrorText(l.requestFilesFull(attachmentsPerRequest)),
        if (s.refused case final r?)
          CcErrorText(switch (r) {
            FileRefusal.type => l.errorAttachmentBadFile,
            FileRefusal.pictureSize => l.errorAttachmentTooLarge,
            FileRefusal.recordingSize => l.errorAttachmentRecordingTooLarge,
            FileRefusal.noCamera => l.mAttNoCamera,
            FileRefusal.noAlbum => l.mAttNoAlbum,
            FileRefusal.unreadable => l.mAttUnreadable,
          }),
        if (s.failed > 0) ...[if (why != null) CcErrorText(why), CcErrorText(l.requestFilesBad)],
      ],
    );
  }
}

class _Tool extends StatelessWidget {
  const _Tool({required this.icon, required this.label, required this.onTap});
  final IconData icon;
  final String label;

  /// null: no more can be added
  final VoidCallback? onTap;

  @override
  Widget build(BuildContext context) {
    final c = context.cc;
    return GestureDetector(
      behavior: HitTestBehavior.opaque,
      onTap: onTap,
      child: Opacity(
        opacity: onTap == null ? .5 : 1,
        child: Container(
          height: 64,
          decoration: BoxDecoration(color: c.fill, borderRadius: BorderRadius.circular(14)),
          child: Column(
            mainAxisAlignment: MainAxisAlignment.center,
            children: [
              Icon(icon, size: 20, color: c.text2),
              const SizedBox(height: 4),
              Text(label, style: TextStyle(fontSize: 12, color: c.text2)),
            ],
          ),
        ),
      ),
    );
  }
}

/// A recording, small: a play mark (its first frame is not read).
class _RecordingThumb extends StatelessWidget {
  const _RecordingThumb();

  @override
  Widget build(BuildContext context) {
    final c = context.cc;
    return Container(
      color: c.fill,
      alignment: Alignment.center,
      child: Container(
        width: 30,
        height: 30,
        decoration: BoxDecoration(color: tint(c.terminalBg, .72), shape: BoxShape.circle),
        child: const Icon(CupertinoIcons.play_fill, size: 13, color: Color(0xFFFFFFFF)),
      ),
    );
  }
}

/// A picture or recording that was taken along, small.
class AttachedPreview extends StatelessWidget {
  const AttachedPreview(this.file, {super.key});
  final AttachedFile file;

  @override
  Widget build(BuildContext context) => file.recording ? const _RecordingThumb() : EvidenceImage(file.id);
}

/// Opens it full screen: the picture to zoom, the recording to play.
void openAttached(BuildContext context, AttachedFile x) => Navigator.of(context).push(
  CupertinoPageRoute<void>(
    builder: (_) =>
        x.recording ? VideoPage(evidenceId: x.id, title: x.name) : PicturePage(evidenceId: x.id, name: x.name),
  ),
);

/// The pictures and recordings a message took along, small; one tap opens it.
class AttachedFiles extends StatelessWidget {
  const AttachedFiles(this.items, {super.key});
  final List<AttachedFile> items;

  @override
  Widget build(BuildContext context) => Wrap(
    alignment: WrapAlignment.end,
    spacing: 6,
    runSpacing: 6,
    children: [
      for (final x in items)
        GestureDetector(
          onTap: () => openAttached(context, x),
          child: Semantics(
            label: x.name,
            image: true,
            child: ClipRRect(
              borderRadius: BorderRadius.circular(12),
              child: SizedBox(width: 72, height: 72, child: AttachedPreview(x)),
            ),
          ),
        ),
    ],
  );
}

/// One picture full screen, to pinch and zoom.
class PicturePage extends StatelessWidget {
  const PicturePage({super.key, required this.evidenceId, required this.name});
  final String evidenceId;
  final String name;

  @override
  Widget build(BuildContext context) {
    final l = L.of(context);
    return CcPushedPage(
      child: Column(
        children: [
          CcNavBar(back: l.mAttBack, title: name),
          Expanded(
            child: InteractiveViewer(maxScale: 5, child: EvidenceImage(evidenceId, fit: BoxFit.contain)),
          ),
        ],
      ),
    );
  }
}

/// A recording, from [fromMs] (the stretch a check is about) when given.
class VideoPage extends ConsumerWidget {
  const VideoPage({super.key, required this.evidenceId, required this.title, this.fromMs, this.toMs});
  final String evidenceId;
  final String title;
  final num? fromMs;
  final num? toMs;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final l = L.of(context);
    final c = context.cc;
    final file = ref.watch(videoFileProvider(evidenceId));
    return CcPushedPage(
      child: Column(
        children: [
          CcNavBar(back: l.mAttBack, title: title),
          Expanded(
            child: file.when(
              data: (f) => _Player(file: f.path, fromMs: fromMs, toMs: toMs),
              error: (e, _) => Center(
                child: Column(
                  mainAxisSize: MainAxisSize.min,
                  children: [
                    Text(
                      e is ApiFailure && !e.offline ? e.message : l.mLoginServerDown,
                      style: TextStyle(fontSize: 15, color: c.text2),
                    ),
                    CupertinoButton(
                      onPressed: () => ref.invalidate(videoFileProvider(evidenceId)),
                      child: Text(l.mHomeRetry),
                    ),
                  ],
                ),
              ),
              loading: () => const Center(child: CupertinoActivityIndicator()),
            ),
          ),
        ],
      ),
    );
  }
}

class _Player extends StatefulWidget {
  const _Player({required this.file, this.fromMs, this.toMs});
  final String file;
  final num? fromMs;
  final num? toMs;

  @override
  State<_Player> createState() => _PlayerState();
}

class _PlayerState extends State<_Player> {
  late final VideoPlayerController _v = VideoPlayerController.file(File(widget.file));
  var _ready = false;
  String? _error;

  @override
  void initState() {
    super.initState();
    _v.addListener(() {
      if (mounted) setState(() {});
    });
    unawaited(_start());
  }

  Future<void> _start() async {
    try {
      await _v.initialize();
      if (widget.fromMs != null) await _v.seekTo(Duration(milliseconds: widget.fromMs!.toInt()));
      await _v.play();
      if (mounted) setState(() => _ready = true);
    } on Object catch (e) {
      if (mounted) setState(() => _error = '$e');
    }
  }

  @override
  void dispose() {
    unawaited(_v.dispose());
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final l = L.of(context);
    final c = context.cc;
    if (_error != null) {
      return Center(
        child: Text(l.mAttVideoFailed, style: TextStyle(fontSize: 15, color: c.text2)),
      );
    }
    if (!_ready) return const Center(child: CupertinoActivityIndicator());
    final v = _v.value;
    final total = v.duration.inMilliseconds;
    final at = v.position.inMilliseconds;
    return Column(
      children: [
        Expanded(
          child: Center(
            child: AspectRatio(aspectRatio: v.aspectRatio, child: VideoPlayer(_v)),
          ),
        ),
        Padding(
          padding: const EdgeInsets.fromLTRB(16, 8, 16, 34),
          child: CcGlass(
            padding: const EdgeInsets.fromLTRB(6, 6, 14, 6),
            child: Row(
              children: [
                CupertinoButton(
                  padding: EdgeInsets.zero,
                  minimumSize: const Size(CcSize.mTouch, CcSize.mTouch),
                  onPressed: () => v.isPlaying ? _v.pause() : _v.play(),
                  child: Semantics(
                    label: v.isPlaying ? l.mAttPause : l.mAttPlay,
                    child: Icon(
                      v.isPlaying ? CupertinoIcons.pause_fill : CupertinoIcons.play_fill,
                      size: 20,
                      color: c.text,
                    ),
                  ),
                ),
                Expanded(
                  child: CupertinoSlider(
                    value: total == 0 ? 0 : at.clamp(0, total).toDouble(),
                    max: total == 0 ? 1 : total.toDouble(),
                    onChanged: (x) => _v.seekTo(Duration(milliseconds: x.toInt())),
                  ),
                ),
                const SizedBox(width: 6),
                Text(
                  '${clock(at)} / ${clock(total)}',
                  style: TextStyle(fontFamily: 'Menlo', fontSize: 12, color: c.text2),
                ),
              ],
            ),
          ),
        ),
        if (widget.fromMs != null)
          Padding(
            padding: const EdgeInsets.only(bottom: 12),
            child: Text(
              l.mAttVideoFrom(clock(widget.fromMs!), clock(widget.toMs ?? widget.fromMs!)),
              style: TextStyle(fontSize: 12, color: c.text3),
            ),
          ),
      ],
    );
  }
}
