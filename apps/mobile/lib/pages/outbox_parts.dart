// 还没交给 AI on the ticket list (定稿图 `移动端-离线-新建工单` screens 2–3): tickets written without network, with their
// files, waiting for it, on their way, or turned down (core/outbox.dart).
import 'dart:io';

import 'package:cupertino_ui/cupertino_ui.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../api/export.dart';
import '../core/outbox.dart';
import '../core/theme.dart';
import '../core/tickets.dart';
import '../gen/tokens.dart';
import '../l10n/app_localizations.dart';
import '../ui/widgets.dart';
import 'new_ticket_page.dart';

/// Why something was not kept on the phone, in words.
String keepRefusal(L l, KeepRefusal r) => switch (r) {
  KeepRefusal.count => l.mOfflineFullCount(outboxLimit),
  KeepRefusal.size => l.mOfflineFullSize(outboxFilesLimit ~/ (1024 * 1024)),
  KeepRefusal.space => l.mOfflineNoSpace,
  KeepRefusal.file => l.mOfflineCantKeep,
};

class QueuedTickets extends StatelessWidget {
  const QueuedTickets(this.items, {super.key, required this.now, required this.onMade});
  final List<Queued> items;

  /// one written anew was handed over
  final ValueChanged<RequestView> onMade;
  final DateTime now;

  @override
  Widget build(BuildContext context) {
    final l = L.of(context);
    final c = context.cc;
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        Padding(
          padding: const EdgeInsets.fromLTRB(6, 14, 4, 8),
          child: Row(
            children: [
              Text(
                l.mOfflineDrafts,
                style: TextStyle(fontSize: 15, fontWeight: FontWeight.w600, color: c.text2),
              ),
              const SizedBox(width: 8),
              CcCount(items.length),
            ],
          ),
        ),
        CcGlass(
          raised: true,
          padding: const EdgeInsets.all(4),
          child: Column(
            children: [
              for (final (i, x) in items.indexed) ...[
                if (i > 0) Container(height: 1, margin: const EdgeInsets.symmetric(horizontal: 12), color: c.hair),
                _Tile(x, now: now, onMade: onMade),
              ],
            ],
          ),
        ),
      ],
    );
  }
}

class _Tile extends ConsumerWidget {
  const _Tile(this.x, {required this.now, required this.onMade});
  final ValueChanged<RequestView> onMade;
  final Queued x;
  final DateTime now;

  Future<void> _delete(BuildContext context, WidgetRef ref) async {
    final l = L.of(context);
    final yes = await showCupertinoDialog<bool>(
      context: context,
      builder: (ctx) => CupertinoAlertDialog(
        title: Text(l.mOfflineDeleteTitle),
        content: Text(l.mOfflineDeleteSub),
        actions: [
          CupertinoDialogAction(onPressed: () => Navigator.of(ctx).pop(false), child: Text(l.mkCancel)),
          CupertinoDialogAction(
            isDestructiveAction: true,
            onPressed: () => Navigator.of(ctx).pop(true),
            child: Text(l.mOfflineDelete),
          ),
        ],
      ),
    );
    if (yes ?? false) await ref.read(outboxProvider.notifier).remove(x.id);
  }

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final l = L.of(context);
    final c = context.cc;
    final files = x.draft!.files;
    final time = shortTime(x.at.toUtc().toIso8601String(), l, now);
    final picture = files.where((f) => f.picture).firstOrNull;
    final dir = ref.watch(outboxFilesProvider).value;
    final icon = Icon(files.isEmpty ? CupertinoIcons.pencil : CupertinoIcons.paperclip, size: 18, color: c.text3);
    Widget link(String text, VoidCallback onTap) => GestureDetector(
      behavior: HitTestBehavior.opaque,
      onTap: onTap,
      child: Container(
        constraints: const BoxConstraints(minWidth: CcSize.mTouch, minHeight: CcSize.mTouch),
        alignment: Alignment.center,
        child: Text(
          text,
          style: TextStyle(fontSize: 13, fontWeight: FontWeight.w600, color: c.inkBlue),
        ),
      ),
    );
    Widget note(IconData? icon, String text, Color color) => Expanded(
      child: Row(
        children: [
          if (icon != null) ...[Icon(icon, size: 13, color: color), const SizedBox(width: 6)],
          Flexible(
            child: Text(text, style: TextStyle(fontSize: 12.5, color: color, height: 1.4)),
          ),
        ],
      ),
    );
    final sent = files.where((f) => f.uploaded).length;
    return Padding(
      padding: const EdgeInsets.fromLTRB(10, 11, 4, 0),
      child: Column(
        children: [
          Row(
            children: [
              ClipRRect(
                borderRadius: BorderRadius.circular(12),
                child: Container(
                  width: 44,
                  height: 44,
                  color: c.fill,
                  alignment: Alignment.center,
                  child: picture == null || dir == null
                      ? icon
                      : Image.file(
                          File([dir.path, x.id, picture.file].join(Platform.pathSeparator)),
                          width: 44,
                          height: 44,
                          cacheWidth: 132,
                          fit: BoxFit.cover,
                          errorBuilder: (_, _, _) => icon,
                        ),
                ),
              ),
              const SizedBox(width: 12),
              Expanded(
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Text(
                      x.text,
                      maxLines: 1,
                      overflow: TextOverflow.ellipsis,
                      style: TextStyle(fontSize: 16.5, fontWeight: FontWeight.w600, color: c.text),
                    ),
                    const SizedBox(height: 3),
                    Text(
                      files.isEmpty ? l.mOfflineDraftsNone(time) : l.mOfflineDraftsFiles(files.length, time),
                      style: TextStyle(fontSize: 13, color: c.text3),
                    ),
                  ],
                ),
              ),
            ],
          ),
          ConstrainedBox(
            constraints: const BoxConstraints(minHeight: CcSize.mTouch),
            child: Row(
              children: switch (x.state) {
                QueuedState.waiting => [
                  note(CupertinoIcons.clock, l.mOfflineWaitCreate, c.text3),
                  link(l.mOfflineDelete, () => _delete(context, ref)),
                ],
                QueuedState.sending => [
                  note(
                    null,
                    sent < files.length ? l.mOfflineUploading(files.length, sent + 1) : l.mOfflineCreating,
                    c.text3,
                  ),
                ],
                QueuedState.failed => [
                  note(
                    CupertinoIcons.exclamationmark_triangle,
                    x.fileGone
                        ? l.mOfflineFileGone
                        : (x.error ?? '').isEmpty
                        ? l.mOfflineFailedPlain
                        : l.mOfflineFailed(x.error!),
                    c.inkRed,
                  ),
                  // written anew under the same id, so that it is still made once
                  link(l.mOfflineEdit, () async {
                    final r = await Navigator.of(context)
                        .push<RequestView>(CupertinoPageRoute(builder: (_) => NewTicketPage(edit: x)));
                    if (r != null) onMade(r);
                  }),
                  link(l.mOfflineDelete, () => _delete(context, ref)),
                ],
              },
            ),
          ),
        ],
      ),
    );
  }
}
