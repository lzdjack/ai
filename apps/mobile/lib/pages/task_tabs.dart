// 任务页右上角「打开」里的几项（docs/10 §17.16 第 33 条；定稿图 移动端-项目-看任务、移动端-项目-进行中与发布）：列哪些照
// 事项的页面配置，没有内容的不列；每一项自己是一页，底下还是同一个底栏。
import 'dart:async';

import 'package:cupertino_ui/cupertino_ui.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../api/export.dart';
import '../core/ai_colleague.dart';
import '../core/change.dart';
import '../core/composer.dart';
import '../core/evidence.dart';
import '../core/item_page.dart';
import '../core/plugins.dart';
import '../core/session.dart';
import '../core/theme.dart';
import '../core/ticket.dart';
import '../core/work_detail.dart';
import '../l10n/app_localizations.dart';
import '../tabs/code/change_page.dart';
import '../tabs/common/evidence_parts.dart';
import '../tabs/tab_card.dart';
import '../ui/page_parts.dart';
import '../ui/tab_bar.dart' show CcTab;
import '../ui/widgets.dart';
import 'release_page.dart';
import 'review_dock.dart';
import 'shell_page.dart' show shellTabProvider;
import 'task_info_page.dart';
import 'task_parts.dart';
import 'work_dock.dart';

/// 打开代码改动，[file] 是先看哪个文件
void openTaskCode(BuildContext context, String id, {String? file, required VoidCallback onUnbuilt}) => unawaited(
  Navigator.of(context).push(
    CupertinoPageRoute<void>(
      builder: (_) => ChangePage(id: id, file: file, onUnbuilt: onUnbuilt),
    ),
  ),
);

/// 打开其中一项
void openTaskTab(BuildContext context, String id, String tab, {required VoidCallback onUnbuilt}) => tab == 'code'
    ? openTaskCode(context, id, onUnbuilt: onUnbuilt)
    : unawaited(
        Navigator.of(context).push(
          CupertinoPageRoute<void>(
            builder: (_) => tab == 'info'
                ? TaskInfoPage(id: id, onUnbuilt: onUnbuilt)
                : TaskTabPage(id: id, tab: tab, onUnbuilt: onUnbuilt),
          ),
        ),
      );

/// 「打开」
Future<void> showTaskOpen(BuildContext context, WidgetRef ref, TicketDetail d, {required VoidCallback onUnbuilt}) {
  final l = L.of(context);
  final own = <OpenRow>[];
  final more = <OpenRow>[];
  for (final (e, x) in tabBar(ref.read(itemPageProvider), ref.read(pluginTabsProvider), null, d)) {
    if (x.id == 'chat' || !(x.has?.call(d) ?? true)) continue;
    (isOwnTab(x.id) ? own : more).add((
      icon: x.icon,
      name: x.text(l, e),
      from: x.from,
      onTap: () => openTaskTab(context, d.id, x.id, onUnbuilt: onUnbuilt),
    ));
  }
  own.add((
    icon: CupertinoIcons.info_circle,
    name: l.mAicTaskInfo,
    from: null,
    onTap: () => openTaskTab(context, d.id, 'info', onUnbuilt: onUnbuilt),
  ));
  return showOpenSheet(context, own: own, more: more);
}

/// 一页右上角的「…」：指着这一页问 AI、说一句话改这页、发到 PC。[tab] 空着就是底下没有输入框的页，只能发到 PC
Future<void> showPageMenu(BuildContext context, WidgetRef ref, String id, {String? tab, String name = ''}) async {
  final l = L.of(context);
  final d = ref.read(ticketProvider(id)).value;
  if (d == null) return;
  final canEdit = tab != null && ref.read(canEditItemPageProvider);
  final go = await showCupertinoModalPopup<VoidCallback>(
    context: context,
    builder: (sheet) => CupertinoActionSheet(
      message: canEdit ? Text(l.ipPhoneNote) : null,
      actions: [
        for (final (label, act) in [
          // 只带编号，AI 按这个人的权限自己去看（docs/10 §4.2）
          if (tab != null)
            (
              l.ipPointHint,
              () => ref
                  .read(composerRefProvider(id).notifier)
                  .put(AiRef(kind: AiRefKind.page, workItemId: d.id, tab: tab, title: '${d.no} · $name')),
            ),
          if (canEdit) (l.ipSayPage, () => unawaited(_sayPage(context, ref))),
          (l.mTkSendToPc, () => unawaited(sendToPc(context, ref, id))),
        ])
          CupertinoActionSheetAction(onPressed: () => Navigator.of(sheet).pop(act), child: Text(label)),
      ],
      cancelButton: CupertinoActionSheetAction(onPressed: () => Navigator.of(sheet).pop(), child: Text(l.obCancel)),
    ),
  );
  if (context.mounted) go?.call();
}

/// 说一句话改这页的样子：到「AI 同事」里说，开头先写好
Future<void> _sayPage(BuildContext context, WidgetRef ref) async {
  final text = L.of(context).ipAskText;
  try {
    final sessions = await ref.read(aiSessionsProvider.future);
    if (!context.mounted) return;
    final main = sessions.firstWhere((x) => x.kind == AiSessionSummaryKind.main);
    ref.read(aiDraftProvider(main.id).notifier).put(text);
    ref.read(shellTabProvider.notifier).select(CcTab.ai);
    Navigator.of(context).popUntil((x) => x.isFirst);
  } on Object catch (e) {
    if (context.mounted) await showFailure(context, ApiFailure.from(e));
  }
}

/// 我来接手：先说清楚会怎样
Future<void> takeOverHere(BuildContext context, WidgetRef ref, String id) async {
  final l = L.of(context);
  if (!await confirmDo(context, l.wbTakeoverBtn, l.wbTakeoverConfirm) || !context.mounted) return;
  try {
    await ref.read(ticketProvider(id).notifier).takeOver();
    // 接手以后的分支在任务页上
    if (context.mounted) Navigator.of(context).pop();
  } on ApiFailure catch (f) {
    if (context.mounted) await showFailure(context, f);
  }
}

/// 证据、执行日志、发布，和团队搭的、插件带来的：各自一页
class TaskTabPage extends ConsumerStatefulWidget {
  const TaskTabPage({super.key, required this.id, required this.tab, required this.onUnbuilt});
  final String id;
  final String tab;
  final VoidCallback onUnbuilt;

  @override
  ConsumerState<TaskTabPage> createState() => _TaskTabPageState();
}

class _TaskTabPageState extends ConsumerState<TaskTabPage> {
  /// 正在看的时候被团队去掉了：叫什么、第几版去掉的
  ({String name, int? no})? _gone;

  Future<void> _refresh(TabCard? card) async {
    final d = ref.read(ticketProvider(widget.id)).value;
    final r = d == null ? null : card?.round?.call(d);
    if (r != null) ref.invalidate(roundProvider((id: widget.id, no: r.roundNo)));
    card?.refresh?.call(ref, widget.id);
    ref.invalidate(workDetailProvider(ticketWork(widget.id)));
    await ref.read(ticketProvider(widget.id).notifier).reload();
  }

  /// 正在看的没了：留在这页上说一声。自带的去掉了照样看得到
  void _follow(ItemPage was, List<PluginPage> plugins, ItemPage now, List<PluginPage> left) {
    final old = tabBar(was, plugins).where((x) => x.$2.id == widget.tab).firstOrNull;
    if (old == null || isOwnTab(widget.tab) || tabBar(now, left).any((x) => x.$2.id == widget.tab)) return;
    setState(() => _gone = (name: old.$2.text(L.of(context), old.$1), no: ref.read(itemPageNoProvider)));
  }

  @override
  Widget build(BuildContext context) {
    final l = L.of(context);
    final id = widget.id;
    final read = ref.watch(ticketProvider(id));
    final d = read.value;
    final page = ref.watch(itemPageProvider);
    final plugins = ref.watch(pluginTabsProvider);
    ref
      ..listen(itemPageProvider, (was, now) {
        final p = ref.read(pluginTabsProvider);
        _follow(was ?? now, p, now, p);
      })
      ..listen(pluginTabsProvider, (was, now) {
        final p = ref.read(itemPageProvider);
        _follow(p, was ?? now, p, now);
      });
    final on = tabBar(page, plugins, widget.tab, d).where((x) => x.$2.id == widget.tab).firstOrNull;
    final name = on == null ? _gone?.name ?? '' : on.$2.text(l, on.$1);
    if (d == null) {
      return TaskSubPage(
        name: name,
        title: '',
        child: TaskNone(error: read.error, onRetry: () => ref.invalidate(ticketProvider(id))),
      );
    }
    final card = on?.$2;
    final TabPlace at = (
      id: id,
      onUnbuilt: widget.onUnbuilt,
      onChange: ([file]) => openTaskCode(context, id, file: file, onUnbuilt: widget.onUnbuilt),
    );
    final rvm = widget.tab == 'release' ? watchReleaseVM(ref, id, l, null) : null;
    final release = rvm == null ? null : ReleaseDock(id: id, vm: rvm, reopen: d.reopen);
    final dock = widget.tab == 'log' && canRetry(d)
        ? RetryDock(id: id, onTakeover: () => unawaited(takeOverHere(context, ref, id)))
        : release != null && release.has
        ? release
        : WorkDock(at: ticketWork(id), onSent: () => unawaited(Navigator.of(context).maybePop()));
    return DefaultTabSwitch(
      onTab: (v) => openTaskTab(context, id, v, onUnbuilt: widget.onUnbuilt),
      child: TaskSubPage(
        name: name,
        title: d.title,
        trailing: CcNavButton(
          icon: CupertinoIcons.ellipsis,
          onTap: () => unawaited(showPageMenu(context, ref, id, tab: widget.tab, name: name)),
        ),
        child: card == null
            ? Padding(
                padding: const EdgeInsets.all(16),
                child: Align(
                  alignment: Alignment.topCenter,
                  child: CcToast(
                    icon: CupertinoIcons.square_stack_3d_up,
                    iconColor: context.cc.inkBlue,
                    text: _gone?.no == null ? l.mTkTabGone : l.ipTabGone(_gone!.name, _gone!.no!),
                  ),
                ),
              )
            : DockedPage(
                builder: (room) => card.fills
                    ? Padding(padding: EdgeInsets.fromLTRB(16, 4, 16, room), child: card.view!(at))
                    : CustomScrollView(
                        physics: const AlwaysScrollableScrollPhysics(parent: BouncingScrollPhysics()),
                        slivers: [
                          CupertinoSliverRefreshControl(onRefresh: () => _refresh(card)),
                          SliverPadding(
                            padding: EdgeInsets.fromLTRB(16, 0, 16, room),
                            sliver: SliverToBoxAdapter(child: card.view!(at)),
                          ),
                        ],
                      ),
                dock: dock,
              ),
      ),
    );
  }
}
