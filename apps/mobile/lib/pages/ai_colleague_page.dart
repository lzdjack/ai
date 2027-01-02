// AI 同事 on the phone (01 §5, 06 §16.9): the main conversation as the first tab (定稿图 `移动端` screen 1), its topics
// (定稿图 `移动端-AI同事-话题与任务` screen 1) and one topic (screen 3). The same sessions as the computer's AI 同事
// page (packages/workbench-ui/src/ai-colleague.tsx): what is said on one shows on the other.
// A task's session opens its own page (ai_task_page.dart, AC6-7d).
import 'dart:async';

import 'package:cupertino_ui/cupertino_ui.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../api/export.dart';
import '../core/ai_colleague.dart';
import '../core/computer.dart' show computersProvider, myComputer;
import '../core/release.dart' show releaseWaitingProvider;
import '../core/session.dart';
import '../core/theme.dart';
import '../core/tickets.dart' show lastNight, shortTime, ticketsProvider;
import '../gen/tokens.dart';
import '../l10n/app_localizations.dart';
import '../ui/page_parts.dart';
import '../ui/widgets.dart';
import 'ai_colleague_parts.dart';
import 'ai_task_page.dart';
import 'ai_task_parts.dart' show aiTaskDot, aiTaskNeedsYou, aiTaskSub;
import 'ai_computer_parts.dart' show AicComputerChip;
import 'ai_feed_page.dart' show AiFeedEntry;
import 'ai_memory_page.dart' show AiMemoryEntry;
import 'ai_routine_page.dart';
import 'ai_teach.dart' show TeamTaughtRow;
import 'did_list.dart' show showDidSheet;
import 'review_dock.dart' show showFailure;
import 'ticket_page.dart';

/// A ticket's name: the number on the platform it was collected from, if any (ai-colleague-map.ts ticketNo).
String _ticketNo(TicketSummary x) => x.source?.externalKey ?? x.no;

/// How many things wait for the caller (ai-colleague-map.ts decisionsOf): sessions with cards, rounds to review,
/// what waits after the review ([releases]: retest, merge, approval, release), the task doing a round's AI step
/// asking its owner.
int _decisions(List<AiSessionSummary> sessions, List<TicketSummary> tickets, int releases) =>
    releases +
    sessions.where((s) => s.pendingCards > 0).length +
    tickets.where((x) => x.isAssignee && x.status == TicketSummaryStatus.inReview).length +
    tickets.where((x) => x.isAssignee && x.questionOpen && x.status == TicketSummaryStatus.fixing).length;

/// One ready-made question (ai-colleague-map.ts AiExample): [ask] goes out as it is, [fill] waits in the input.
typedef _Example = ({String kind, String label, String? ask, String? fill});

/// 第一次打开's four (ai-colleague-map.ts examplesOf): made of the caller's own tickets, only what the AI can do
/// now. The phone does not know where tickets are collected from, so it asks of all of them.
List<_Example> _examples(List<TicketSummary> items, L l) {
  final review = items.where((x) => x.isAssignee && x.status == TicketSummaryStatus.inReview).firstOrNull;
  final stuck = items.where((x) => x.status == TicketSummaryStatus.needsHelp).firstOrNull;
  final any = items.where((x) => x.currentRound > 0).firstOrNull;
  _Example look(String s) => (kind: l.astKindLook, label: s, ask: s, fill: null);
  _Example why(String s) => (kind: l.astKindWhy, label: s, ask: s, fill: null);
  return [
    look(l.astExReview),
    if (review != null)
      (kind: l.astKindDo, label: l.astExReject(review.no), ask: null, fill: l.astExRejectFill(review.no))
    else
      // no review waiting: teach a routine (AC7b briefing); releases are already in the three above the input
      (kind: l.astKindDo, label: l.astExBriefing, ask: l.astExBriefing, fill: null),
    look(l.astExIntake),
    if (stuck != null)
      why(l.astExWhy(stuck.no))
    else if (any != null)
      why(l.astExWhat(any.no))
    else
      look(l.astExFixing),
  ];
}

/// a task's session opens the task page (AC6-7d), any other the topic
void _openTopic(BuildContext context, String id, {required VoidCallback onUnbuilt}) => openAiSession(
  context,
  id,
  kind: ProviderScope.containerOf(
    context,
    listen: false,
  ).read(aiSessionsProvider).value?.where((x) => x.id == id).firstOrNull?.kind,
  onUnbuilt: onUnbuilt,
);

void openAiSession(
  BuildContext context,
  String id, {
  required AiSessionSummaryKind? kind,
  required VoidCallback onUnbuilt,
}) {
  void open(String next) => _openTopic(context, next, onUnbuilt: onUnbuilt);
  unawaited(
    Navigator.of(context).push(
      CupertinoPageRoute<void>(
        builder: (_) => kind == AiSessionSummaryKind.task
            ? AiTaskPage(id: id, onUnbuilt: onUnbuilt, onOpen: open)
            : AiTopicPage(id: id, onUnbuilt: onUnbuilt),
      ),
    ),
  );
}

/// What the list shows as topics: the conversations in a project and from other programs too, until the project list
/// takes their place.
const _talks = {AiSessionSummaryKind.project, AiSessionSummaryKind.outside, AiSessionSummaryKind.topic};

/// The AI tab: the main conversation.
class AiColleagueTab extends ConsumerWidget {
  const AiColleagueTab({super.key, required this.onUnbuilt});
  final VoidCallback onUnbuilt;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final l = L.of(context);
    final c = context.cc;
    final sessions = ref.watch(aiSessionsProvider);
    final all = sessions.value ?? const <AiSessionSummary>[];
    final main = all.where((s) => s.kind == AiSessionSummaryKind.main).firstOrNull;
    final tickets = ref.watch(ticketsProvider).value ?? const <TicketSummary>[];
    final waiting = _decisions(all, tickets, ref.watch(releaseWaitingProvider));
    final feedUnread = ref.watch(aiFeedProvider(Filter.all)).value?.unreadCount ?? 0;
    final v = main == null ? null : ref.watch(aiSessionProvider(main.id));
    // 第一次打开 (定稿图 `移动端-空状态` screen 3): nothing said yet and no 定时, whose result cards land in the feed
    // (ai-colleague.tsx `first`), and nothing the AI asks (SE9b)
    final first =
        ref.watch(mainOffersProvider).isEmpty &&
        lastNight(tickets, DateTime.now()) == null &&
        (ref.watch(aiRoutinesProvider).value?.isEmpty ?? false) &&
        v?.detail != null &&
        v!.detail!.items.isEmpty &&
        v.detail!.queued.isEmpty &&
        v.detail!.turn == null &&
        v.sent.isEmpty;
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        Padding(
          padding: const EdgeInsets.fromLTRB(18, 6, 12, 0),
          child: Row(
            crossAxisAlignment: CrossAxisAlignment.end,
            children: [
              Expanded(
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Text(
                      first ? l.aicMain : l.mAicMainCap,
                      style: TextStyle(fontSize: 12.5, fontWeight: FontWeight.w600, color: c.text3),
                    ),
                    const SizedBox(height: 2),
                    Text(
                      l.aicTitle,
                      style: TextStyle(fontSize: 32, fontWeight: FontWeight.w800, color: c.text, height: 1.15),
                    ),
                  ],
                ),
              ),
              if (main != null && !first) ...[
                Semantics(
                  label: l.didTitle,
                  child: CcNavButton(
                    icon: CupertinoIcons.arrow_counterclockwise,
                    onTap: () => unawaited(showDidSheet(context, main.id)),
                  ),
                ),
                const SizedBox(width: 8),
              ],
              Semantics(
                label: l.mAicListTitle,
                child: Stack(
                  clipBehavior: Clip.none,
                  children: [
                    CcNavButton(
                      icon: CupertinoIcons.chat_bubble_2,
                      onTap: () =>
                          Navigator.of(context)
                              .push(CupertinoPageRoute<void>(builder: (_) => AiTopicsPage(onUnbuilt: onUnbuilt))),
                    ),
                    if (feedUnread > 0)
                      Positioned(
                        right: 2,
                        top: 2,
                        child: Container(
                          width: 9,
                          height: 9,
                          decoration: BoxDecoration(
                            color: c.btnPriBg,
                            shape: BoxShape.circle,
                            border: Border.all(color: c.glass2, width: 1.5),
                          ),
                        ),
                      ),
                  ],
                ),
              ),
            ],
          ),
        ),
        if (!first &&
            main != null &&
            (waiting > 0 || myComputer(ref.watch(computersProvider).value ?? const []) != null))
          Padding(
            padding: const EdgeInsets.fromLTRB(18, 10, 18, 0),
            child: Wrap(
              spacing: 8,
              runSpacing: 8,
              children: [
                if (waiting > 0) _Chip(text: l.mAicDecide(waiting), dot: c.blue, ink: c.inkBlue),
                AicComputerChip(sessionId: main.id),
              ],
            ),
          ),
        Expanded(
          child: main == null
              ? Center(
                  child: sessions.hasError
                      ? CupertinoButton(
                          onPressed: () => ref.invalidate(aiSessionsProvider),
                          child: Text(l.aicFailed, style: TextStyle(fontSize: 14, color: c.text2)),
                        )
                      : const CupertinoActivityIndicator(),
                )
              : Stack(
                  children: [
                    Positioned.fill(
                      child: first
                          ? _FirstOpen(sessionId: main.id, examples: _examples(tickets, l))
                          : AicFeed(
                              sessionId: main.id,
                              hello: true,
                              onUnbuilt: onUnbuilt,
                              // the input stands 106 above the bottom, the tab bar under it
                              bottom: 106 + CcSize.mInputH + 14,
                            ),
                    ),
                    Positioned(
                      left: 14,
                      right: 14,
                      bottom: first ? 108 : 106,
                      child: AicComposer(
                        sessionId: main.id,
                        placeholder: first ? l.aicFirstPh : l.mAicPh,
                        plain: first,
                      ),
                    ),
                  ],
                ),
        ),
      ],
    );
  }
}

/// 第一次打开: who the AI colleague is, and four questions to start with.
class _FirstOpen extends ConsumerStatefulWidget {
  const _FirstOpen({required this.sessionId, required this.examples});
  final String sessionId;
  final List<_Example> examples;

  @override
  ConsumerState<_FirstOpen> createState() => _FirstOpenState();
}

class _FirstOpenState extends ConsumerState<_FirstOpen> {
  var _busy = false;
  String? _error;

  Future<void> _ask(String q) async {
    if (_busy) return;
    final l = L.of(context);
    setState(() {
      _busy = true;
      _error = null;
    });
    try {
      await ref.read(aiSessionProvider(widget.sessionId).notifier).send(q);
    } on Object catch (e) {
      if (mounted) setState(() => _error = aicError(l, e));
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final l = L.of(context);
    final c = context.cc;
    final tones = {
      l.astKindLook: (c.inkBlue, c.blue),
      l.astKindDo: (c.inkPurple, c.purple),
      l.astKindWhy: (c.inkBlue, c.blue),
    };
    return ListView(
      padding: const EdgeInsets.fromLTRB(18, 34, 18, 108 + CcSize.mInputH + 14),
      children: [
        const Center(child: AicOrb()),
        const SizedBox(height: 14),
        Text(
          l.aicFirstTitle,
          textAlign: TextAlign.center,
          style: TextStyle(fontSize: 21, fontWeight: FontWeight.w800, color: c.text),
        ),
        const SizedBox(height: 6),
        Text(
          l.aicFirstSub,
          textAlign: TextAlign.center,
          style: TextStyle(fontSize: 13, color: c.text2, height: 1.6),
        ),
        const Padding(padding: EdgeInsets.only(top: 18), child: TeamTaughtRow()),
        Padding(
          padding: const EdgeInsets.fromLTRB(6, 28, 6, 7),
          child: Text(
            l.mAicCanAsk,
            style: TextStyle(fontSize: 12.5, fontWeight: FontWeight.w600, color: c.text3),
          ),
        ),
        CcGlass(
          radius: 18,
          padding: const EdgeInsets.all(4),
          child: Column(
            children: [
              for (final (i, x) in widget.examples.indexed)
                GestureDetector(
                  behavior: HitTestBehavior.opaque,
                  onTap: _busy
                      ? null
                      : () => x.ask != null
                            ? unawaited(_ask(x.ask!))
                            : ref.read(aiDraftProvider(widget.sessionId).notifier).put(x.fill ?? ''),
                  child: Container(
                    constraints: const BoxConstraints(minHeight: 50),
                    padding: const EdgeInsets.symmetric(horizontal: 10),
                    decoration: BoxDecoration(
                      border: i == 0 ? null : Border(top: BorderSide(color: c.hair)),
                    ),
                    child: Row(
                      children: [
                        Container(
                          height: 20,
                          padding: const EdgeInsets.symmetric(horizontal: 6),
                          alignment: Alignment.center,
                          decoration: BoxDecoration(
                            color: tint(tones[x.kind]!.$2, .13),
                            borderRadius: BorderRadius.circular(6),
                          ),
                          child: Text(
                            x.kind,
                            style: TextStyle(fontSize: 11, fontWeight: FontWeight.w600, color: tones[x.kind]!.$1),
                          ),
                        ),
                        const SizedBox(width: 10),
                        Expanded(
                          child: Text(x.label, style: TextStyle(fontSize: 14, color: c.text)),
                        ),
                        Icon(CupertinoIcons.chevron_right, size: 14, color: c.text3),
                      ],
                    ),
                  ),
                ),
            ],
          ),
        ),
        const SizedBox(height: 10),
        Text(
          _error ?? l.aicFirstNote,
          textAlign: TextAlign.center,
          style: TextStyle(fontSize: 12, color: _error == null ? c.text3 : c.inkRed),
        ),
      ],
    );
  }
}

/// `.chip.glass` with its colored dot.
class _Chip extends StatelessWidget {
  const _Chip({required this.text, required this.dot, required this.ink});
  final String text;
  final Color dot;
  final Color ink;

  @override
  Widget build(BuildContext context) {
    final c = context.cc;
    return Container(
      height: 28,
      padding: const EdgeInsets.symmetric(horizontal: 11),
      decoration: BoxDecoration(
        color: c.glass,
        borderRadius: BorderRadius.circular(14),
        border: Border.all(color: c.stroke),
      ),
      child: Row(
        mainAxisSize: MainAxisSize.min,
        children: [
          Container(
            width: 7,
            height: 7,
            decoration: BoxDecoration(color: dot, shape: BoxShape.circle),
          ),
          const SizedBox(width: 6),
          Text(
            text,
            style: TextStyle(fontSize: 12, fontWeight: FontWeight.w600, color: ink),
          ),
        ],
      ),
    );
  }
}

/// 话题和任务: the caller's topics, searched by name or ticket. Tasks and schedules come with AC6 and AC7.
class AiTopicsPage extends ConsumerStatefulWidget {
  const AiTopicsPage({super.key, required this.onUnbuilt});
  final VoidCallback onUnbuilt;

  @override
  ConsumerState<AiTopicsPage> createState() => _AiTopicsPageState();
}

class _AiTopicsPageState extends ConsumerState<AiTopicsPage> {
  final _search = TextEditingController();
  var _making = false;

  @override
  void initState() {
    super.initState();
    _search.addListener(() => setState(() {}));
  }

  @override
  void dispose() {
    _search.dispose();
    super.dispose();
  }

  Future<void> _new() async {
    if (_making) return;
    setState(() => _making = true);
    try {
      final ws = ref.read(authProvider).workspaceId!;
      final s = await ref.read(apiProvider).ai.postWorkspacesAiSessions(ws: ws, body: const CreateAiTopicRequest());
      ref.invalidate(aiSessionsProvider);
      if (mounted) _openTopic(context, s.id, onUnbuilt: widget.onUnbuilt);
    } on Object catch (e) {
      if (mounted) await showFailure(context, ApiFailure.from(e));
    } finally {
      if (mounted) setState(() => _making = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final l = L.of(context);
    final c = context.cc;
    final now = DateTime.now();
    final sessions = ref.watch(aiSessionsProvider);
    final tickets = {for (final x in ref.watch(ticketsProvider).value ?? const <TicketSummary>[]) x.id: x};
    final q = _search.text.trim().toLowerCase();
    String? no(AiSessionSummary s) => switch (tickets[s.workItemId]) {
      final x? => _ticketNo(x),
      null => null,
    };
    bool hit(AiSessionSummary s) =>
        q.isEmpty ||
        (s.title ?? l.aicTopicUntitled).toLowerCase().contains(q) ||
        (no(s)?.toLowerCase().contains(q) ?? false);
    final all = sessions.value ?? const <AiSessionSummary>[];
    final topics = [
      for (final s in all)
        if (_talks.contains(s.kind) && hit(s)) s,
    ];
    // tasks: the ones waiting for you first (PC ai-colleague.tsx)
    final tasks = [
      for (final s in all)
        if (s.kind == AiSessionSummaryKind.task && s.task != null && hit(s)) s,
    ]..sort((a, b) => (aiTaskNeedsYou(b.task!.state) ? 1 : 0) - (aiTaskNeedsYou(a.task!.state) ? 1 : 0));
    final routines = [
      for (final r in ref.watch(aiRoutinesProvider).value ?? const <AiRoutine>[])
        if (q.isEmpty || r.title.toLowerCase().contains(q)) r,
    ];
    return CcPushedPage(
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          CcNavBar(
            back: l.aicMain,
            title: l.mAicListTitle,
            trailing: Semantics(
              label: l.aicNewTopic,
              child: CcNavButton(icon: CupertinoIcons.plus, onTap: () => unawaited(_new())),
            ),
          ),
          Expanded(
            child: ListView(
              padding: const EdgeInsets.fromLTRB(18, 0, 18, 40),
              children: [
                Container(
                  height: 40,
                  padding: const EdgeInsets.symmetric(horizontal: 12),
                  decoration: BoxDecoration(
                    color: c.well,
                    borderRadius: BorderRadius.circular(12),
                    border: Border.all(color: c.hair),
                  ),
                  child: Row(
                    children: [
                      Icon(CupertinoIcons.search, size: 15, color: c.text3),
                      const SizedBox(width: 8),
                      Expanded(
                        child: CupertinoTextField(
                          controller: _search,
                          placeholder: l.aicSearch,
                          placeholderStyle: TextStyle(fontSize: 14, color: c.text3),
                          style: TextStyle(fontSize: 14, color: c.text),
                          decoration: null,
                          padding: EdgeInsets.zero,
                        ),
                      ),
                    ],
                  ),
                ),
                if (q.isEmpty) AiFeedEntry(onUnbuilt: widget.onUnbuilt),
                // no topics yet but tasks: the tasks' group alone
                if (topics.isNotEmpty || tasks.isEmpty)
                  Padding(
                    padding: const EdgeInsets.fromLTRB(6, 14, 6, 7),
                    child: Row(
                      children: [
                        Text(
                          l.aicGroupTopics,
                          style: TextStyle(fontSize: 12.5, fontWeight: FontWeight.w600, color: c.text3),
                        ),
                        const SizedBox(width: 6),
                        CcCount(topics.length),
                      ],
                    ),
                  ),
                if (sessions.value == null)
                  Center(
                    child: sessions.hasError
                        ? CupertinoButton(
                            onPressed: () => ref.invalidate(aiSessionsProvider),
                            child: Text(l.aicFailed, style: TextStyle(fontSize: 14, color: c.text2)),
                          )
                        : const CupertinoActivityIndicator(),
                  )
                else if (topics.isEmpty && tasks.isEmpty && routines.isEmpty)
                  Padding(
                    padding: const EdgeInsets.all(20),
                    child: Text(
                      q.isEmpty ? l.aicFirstList : l.aicSearchNone(_search.text.trim()),
                      textAlign: TextAlign.center,
                      style: TextStyle(fontSize: 13, color: c.text3),
                    ),
                  )
                else if (topics.isNotEmpty)
                  CcGlass(
                    radius: 18,
                    padding: const EdgeInsets.all(4),
                    child: Column(
                      children: [
                        for (final (i, s) in topics.indexed)
                          _TopicRow(
                            first: i == 0,
                            title: s.title ?? l.aicTopicUntitled,
                            sub: switch (no(s)) {
                              final n? => l.aicListWorkItem(n),
                              null when s.pendingCards > 0 => l.aicDecideCards(s.pendingCards),
                              null when s.turnState != AiTurnState.idle => l.mAicListRunning,
                              null => s.byKey ?? false ? l.aicTopicKeySub : l.aicTopicSub,
                            },
                            subInk: no(s) == null && s.pendingCards > 0 ? c.inkOrange : null,
                            at: shortTime(s.updatedAt, l, now),
                            onTap: () => _openTopic(context, s.id, onUnbuilt: widget.onUnbuilt),
                          ),
                      ],
                    ),
                  ),
                if (tasks.isNotEmpty) ...[
                  Padding(
                    padding: EdgeInsets.fromLTRB(6, topics.isEmpty ? 14 : 18, 6, 7),
                    child: Row(
                      children: [
                        Text(
                          l.aicGroupTasks,
                          style: TextStyle(fontSize: 12.5, fontWeight: FontWeight.w600, color: c.text3),
                        ),
                        const SizedBox(width: 6),
                        CcCount(tasks.length),
                      ],
                    ),
                  ),
                  CcGlass(
                    radius: 18,
                    padding: const EdgeInsets.all(4),
                    child: Column(
                      children: [
                        for (final (i, s) in tasks.indexed)
                          _TopicRow(
                            first: i == 0,
                            dot: aiTaskDot(s.task!.state, c),
                            title: s.title ?? l.aicTopicUntitled,
                            sub: aiTaskSub(s.task!, l, now),
                            subInk: aiTaskNeedsYou(s.task!.state) ? c.inkOrange : null,
                            at: shortTime(s.updatedAt, l, now),
                            onTap: () => _openTopic(context, s.id, onUnbuilt: widget.onUnbuilt),
                          ),
                      ],
                    ),
                  ),
                ],
                if (routines.isNotEmpty) ...[
                  Padding(
                    padding: const EdgeInsets.fromLTRB(6, 18, 6, 7),
                    child: Text(
                      l.aicGroupRoutines,
                      style: TextStyle(fontSize: 12.5, fontWeight: FontWeight.w600, color: c.text3),
                    ),
                  ),
                  CcGlass(
                    radius: 18,
                    padding: const EdgeInsets.all(4),
                    child: Column(
                      children: [
                        for (final (i, r) in routines.indexed)
                          _TopicRow(
                            first: i == 0,
                            icon: CupertinoIcons.clock,
                            title: r.title,
                            sub: '${routineWhen(r.rule, l)} · ${routineSub(r, l)}',
                            at: '',
                            onTap: () => Navigator.of(context).push(
                              CupertinoPageRoute<void>(
                                builder: (_) => AiRoutinePage(id: r.id, onUnbuilt: widget.onUnbuilt),
                              ),
                            ),
                          ),
                      ],
                    ),
                  ),
                ],
                if (q.isEmpty) const AiMemoryEntry(),
              ],
            ),
          ),
        ],
      ),
    );
  }
}

/// `.lr`: one topic in the list.
class _TopicRow extends StatelessWidget {
  const _TopicRow({
    required this.first,
    required this.title,
    required this.sub,
    required this.at,
    required this.onTap,
    this.subInk,
    this.icon = CupertinoIcons.chat_bubble,
    this.dot,
  });
  final bool first;
  final IconData icon;

  /// a task: its state's dot in place of the icon
  final Color? dot;
  final String title;
  final String sub;
  final Color? subInk;
  final String at;
  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) {
    final c = context.cc;
    return GestureDetector(
      behavior: HitTestBehavior.opaque,
      onTap: onTap,
      child: Container(
        constraints: const BoxConstraints(minHeight: 56),
        padding: const EdgeInsets.all(10),
        decoration: BoxDecoration(
          border: first ? null : Border(top: BorderSide(color: c.hair)),
        ),
        child: Row(
          children: [
            if (dot case final d?)
              SizedBox(
                width: 28,
                height: 28,
                child: Center(
                  child: Container(
                    width: 9,
                    height: 9,
                    decoration: BoxDecoration(color: d, shape: BoxShape.circle),
                  ),
                ),
              )
            else
              Container(
                width: 28,
                height: 28,
                decoration: BoxDecoration(color: c.fill, borderRadius: BorderRadius.circular(8)),
                child: Icon(icon, size: 14, color: c.text2),
              ),
            const SizedBox(width: 11),
            Expanded(
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Text(
                    title,
                    maxLines: 1,
                    overflow: TextOverflow.ellipsis,
                    style: TextStyle(fontSize: 14.5, fontWeight: FontWeight.w600, color: c.text),
                  ),
                  const SizedBox(height: 2),
                  Text(
                    sub,
                    maxLines: 1,
                    overflow: TextOverflow.ellipsis,
                    style: TextStyle(
                      fontSize: 12.5,
                      color: subInk ?? c.text3,
                      fontWeight: subInk == null ? null : FontWeight.w600,
                    ),
                  ),
                ],
              ),
            ),
            const SizedBox(width: 8),
            Text(at, style: TextStyle(fontSize: 11.5, color: c.text3)),
          ],
        ),
      ),
    );
  }
}

/// One topic: its name, what it is about, the conversation.
class AiTopicPage extends ConsumerWidget {
  const AiTopicPage({super.key, required this.id, required this.onUnbuilt});
  final String id;
  final VoidCallback onUnbuilt;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final l = L.of(context);
    final c = context.cc;
    final s =
        ref.watch(aiSessionProvider(id).select((v) => v.detail?.session)) ??
        ref.watch(aiSessionsProvider).value?.where((x) => x.id == id).firstOrNull;
    final ticket = s?.workItemId == null
        ? null
        : ref.watch(ticketsProvider).value?.where((x) => x.id == s!.workItemId).firstOrNull;
    return CcPushedPage(
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          CcNavBar(
            back: l.mAicListTitle,
            title: l.aicGroupTopics,
            trailing: Row(
              mainAxisSize: MainAxisSize.min,
              children: [
                Semantics(
                  label: l.didTitle,
                  child: CcNavButton(
                    icon: CupertinoIcons.arrow_counterclockwise,
                    onTap: () => unawaited(showDidSheet(context, id)),
                  ),
                ),
                if (ticket != null) ...[
                  const SizedBox(width: 8),
                  Semantics(
                    label: l.aicTopicOpenTicket,
                    child: CcNavButton(
                      icon: CupertinoIcons.doc_text,
                      onTap: () => Navigator.of(context).push(
                        CupertinoPageRoute<void>(
                          builder: (_) => TicketPage(id: ticket.id, onUnbuilt: onUnbuilt),
                        ),
                      ),
                    ),
                  ),
                ],
              ],
            ),
          ),
          Padding(
            padding: const EdgeInsets.fromLTRB(18, 2, 18, 0),
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Text(
                  s?.title ?? l.aicTopicUntitled,
                  maxLines: 1,
                  overflow: TextOverflow.ellipsis,
                  style: TextStyle(fontSize: 18, fontWeight: FontWeight.w700, color: c.text),
                ),
                const SizedBox(height: 4),
                Row(
                  children: [
                    Icon(CupertinoIcons.chat_bubble, size: 13, color: c.text3),
                    const SizedBox(width: 6),
                    Expanded(
                      child: Text(
                        ticket != null
                            ? l.mAicWorkSub(_ticketNo(ticket))
                            : (s?.byKey ?? false ? l.aicTopicKeySub : l.aicTopicSub),
                        maxLines: 1,
                        overflow: TextOverflow.ellipsis,
                        style: TextStyle(fontSize: 12, color: c.text3),
                      ),
                    ),
                  ],
                ),
              ],
            ),
          ),
          Expanded(
            child: Stack(
              children: [
                Positioned.fill(
                  child: AicFeed(
                    sessionId: id,
                    bottom: 12 + MediaQuery.paddingOf(context).bottom + CcSize.mInputH + 14,
                  ),
                ),
                Positioned(
                  left: 14,
                  right: 14,
                  bottom: 12 + MediaQuery.paddingOf(context).bottom,
                  child: AicComposer(sessionId: id, placeholder: l.mAicPh),
                ),
              ],
            ),
          ),
        ],
      ),
    );
  }
}
