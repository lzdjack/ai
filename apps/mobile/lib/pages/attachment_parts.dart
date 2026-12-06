// Pictures and recordings on the phone (M3d-3): the strip of pictures a send-back or a question takes along (拍照,
// 相册, each one with ×), the pictures a message took along, one picture full screen, and a round's recording
// played from where the check is about.
import 'dart:async';
import 'dart:io';

import 'package:cupertino_ui/cupertino_ui.dart' hide Visibility;
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:video_player/video_player.dart';

import '../api/export.dart';
import '../core/attachments.dart';
import '../core/evidence.dart' show clock;
import '../core/session.dart' show ApiFailure;
import '../core/theme.dart';
import '../gen/tokens.dart';
import '../l10n/app_localizations.dart';
import '../ui/page_parts.dart';
import '../ui/widgets.dart';
import 'evidence_parts.dart' show EvidenceImage;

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
                _Thumb(x: x, onRemove: () => n.remove(x.id)),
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
                _AddButton(
                  icon: CupertinoIcons.camera,
                  label: l.mAttCamera,
                  onTap: () => n.add(PictureSource.camera),
                ),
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
  const _Thumb({required this.x, required this.onRemove});
  final Attachment x;
  final VoidCallback onRemove;

  @override
  Widget build(BuildContext context) {
    final l = L.of(context);
    final c = context.cc;
    return SizedBox(
      width: 64,
      height: 64,
      child: Stack(
        children: [
          Positioned.fill(
            child: ClipRRect(
              borderRadius: BorderRadius.circular(12),
              child: x.bytes != null
                  ? Image.memory(x.bytes!, fit: BoxFit.cover, gaplessPlayback: true)
                  : EvidenceImage(x.id),
            ),
          ),
          Positioned(
            top: 2,
            right: 2,
            child: GestureDetector(
              onTap: onRemove,
              child: Semantics(
                label: l.mAttRemove,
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

/// The pictures a message took along, small; one tap shows it full screen.
class AttachedPictures extends StatelessWidget {
  const AttachedPictures(this.items, {super.key, this.end = true});
  final List<TicketAttachment> items;

  /// at the right, under the person's own words
  final bool end;

  @override
  Widget build(BuildContext context) {
    return Wrap(
      alignment: end ? WrapAlignment.end : WrapAlignment.start,
      spacing: 6,
      runSpacing: 6,
      children: [
        for (final x in items)
          GestureDetector(
            onTap: () => Navigator.of(
              context,
            ).push(CupertinoPageRoute<void>(builder: (_) => PicturePage(evidenceId: x.id, name: x.name))),
            child: Semantics(
              label: x.name,
              image: true,
              child: ClipRRect(
                borderRadius: BorderRadius.circular(12),
                child: SizedBox(width: 72, height: 72, child: EvidenceImage(x.id)),
              ),
            ),
          ),
      ],
    );
  }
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
            child: InteractiveViewer(
              maxScale: 5,
              child: EvidenceImage(evidenceId, fit: BoxFit.contain),
            ),
          ),
        ],
      ),
    );
  }
}

/// A round's recording, from [fromMs] (the stretch a check is about) when given.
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
      return Center(child: Text(l.mAttVideoFailed, style: TextStyle(fontSize: 15, color: c.text2)));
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
