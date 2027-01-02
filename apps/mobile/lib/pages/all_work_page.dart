// 全部任务（docs/10 §17.16 第 36 条；定稿图 `移动端-项目-子任务和回报` 第 6 屏）：看得到的都在这里，搜、筛、新建，也能翻到
// 最早做完的。没联网时是手机上留的那份，在里面自己搜；没联网时写的新任务也等在这里。
import 'dart:async';

import 'package:cupertino_ui/cupertino_ui.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../api/export.dart';
import '../core/ai_colleague.dart';
import '../core/outbox.dart';
import '../core/session.dart';
import '../core/settings.dart' show intakeSourcesProvider, projectsProvider;
import '../core/theme.dart';
import '../core/ticket_filter.dart';
import '../core/triage.dart' show triageMembersProvider;
import '../core/work.dart';
import '../gen/tokens.dart';
import '../l10n/app_localizations.dart';
import '../ui/page_parts.dart';
import '../ui/tab_bar.dart' show CcTab;
import '../ui/widgets.dart';
import 'new_ticket_page.dart';
import 'open_work.dart';
import 'outbox_parts.dart';
import 'review_dock.dart' show showFailure;
import 'shell_page.dart' show shellTabProvider;
import 'ticket_filter_sheet.dart';
import 'work_parts.dart';

/// 停下来这么久才去搜，不是每个字都问一次
const _searchWait = Duration(milliseconds: 300);

class AllWorkPage extends ConsumerStatefulWidget {
  const AllWorkPage({super.key, this.project, required this.onUnbuilt});

  /// 从哪个项目来的，先只看这个项目
  final String? project;
  final VoidCallback onUnbuilt;

  @override
  ConsumerState<AllWorkPage> createState() => _AllWorkPageState();
}

class _AllWorkPageState extends ConsumerState<AllWorkPage> {
  final _search = TextEditingController();
  final _scroll = ScrollController();
  Timer? _wait;
  var _q = '';
  late String? _project = widget.project;
  String? _source;
  WorkRowGroup? _group;
  String? _fixer;

  @override
  void initState() {
    super.initState();
    _search.addListener(() {
      _wait?.cancel();
      _wait = Timer(_searchWait, () {
        final q = _search.text.trim();
        if (mounted && q != _q) setState(() => _q = q);
      });
    });
    _scroll.addListener(() {
      if (_scroll.position.extentAfter > 400) return;
      final ask = _ask(online: ref.read(onlineProvider), filter: ref.read(ticketFilterProvider));
      unawaited(ref.read(workProvider(ask).notifier).more());
    });
  }

  @override
  void dispose() {
    _wait?.cancel();
    _search.dispose();
    _scroll.dispose();
    super.dispose();
  }

  WorkAsk _ask({required bool online, required TicketFilter filter}) => online
      ? WorkAsk(
          project: _project,
          source: _source,
          group: _group,
          fixer: _fixer,
          more: filter,
          q: _q,
        )
      : const WorkAsk();

  void _clear() {
    setState(() {
      _project = _source = _fixer = null;
      _group = null;
    });
    ref.read(ticketFilterProvider.notifier).set(const TicketFilter());
  }

  /// 搜不到时去问 AI：话先写在全局 AI 的输入框里，由人发出去
  Future<void> _askAi(String question) async {
    final nav = Navigator.of(context);
    try {
      final main = (await ref.read(
        aiSessionsProvider.future,
      )).firstWhere((x) => x.kind == AiSessionSummaryKind.main);
      if (!mounted) return;
      ref.read(aiDraftProvider(main.id).notifier).put(question);
      ref.read(shellTabProvider.notifier).select(CcTab.ai);
      nav.popUntil((r) => r.isFirst);
    } on Object catch (e) {
      if (mounted) await showFailure(context, ApiFailure.from(e));
    }
  }

  /// 说出去的变成了什么：有单子就是那张，还没有就是它自己
  void _made(RequestView r) {
    ref.invalidate(workProvider);
    final at = r.ticket == null
        ? WorkRef(type: WorkRefType.request, id: r.id)
        : WorkRef(type: WorkRefType.ticket, id: r.ticket!.id);
    unawaited(openWork(context, at, project: r.place?.projectId, onUnbuilt: widget.onUnbuilt));
  }

  /// 一项筛选：点开选一个，「不限」去掉
  Future<void> _pick(String title, String? now, List<(String, String)> Function(WidgetRef) of, ValueChanged<String?> set) =>
      showCupertinoModalPopup<void>(
        context: context,
        builder: (_) => _Pick(title: title, now: now, of: of, onPick: set),
      );

  @override
  Widget build(BuildContext context) {
    final l = L.of(context);
    final c = context.cc;
    final online = ref.watch(onlineProvider);
    final filter = ref.watch(ticketFilterProvider);
    final ask = _ask(online: online, filter: filter);
    final read = ref.watch(workProvider(ask));
    final drafts = [
      for (final x in ref.watch(outboxProvider))
        if (x.draft != null) x,
    ];
    final unsent = drafts.where((x) => x.state == QueuedState.failed).length;
    final now = DateTime.now();
    final q = _search.text.trim();
    // 没联网：在留着的那份里自己搜
    WorkView shown(WorkView v) => online || q.isEmpty
        ? v
        : WorkView(
            items: [
              for (final x in v.items)
                if (x.title.toLowerCase().contains(q.toLowerCase()) ||
                    (x.no ?? '').toLowerCase().contains(q.toLowerCase()))
                  x,
            ],
            counts: v.counts,
            next: null,
            at: v.at,
            old: v.old,
          );
    final view = read.whenData(shown);
    Future<void> reload() => ref.read(workProvider(ask).notifier).reload();

    Widget chip(String name, String? value, VoidCallback onTap) => Padding(
      padding: const EdgeInsets.only(right: 8),
      child: Semantics(
        button: true,
        enabled: online,
        child: GestureDetector(
          behavior: HitTestBehavior.opaque,
          onTap: online ? onTap : null,
          child: Opacity(
            opacity: online ? 1 : .45,
            child: Container(
              height: CcSize.mTouch,
              constraints: const BoxConstraints(maxWidth: 200),
              padding: const EdgeInsets.symmetric(horizontal: 13),
              decoration: BoxDecoration(
                color: value == null ? c.glass2 : tint(c.blue, .14),
                borderRadius: BorderRadius.circular(14),
                border: Border.all(color: value == null ? c.stroke : tint(c.blue, .3)),
              ),
              child: Row(
                children: [
                  Flexible(
                    child: Text(
                      value ?? name,
                      maxLines: 1,
                      overflow: TextOverflow.ellipsis,
                      style: TextStyle(
                        fontSize: 14,
                        fontWeight: FontWeight.w600,
                        color: value == null ? c.text : c.inkBlue,
                      ),
                    ),
                  ),
                  const SizedBox(width: 5),
                  Icon(CupertinoIcons.chevron_down, size: 12, color: value == null ? c.text2 : c.inkBlue),
                ],
              ),
            ),
          ),
        ),
      ),
    );
    List<(String, String)> projects(WidgetRef ref) => [
      for (final p in ref.watch(projectsProvider).value ?? const <ProjectRow>[]) (p.id, p.name),
    ];
    List<(String, String)> sources(WidgetRef ref) => [
      (workByHand, l.workFilterByHand),
      for (final s in ref.watch(intakeSourcesProvider).value ?? const <CollectStatus>[]) (s.connectorId, s.name),
    ];
    List<(String, String)> fixers(WidgetRef ref) => [
      (workNoFixer, l.workFilterNoFixer),
      for (final m in ref.watch(triageMembersProvider).value ?? const <Member>[]) (m.userId, m.displayName),
    ];
    final groups = [for (final g in WorkRowGroup.$valuesDefined) (g.json!, workGroupText(l, g))];
    String? named(String? id, List<(String, String)> all) =>
        id == null ? null : all.where((x) => x.$1 == id).firstOrNull?.$2 ?? '…';

    return CcPushedPage(
      child: Column(
        children: [
          CcNavBar(
            back: backLabel(context),
            title: l.mWorkAll,
            trailing: Semantics(
              button: true,
              label: l.mWorkNew,
              child: CcNavButton(
                icon: CupertinoIcons.plus,
                onTap: () async {
                  final r = await pushPage<RequestView>(context, const NewTicketPage(), title: l.mWorkNew);
                  if (r != null && context.mounted) _made(r);
                },
              ),
            ),
          ),
          Padding(
            padding: const EdgeInsets.fromLTRB(18, 4, 18, 0),
            child: Row(
              children: [
                Expanded(
                  child: WorkSearch(controller: _search, placeholder: online ? l.mWorkSearch : l.mOfflineSearch),
                ),
                const SizedBox(width: 8),
                FilterButton(
                  count: filter.count,
                  onTap: online ? () => unawaited(showTicketFilter(context, of: ask)) : null,
                ),
              ],
            ),
          ),
          SizedBox(
            height: CcSize.mTouch + 10,
            child: ListView(
              scrollDirection: Axis.horizontal,
              padding: const EdgeInsets.fromLTRB(18, 10, 10, 0),
              children: [
                chip(
                  l.workFilterProject,
                  named(_project, projects(ref)),
                  () => unawaited(_pick(l.workFilterProject, _project, projects, (v) => setState(() => _project = v))),
                ),
                chip(
                  l.workFilterSource,
                  named(_source, sources(ref)),
                  () => unawaited(_pick(l.workFilterSource, _source, sources, (v) => setState(() => _source = v))),
                ),
                chip(
                  l.workFilterState,
                  named(_group?.json, groups),
                  () => unawaited(
                    _pick(
                      l.workFilterState,
                      _group?.json,
                      (_) => groups,
                      (v) => setState(() => _group = v == null ? null : WorkRowGroup.fromJson(v)),
                    ),
                  ),
                ),
                chip(
                  l.workFilterFixer,
                  named(_fixer, fixers(ref)),
                  () => unawaited(_pick(l.workFilterFixer, _fixer, fixers, (v) => setState(() => _fixer = v))),
                ),
              ],
            ),
          ),
          Expanded(
            child: CustomScrollView(
              controller: _scroll,
              physics: const BouncingScrollPhysics(parent: AlwaysScrollableScrollPhysics()),
              slivers: [
                CupertinoSliverRefreshControl(onRefresh: reload),
                SliverPadding(
                  padding: const EdgeInsets.fromLTRB(18, 0, 18, 40),
                  sliver: SliverList.list(
                    children: [
                      if (filter.any) const Padding(padding: EdgeInsets.only(top: 10), child: FilterChips()),
                      if (online && unsent > 0)
                        Padding(
                          padding: const EdgeInsets.only(top: 12),
                          child: CcToast(
                            icon: CupertinoIcons.exclamationmark_triangle,
                            iconColor: c.inkOrange,
                            text: l.mOfflineUnsent(unsent),
                          ),
                        ),
                      if (drafts.isNotEmpty) QueuedTickets(drafts, now: now, onMade: _made),
                      if (view.value case final v? when v.items.isEmpty && q.isNotEmpty)
                        WorkSearchNone(
                          query: q,
                          filtered: ask.any,
                          onAll: _clear,
                          onAsk: (x) => unawaited(_askAi(x)),
                        )
                      else
                        WorkState(
                          read: view,
                          onRetry: () => unawaited(reload()),
                          empty: ask.any
                              ? CenterSay(
                                  icon: CupertinoIcons.search,
                                  title: l.workNoMatch,
                                  action: (l.wbFilterClear, _clear),
                                )
                              : drafts.isEmpty
                              ? CenterSay(icon: CupertinoIcons.tray, title: l.workEmpty)
                              : const SizedBox.shrink(),
                          child: (v) => Column(
                            crossAxisAlignment: CrossAxisAlignment.stretch,
                            children: [
                              WorkGroups(
                                v,
                                inProject: _project == null || !online,
                                counted: online,
                                onTap: (x) => unawaited(openWorkRow(context, x, onUnbuilt: widget.onUnbuilt)),
                              ),
                              // 每组都看时「已完成」只有最近这些，更早的单独翻
                              if (online && _group == null && v.next == null && v.counts.done >= workDoneShown)
                                CupertinoButton(
                                  minimumSize: const Size(0, CcSize.mTouch),
                                  onPressed: () => setState(() => _group = WorkRowGroup.done),
                                  child: Text(l.mWorkOlder, style: TextStyle(fontSize: 14, color: c.inkBlue)),
                                ),
                              if (v.next != null)
                                const Padding(padding: EdgeInsets.all(18), child: CupertinoActivityIndicator()),
                            ],
                          ),
                        ),
                    ],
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

/// 选一个：点了就用上；名单还在读的，读到了自己出来
class _Pick extends ConsumerWidget {
  const _Pick({required this.title, required this.now, required this.of, required this.onPick});
  final String title;
  final String? now;
  final List<(String, String)> Function(WidgetRef ref) of;
  final ValueChanged<String?> onPick;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final l = L.of(context);
    final c = context.cc;
    return CcSheet(
      children: [
        Padding(
          padding: const EdgeInsets.only(bottom: 8),
          child: Text(
            title,
            style: TextStyle(fontSize: 18, fontWeight: FontWeight.w700, color: c.text),
          ),
        ),
        for (final (id, name) in [(null, l.mWorkAny), ...of(ref)])
          Semantics(
            button: true,
            inMutuallyExclusiveGroup: true,
            selected: now == id,
            child: GestureDetector(
              behavior: HitTestBehavior.opaque,
              onTap: () {
                Navigator.of(context).pop();
                onPick(id);
              },
              child: Container(
                constraints: const BoxConstraints(minHeight: 48),
                decoration: BoxDecoration(
                  border: Border(top: BorderSide(color: c.hair)),
                ),
                child: Row(
                  children: [
                    Expanded(
                      child: Text(name, style: TextStyle(fontSize: 15.5, color: c.text)),
                    ),
                    if (now == id) Icon(CupertinoIcons.checkmark_alt, size: 20, color: c.inkBlue),
                  ],
                ),
              ),
            ),
          ),
      ],
    );
  }
}

/// 搜不到：在哪找的，筛着的能清掉再找，也能去问 AI
class WorkSearchNone extends StatelessWidget {
  const WorkSearchNone({
    super.key,
    required this.query,
    required this.filtered,
    required this.onAll,
    required this.onAsk,
  });
  final String query;

  /// 筛着的时候说一声
  final bool filtered;
  final VoidCallback onAll;

  final void Function(String question) onAsk;

  @override
  Widget build(BuildContext context) {
    final l = L.of(context);
    final c = context.cc;
    final question = l.mHomeNoneAskQ(query);
    return Padding(
      padding: const EdgeInsets.only(top: 24),
      child: Column(
        children: [
          Container(
            width: 56,
            height: 56,
            decoration: BoxDecoration(
              color: c.text3.withValues(alpha: 0.6),
              borderRadius: BorderRadius.circular(CcSize.rLg + 4),
            ),
            child: const Icon(CupertinoIcons.search, size: 28, color: Color(0xFFFFFFFF)),
          ),
          const SizedBox(height: 14),
          Text(
            l.mHomeNoneQ(query),
            textAlign: TextAlign.center,
            style: TextStyle(fontSize: 20, height: 1.45, fontWeight: FontWeight.w700, color: c.text),
          ),
          const SizedBox(height: 6),
          Text(l.mHomeNoneScope, style: TextStyle(fontSize: 13, color: c.text2)),
          if (filtered) ...[
            const SizedBox(height: 18),
            SizedBox(
              width: double.infinity,
              child: CcPrimaryButton(label: l.wbFilterClear, onPressed: onAll),
            ),
          ],
          const SizedBox(height: 14),
          GestureDetector(
            behavior: HitTestBehavior.opaque,
            onTap: () => onAsk(question),
            child: CcGlass(
              raised: true,
              padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 11),
              child: Row(
                children: [
                  Container(
                    width: 28,
                    height: 28,
                    decoration: BoxDecoration(
                      gradient: LinearGradient(colors: [c.blue, c.purple]),
                      borderRadius: BorderRadius.circular(CcSize.rSm),
                    ),
                    child: const Icon(CupertinoIcons.sparkles, size: 15, color: Color(0xFFFFFFFF)),
                  ),
                  const SizedBox(width: 10),
                  Expanded(
                    child: Text(
                      l.mHomeNoneAsk(question),
                      maxLines: 2,
                      overflow: TextOverflow.ellipsis,
                      style: TextStyle(fontSize: 14, height: 1.4, color: c.text2),
                    ),
                  ),
                  const SizedBox(width: 8),
                  Icon(CupertinoIcons.chevron_right, size: 14, color: c.text3),
                ],
              ),
            ),
          ),
          const SizedBox(height: 10),
          Text(
            l.mHomeNoneFoot,
            textAlign: TextAlign.center,
            style: TextStyle(fontSize: 12, color: c.text3),
          ),
        ],
      ),
    );
  }
}
