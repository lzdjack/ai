// 点开一件任务（docs/10 §17.16 第 22～25、39～41 条；定稿图 移动端-项目-看任务、移动端-项目-进行中与发布、
// 移动端-项目-子任务和回报）：上面是标题和谁提的，接着是人的原话、做到哪一步、结果，底下是一个主按钮和一句话。
// 代码改动、证据、执行日志、发布、任务信息都在右上角「打开」里（task_tabs.dart、task_info_page.dart）。
import 'dart:async';

import 'package:cupertino_ui/cupertino_ui.dart' hide Visibility;
import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:url_launcher/url_launcher.dart';

import '../api/export.dart';
import '../core/ai_colleague.dart';
import '../core/attachments.dart';
import '../core/evidence.dart';
import '../core/logs.dart';
import '../core/outbox.dart';
import '../core/request.dart';
import '../core/session.dart';
import '../core/theme.dart';
import '../core/ticket.dart';
import '../core/tickets.dart';
import '../core/triage.dart';
import '../core/work.dart' show workGroupText, workLineText;
import '../core/work_detail.dart';
import '../gen/tokens.dart';
import '../l10n/app_localizations.dart';
import '../tabs/common/evidence_parts.dart' show showRetrySheet;
import '../ui/page_parts.dart';
import '../ui/widgets.dart';
import 'acceptance_card.dart';
import 'ai_computer_parts.dart' show AicComputerViewPage;
import 'ai_task_parts.dart' show AicPlanCard;
import 'ai_teach.dart' show RoundLessons;
import 'onboarding_envs_page.dart' show addTestAccount;
import 'release_page.dart' show watchReleaseVM;
import 'request_page.dart';
import 'request_parts.dart';
import 'review_dock.dart';
import 'same_parts.dart';
import 'task_info_page.dart' show sourceLink, sourceOf;
import 'task_parts.dart';
import 'task_rounds.dart';
import 'task_second.dart';
import 'task_tabs.dart';
import 'task_talk.dart';
import 'ticket_result_parts.dart';
import 'ticket_triage_parts.dart';
import 'work_dock.dart';
import 'work_parts.dart' show DataLine, backLabel;

class TicketPage extends ConsumerStatefulWidget {
  const TicketPage({
    super.key,
    required this.id,
    required this.onUnbuilt,
    this.tab = 'chat',
    this.place,
    this.note,
    this.child,
  });
  final String id;

  /// where it is among the ones gone through (「1 / 5」); null: opened alone
  final String? place;

  /// why it is this one that opened (06 §16.22)
  final SameNote? note;

  /// 点开以后接着打开「打开」里的哪一项；'chat' 就停在这一页
  final String tab;

  /// 先展开拆出去的哪一件
  final String? child;

  /// what is not built on the phone yet
  final VoidCallback onUnbuilt;

  @override
  ConsumerState<TicketPage> createState() => _TicketPageState();
}

class _TicketPageState extends ConsumerState<TicketPage> {
  final _scroll = ScrollController();
  late var _tab = widget.tab;

  WorkKey get _at => ticketWork(widget.id);
  TicketNotifier get _n => ref.read(ticketProvider(widget.id).notifier);

  @override
  void dispose() {
    _scroll.dispose();
    super.dispose();
  }

  void _code([String? file]) => openTaskCode(context, widget.id, file: file, onUnbuilt: widget.onUnbuilt);
  void _open(String tab) => openTaskTab(context, widget.id, tab, onUnbuilt: widget.onUnbuilt);

  void _openTicketRef(String raw) {
    final clean = raw.startsWith('ticket:') ? raw.substring(7) : raw;
    final list = ref.read(ticketsProvider).value ?? const <TicketSummary>[];
    final hit = list.where((t) => t.id == clean || t.no == clean || t.source?.externalKey == clean).firstOrNull;
    final target = hit?.id ?? (clean.contains('-') && clean.length >= 20 ? clean : null);
    if (target == null || target == widget.id) return;
    unawaited(
      Navigator.of(context).push(
        CupertinoPageRoute<void>(
          builder: (_) => TicketPage(id: target, onUnbuilt: widget.onUnbuilt),
        ),
      ),
    );
  }

  /// 不是这里: the same ticket goes on elsewhere, or it is looked for again without one
  void _moved(RequestView r) {
    if (r.ticket?.id == widget.id) {
      ref.invalidate(reportsProvider(widget.id), asReload: true);
      unawaited(_n.reload());
      return;
    }
    swapPage(context, RequestPage(id: r.id, onUnbuilt: widget.onUnbuilt));
  }

  /// 不是同一个, 合到一起: what goes on with it, in place of this one (06 §16.22)
  void _toSame(RequestView? said, String? ticket, SameNote? note) => swapPage(
    context,
    ticket == null
        ? RequestPage(id: said!.id, onUnbuilt: widget.onUnbuilt)
        : TicketPage(id: ticket, onUnbuilt: widget.onUnbuilt, note: note),
  );

  var _left = false;
  void _toMerged(Object? data) {
    if (_left || data is! Map) return;
    _left = true;
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (!mounted) return;
      _toSame(null, data['ticket_id'] as String, SameMovedNote(was: data['was'] as String, no: data['no'] as String));
    });
  }

  Future<void> _addAccount(TicketDetail d) async {
    if (await addTestAccount(context, ref, d.projectId, d.rounds.lastOrNull?.reproEnv.name)) await _n.reload();
  }

  Future<void> _recall({required bool keep}) async {
    final l = L.of(context);
    if (!keep && !await confirmDo(context, l.wbRecallCancelSure, l.mTkCancelSub, danger: true, title: l.mTkCancel)) {
      return;
    }
    try {
      await _n.recall(keep: keep);
    } on ApiFailure catch (f) {
      if (mounted) await showFailure(context, f);
    }
  }

  /// 说出去一句以后停到最下面
  void _toEnd() => WidgetsBinding.instance.addPostFrameCallback((_) {
    if (!_scroll.hasClients) return;
    unawaited(
      _scroll.animateTo(
        _scroll.position.maxScrollExtent,
        duration: const Duration(milliseconds: 250),
        curve: Curves.easeOut,
      ),
    );
  });

  Future<void> _refresh() async {
    ref
      ..invalidate(workDetailProvider(_at))
      ..invalidate(ticketTriageProvider(widget.id))
      ..invalidate(reportsProvider(widget.id))
      ..invalidate(ticketLookupsProvider(widget.id), asReload: true);
    await _n.reload();
  }

  @override
  Widget build(BuildContext context) {
    final l = L.of(context);
    final read = ref.watch(ticketProvider(widget.id));
    final d = read.value;
    final err = read.error;
    // put with another ticket since: that one opens, and says why (06 §16.22)
    final merged = err is ApiFailure && err.code == 'ticket.merged';
    if (merged) _toMerged(err.data);
    if (d == null || merged) {
      return CcPushedPage(
        child: Column(
          children: [
            CcNavBar(back: backLabel(context), title: widget.place ?? ''),
            Expanded(
              child: TaskNone(error: merged ? null : err, onRetry: () => unawaited(_n.reload())),
            ),
          ],
        ),
      );
    }
    if (_tab != 'chat') {
      final tab = _tab;
      _tab = 'chat';
      WidgetsBinding.instance.addPostFrameCallback((_) {
        if (mounted) _open(tab);
      });
    }
    return CcPushedPage(
      child: Column(
        children: [
          CcNavBar(
            back: backLabel(context),
            title: widget.place ?? '',
            trailing: OpenPill(onTap: () => unawaited(showTaskOpen(context, ref, d, onUnbuilt: widget.onUnbuilt))),
          ),
          Expanded(
            child: DockedPage(
              builder: (room) => CustomScrollView(
                controller: _scroll,
                physics: const AlwaysScrollableScrollPhysics(parent: BouncingScrollPhysics()),
                slivers: [
                  CupertinoSliverRefreshControl(onRefresh: _refresh),
                  SliverPadding(
                    padding: EdgeInsets.fromLTRB(16, 0, 16, room),
                    sliver: SliverToBoxAdapter(
                      child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: _body(l, d)),
                    ),
                  ),
                ],
              ),
              dock: WorkDock(at: _at, onLog: () => _open('log'), onSent: _toEnd),
            ),
          ),
        ],
      ),
    );
  }

  List<Widget> _body(L l, TicketDetail d) {
    final c = context.cc;
    final work = ref.watch(workDetailProvider(_at)).value;
    final me = ref.watch(authProvider.select((a) => a.me));
    final reports = ref.watch(reportsProvider(widget.id)).value ?? const <RequestView>[];
    final report = reports.where((r) => r.joined == null).firstOrNull;
    // 在他前面已经有人说过同一件事的，显示他自己说的那句（06 §16.22）
    final mine = mineOf(reports, me?.id);
    final joined = mine?.joined == null ? null : mine;
    final online = ref.watch(onlineProvider);
    final unsent = ref
        .watch(outboxProvider)
        .where((x) => x.ticket == widget.id && x.state == QueuedState.failed)
        .length;
    final from = sourceOf(ref, d.source);
    final last = d.rounds.lastOrNull;
    final status = statusOf(d, l);
    final review = reviewable(d);
    final result =
        resultRound(d) ??
        (d.status == TicketDetailStatus.approved || d.status == TicketDetailStatus.done
            ? d.rounds.where((r) => r.delivery != null).lastOrNull
            : null);
    final halted = haltedOf(d);
    final by = work?.row.by ?? d.createdByName;
    final own = joined != null || (d.source == null && by != null && by == me?.displayName);
    final words = joined?.text ?? d.body;
    final files = joined == null
        ? [for (final x in d.attachments) x.attached]
        : [for (final f in joined.files) f.attached];
    final before = d.rounds.length > 1 ? d.rounds[d.rounds.length - 2] : null;
    final back = before?.review?.result == Result.rejected ? before!.review! : null;
    final session = d.roundTask?.sessionId;
    final task = session == null ? null : ref.watch(aiTaskProvider(session)).value;
    final pc = task?.computer;
    final lookups = [
      for (final x in ref.watch(ticketLookupsProvider(widget.id)).value ?? const <LogLookup>[])
        if (lookupRound(d, x) == d.rounds.length - 1) x,
    ];
    final stopped = canRetry(d) && halted == null;
    return [
      if (!online)
        Padding(
          padding: const EdgeInsets.only(top: 6, bottom: 10),
          child: CcPill(
            icon: CupertinoIcons.wifi_slash,
            iconColor: c.inkOrange,
            text: review != null
                ? l.mOfflineReview
                : l.mOfflineList(shortTimeOf((_n.readAt ?? DateTime.now()).toUtc().toIso8601String(), l)),
          ),
        )
      else if (unsent > 0)
        Padding(
          padding: const EdgeInsets.only(top: 6, bottom: 10),
          child: CcToast(
            icon: CupertinoIcons.exclamationmark_triangle,
            iconColor: c.inkOrange,
            text: l.mOfflineUnsent(unsent),
          ),
        ),
      TaskTitle(
        title: d.title,
        tag: work == null ? status.text : workGroupText(l, work.row.group),
        tone: work != null
            ? groupTone(work.row.group)
            : status.orange
            ? CcTagTone.orange
            : status.green
            ? CcTagTone.green
            : CcTagTone.blue,
        who: whoLine(l, work?.row, by: by, platform: from.platform, me: me?.displayName ?? ''),
      ),
      if (d.sourceRecall case final x? when x.keptAt == null && d.status != TicketDetailStatus.done)
        _RecallCard(
          x: x,
          can: d.actions.any((a) => a.id == 'item.recall_decide' && a.can),
          link: sourceLink(d),
          onKeep: () => unawaited(_recall(keep: true)),
          onCancel: () => unawaited(_recall(keep: false)),
        ),
      SameSection(d: d, reports: reports, note: widget.note, onOpen: _toSame),
      if (words.trim().isNotEmpty || files.isNotEmpty)
        SaidWords(
          text: words,
          by: own ? null : by ?? (from.platform.isEmpty ? l.mTkSomeone : from.platform),
          note: own || by == null ? '' : from.platform,
          files: files,
        ),
      if (report != null && joined == null && foundWorthSaying(report))
        Padding(
          padding: const EdgeInsets.only(bottom: 10),
          child: FoundCard(r: report, onNext: _moved),
        ),
      TicketTriageSection(ticket: d, onOpenTicketRef: _openTicketRef, gap: 10),
      if (back != null)
        SaidWords(
          text: back.comment ?? '',
          by: back.reviewerId == me?.id ? null : ref.watch(memberNamesProvider)[back.reviewerId] ?? l.mTkSomeone,
          note: l.wbFlowRejectedNote(shortTimeOf(back.at, l), before!.roundNo),
          files: [for (final x in back.attachments) (id: x.id, name: x.name, recording: false)],
        ),
      if (last?.status == TicketRoundStatus.queued)
        QueuedCard(FlowQueued(round: last!.roundNo))
      else if (last != null) ...[
        RoundLessons(last.lessons),
        TaskSteps(
          key: ValueKey('steps-${last.roundNo}'),
          steps: stepsOf(d, last, l),
          state: last.delivery != null
              ? AiTaskStateT.done
              : halted != null
              ? AiTaskStateT.asking
              : last.status == TicketRoundStatus.fixing
              ? AiTaskStateT.running
              : AiTaskStateT.stopped,
        ),
      ],
      for (final x in lookups) LookedRow(x, hidden: x == lookups.last && lookups.any(lookupHidden), goesOn: true),
      if (last?.takeover case final t? when last!.delivery == null && d.status != TicketDetailStatus.done)
        _TakenCard(t: t, round: last, onLog: () => _open('log')),
      if (pc != null && pc.state == ComputerSummaryState.online && last?.delivery == null)
        Padding(
          padding: const EdgeInsets.only(bottom: 12),
          child: CcCard(
            children: [
              DataLine(
                icon: CupertinoIcons.desktopcomputer,
                title: l.mTkWatching,
                sub: l.mTkWatch,
                onTap: () => unawaited(
                  Navigator.of(context).push(
                    CupertinoPageRoute<void>(
                      builder: (_) => AicComputerViewPage(pc: pc, sessionId: session!),
                    ),
                  ),
                ),
              ),
            ],
          ),
        ),
      if (halted?.what != null) HaltedCard(d: d, h: halted!, onAddAccount: () => _addAccount(d)),
      if (halted?.plan ?? false)
        Padding(
          padding: const EdgeInsets.only(bottom: 12),
          child: task?.plan == null
              ? Text(l.wbPlanWaiting, style: TextStyle(fontSize: 14, color: c.text2, height: 1.5))
              : AicPlanCard(task!.plan!),
        ),
      if (stopped)
        Padding(
          padding: const EdgeInsets.only(bottom: 12),
          child: CcNotice(
            icon: CupertinoIcons.exclamationmark_circle,
            title: work == null ? status.text : workLineText(l, work.row.line, DateTime.now()),
            sub: reasonText(last!.reason ?? '', l),
            link: ('${l.mLogRetry} ›', () => unawaited(showRetrySheet(context, widget.id))),
          ),
        ),
      if (result != null) ...[
        LateReports(
          d: d,
          reports: reports,
          onRedo: review == null || !d.isAssignee
              ? null
              : (words) => unawaited(showRejectSheet(context, widget.id, review, words: words)),
        ),
        if (result.delivery!.diagnosis != null) DeliveryNote(card: result.delivery!),
        ResultCard(d: d, round: result, onCode: _code, onLog: () => _open('log'), onEvidence: () => _open('evidence')),
        SecondCard(d: d, round: result, onFile: _code),
      ],
      if (review?.delivery?.riskLevel == RiskLevel.l2)
        Padding(
          padding: const EdgeInsets.only(bottom: 12),
          child: CcNotice(
            icon: CupertinoIcons.lock_fill,
            // the rules it hit (01 §16.4 item 2)
            title: l.mTkL2Title(review!.delivery!.riskReasons.map((x) => riskReason(l, x)).nonNulls.join('、')),
            sub: d.mobileL2Approve ? l.mTkL2SubUnlock(changeOf(review.delivery!).files) : l.mTkL2Sub,
            red: true,
            link: d.mobileL2Approve
                ? ('${l.mTkL2GoCode} ›', _code)
                : ('${l.mTkSendToPc} ›', () => unawaited(sendToPc(context, ref, widget.id))),
          ),
        ),
      if (d.status == TicketDetailStatus.approved || d.status == TicketDetailStatus.done)
        _ReleaseLine(d, onOpen: _open),
      if (work != null && work.children.isNotEmpty)
        TaskChildren(work.children, key: ValueKey('children-${widget.child}'), at: widget.child),
      if (result == null)
        if (last?.acceptance case final x?) AcceptanceCheckCard(check: x),
      TaskTalk(at: _at),
    ];
  }
}

/// 审过以后发到哪一步了，点开是「发布」
class _ReleaseLine extends ConsumerWidget {
  const _ReleaseLine(this.d, {required this.onOpen});
  final TicketDetail d;
  final void Function(String tab) onOpen;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    if (d.closeReason == 'no_code_fix' || d.cancelled != null) return const SizedBox.shrink();
    final l = L.of(context);
    final vm = watchReleaseVM(ref, d.id, l, null);
    return Padding(
      padding: const EdgeInsets.only(bottom: 12),
      child: CcCard(
        children: [
          DataLine(
            icon: CupertinoIcons.paperplane,
            title: l.mTkPageRelease,
            sub: vm?.pill.text ?? '',
            onTap: () => onOpen('release'),
          ),
        ],
      ),
    );
  }
}

/// 原单撤回或者关闭了：还修不修
class _RecallCard extends StatelessWidget {
  const _RecallCard({
    required this.x,
    required this.can,
    required this.link,
    required this.onKeep,
    required this.onCancel,
  });
  final SourceRecallView x;
  final bool can;
  final Uri? link;
  final VoidCallback onKeep;
  final VoidCallback onCancel;

  @override
  Widget build(BuildContext context) {
    final l = L.of(context);
    final at = shortTimeOf(x.at, l);
    return SameBox(
      icon: CupertinoIcons.exclamationmark_circle,
      tone: (fill: context.cc.orange, ink: context.cc.inkOrange),
      title: x.kind == SourceRecallViewKind.closed
          ? l.wbRecallTitleClosed(at, x.platform)
          : l.wbRecallTitleRecalled(at, x.platform),
      sub: l.mTkRecallSub,
      actions: Padding(
        padding: const EdgeInsets.only(top: 12),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.stretch,
          spacing: 8,
          children: [
            if (can) ...[
              CcPrimaryButton(label: l.wbRecallKeep, onPressed: onKeep),
              CcPrimaryButton(label: l.mTkCancel, secondary: true, onPressed: onCancel),
            ],
            if (link case final url?)
              CupertinoButton(
                padding: EdgeInsets.zero,
                onPressed: () => unawaited(launchUrl(url, mode: LaunchMode.externalApplication)),
                child: Text(l.wbRecallOpen, style: TextStyle(fontSize: 14, color: context.cc.inkBlue)),
              ),
          ],
        ),
      ),
    );
  }
}

/// 有人自己在改：本人的写清楚在哪条分支上改、推上来以后点下面的按钮
class _TakenCard extends StatefulWidget {
  const _TakenCard({required this.t, required this.round, required this.onLog});
  final Takeover2 t;
  final TicketRound round;
  final VoidCallback onLog;

  @override
  State<_TakenCard> createState() => _TakenCardState();
}

class _TakenCardState extends State<_TakenCard> {
  var _copied = false;

  @override
  Widget build(BuildContext context) {
    final l = L.of(context);
    final c = context.cc;
    final t = widget.t;
    final command = 'git fetch && git checkout ${t.branch}';
    final reason = widget.round.reason;
    final failed = !t.checking && widget.round.status == TicketRoundStatus.needsHelp && reason != null;
    return SameBox(
      icon: CupertinoIcons.person_crop_circle,
      tone: (fill: c.blue, ink: c.inkBlue),
      title: t.byMe ? l.wbTakeoverMine : l.wbTakeoverTheirs(t.byName),
      sub: t.checking
          ? l.mTkTakenChecking
          : failed
          ? l.wbTakeoverFailed(reasonText(reason, l))
          : t.byMe
          ? l.mTkTakenSub
          : l.wbTakeoverOthersHint(t.byName),
      actions: !t.byMe && !failed
          ? null
          : Column(
              crossAxisAlignment: CrossAxisAlignment.stretch,
              children: [
                if (t.byMe && !t.checking) ...[
                  const SizedBox(height: 10),
                  GestureDetector(
                    behavior: HitTestBehavior.opaque,
                    onTap: () async {
                      await Clipboard.setData(ClipboardData(text: command));
                      if (mounted) setState(() => _copied = true);
                    },
                    child: Container(
                      constraints: const BoxConstraints(minHeight: CcSize.mTouch),
                      padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 8),
                      decoration: BoxDecoration(color: c.fill, borderRadius: BorderRadius.circular(CcSize.rXl)),
                      child: Row(
                        children: [
                          Expanded(
                            child: Text(
                              command,
                              style: TextStyle(fontSize: 12.5, fontFamily: 'Menlo', color: c.text, height: 1.5),
                            ),
                          ),
                          const SizedBox(width: 10),
                          Text(
                            _copied ? l.wbTakeoverCopied : l.wbTakeoverCopy,
                            style: TextStyle(fontSize: 13, fontWeight: FontWeight.w600, color: c.inkBlue),
                          ),
                        ],
                      ),
                    ),
                  ),
                ],
                if (failed)
                  CupertinoButton(
                    padding: EdgeInsets.zero,
                    alignment: Alignment.centerLeft,
                    onPressed: widget.onLog,
                    child: Text(l.wbTakeoverSeeLog, style: TextStyle(fontSize: 14, color: c.inkBlue)),
                  ),
              ],
            ),
    );
  }
}
