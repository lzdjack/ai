// AI 同事的「动态」收件箱与主动检查（AC7d，图「移动端-AI同事-动态」两屏）：
// 从「话题和任务」最上方卡片进入：第 1 屏「动态」按全部 / 未读 / 主动检查 / 定时筛选，支持全部已读、单条标已读
// 和 24 小时暂时忽略；第 2 屏点右上角齿轮进「主动检查」设置（默认关、4 项开关、检查频率与超时判定、免打扰联动、
// 立即检查一次）。照 packages/workbench-ui/src/ai-feed.tsx。
import 'dart:async';

import 'package:cupertino_ui/cupertino_ui.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:url_launcher/url_launcher.dart';

import '../api/export.dart';
import '../core/ai_colleague.dart';
import '../core/session.dart';
import '../core/theme.dart';
import '../core/tickets.dart' show shortTime, ticketsProvider;
import '../l10n/app_localizations.dart';
import '../ui/page_parts.dart';
import '../ui/tab_bar.dart' show CcTab;
import '../ui/widgets.dart';
import '../ui_spec/ui_card.dart';
import 'ai_routine_page.dart' show AiRoutinePage;
import 'notify_page.dart' show QuietDevicesPage;
import 'review_dock.dart' show showFailure;
import 'shell_page.dart' show shellTabProvider;
import 'ticket_page.dart' show TicketPage;

const _checkOrder = [
  AiProactiveConfigChecks.staleReviews,
  AiProactiveConfigChecks.stuckTasks,
  AiProactiveConfigChecks.pendingReleases,
  AiProactiveConfigChecks.opsHealth,
];

const _staleHoursOptions = [4, 12, 24, 48];
const _dailyTimeOptions = ['08:00', '09:00', '10:00', '14:00', '18:00'];

UpdateAiProactiveConfigRequestChecks _toReqCheck(AiProactiveConfigChecks c) =>
    switch (c) {
      AiProactiveConfigChecks.staleReviews =>
        UpdateAiProactiveConfigRequestChecks.staleReviews,
      AiProactiveConfigChecks.stuckTasks =>
        UpdateAiProactiveConfigRequestChecks.stuckTasks,
      AiProactiveConfigChecks.pendingReleases =>
        UpdateAiProactiveConfigRequestChecks.pendingReleases,
      _ => UpdateAiProactiveConfigRequestChecks.opsHealth,
    };

UpdateAiProactiveConfigRequestIntervalKind _toReqInterval(
  AiProactiveConfigIntervalKind k,
) => switch (k) {
  AiProactiveConfigIntervalKind.value1h =>
    UpdateAiProactiveConfigRequestIntervalKind.value1h,
  AiProactiveConfigIntervalKind.value2h =>
    UpdateAiProactiveConfigRequestIntervalKind.value2h,
  AiProactiveConfigIntervalKind.value4h =>
    UpdateAiProactiveConfigRequestIntervalKind.value4h,
  _ => UpdateAiProactiveConfigRequestIntervalKind.daily,
};

String _intervalLabel(AiProactiveConfigIntervalKind k, L l, String dailyTime) =>
    switch (k) {
      AiProactiveConfigIntervalKind.value1h => l.aicProactiveInterval1h,
      AiProactiveConfigIntervalKind.value2h => l.aicProactiveInterval2h,
      AiProactiveConfigIntervalKind.value4h => l.aicProactiveInterval4h,
      _ => '${l.aicProactiveIntervalDaily} $dailyTime',
    };

(String, String) _checkCopy(AiProactiveConfigChecks k, L l, int idleHours) =>
    switch (k) {
  AiProactiveConfigChecks.staleReviews => (
    l.aicProactiveCheckStaleReviews,
    l.aicProactiveCheckStaleReviewsSub,
  ),
  AiProactiveConfigChecks.stuckTasks => (
    l.aicProactiveCheckStuckTasks,
    l.aicProactiveCheckStuckTasksSub(idleHours),
  ),
  AiProactiveConfigChecks.pendingReleases => (
    l.aicProactiveCheckPendingReleases,
    l.aicProactiveCheckPendingReleasesSub,
  ),
  _ => (l.aicProactiveCheckOpsHealth, l.aicProactiveCheckOpsHealthSub),
};

String _feedRowSub(AiFeedList? data, L l, DateTime now) {
  final unread = data?.unreadCount ?? 0;
  final checkedAt = data?.proactive.lastCheckedAt;
  final checked = checkedAt == null
      ? null
      : shortTime(checkedAt.toIso8601String(), l, now);
  if (unread > 0) {
    return checked != null
        ? l.aicFeedSubUnreadChecked(checked, unread)
        : l.aicFeedSubUnread(unread);
  }
  return checked != null ? l.aicFeedSubChecked(checked) : l.aicFeedSubEmpty;
}

/// 「话题和任务」最上方那一张「动态」入口卡片（带未读蓝色数字角标）
class AiFeedEntry extends ConsumerWidget {
  const AiFeedEntry({super.key, required this.onUnbuilt});
  final VoidCallback onUnbuilt;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final l = L.of(context);
    final c = context.cc;
    final data = ref.watch(aiFeedProvider(Filter.all)).value;
    final unread = data?.unreadCount ?? 0;
    return Padding(
      padding: const EdgeInsets.only(top: 10),
      child: CcGlass(
        radius: 18,
        padding: const EdgeInsets.all(4),
        child: GestureDetector(
          behavior: HitTestBehavior.opaque,
          onTap: () => Navigator.of(context).push(
            CupertinoPageRoute<void>(
              builder: (_) => AiFeedPage(onUnbuilt: onUnbuilt),
            ),
          ),
          child: Container(
            constraints: const BoxConstraints(minHeight: 54),
            padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 8),
            child: Row(
              children: [
                Container(
                  width: 28,
                  height: 28,
                  decoration: BoxDecoration(
                    color: c.fill,
                    borderRadius: BorderRadius.circular(8),
                  ),
                  child: Icon(CupertinoIcons.bell, size: 14, color: c.text2),
                ),
                const SizedBox(width: 11),
                Expanded(
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      Text(
                        l.aicFeedTitle,
                        style: TextStyle(
                          fontSize: 14.5,
                          fontWeight: FontWeight.w600,
                          color: c.text,
                        ),
                      ),
                      const SizedBox(height: 1),
                      Text(
                        _feedRowSub(data, l, DateTime.now()),
                        maxLines: 1,
                        overflow: TextOverflow.ellipsis,
                        style: TextStyle(fontSize: 12.5, color: c.text3),
                      ),
                    ],
                  ),
                ),
                if (unread > 0) ...[
                  Container(
                    constraints: const BoxConstraints(
                      minWidth: 20,
                      minHeight: 20,
                    ),
                    padding: const EdgeInsets.symmetric(horizontal: 6),
                    alignment: Alignment.center,
                    decoration: BoxDecoration(
                      color: c.btnPriBg,
                      borderRadius: BorderRadius.circular(10),
                    ),
                    child: Text(
                      unread > 99 ? '99+' : '$unread',
                      style: const TextStyle(
                        fontSize: 11.5,
                        fontWeight: FontWeight.w700,
                        color: CupertinoColors.white,
                      ),
                    ),
                  ),
                  const SizedBox(width: 6),
                ],
                Icon(CupertinoIcons.chevron_right, size: 14, color: c.text3),
              ],
            ),
          ),
        ),
      ),
    );
  }
}

/// 第 1 屏：「动态」收件箱
class AiFeedPage extends ConsumerStatefulWidget {
  const AiFeedPage({super.key, required this.onUnbuilt});
  final VoidCallback onUnbuilt;

  @override
  ConsumerState<AiFeedPage> createState() => _AiFeedPageState();
}

class _AiFeedPageState extends ConsumerState<AiFeedPage> {
  var _filter = Filter.all;
  String? _busyId;
  var _readingAll = false;

  void _invalidateAll() {
    ref.invalidate(aiFeedProvider);
    ref.invalidate(aiRoutinesProvider);
  }

  Future<void> _readOne(AiFeedItem item) async {
    if (_busyId != null) return;
    setState(() => _busyId = item.id);
    try {
      await ref
          .read(apiProvider)
          .ai
          .postWorkspacesAiFeedByIdRead(
            ws: ref.read(authProvider).workspaceId!,
            id: item.id,
          );
      _invalidateAll();
    } on Object catch (e) {
      if (mounted) await showFailure(context, ApiFailure.from(e));
    } finally {
      if (mounted) setState(() => _busyId = null);
    }
  }

  Future<void> _dismiss(AiFeedItem item) async {
    if (_busyId != null) return;
    setState(() => _busyId = item.id);
    try {
      await ref
          .read(apiProvider)
          .ai
          .postWorkspacesAiFeedByIdDismiss(
            ws: ref.read(authProvider).workspaceId!,
            id: item.id,
          );
      _invalidateAll();
    } on Object catch (e) {
      if (mounted) await showFailure(context, ApiFailure.from(e));
    } finally {
      if (mounted) setState(() => _busyId = null);
    }
  }

  Future<void> _readAll(int unread) async {
    if (unread <= 0 || _readingAll) return;
    setState(() => _readingAll = true);
    try {
      await ref
          .read(apiProvider)
          .ai
          .postWorkspacesAiFeedReadAll(ws: ref.read(authProvider).workspaceId!);
      _invalidateAll();
    } on Object catch (e) {
      if (mounted) await showFailure(context, ApiFailure.from(e));
    } finally {
      if (mounted) setState(() => _readingAll = false);
    }
  }

  void _openRef(String r) {
    final at = r.indexOf(':');
    if (at <= 0 || r.substring(0, at) != 'ticket') return;
    final no = r.substring(at + 1).toLowerCase();
    final tickets = ref.read(ticketsProvider).value ?? const <TicketSummary>[];
    final hit = tickets
        .where(
          (x) =>
              (x.source?.externalKey ?? x.no).toLowerCase() == no ||
              x.no.toLowerCase() == no,
        )
        .firstOrNull;
    if (hit != null) {
      unawaited(
        Navigator.of(context).push(
          CupertinoPageRoute<void>(
            builder: (_) => TicketPage(id: hit.id, onUnbuilt: widget.onUnbuilt),
          ),
        ),
      );
      return;
    }
    Navigator.of(context).popUntil((x) => x.isFirst);
    ref.read(shellTabProvider.notifier).select(CcTab.chat);
  }

  void _openLink(String href) {
    if (href.startsWith('http://') || href.startsWith('https://')) {
      unawaited(
        launchUrl(Uri.parse(href), mode: LaunchMode.externalApplication),
      );
      return;
    }
    if (href.startsWith('/tickets')) {
      Navigator.of(context).popUntil((x) => x.isFirst);
      ref.read(shellTabProvider.notifier).select(CcTab.chat);
    } else if (href.startsWith('/releases')) {
      Navigator.of(context).popUntil((x) => x.isFirst);
      ref.read(shellTabProvider.notifier).select(CcTab.release);
    } else {
      widget.onUnbuilt();
    }
  }

  @override
  Widget build(BuildContext context) {
    final l = L.of(context);
    final c = context.cc;
    final feed = ref.watch(aiFeedProvider(_filter));
    final data = feed.value;
    final unread = data?.unreadCount ?? 0;
    final items = data?.items ?? const <AiFeedItem>[];
    final enabled = data?.proactive.enabled ?? false;
    final now = DateTime.now();

    return CcPushedPage(
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          CcNavBar(
            back: l.mAicListTitle,
            title: l.aicFeedTitle,
            trailing: Semantics(
              label: l.mAicFeedSettingsTitle,
              child: CcNavButton(
                icon: CupertinoIcons.settings,
                onTap: () => Navigator.of(context).push(
                  CupertinoPageRoute<void>(
                    builder: (_) => const AiProactiveSettingsPage(),
                  ),
                ),
              ),
            ),
          ),
          Padding(
            padding: const EdgeInsets.fromLTRB(16, 4, 16, 0),
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.stretch,
              children: [
                CcSegmented<Filter>(
                  value: _filter,
                  onChanged: (v) => setState(() => _filter = v),
                  items: [
                    (
                      Filter.all,
                      Text(
                        l.aicFeedFilterAll,
                        maxLines: 1,
                        overflow: TextOverflow.ellipsis,
                      ),
                    ),
                    (
                      Filter.unread,
                      Text(
                        unread > 0
                            ? l.aicFeedFilterUnreadN(unread)
                            : l.aicFeedFilterUnread,
                        maxLines: 1,
                        overflow: TextOverflow.ellipsis,
                      ),
                    ),
                    (
                      Filter.proactive,
                      Text(
                        l.aicFeedFilterProactive,
                        maxLines: 1,
                        overflow: TextOverflow.ellipsis,
                      ),
                    ),
                    (
                      Filter.routine,
                      Text(
                        l.aicFeedFilterRoutine,
                        maxLines: 1,
                        overflow: TextOverflow.ellipsis,
                      ),
                    ),
                  ],
                ),
                const SizedBox(height: 10),
                Row(
                  children: [
                    Expanded(
                      child: Text(
                        l.aicFeedHintRetention,
                        maxLines: 1,
                        overflow: TextOverflow.ellipsis,
                        style: TextStyle(fontSize: 12, color: c.text3),
                      ),
                    ),
                    CupertinoButton(
                      padding: const EdgeInsets.symmetric(
                        horizontal: 4,
                        vertical: 2,
                      ),
                      minimumSize: const Size(0, 28),
                      onPressed: unread > 0 && !_readingAll
                          ? () => unawaited(_readAll(unread))
                          : null,
                      child: Text(
                        l.mAicFeedReadAll,
                        style: TextStyle(
                          fontSize: 12.5,
                          fontWeight: FontWeight.w600,
                          color: unread > 0 ? c.inkBlue : c.text3,
                        ),
                      ),
                    ),
                  ],
                ),
              ],
            ),
          ),
          const SizedBox(height: 6),
          Expanded(
            child: feed.when(
              loading: () => const Center(child: CupertinoActivityIndicator()),
              error: (_, _) => Center(
                child: CupertinoButton(
                  onPressed: () => ref.invalidate(aiFeedProvider(_filter)),
                  child: Text(
                    l.aicFailed,
                    style: TextStyle(fontSize: 14, color: c.text2),
                  ),
                ),
              ),
              data: (_) => items.isEmpty
                  ? Padding(
                      padding: const EdgeInsets.fromLTRB(16, 16, 16, 40),
                      child: CcGlass(
                        radius: 18,
                        padding: const EdgeInsets.all(20),
                        child: Text(
                          _filter != Filter.all
                              ? l.aicFeedEmptyFilter
                              : (enabled
                                    ? l.aicFeedEmptyOk
                                    : l.aicFeedEmptyOff),
                          textAlign: TextAlign.center,
                          style: TextStyle(
                            fontSize: 13.5,
                            color: c.text3,
                            height: 1.5,
                          ),
                        ),
                      ),
                    )
                  : ListView.separated(
                      padding: const EdgeInsets.fromLTRB(16, 4, 16, 40),
                      itemCount: items.length,
                      separatorBuilder: (_, _) => const SizedBox(height: 10),
                      itemBuilder: (_, i) => _FeedCard(
                        item: items[i],
                        now: now,
                        busy: _busyId == items[i].id,
                        onRef: _openRef,
                        onLink: _openLink,
                        onRead: () => unawaited(_readOne(items[i])),
                        onDismiss: () => unawaited(_dismiss(items[i])),
                        onOpenRoutine: items[i].scheduleId == null
                            ? null
                            : () => unawaited(
                                Navigator.of(context).push(
                                  CupertinoPageRoute<void>(
                                    builder: (_) => AiRoutinePage(
                                      id: items[i].scheduleId!,
                                      onUnbuilt: widget.onUnbuilt,
                                    ),
                                  ),
                                ),
                              ),
                      ),
                    ),
            ),
          ),
        ],
      ),
    );
  }
}

class _FeedCard extends StatelessWidget {
  const _FeedCard({
    required this.item,
    required this.now,
    required this.busy,
    required this.onRef,
    required this.onLink,
    required this.onRead,
    required this.onDismiss,
    this.onOpenRoutine,
  });
  final AiFeedItem item;
  final DateTime now;
  final bool busy;
  final void Function(String ref) onRef;
  final void Function(String href) onLink;
  final VoidCallback onRead;
  final VoidCallback onDismiss;
  final VoidCallback? onOpenRoutine;

  @override
  Widget build(BuildContext context) {
    final l = L.of(context);
    final c = context.cc;
    final isUnread = item.readAt == null;
    final isProactive = item.kind == AiFeedItemKind.proactive;
    final isDismissed =
        item.dismissedUntil != null && item.dismissedUntil!.isAfter(now);
    final summaryColor = switch (item.tone) {
      AiFeedItemTone.orange => c.inkOrange,
      AiFeedItemTone.red => c.inkRed,
      _ => c.text2,
    };

    return Container(
      decoration: BoxDecoration(
        color: c.glass2,
        borderRadius: BorderRadius.circular(18),
        border: Border.all(
          color: isUnread ? c.blue.withValues(alpha: 0.36) : c.stroke,
        ),
      ),
      padding: const EdgeInsets.all(14),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          Row(
            children: [
              if (isUnread) ...[
                Container(
                  width: 7,
                  height: 7,
                  decoration: BoxDecoration(
                    color: c.blue,
                    shape: BoxShape.circle,
                  ),
                ),
                const SizedBox(width: 6),
              ],
              CcTag(
                isProactive ? l.aicFeedTagProactive : l.aicFeedTagRoutine,
                tone: isProactive ? CcTagTone.blue : CcTagTone.neutral,
              ),
              const SizedBox(width: 6),
              Expanded(
                child: Text(
                  item.title,
                  maxLines: 1,
                  overflow: TextOverflow.ellipsis,
                  style: TextStyle(
                    fontSize: 14,
                    fontWeight: FontWeight.w700,
                    color: c.text,
                  ),
                ),
              ),
              const SizedBox(width: 6),
              Text(
                shortTime(item.createdAt.toIso8601String(), l, now),
                style: TextStyle(fontSize: 11.5, color: c.text3),
              ),
            ],
          ),
          const SizedBox(height: 10),
          if (item.card case final spec?)
            UiCardBlocks(spec: spec, onRef: onRef, onLink: onLink)
          else if (item.summary.isNotEmpty)
            Text(
              item.summary,
              style: TextStyle(fontSize: 14, color: summaryColor, height: 1.5),
            ),
          const SizedBox(height: 10),
          Container(
            padding: const EdgeInsets.only(top: 9),
            decoration: BoxDecoration(
              border: Border(top: BorderSide(color: c.hair)),
            ),
            child: Row(
              children: [
                if (isProactive)
                  CupertinoButton(
                    padding: EdgeInsets.zero,
                    minimumSize: const Size(0, 28),
                    onPressed: busy || isDismissed ? null : onDismiss,
                    child: Text(
                      isDismissed ? l.aicFeedDismissed : l.mAicFeedDismiss,
                      style: TextStyle(fontSize: 12.5, color: c.text3),
                    ),
                  )
                else
                  Expanded(
                    child: Text(
                      l.aicFeedFootRoutine,
                      maxLines: 1,
                      overflow: TextOverflow.ellipsis,
                      style: TextStyle(fontSize: 11.5, color: c.text3),
                    ),
                  ),
                if (isProactive) const Spacer(),
                if (onOpenRoutine != null) ...[
                  CupertinoButton(
                    padding: const EdgeInsets.symmetric(horizontal: 6),
                    minimumSize: const Size(0, 28),
                    onPressed: onOpenRoutine,
                    child: Text(
                      '${l.mAicFeedToRoutine} ›',
                      style: TextStyle(
                        fontSize: 12.5,
                        fontWeight: FontWeight.w600,
                        color: c.inkBlue,
                      ),
                    ),
                  ),
                ],
                if (isUnread)
                  CupertinoButton(
                    padding: EdgeInsets.zero,
                    minimumSize: const Size(0, 28),
                    onPressed: busy ? null : onRead,
                    child: Text(
                      l.aicFeedMarkRead,
                      style: TextStyle(
                        fontSize: 12.5,
                        fontWeight: FontWeight.w600,
                        color: c.inkBlue,
                      ),
                    ),
                  )
                else
                  Text(
                    l.aicFeedReadDone,
                    style: TextStyle(fontSize: 12, color: c.text3),
                  ),
              ],
            ),
          ),
        ],
      ),
    );
  }
}

/// 第 2 屏：「主动检查」设置页（默认关、4 项检查开关、检查频率与超时判定、免打扰联动、立即检查一次）
class AiProactiveSettingsPage extends ConsumerStatefulWidget {
  const AiProactiveSettingsPage({super.key});

  @override
  ConsumerState<AiProactiveSettingsPage> createState() =>
      _AiProactiveSettingsPageState();
}

class _AiProactiveSettingsPageState
    extends ConsumerState<AiProactiveSettingsPage> {
  var _saving = false;
  var _running = false;
  String? _notice;

  Future<void> _patch(UpdateAiProactiveConfigRequest body) async {
    if (_saving) return;
    setState(() => _saving = true);
    try {
      await ref
          .read(apiProvider)
          .ai
          .patchWorkspacesAiProactive(
            ws: ref.read(authProvider).workspaceId!,
            body: body,
          );
      ref.invalidate(aiFeedProvider);
    } on Object catch (e) {
      if (mounted) await showFailure(context, ApiFailure.from(e));
    } finally {
      if (mounted) setState(() => _saving = false);
    }
  }

  Future<void> _runNow() async {
    if (_running) return;
    setState(() {
      _running = true;
      _notice = null;
    });
    try {
      final res = await ref
          .read(apiProvider)
          .ai
          .postWorkspacesAiProactiveRun(
            ws: ref.read(authProvider).workspaceId!,
          );
      ref.invalidate(aiFeedProvider);
      if (mounted) {
        final l = L.of(context);
        setState(() {
          _notice = res.findings == 0
              ? l.aicProactiveRunDoneOk
              : l.aicProactiveRunDoneFound(res.findings);
        });
      }
    } on Object catch (e) {
      if (mounted) await showFailure(context, ApiFailure.from(e));
    } finally {
      if (mounted) setState(() => _running = false);
    }
  }

  Future<void> _pickInterval(AiProactiveConfig cfg) async {
    final l = L.of(context);
    final chosen = await showCupertinoModalPopup<AiProactiveConfigIntervalKind>(
      context: context,
      builder: (ctx) => CupertinoActionSheet(
        title: Text(l.aicProactiveInterval),
        actions: [
          for (final k in AiProactiveConfigIntervalKind.$valuesDefined)
            CupertinoActionSheetAction(
              onPressed: () => Navigator.of(ctx).pop(k),
              child: Text(_intervalLabel(k, l, cfg.dailyTime)),
            ),
        ],
        cancelButton: CupertinoActionSheetAction(
          onPressed: () => Navigator.of(ctx).pop(),
          child: Text(l.plActionCancel),
        ),
      ),
    );
    if (chosen != null) {
      await _patch(
        UpdateAiProactiveConfigRequest(intervalKind: _toReqInterval(chosen)),
      );
    }
  }

  Future<void> _pickDailyTime() async {
    final l = L.of(context);
    final chosen = await showCupertinoModalPopup<String>(
      context: context,
      builder: (ctx) => CupertinoActionSheet(
        title: Text(l.aicProactiveDailyTime),
        actions: [
          for (final hm in _dailyTimeOptions)
            CupertinoActionSheetAction(
              onPressed: () => Navigator.of(ctx).pop(hm),
              child: Text(hm),
            ),
        ],
        cancelButton: CupertinoActionSheetAction(
          onPressed: () => Navigator.of(ctx).pop(),
          child: Text(l.plActionCancel),
        ),
      ),
    );
    if (chosen != null) {
      await _patch(UpdateAiProactiveConfigRequest(dailyTime: chosen));
    }
  }

  Future<void> _pickStaleHours() async {
    final l = L.of(context);
    final chosen = await showCupertinoModalPopup<int>(
      context: context,
      builder: (ctx) => CupertinoActionSheet(
        title: Text(l.aicProactiveStaleHours),
        actions: [
          for (final h in _staleHoursOptions)
            CupertinoActionSheetAction(
              onPressed: () => Navigator.of(ctx).pop(h),
              child: Text(l.aicProactiveHoursN(h)),
            ),
        ],
        cancelButton: CupertinoActionSheetAction(
          onPressed: () => Navigator.of(ctx).pop(),
          child: Text(l.plActionCancel),
        ),
      ),
    );
    if (chosen != null) {
      await _patch(UpdateAiProactiveConfigRequest(staleHours: chosen));
    }
  }

  @override
  Widget build(BuildContext context) {
    final l = L.of(context);
    final c = context.cc;
    final feed = ref.watch(aiFeedProvider(Filter.all));
    final cfg = feed.value?.proactive;
    final now = DateTime.now();

    return CcPushedPage(
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          CcNavBar(back: l.aicFeedTitle, title: l.mAicFeedSettingsTitle),
          Expanded(
            child: cfg == null
                ? Center(
                    child: feed.hasError
                        ? CupertinoButton(
                            onPressed: () =>
                                ref.invalidate(aiFeedProvider(Filter.all)),
                            child: Text(
                              l.aicFailed,
                              style: TextStyle(fontSize: 14, color: c.text2),
                            ),
                          )
                        : const CupertinoActivityIndicator(),
                  )
                : ListView(
                    padding: const EdgeInsets.fromLTRB(16, 4, 16, 40),
                    children: [
                      if (cfg.pauseReason != null)
                        Padding(
                          padding: const EdgeInsets.only(bottom: 10),
                          child: Container(
                            padding: const EdgeInsets.all(12),
                            decoration: BoxDecoration(
                              color: c.orange.withValues(alpha: 0.12),
                              borderRadius: BorderRadius.circular(14),
                            ),
                            child: Text(
                              cfg.pauseReason ==
                                      AiProactiveConfigPauseReason.unseen
                                  ? l.aicProactivePausedUnseen(
                                      cfg.unseenPauseLimit,
                                    )
                                  : l.aicProactivePausedOwnerLeft,
                              style: TextStyle(
                                fontSize: 12.5,
                                color: c.inkOrange,
                                height: 1.45,
                              ),
                            ),
                          ),
                        ),
                      CcGlass(
                        radius: 18,
                        padding: const EdgeInsets.symmetric(horizontal: 14),
                        child: Column(
                          children: [
                            _Row(
                              first: true,
                              child: Row(
                                children: [
                                  Expanded(
                                    child: Column(
                                      crossAxisAlignment:
                                          CrossAxisAlignment.start,
                                      children: [
                                        Text(
                                          l.aicProactiveTitle,
                                          style: TextStyle(
                                            fontSize: 14.5,
                                            fontWeight: FontWeight.w700,
                                            color: c.text,
                                          ),
                                        ),
                                        const SizedBox(height: 2),
                                        Text(
                                          l.aicProactiveDesc,
                                          maxLines: 2,
                                          overflow: TextOverflow.ellipsis,
                                          style: TextStyle(
                                            fontSize: 12,
                                            color: c.text3,
                                          ),
                                        ),
                                      ],
                                    ),
                                  ),
                                  const SizedBox(width: 10),
                                  CupertinoSwitch(
                                    value: cfg.enabled,
                                    onChanged: _saving
                                        ? null
                                        : (v) => unawaited(
                                            _patch(
                                              UpdateAiProactiveConfigRequest(
                                                enabled: v,
                                              ),
                                            ),
                                          ),
                                  ),
                                ],
                              ),
                            ),
                            _TapRow(
                              label: l.aicProactiveInterval,
                              value: _intervalLabel(
                                cfg.intervalKind,
                                l,
                                cfg.dailyTime,
                              ),
                              onTap: _saving
                                  ? null
                                  : () => unawaited(_pickInterval(cfg)),
                            ),
                            if (cfg.intervalKind ==
                                AiProactiveConfigIntervalKind.daily)
                              _TapRow(
                                label: l.aicProactiveDailyTime,
                                value: cfg.dailyTime,
                                onTap: _saving
                                    ? null
                                    : () => unawaited(_pickDailyTime()),
                              ),
                            _TapRow(
                              label: l.aicProactiveStaleHours,
                              value: l.aicProactiveHoursN(cfg.staleHours),
                              onTap: _saving
                                  ? null
                                  : () => unawaited(_pickStaleHours()),
                            ),
                          ],
                        ),
                      ),
                      Padding(
                        padding: const EdgeInsets.fromLTRB(6, 14, 6, 7),
                        child: Text(
                          l.aicProactiveChecksTitle,
                          style: TextStyle(
                            fontSize: 12.5,
                            fontWeight: FontWeight.w600,
                            color: c.text3,
                          ),
                        ),
                      ),
                      CcGlass(
                        radius: 18,
                        padding: const EdgeInsets.symmetric(horizontal: 14),
                        child: Column(
                          children: [
                            for (final (i, key)
                                in _checkOrder
                                    .where(
                                      (k) =>
                                          k !=
                                              AiProactiveConfigChecks
                                                  .opsHealth ||
                                          cfg.canOpsHealth,
                                    )
                                    .indexed)
                              _Row(
                                first: i == 0,
                                child: Row(
                                  children: [
                                    Expanded(
                                      child: Column(
                                        crossAxisAlignment:
                                            CrossAxisAlignment.start,
                                        children: [
                                          Row(
                                            children: [
                                              Flexible(
                                                child: Text(
                                                  _checkCopy(key, l, cfg.stuckIdleHours).$1,
                                                  maxLines: 1,
                                                  overflow:
                                                      TextOverflow.ellipsis,
                                                  style: TextStyle(
                                                    fontSize: 14,
                                                    fontWeight: FontWeight.w600,
                                                    color: c.text,
                                                  ),
                                                ),
                                              ),
                                              if (key ==
                                                  AiProactiveConfigChecks
                                                      .opsHealth) ...[
                                                const SizedBox(width: 6),
                                                CcTag(
                                                  l.aicProactiveCheckAdminOnly,
                                                ),
                                              ],
                                            ],
                                          ),
                                          const SizedBox(height: 1),
                                          Text(
                                            _checkCopy(key, l, cfg.stuckIdleHours).$2,
                                            maxLines: 2,
                                            overflow: TextOverflow.ellipsis,
                                            style: TextStyle(
                                              fontSize: 12,
                                              color: c.text3,
                                            ),
                                          ),
                                        ],
                                      ),
                                    ),
                                    const SizedBox(width: 10),
                                    CupertinoSwitch(
                                      value: cfg.checks.contains(key),
                                      onChanged: _saving
                                          ? null
                                          : (v) {
                                              final next = [
                                                for (final k in cfg.checks)
                                                  if (k != key) k,
                                                if (v) key,
                                              ];
                                              unawaited(
                                                _patch(
                                                  UpdateAiProactiveConfigRequest(
                                                    checks: next
                                                        .map(_toReqCheck)
                                                        .toList(),
                                                  ),
                                                ),
                                              );
                                            },
                                    ),
                                  ],
                                ),
                              ),
                          ],
                        ),
                      ),
                      const SizedBox(height: 12),
                      CcGlass(
                        radius: 18,
                        padding: const EdgeInsets.symmetric(horizontal: 14),
                        child: GestureDetector(
                          behavior: HitTestBehavior.opaque,
                          onTap: () async {
                            await Navigator.of(context).push(
                              CupertinoPageRoute<void>(
                                builder: (_) => const QuietDevicesPage(),
                              ),
                            );
                            ref.invalidate(aiFeedProvider);
                          },
                          child: Container(
                            constraints: const BoxConstraints(minHeight: 50),
                            padding: const EdgeInsets.symmetric(vertical: 10),
                            child: Row(
                              children: [
                                Container(
                                  width: 28,
                                  height: 28,
                                  decoration: BoxDecoration(
                                    gradient: const LinearGradient(
                                      colors: [
                                        Color(0xFF8E8CF5),
                                        Color(0xFF5856D6),
                                      ],
                                      begin: Alignment.topLeft,
                                      end: Alignment.bottomRight,
                                    ),
                                    borderRadius: BorderRadius.circular(8),
                                  ),
                                  child: const Icon(
                                    CupertinoIcons.moon_fill,
                                    size: 14,
                                    color: CupertinoColors.white,
                                  ),
                                ),
                                const SizedBox(width: 10),
                                Expanded(
                                  child: Text(
                                    l.mAicFeedDndLabel,
                                    style: TextStyle(
                                      fontSize: 14.5,
                                      color: c.text,
                                    ),
                                  ),
                                ),
                                Text(
                                  cfg.dnd.enabled
                                      ? '${cfg.dnd.start} – ${cfg.dnd.end}'
                                      : l.aicProactiveDndOff,
                                  style: TextStyle(
                                    fontSize: 13.5,
                                    color: c.text3,
                                  ),
                                ),
                                const SizedBox(width: 4),
                                Icon(
                                  CupertinoIcons.chevron_right,
                                  size: 14,
                                  color: c.text3,
                                ),
                              ],
                            ),
                          ),
                        ),
                      ),
                      Padding(
                        padding: const EdgeInsets.fromLTRB(4, 8, 4, 14),
                        child: Text(
                          '${cfg.dnd.enabled ? l.aicProactiveDndNoteOn(cfg.dnd.end) : l.aicProactiveDndNoteOff} ${l.aicProactiveDndPauseNote(cfg.unseenPauseLimit)}',
                          style: TextStyle(
                            fontSize: 12,
                            color: c.text3,
                            height: 1.5,
                          ),
                        ),
                      ),
                      CcGlass(
                        radius: 14,
                        padding: EdgeInsets.zero,
                        child: CupertinoButton(
                          padding: const EdgeInsets.symmetric(vertical: 12),
                          onPressed: _running || _saving
                              ? null
                              : () => unawaited(_runNow()),
                          child: Row(
                            mainAxisAlignment: MainAxisAlignment.center,
                            children: [
                              if (_running)
                                const CupertinoActivityIndicator(radius: 8)
                              else
                                Icon(
                                  CupertinoIcons.refresh,
                                  size: 15,
                                  color: c.inkBlue,
                                ),
                              const SizedBox(width: 6),
                              Text(
                                _running
                                    ? l.aicProactiveRunning
                                    : l.aicProactiveRunNow,
                                style: TextStyle(
                                  fontSize: 14.5,
                                  fontWeight: FontWeight.w600,
                                  color: c.inkBlue,
                                ),
                              ),
                            ],
                          ),
                        ),
                      ),
                      if (_notice != null)
                        Padding(
                          padding: const EdgeInsets.only(top: 8),
                          child: Text(
                            _notice!,
                            textAlign: TextAlign.center,
                            style: TextStyle(fontSize: 12, color: c.inkGreen),
                          ),
                        ),
                      Padding(
                        padding: const EdgeInsets.only(top: 8),
                        child: Text(
                          cfg.lastCheckedAt == null
                              ? l.aicProactiveLastNever
                              : (cfg.lastSummary != null && !cfg.lastSummary!.ok
                                    ? l.aicProactiveLastFound(
                                        shortTime(
                                          cfg.lastCheckedAt!.toIso8601String(),
                                          l,
                                          now,
                                        ),
                                        cfg.lastSummary!.findings,
                                      )
                                    : l.aicProactiveLastOk(
                                        shortTime(
                                          cfg.lastCheckedAt!.toIso8601String(),
                                          l,
                                          now,
                                        ),
                                      )),
                          textAlign: TextAlign.center,
                          style: TextStyle(fontSize: 11.5, color: c.text3),
                        ),
                      ),
                    ],
                  ),
          ),
        ],
      ),
    );
  }
}

class _Row extends StatelessWidget {
  const _Row({required this.first, required this.child});
  final bool first;
  final Widget child;

  @override
  Widget build(BuildContext context) {
    return Container(
      constraints: const BoxConstraints(minHeight: 52),
      padding: const EdgeInsets.symmetric(vertical: 10),
      decoration: first
          ? null
          : BoxDecoration(
              border: Border(top: BorderSide(color: context.cc.hair)),
            ),
      child: child,
    );
  }
}

class _TapRow extends StatelessWidget {
  const _TapRow({required this.label, required this.value, this.onTap});
  final String label;
  final String value;
  final VoidCallback? onTap;

  @override
  Widget build(BuildContext context) {
    final c = context.cc;
    return GestureDetector(
      behavior: HitTestBehavior.opaque,
      onTap: onTap,
      child: _Row(
        first: false,
        child: Row(
          children: [
            Expanded(
              child: Text(
                label,
                style: TextStyle(fontSize: 14.5, color: c.text),
              ),
            ),
            Text(value, style: TextStyle(fontSize: 13.5, color: c.text3)),
            const SizedBox(width: 4),
            Icon(CupertinoIcons.chevron_right, size: 14, color: c.text3),
          ],
        ),
      ),
    );
  }
}
