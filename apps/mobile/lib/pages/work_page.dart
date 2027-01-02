// 右上角「任务」打开的一页（docs/10 §17.16 第 20、31、39 条；定稿图 `移动端-项目-对话与资料` 第 4、5 屏）：任务和资料两页。
// 从全局 AI 进来是所有项目里和我有关的，从项目进来是这个项目的全部。
import 'dart:async';

import 'package:cupertino_ui/cupertino_ui.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../api/export.dart';
import '../core/ai_colleague.dart';
import '../core/computer.dart';
import '../core/session.dart';
import '../core/settings.dart';
import '../core/theme.dart';
import '../core/work.dart';
import '../gen/tokens.dart';
import '../l10n/app_localizations.dart';
import '../ui/page_parts.dart';
import '../ui/widgets.dart';
import 'ai_colleague_page.dart' show openAiSession;
import 'ai_computer_parts.dart' show AicComputerSheet, computerWord;
import 'ai_memory_page.dart' show AiMemoryPage;
import 'ai_routine_page.dart';
import 'all_work_page.dart';
import 'did_list.dart' show showDidSheet;
import 'open_work.dart';
import 'project_page.dart' show projectPeople;
import 'projects_page.dart' show ProjectPage;
import 'work_parts.dart';

enum _Side { tasks, data }

class WorkPage extends ConsumerStatefulWidget {
  const WorkPage({super.key, this.project, required this.onUnbuilt});

  /// 空的是全局 AI 的
  final String? project;
  final VoidCallback onUnbuilt;

  @override
  ConsumerState<WorkPage> createState() => _WorkPageState();
}

class _WorkPageState extends ConsumerState<WorkPage> {
  var _side = _Side.tasks;
  final _scroll = ScrollController();

  WorkAsk get _ask => widget.project == null ? WorkAsk.mine : WorkAsk(project: widget.project);

  @override
  void initState() {
    super.initState();
    _scroll.addListener(() {
      if (_side == _Side.tasks && _scroll.position.extentAfter < 400) {
        unawaited(ref.read(workProvider(_ask).notifier).more());
      }
    });
  }

  @override
  void dispose() {
    _scroll.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final l = L.of(context);
    final c = context.cc;
    final read = ref.watch(workProvider(_ask));
    final online = ref.watch(onlineProvider);
    void all() => unawaited(
      pushPage<void>(
        context,
        AllWorkPage(project: widget.project, onUnbuilt: widget.onUnbuilt),
        title: l.mWorkAll,
      ),
    );
    return CcPushedPage(
      child: Column(
        children: [
          CcNavBar(
            back: backLabel(context),
            titleWidget: SizedBox(
              width: 136,
              child: CcSegmented<_Side>(
                value: _side,
                onChanged: (v) => setState(() => _side = v),
                items: [(_Side.tasks, Text(l.mWorkTasks)), (_Side.data, Text(l.mWorkData))],
              ),
            ),
            trailing: _side == _Side.data
                ? null
                : CupertinoButton(
                    padding: const EdgeInsets.only(left: 6, right: 6),
                    minimumSize: const Size(0, CcSize.mTouch),
                    onPressed: all,
                    child: Text(
                      l.mWorkAll,
                      maxLines: 1,
                      overflow: TextOverflow.ellipsis,
                      style: TextStyle(fontSize: 15, fontWeight: FontWeight.w600, color: c.inkBlue),
                    ),
                  ),
          ),
          Expanded(
            child: CustomScrollView(
              controller: _scroll,
              physics: const BouncingScrollPhysics(parent: AlwaysScrollableScrollPhysics()),
              slivers: [
                CupertinoSliverRefreshControl(onRefresh: ref.read(workProvider(_ask).notifier).reload),
                SliverPadding(
                  padding: const EdgeInsets.fromLTRB(18, 0, 18, 40),
                  sliver: SliverToBoxAdapter(
                    child: _side == _Side.data
                        ? _Data(project: widget.project, onUnbuilt: widget.onUnbuilt)
                        : Column(
                            crossAxisAlignment: CrossAxisAlignment.stretch,
                            children: [
                              if (!online && (read.value?.old ?? false) == false && read.hasValue)
                                Padding(
                                  padding: const EdgeInsets.only(top: 10),
                                  child: CcPill(
                                    icon: CupertinoIcons.wifi_slash,
                                    iconColor: c.inkOrange,
                                    text: l.mLoginServerDown,
                                  ),
                                ),
                              WorkState(
                                read: read,
                                onRetry: () => unawaited(ref.read(workProvider(_ask).notifier).reload()),
                                empty: CenterSay(icon: CupertinoIcons.checkmark_circle, title: l.workEmpty),
                                child: (v) => Column(
                                  crossAxisAlignment: CrossAxisAlignment.stretch,
                                  children: [
                                    WorkGroups(
                                      v,
                                      inProject: widget.project == null,
                                      onTap: (x) => unawaited(openWorkRow(context, x, onUnbuilt: widget.onUnbuilt)),
                                    ),
                                    if (v.counts.done >= workDoneShown)
                                      CupertinoButton(
                                        minimumSize: const Size(0, CcSize.mTouch),
                                        onPressed: all,
                                        child: Text(l.workOlder, style: TextStyle(fontSize: 13, color: c.text3)),
                                      ),
                                  ],
                                ),
                              ),
                            ],
                          ),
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

/// 资料：只放现在就有的，改的时候去设置（第 31 条）
class _Data extends ConsumerWidget {
  const _Data({required this.project, required this.onUnbuilt});
  final String? project;
  final VoidCallback onUnbuilt;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final l = L.of(context);
    void go(Widget page) => unawaited(pushPage<void>(context, page, title: l.mWorkTasks));
    final book = ref.watch(rememberedProvider).value;
    final pending = book?.toDecide ?? 0;
    final sessions = ref.watch(aiSessionsProvider).value ?? const <AiSessionSummary>[];
    Widget memory(String sub, {bool warn = false}) => DataLine(
      icon: CupertinoIcons.book,
      title: l.rememberedTitle,
      sub: sub,
      warn: warn,
      onTap: () => go(AiMemoryPage(back: l.mWorkData)),
    );
    Widget did(String session) => DataLine(
      icon: CupertinoIcons.arrow_counterclockwise,
      title: l.didTitle,
      onTap: () => unawaited(showDidSheet(context, session)),
    );
    if (project case final id?) {
      final row = ref.watch(projectsProvider).value?.where((p) => p.id == id).firstOrNull;
      final view = ref.watch(projectViewsProvider);
      final repos = view.value?.where((p) => p.row.id == id).firstOrNull?.repos ?? const <RepoRow>[];
      final session = ref.watch(projectSessionProvider(id)).value;
      final me = ref.watch(authProvider.select((a) => a.me?.displayName));
      return Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          const SizedBox(height: 14),
          WorkCard(children: [memory(l.mPjMemorySub), if (session != null) did(session)]),
          WorkHead(l.mPjCode, action: (l.mPjSettings, () => go(ProjectPage(id)))),
          if (!view.hasValue)
            view.hasError
                ? WorkCard(
                    children: [
                      DataLine(
                        icon: CupertinoIcons.exclamationmark_triangle,
                        title: l.mPjFailed,
                        sub: l.mWorkAgain,
                        onTap: () => ref.invalidate(projectViewsProvider),
                      ),
                    ],
                  )
                : const WorkSkeleton(rows: 2)
          else if (repos.isEmpty)
            WorkCard(
              children: [DataLine(icon: CupertinoIcons.folder, title: l.mPjCodeNone)],
            )
          else
            WorkCard(
              children: [
                for (final r in repos)
                  DataLine(
                    icon: CupertinoIcons.chevron_left_slash_chevron_right,
                    title: r.path,
                    sub: r.accessMode == RepoRowAccessMode.readWrite ? l.obS2FRw : l.obS2FRo,
                  ),
              ],
            ),
          if (row != null) ...[
            WorkHead(l.mPjWho),
            WorkCard(
              children: [DataLine(icon: CupertinoIcons.person_2, title: projectPeople(l, row, me))],
            ),
          ],
        ],
      );
    }
    final main = sessions.where((s) => s.kind == AiSessionSummaryKind.main).firstOrNull;
    final outside = [
      for (final s in sessions)
        if (s.kind == AiSessionSummaryKind.outside) s,
    ];
    final routines = ref.watch(aiRoutinesProvider);
    final pc = myComputer(ref.watch(computersProvider).value ?? const []);
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        const SizedBox(height: 14),
        WorkCard(
          children: [
            memory(
              book == null
                  ? ''
                  : pending > 0
                  ? l.rememberedRowPending(pending, book.total)
                  : l.rememberedRow(book.total),
              warn: pending > 0,
            ),
            if (main != null) did(main.id),
            if (main != null && pc != null)
              DataLine(
                icon: CupertinoIcons.desktopcomputer,
                title: l.aicPcTitle,
                sub: computerWord(pc, l),
                onTap: () => unawaited(
                  showCupertinoModalPopup<void>(
                    context: context,
                    builder: (_) => AicComputerSheet(sessionId: main.id),
                  ),
                ),
              ),
          ],
        ),
        if (routines.value?.isNotEmpty ?? false) ...[
          WorkHead(l.aicGroupRoutines, n: routines.value!.length),
          WorkCard(
            children: [
              for (final r in routines.value!)
                DataLine(
                  icon: CupertinoIcons.clock,
                  title: r.title,
                  sub: '${routineWhen(r.rule, l)} · ${routineSub(r, l)}',
                  onTap: () => go(AiRoutinePage(id: r.id, onUnbuilt: onUnbuilt)),
                ),
            ],
          ),
        ] else if (routines.hasError && !routines.hasValue)
          Padding(
            padding: const EdgeInsets.only(top: 14),
            child: WorkCard(
              children: [
                DataLine(
                  icon: CupertinoIcons.clock,
                  title: l.aicGroupRoutines,
                  sub: l.mWorkAgain,
                  onTap: () => ref.invalidate(aiRoutinesProvider),
                ),
              ],
            ),
          ),
        if (outside.isNotEmpty) ...[
          WorkHead(l.mGlOutside, n: outside.length),
          WorkCard(
            children: [
              for (final s in outside)
                DataLine(
                  icon: CupertinoIcons.chat_bubble,
                  title: s.title ?? l.aicTopicUntitled,
                  sub: ago(l, s.updatedAt),
                  onTap: () => openAiSession(Navigator.of(context), s.id, kind: s.kind, onUnbuilt: onUnbuilt),
                ),
            ],
          ),
        ],
      ],
    );
  }
}
