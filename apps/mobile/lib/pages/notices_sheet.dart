// 通知 (定稿图 `移动端-通知列表`): the bell's list as a sheet over 工单 — 全部 / 待我处理, a row opens what it is
// about, a plugin's confirmation is answered in its row, 全部已读. The computer's is notify-drawer.tsx.
import 'dart:async';

import 'package:cupertino_ui/cupertino_ui.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../api/export.dart';
import '../core/notices.dart';
import '../core/plugins.dart';
import '../core/session.dart';
import '../core/theme.dart';
import '../core/tickets.dart';
import '../gen/tokens.dart';
import '../l10n/app_localizations.dart';
import '../ui/page_parts.dart';
import '../ui/tab_bar.dart';
import '../ui/widgets.dart';
import 'plugin_page.dart';
import 'same_parts.dart' show SameNoticeActions;

/// The row the person tapped, already marked read; null when the sheet was only closed.
Future<NotificationItem?> showNotices(BuildContext context) =>
    showCupertinoModalPopup<NotificationItem>(context: context, builder: (_) => const _NoticesSheet());

class _NoticesSheet extends ConsumerStatefulWidget {
  const _NoticesSheet();

  @override
  ConsumerState<_NoticesSheet> createState() => _NoticesSheetState();
}

class _NoticesSheetState extends ConsumerState<_NoticesSheet> {
  var _mine = false;

  /// the confirmation being answered
  String? _deciding;
  String? _error;

  Future<void> _run(Future<void> Function(NoticesNotifier n) call) async {
    setState(() => _error = null);
    try {
      await call(ref.read(noticesProvider.notifier));
    } on ApiFailure catch (e) {
      if (mounted) setState(() => _error = _words(e));
    }
  }

  String _words(ApiFailure e) => e.offline ? L.of(context).mLoginServerDown : e.message;

  Future<void> _decide(ConfirmCard k, bool yes) async {
    if (_deciding != null) return;
    setState(() => _deciding = k.id);
    // no answer came from the plugin: the two buttons say what somebody found, not whether they agree
    await _run(
      (n) => k.state == ConfirmCardState.unsure
          ? n.decide(
              k.id,
              approve: true,
              looked: yes ? DecideConfirmRequestLooked.again : DecideConfirmRequestLooked.done,
            )
          : n.decide(k.id, approve: yes),
    );
    if (mounted) setState(() => _deciding = null);
  }

  void _open(NotificationItem n) {
    // opened whether or not the mark gets through; the list keeps the dot then
    if (n.readAt == null) unawaited(ref.read(noticesProvider.notifier).read(n.id).catchError((Object _) {}));
    Navigator.of(context).pop(n);
  }

  @override
  Widget build(BuildContext context) {
    final l = L.of(context);
    final c = context.cc;
    final list = ref.watch(noticesProvider);
    final v = list.value;
    final unread = v?.unread ?? 0;
    final todo = v?.unreadActionable ?? 0;
    final items = [
      for (final n in v?.items ?? const <NotificationItem>[])
        if (!_mine || (n.actionable && n.readAt == null)) n,
    ];
    final failed = list.error;
    return CcSheet(
      children: [
        SizedBox(
          height: 44,
          child: Row(
            children: [
              Expanded(
                child: Text(
                  l.ntTitle,
                  style: TextStyle(fontSize: 20, fontWeight: FontWeight.w700, color: c.text),
                ),
              ),
              if (unread > 0)
                GestureDetector(
                  behavior: HitTestBehavior.opaque,
                  onTap: () => _run((n) => n.readAll()),
                  child: Container(
                    height: 44,
                    alignment: Alignment.center,
                    padding: const EdgeInsets.only(left: 12),
                    child: Text(
                      l.ntReadAll,
                      style: TextStyle(fontSize: 14, fontWeight: FontWeight.w600, color: c.inkBlue),
                    ),
                  ),
                ),
            ],
          ),
        ),
        const SizedBox(height: 4),
        CcSegmented<bool>(
          items: [
            (false, Text(unread > 0 ? l.ntTabAllN(unread) : l.ntTabAll)),
            (true, Text(todo > 0 ? l.ntTabMineN(todo) : l.ntTabMine)),
          ],
          value: _mine,
          onChanged: (m) => setState(() => _mine = m),
        ),
        const SizedBox(height: 12),
        if (_error != null) Padding(padding: const EdgeInsets.only(bottom: 10), child: CcErrorText(_error!)),
        if (items.isNotEmpty)
          CcGroup(
            rows: [
              for (final n in items)
                _NoticeRow(
                  key: ValueKey(n.id),
                  n: n,
                  busy: _deciding != null && _deciding == n.confirm?.id,
                  onOpen: () => _open(n),
                  onDecide: (ok) => _decide(n.confirm!, ok),
                ),
            ],
          )
        else if (v != null)
          _Empty(mine: _mine)
        else
          SizedBox(
            height: 180,
            child: Center(
              child: failed != null ? CcErrorText(_words(ApiFailure.from(failed))) : const CupertinoActivityIndicator(),
            ),
          ),
      ],
    );
  }
}

class _Empty extends StatelessWidget {
  const _Empty({required this.mine});
  final bool mine;

  @override
  Widget build(BuildContext context) {
    final l = L.of(context);
    final c = context.cc;
    return Padding(
      padding: const EdgeInsets.fromLTRB(20, 54, 20, 64),
      child: Column(
        children: [
          Container(
            width: 56,
            height: 56,
            decoration: BoxDecoration(color: c.fill, borderRadius: BorderRadius.circular(18)),
            child: Icon(CupertinoIcons.bell, size: 26, color: c.text3),
          ),
          const SizedBox(height: 14),
          Text(
            mine ? l.ntEmptyMine : l.ntEmptyAll,
            style: TextStyle(fontSize: 16, fontWeight: FontWeight.w700, color: c.text),
          ),
          const SizedBox(height: 6),
          Text(
            mine ? l.mNtlEmptyMineB : l.mNtlEmptyAllB,
            textAlign: TextAlign.center,
            style: TextStyle(fontSize: 13, height: 1.55, color: c.text2),
          ),
        ],
      ),
    );
  }
}

String _when(String iso, L l, DateTime now) {
  final m = now.difference(DateTime.parse(iso)).inMinutes;
  if (m < 1) return l.ikAgoJust;
  return m < 60 ? l.ikAgoMin(m) : shortTime(iso, l, now);
}

class _NoticeRow extends StatelessWidget {
  const _NoticeRow({super.key, required this.n, required this.busy, required this.onOpen, required this.onDecide});
  final NotificationItem n;
  final bool busy;
  final VoidCallback onOpen;
  final ValueChanged<bool> onDecide;

  @override
  Widget build(BuildContext context) {
    final l = L.of(context);
    final c = context.cc;
    final k = n.confirm;
    // what became of what they said: they may still want it fixed (06 §16.22)
    final dropped = n.eventType == 'request_dropped';
    final about = (dropped || n.eventType == 'request_fixed') && n.refType == 'request' && n.refId != null;
    // answered by someone: struck through, with who did
    final unsure = k?.state == ConfirmCardState.unsure;
    final done = k != null && k.state != ConfirmCardState.pending && !unsure;
    final critical = n.severity == NotifySeverity.critical;
    final unread = n.readAt == null && !done;
    final row = Container(
      constraints: const BoxConstraints(minHeight: 48),
      padding: const EdgeInsets.fromLTRB(8, 11, 8, 11),
      decoration: critical
          ? BoxDecoration(color: tint(c.red, .08), borderRadius: BorderRadius.circular(CcSize.rLg))
          : null,
      child: Row(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          SizedBox.square(dimension: 32, child: FittedBox(child: _Source(n))),
          const SizedBox(width: 10),
          Expanded(
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Row(
                  children: [
                    Expanded(
                      child: Text(
                        n.title,
                        maxLines: about ? 2 : 1,
                        overflow: TextOverflow.ellipsis,
                        style: TextStyle(
                          fontSize: 14,
                          fontWeight: FontWeight.w700,
                          color: unread ? c.text : c.text2,
                          decoration: done ? TextDecoration.lineThrough : null,
                        ),
                      ),
                    ),
                    const SizedBox(width: 6),
                    Text(_when(n.createdAt, l, DateTime.now()), style: TextStyle(fontSize: 12, color: c.text3)),
                    if (unread) ...[
                      const SizedBox(width: 6),
                      Semantics(
                        label: l.ntUnread,
                        child: Container(
                          width: 8,
                          height: 8,
                          decoration: BoxDecoration(color: c.blue, shape: BoxShape.circle),
                        ),
                      ),
                    ],
                  ],
                ),
                if (n.body.isNotEmpty) ...[
                  const SizedBox(height: 2),
                  Text(
                    n.body,
                    maxLines: k == null && !about ? 2 : 6,
                    overflow: TextOverflow.ellipsis,
                    style: TextStyle(fontSize: 13, height: 1.45, color: c.text2),
                  ),
                ],
                if (about) SameNoticeActions(request: n.refId!, dropped: dropped, onOpen: onOpen),
                if (critical || n.count > 1) ...[
                  const SizedBox(height: 5),
                  Wrap(
                    spacing: 6,
                    runSpacing: 4,
                    children: [
                      if (critical) CcTag(l.ntCritical, tone: CcTagTone.red),
                      if (n.count > 1) CcTag(l.mNtlMerged(n.count), tone: CcTagTone.blue),
                    ],
                  ),
                ],
                if (done) ...[
                  const SizedBox(height: 6),
                  Text(
                    k.state == ConfirmCardState.approved
                        ? l.ntConfirmApproved(k.decidedBy ?? '')
                        : l.ntConfirmDeclined(k.decidedBy ?? ''),
                    style: TextStyle(
                      fontSize: 12,
                      fontWeight: FontWeight.w600,
                      color: k.state == ConfirmCardState.approved ? c.inkGreen : c.text2,
                    ),
                  ),
                ] else if (k != null) ...[
                  if (unsure) ...[
                    const SizedBox(height: 6),
                    Text(
                      l.ntConfirmUnsure(k.decidedBy ?? ''),
                      style: TextStyle(fontSize: 13, height: 1.45, color: c.inkOrange),
                    ),
                  ],
                  const SizedBox(height: 10),
                  Row(
                    children: [
                      Expanded(
                        child: CcPrimaryButton(
                          label: unsure ? l.ntConfirmDone : l.ntConfirmDecline,
                          secondary: true,
                          onPressed: busy ? null : () => onDecide(false),
                        ),
                      ),
                      const SizedBox(width: 8),
                      Expanded(
                        child: CcPrimaryButton(
                          label: unsure ? l.ntConfirmAgain : k.confirmLabel ?? l.ntConfirmApprove,
                          busy: busy,
                          onPressed: () => onDecide(true),
                        ),
                      ),
                    ],
                  ),
                ],
              ],
            ),
          ),
        ],
      ),
    );
    if (k != null) return row;
    return Semantics(
      button: true,
      child: GestureDetector(behavior: HitTestBehavior.opaque, onTap: onOpen, child: row),
    );
  }
}

/// Where it comes from: the Dock icon of that page, or the plugin's own mark.
class _Source extends ConsumerWidget {
  const _Source(this.n);
  final NotificationItem n;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final a = n.target;
    final by = n.confirm?.moduleId ?? a.plugin;
    if (by != null) {
      final page = (ref.watch(pluginPagesProvider).value ?? const <PluginPage>[])
          .where((p) => p.view.moduleId == by)
          .firstOrNull;
      return page == null ? const CcDockIcon(CcTab.plugin) : pluginMark(page);
    }
    if (a.refType?.startsWith('ai_') == true) return const CcDockIcon(CcTab.ai);
    if (a.refType == 'ticket') return CcDockIcon(a.release ? CcTab.release : CcTab.project);
    // the workspace's own: connectors, executors, members …
    return const CcIconChip(icon: CupertinoIcons.gear_solid, colors: [Color(0xFFA9AEB8), Color(0xFF6E737D)]);
  }
}
