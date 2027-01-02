// What the AI colleague's pages share (定稿图 `移动端` screen 1, `移动端-AI同事-话题与任务` screen 3): one session's
// conversation and the input under it. What each item shows follows the computer's AiConversation
// (packages/workbench-ui/src/ai-colleague.tsx); where the two differ, the computer is right.
import 'dart:async';

import 'package:cupertino_ui/cupertino_ui.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../api/export.dart';
import '../core/ai_colleague.dart';
import '../core/ai_text.dart';
import '../core/logs.dart' show lookupHidden;
import '../core/presence.dart';
import '../core/session.dart';
import '../core/theme.dart';
import '../core/tickets.dart' show lastNight, shortTime, ticketsProvider;
import '../core/work.dart' show WorkAt;
import '../gen/tokens.dart';
import '../l10n/app_localizations.dart';
import '../ui/page_parts.dart' show CcSheet;
import '../ui_spec/ui_layout.dart';
import '../ui/widgets.dart' show CcCheckMark, CcGlass, CcPrimaryButton;
import '../ui/tab_bar.dart' show ccAiTones;
import 'ai_form_card.dart';
import 'ai_offers.dart';
import 'ai_routine_page.dart' show AicRoutineResultBlock, aicDayTime;
import 'ai_task_parts.dart';
import 'ai_teach.dart';
import 'card_press.dart';
import 'did_list.dart';
import 'log_parts.dart';
import 'night_parts.dart';
import 'onboarding_envs_page.dart' show openAccountForm;
import 'open_at.dart';
import 'open_work.dart';
import 'request_parts.dart';
import 'work_parts.dart';

const _white = Color(0xFFFFFFFF);

/// Why a command or an answer to a card did not go through, in the reader's words.
String aicError(L l, Object e) => switch (e) {
  AiRefused(reason: 'turn_changed') => l.aicRefusedTurnChanged,
  AiRefused(reason: 'already_read') => l.aicRefusedAlreadyRead,
  AiRefused(reason: 'not_found') => l.aicRefusedNotFound,
  AiRefused(reason: 'not_read_only') => l.aicRefusedNotReadOnly,
  AiRefused(reason: 'busy') => l.aicRefusedBusy,
  ApiFailure(offline: true) => l.mLoginServerDown,
  _ => l.aicRefusedOther,
};

/// `.aid`: the AI colleague's mark before a line.
class AicMark extends StatelessWidget {
  const AicMark({super.key, this.size = 22});
  final double size;

  @override
  Widget build(BuildContext context) {
    final c = context.cc;
    return Container(
      width: size,
      height: size,
      decoration: BoxDecoration(
        borderRadius: BorderRadius.circular(size * .32),
        gradient: LinearGradient(colors: [c.blue, c.purple], begin: Alignment.topLeft, end: Alignment.bottomRight),
      ),
      child: Icon(CupertinoIcons.sparkles, size: size * .55, color: _white),
    );
  }
}

/// 「看：…」：AI 找到的页面，点「打开」过去；手机上没有这一页的只写是哪里
class AicOpenRow extends StatelessWidget {
  const AicOpenRow({super.key, required this.name, required this.onOpen});
  final String name;
  final VoidCallback? onOpen;

  @override
  Widget build(BuildContext context) {
    final l = L.of(context);
    final c = context.cc;
    return Row(
      children: [
        Icon(CupertinoIcons.eye, size: 12, color: c.inkGreen),
        const SizedBox(width: 6),
        Expanded(
          child: Text(l.aicOpenLine(name), style: TextStyle(fontSize: 12, color: c.text)),
        ),
        if (onOpen != null)
          GestureDetector(
            behavior: HitTestBehavior.opaque,
            onTap: onOpen,
            child: Container(
              height: CcSize.mTouch,
              padding: const EdgeInsets.symmetric(horizontal: 14),
              alignment: Alignment.center,
              child: Text(
                l.aicOpenGo,
                style: TextStyle(fontSize: 13, fontWeight: FontWeight.w600, color: c.inkBlue),
              ),
            ),
          ),
      ],
    );
  }
}

/// 从这段对话开的事到哪了，每件一行，登记的等待结束了先写一句；点了去那张单，没有单号的去那个任务（ai-task.tsx ReportCard）
class AicReportCard extends StatelessWidget {
  const AicReportCard(this.report, {super.key, this.project, required this.onUnbuilt});
  final AiReport? report;

  /// 都是这个项目的；空的点开时再问
  final String? project;
  final VoidCallback onUnbuilt;

  @override
  Widget build(BuildContext context) {
    final l = L.of(context);
    final c = context.cc;
    final items = report?.items ?? const <AiReportItem>[];
    String over(AiReportWait w) => switch (w.result) {
      AiWaitResultT.met => l.aiWaitMet(w.next),
      AiWaitResultT.expired => l.aiWaitExpired(w.next),
      _ => l.aiWaitBroken(w.next),
    };
    String state(AiOpenedStateT s) => switch (s) {
      AiOpenedStateT.working => l.aiReportWorking,
      AiOpenedStateT.approved => l.aiReportApproved,
      AiOpenedStateT.asking => l.aiReportAsking,
      AiOpenedStateT.stuck => l.aiReportStuck,
      AiOpenedStateT.ready => l.aiReportReady,
      AiOpenedStateT.done => l.aiReportDone,
      AiOpenedStateT.dropped => l.aiReportDropped,
      _ => '',
    };
    Color dot(AiOpenedStateT s) => switch (s) {
      AiOpenedStateT.asking || AiOpenedStateT.stuck => c.orange,
      AiOpenedStateT.done || AiOpenedStateT.dropped => c.text3,
      _ => c.blue,
    };
    // why two were not put together (docs/10 §17.13 第 30 条)
    String whyNot(String code) => switch (code) {
      'ticket.merge_approved' => l.errorTicketMergeApproved,
      'ticket.merge_closed' => l.errorTicketMergeClosed,
      'ticket.merge_in_review' => l.errorTicketMergeInReview,
      'ticket.merge_other_project' => l.errorTicketMergeOtherProject,
      'task.merge_closed' => l.errorTaskMergeClosed,
      'task.merge_in_review' => l.errorTaskMergeInReview,
      'task.merge_other_parent' => l.errorTaskMergeOtherParent,
      'task.merge_other_project' => l.errorTaskMergeOtherProject,
      _ => l.errorTaskMergeFailed,
    };
    String words(AiReportItem x) => [
      if (x.notMerged case final code?)
        l.aiReportNotMerged(whyNot(code))
      else if (x.merged case final to?)
        l.aiReportMerged(aiIntoName(to))
      else if (x.child case final child?)
        x.state == AiOpenedStateT.stuck ? l.aiReportChildStuck(child.title) : l.aiReportChildAsking(child.title)
      else
        x.plan == null ? state(x.state) : l.aicTaskPlanWaiting,
      if (x.left != null) x.left == AiReportItemLeft.own ? l.aiReportLeftOwn : l.aiReportLeftTask,
    ].join(' · ');
    // one put into another is gone: what is kept is opened
    (String?, String?) at(AiReportItem x) => switch (x.merged) {
      final to? => (to.ticketId, to.sessionId),
      null => (x.ticketId, x.sessionId),
    };
    void go(AiReportItem x) {
      final (ticketId, sessionId) = at(x);
      final pid = project ?? report?.project?.id;
      if (ticketId case final id?) {
        unawaited(
          openWork(
            context,
            WorkRef(type: WorkRefType.ticket, id: id),
            project: pid,
            onUnbuilt: onUnbuilt,
          ),
        );
      } else if (sessionId case final id?) {
        unawaited(openTaskSession(context, id, project: pid, onUnbuilt: onUnbuilt));
      }
    }

    // 交给项目的那件，在全局 AI 里只说一行（第 14 条）
    if (report case AiReport(brief: true, :final project?) when items.isNotEmpty) {
      final x = items.first;
      final asks = x.plan != null || x.child != null || _asks.contains(x.state);
      if (asks || x.state == AiOpenedStateT.ready) {
        return Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Text(
              asks ? l.handoffAsking(project.name) : l.handoffReady(project.name),
              style: TextStyle(fontSize: 14.5, color: c.text, height: 1.6),
            ),
            for (final x in items)
              Text(
                x.title,
                maxLines: 1,
                overflow: TextOverflow.ellipsis,
                style: TextStyle(fontSize: 12.5, height: 1.6, color: c.text3),
              ),
            const SizedBox(height: 8),
            SoftButton(l.handoffGo(project.name), onTap: () => go(x)),
          ],
        );
      }
    }
    return CcGlass(
      raised: true,
      padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 2),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          if (report?.wait case final w?)
            Padding(
              padding: const EdgeInsets.symmetric(vertical: 8),
              child: Text(over(w), style: TextStyle(fontSize: 12, color: c.text2)),
            ),
          for (final x in items)
            GestureDetector(
              behavior: HitTestBehavior.opaque,
              onTap: at(x) == (null, null) ? null : () => go(x),
              child: ConstrainedBox(
                constraints: const BoxConstraints(minHeight: CcSize.mTouch),
                child: Row(
                  children: [
                    Container(
                      width: 8,
                      height: 8,
                      decoration: BoxDecoration(color: dot(x.state), shape: BoxShape.circle),
                    ),
                    const SizedBox(width: 10),
                    if (x.no != null) ...[
                      Text(x.no!, style: TextStyle(fontSize: 12, color: c.text3)),
                      const SizedBox(width: 8),
                    ],
                    Expanded(
                      child: Text(
                        x.title,
                        maxLines: 1,
                        overflow: TextOverflow.ellipsis,
                        style: TextStyle(fontSize: 14, fontWeight: FontWeight.w600, color: c.text),
                      ),
                    ),
                    const SizedBox(width: 8),
                    Flexible(
                      child: Text(words(x), style: TextStyle(fontSize: 12, color: c.text2)),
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

const _asks = {AiOpenedStateT.asking, AiOpenedStateT.stuck};

/// 交给哪个项目了：那边因为这句话开了几件就列几件；只是在说话的，点了过去看（第 12 条）
class AicHandoff extends StatelessWidget {
  const AicHandoff(this.to, {super.key, required this.onUnbuilt});
  final AiHandoff to;
  final VoidCallback onUnbuilt;

  @override
  Widget build(BuildContext context) {
    final l = L.of(context);
    final c = context.cc;
    final name = to.project.name;
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        Row(
          children: [
            Icon(CupertinoIcons.arrow_turn_down_right, size: 14, color: c.text3),
            const SizedBox(width: 7),
            Expanded(
              child: Text(
                [l.handoffTo(name), if (to.items.isEmpty) l.handoffTalking].join(' · '),
                style: TextStyle(fontSize: 13.5, height: 1.5, color: c.text2),
              ),
            ),
          ],
        ),
        const SizedBox(height: 8),
        if (to.items.isNotEmpty)
          AicReportCard(
            AiReport(items: to.items, wait: null),
            project: to.project.id,
            onUnbuilt: onUnbuilt,
          )
        else
          Align(
            alignment: Alignment.centerLeft,
            child: SoftButton(
              l.handoffGo(name),
              onTap: () =>
                  goProject(ProviderScope.containerOf(context, listen: false), Navigator.of(context), to.project.id),
            ),
          ),
      ],
    );
  }
}

/// 这句话说的是不是那件事
bool _about(AiItem x, WorkAt at, Map<String, AiSessionSummary> opened) {
  bool hit(String? ticket, String? session) =>
      (at.ticketId != null && ticket == at.ticketId) || (at.sessionId != null && session == at.sessionId);
  return hit(opened[x.taskSessionId]?.task?.workItemId, x.taskSessionId) ||
      [...?x.report?.items, ...?x.handoff?.items].any((i) => hit(i.ticketId, i.sessionId));
}

/// 「正在想」：等模型的第一个字等了 10 秒，就说一声还在等（PC ai-colleague.tsx Thinking）
class AicThinking extends StatefulWidget {
  const AicThinking({super.key, required this.waiting, required this.asking});

  /// 停下等人点卡
  final bool waiting;

  /// 正在等模型说话，没有工具在做
  final bool asking;

  @override
  State<AicThinking> createState() => _AicThinkingState();
}

class _AicThinkingState extends State<AicThinking> {
  static const _slowAfter = Duration(seconds: 10);
  Timer? _timer;
  var _slow = false;

  void _watch() {
    _timer?.cancel();
    _slow = false;
    if (widget.asking) _timer = Timer(_slowAfter, () => setState(() => _slow = true));
  }

  @override
  void initState() {
    super.initState();
    _watch();
  }

  @override
  void didUpdateWidget(AicThinking old) {
    super.didUpdateWidget(old);
    if (old.asking != widget.asking) _watch();
  }

  @override
  void dispose() {
    _timer?.cancel();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final l = L.of(context);
    return Row(
      children: [
        const CupertinoActivityIndicator(radius: 6),
        const SizedBox(width: 6),
        Text(
          widget.waiting
              ? l.aicWaitingCard
              : _slow
              ? l.aicSlow
              : l.aicThinking,
          style: TextStyle(fontSize: 12, color: context.cc.text3),
        ),
      ],
    );
  }
}

/// 做过的一步：叫什么、怎么样了；能撤回的后面跟「撤回」（docs/10 §4.6）
class AicToolRow extends StatefulWidget {
  const AicToolRow(this.tool, {super.key, this.undo, required this.onUndo});
  final Tool? tool;

  /// 空的是没有撤回这回事
  final DidItemState? undo;
  final Future<void> Function() onUndo;

  @override
  State<AicToolRow> createState() => _AicToolRowState();
}

class _AicToolRowState extends State<AicToolRow> {
  var _busy = false;

  Future<void> _undo() async {
    setState(() => _busy = true);
    await widget.onUndo();
    if (mounted) setState(() => _busy = false);
  }

  @override
  Widget build(BuildContext context) {
    final l = L.of(context);
    final c = context.cc;
    final tool = widget.tool;
    final undo = widget.undo;
    final outcome = tool?.outcome ?? AiCallOutcome.done;
    final did = tool?.did != null && outcome == AiCallOutcome.done;
    final stands = did && (undo == null || undo == DidItemState.can);
    return Row(
      children: [
        if (outcome == AiCallOutcome.working)
          const CupertinoActivityIndicator(radius: 6)
        else
          Icon(
            switch (outcome) {
              AiCallOutcome.failed => CupertinoIcons.xmark,
              AiCallOutcome.notRun => CupertinoIcons.ellipsis,
              AiCallOutcome.inDoubt => CupertinoIcons.exclamationmark_triangle,
              _ => CupertinoIcons.checkmark_alt,
            },
            size: 12,
            color: switch (outcome) {
              AiCallOutcome.failed => c.inkRed,
              AiCallOutcome.inDoubt => c.inkOrange,
              _ => stands ? c.inkGreen : c.text3,
            },
          ),
        const SizedBox(width: 6),
        Expanded(
          // what it changed shows as soon as it is done, before the AI has written its answer
          child: Text(
            [
              aicToolLabel(l, tool?.name ?? '', about: tool?.about, did: tool?.did),
              if (outcome == AiCallOutcome.failed)
                l.aicToolFailed
              else if (outcome == AiCallOutcome.notRun)
                tool?.changed ?? false ? l.aicToolChanged : l.aicToolNotRun
              else if (outcome == AiCallOutcome.inDoubt)
                l.aicToolInDoubt
              else if (outcome == AiCallOutcome.working)
                l.aicToolWorking
              else if (did)
                switch (undo) {
                  DidItemState.undone => l.didUndone,
                  DidItemState.changed => l.didChanged,
                  _ => l.aicToolDone,
                },
            ].join(' · '),
            style: TextStyle(
              fontSize: 12,
              color: stands || outcome == AiCallOutcome.failed || outcome == AiCallOutcome.inDoubt ? c.text : c.text3,
            ),
          ),
        ),
        if (did && undo == DidItemState.can)
          GestureDetector(
            behavior: HitTestBehavior.opaque,
            onTap: _busy ? null : () => unawaited(_undo()),
            child: Container(
              height: CcSize.mTouch,
              padding: const EdgeInsets.symmetric(horizontal: 14),
              alignment: Alignment.center,
              child: _busy
                  ? const CupertinoActivityIndicator(radius: 8)
                  : Text(
                      l.didUndo,
                      style: TextStyle(fontSize: 13.5, fontWeight: FontWeight.w600, color: c.text2),
                    ),
            ),
          ),
      ],
    );
  }
}

/// `.orb`: the AI colleague's round mark (第一次打开).
class AicOrb extends StatelessWidget {
  const AicOrb({super.key, this.size = 60});
  final double size;

  @override
  Widget build(BuildContext context) => Container(
    width: size,
    height: size,
    decoration: BoxDecoration(
      shape: BoxShape.circle,
      gradient: SweepGradient(colors: [...ccAiTones, ccAiTones.first]),
    ),
    child: Icon(CupertinoIcons.sparkles, size: size * .43, color: _white),
  );
}

/// `AI 同事 · 14:11`
class AicLine extends StatelessWidget {
  const AicLine(this.text, {super.key});
  final String text;

  @override
  Widget build(BuildContext context) => Row(
    children: [
      const AicMark(),
      const SizedBox(width: 8),
      Expanded(
        child: Text(text, style: TextStyle(fontSize: 12, color: context.cc.text3)),
      ),
    ],
  );
}

/// `.ubub`: the caller's words, at the right.
/// 「代码改动 · group-list.tsx 第 42–46 行 · 第 2 轮」 (ai-refs.tsx refLabel)
String refLabel(AiRef r, L l) {
  String place() {
    final x = r.location;
    if (r.kind == AiRefKind.code && x != null) {
      final file = x.path.split('/').last;
      if (x.line == null) return l.aiRefCodeRemoved(file);
      return x.endLine != null ? l.aiRefCodeLines(file, x.line!, x.endLine!) : l.aiRefCodeLine(file, x.line!);
    }
    if (r.kind == AiRefKind.log) return l.aiRefLog(r.attemptNo ?? 1, r.stepTitle ?? r.stepKey ?? '');
    if (r.kind != AiRefKind.setup) return r.title ?? r.ticketNo ?? '';
    return switch (r.setupStep) {
      AiRefSetupStep.repos => l.aiRefSetup(2, l.obS2Name),
      AiRefSetupStep.envs => l.aiRefSetup(3, l.obS3Name),
      AiRefSetupStep.check => l.aiRefSetup(4, l.obS4Name),
      _ => l.aiRefSetup(1, l.obS1Name),
    };
  }

  final kind = switch (r.kind) {
    AiRefKind.code => l.aiRefKindCode,
    AiRefKind.log => l.aiRefKindLog,
    AiRefKind.skill => l.aiRefKindSkill,
    AiRefKind.cardAction => l.aiRefKindCardAction,
    AiRefKind.page => l.aiRefKindPage,
    AiRefKind.ticket || AiRefKind.task => l.mTkTask,
    AiRefKind.setup => l.aiRefKindSetup,
    _ => '',
  };
  return [kind, place(), if (r.roundNo != null) l.aiRefRound(r.roundNo!)].where((x) => x.isNotEmpty).join(' · ');
}

/// The reference above the caller's words in a topic (ai-refs.tsx RefQuote): what it is, and the lines asked about.
class AicRefQuote extends StatelessWidget {
  const AicRefQuote(this.r, {super.key});
  final AiRef r;

  @override
  Widget build(BuildContext context) {
    final l = L.of(context);
    final c = context.cc;
    final text = r.kind == AiRefKind.code ? (r.location?.text ?? '') : '';
    final lines = text.isEmpty ? const <String>[] : text.split('\n');
    final icon = switch (r.kind) {
      AiRefKind.code => CupertinoIcons.chevron_left_slash_chevron_right,
      AiRefKind.log => CupertinoIcons.square_list,
      AiRefKind.skill => CupertinoIcons.doc_text,
      AiRefKind.cardAction => CupertinoIcons.clock,
      _ => CupertinoIcons.square_stack_3d_up,
    };
    return FractionallySizedBox(
      widthFactor: .78,
      alignment: Alignment.centerRight,
      child: Container(
        padding: const EdgeInsets.fromLTRB(11, 8, 11, 8),
        decoration: BoxDecoration(
          color: c.glass2,
          borderRadius: BorderRadius.circular(12),
          border: Border.all(color: c.stroke),
        ),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Row(
              children: [
                Icon(icon, size: 12, color: c.text3),
                const SizedBox(width: 6),
                Text(
                  l.aiRefHead,
                  style: TextStyle(fontSize: 12, fontWeight: FontWeight.w600, color: c.text2),
                ),
                const SizedBox(width: 6),
                Expanded(
                  child: Text(
                    refLabel(r, l),
                    maxLines: 1,
                    overflow: TextOverflow.ellipsis,
                    style: TextStyle(fontSize: 12, color: c.text3),
                  ),
                ),
              ],
            ),
            if (lines.isNotEmpty) ...[
              const SizedBox(height: 6),
              for (final x in lines.take(6))
                Text(
                  x,
                  maxLines: 1,
                  overflow: TextOverflow.ellipsis,
                  style: TextStyle(fontSize: 12, fontFamily: 'Menlo', color: c.text2, height: 1.5),
                ),
            ],
          ],
        ),
      ),
    );
  }
}

class AicBubble extends StatelessWidget {
  const AicBubble(this.text, {super.key, this.dim = false, this.masked = false});
  final String text;

  /// something like a password in it was masked before it was kept: said under it
  final bool masked;

  /// still waiting in line
  final bool dim;

  @override
  Widget build(BuildContext context) {
    final c = context.cc;
    final bubble = Align(
      alignment: Alignment.centerRight,
      child: FractionallySizedBox(
        widthFactor: .78,
        alignment: Alignment.centerRight,
        child: Align(
          alignment: Alignment.centerRight,
          child: Opacity(
            opacity: dim ? .7 : 1,
            child: Container(
              padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 9),
              decoration: BoxDecoration(
                borderRadius: const BorderRadius.only(
                  topLeft: Radius.circular(18),
                  topRight: Radius.circular(18),
                  bottomLeft: Radius.circular(18),
                  bottomRight: Radius.circular(6),
                ),
                gradient: LinearGradient(
                  colors: [c.btnPriBg, c.btnPriActive],
                  begin: Alignment.topCenter,
                  end: Alignment.bottomCenter,
                ),
              ),
              child: Text(text, style: const TextStyle(fontSize: 14.5, color: _white, height: 1.4)),
            ),
          ),
        ),
      ),
    );
    if (!masked) return bubble;
    return Column(
      crossAxisAlignment: CrossAxisAlignment.end,
      children: [
        bubble,
        const SizedBox(height: 4),
        Text(L.of(context).requestMasked, style: TextStyle(fontSize: 11, color: c.text3)),
      ],
    );
  }
}

/// A card waiting for the caller (01「确认卡」, 移动端-AI同事-确认卡; PC ai-cards.tsx): what would be done, written by
/// the system; outside content read this turn, the lines of where it goes and as whom, 自动审查没结论, AI 说明;
/// 以后都允许; a card that can't be undone is approved after checking it's the person on this phone; one the phone may
/// only view is sent to the computer (「在电脑上提醒我」). Only the first answer counts, from the phone or the
/// computer; one voided or expired by then says so in a sheet.
class AicCard extends ConsumerStatefulWidget {
  const AicCard({super.key, required this.card, required this.sessionId});
  final AiApprovalCard card;
  final String sessionId;

  @override
  ConsumerState<AicCard> createState() => _AicCardState();
}

enum _Btn { plain, link, pri, danger }

/// Items of one card listed at first; the rest open with a tap.
const _shown = 5;

class _AicCardState extends ConsumerState<AicCard> {
  var _busy = false;
  String? _note;
  var _noteOk = false;
  var _all = false;

  /// the items the person left out (10 §4.7)
  final _skip = <String>{};

  Iterable<AiCardItem> get _chosen => widget.card.items.where((x) => !_skip.contains(x.id));

  /// with every item that needs it left out, there is nothing to check the person for
  bool get _strong => widget.card.items.isEmpty ? widget.card.strongAuth : _chosen.any((x) => x.strongAuth);

  AiSessionNotifier get _n => ref.read(aiSessionProvider(widget.sessionId).notifier);

  /// [ok]: what [fn] says is good news (sent to the computer), not why the answer did not count
  Future<void> _run(Future<String?> Function() fn, {bool ok = false}) async {
    final l = L.of(context);
    setState(() {
      _busy = true;
      _note = null;
    });
    try {
      final note = await fn();
      if (mounted) {
        setState(() {
          _note = note;
          _noteOk = ok;
        });
      }
    } on Object catch (e) {
      if (mounted) {
        setState(() {
          _note = aicError(l, e);
          _noteOk = false;
        });
      }
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  Future<String?> _decide(bool approve, {bool remember = false}) async {
    final l = L.of(context);
    // the card leaves the list once answered: the sheet goes on the navigator, which stays
    final nav = Navigator.of(context);
    final p = widget.card;
    var strong = false;
    if (approve && _strong) {
      final presence = ref.read(userPresenceProvider);
      if (await presence.kind() == null) return l.mAicCardVerifyNone;
      if (!await presence.verify(l.aicCardVerifyReason(p.description))) return l.aicCardVerifyFailed;
      strong = true;
    }
    final out = await _n.decide(
      p.id,
      approve,
      remember: remember,
      strong: strong,
      skip: approve ? [..._skip] : const [],
    );
    if (out.status == AiApprovalOutcomeStatus.voided || out.status == AiApprovalOutcomeStatus.expired) {
      if (nav.mounted) await showAicGone(nav.context, out);
      return null;
    }
    return decidedNote(out, l);
  }

  Future<String?> _remind() async {
    final l = L.of(context);
    await _n.sendToPc(widget.card.id);
    return l.mAicCardRemindDone;
  }

  @override
  Widget build(BuildContext context) {
    final l = L.of(context);
    final c = context.cc;
    final p = widget.card;
    final tainted = p.taintSources.isNotEmpty;
    final several = p.items.isNotEmpty;
    final strong = _strong;
    final kind = p.strongAuth ? ref.watch(presenceKindProvider).value : null;
    final left = (DateTime.parse(p.expiresAt).difference(DateTime.now()).inSeconds / 60).round().clamp(0, 1 << 30);
    final valid = left >= 120 ? l.aicCardValidH((left / 60).round()) : l.aicCardValidM(left < 1 ? 1 : left);
    final (box, icon) = switch (p.tier) {
      AiApprovalCardTier.read => (c.btnOkBg, CupertinoIcons.eye),
      AiApprovalCardTier.externalWrite => (c.btnPriBg, CupertinoIcons.chat_bubble),
      AiApprovalCardTier.irreversible => (c.btnDangerBg, CupertinoIcons.exclamationmark_triangle),
      AiApprovalCardTier.beyond => (c.text3, CupertinoIcons.desktopcomputer),
      _ => (c.text3, CupertinoIcons.chevron_left_slash_chevron_right),
    };
    final approveLabel = strong
        ? switch (kind) {
            PresenceKind.face => l.mAicCardFace,
            PresenceKind.fingerprint => l.mAicCardFinger,
            _ => l.aicCardApproveStrong,
          }
        : several
        ? l.aicCardApproveN(_chosen.length)
        : p.canRemember
        ? l.aicCardApproveOnce
        : p.tier == AiApprovalCardTier.externalWrite
        ? l.aicCardApproveSend
        : l.aicCardApprove;
    Widget button(String label, VoidCallback? onTap, {int flex = 10, _Btn look = _Btn.plain, IconData? lead}) {
      final ink = switch (look) {
        _Btn.plain => c.text,
        _Btn.link => c.inkBlue,
        _ => _white,
      };
      return Expanded(
        flex: flex,
        child: GestureDetector(
          behavior: HitTestBehavior.opaque,
          onTap: _busy ? null : onTap,
          child: Container(
            height: 40,
            foregroundDecoration: onTap == null
                ? BoxDecoration(borderRadius: BorderRadius.circular(12), color: c.glass2.withValues(alpha: .55))
                : null,
            alignment: Alignment.center,
            decoration: BoxDecoration(
              borderRadius: BorderRadius.circular(12),
              color: switch (look) {
                _Btn.danger => c.btnDangerBg,
                _Btn.pri => null,
                _ => c.fill,
              },
              gradient: look == _Btn.pri
                  ? LinearGradient(
                      colors: [c.btnPriBg, c.btnPriActive],
                      begin: Alignment.topCenter,
                      end: Alignment.bottomCenter,
                    )
                  : null,
            ),
            child: Row(
              mainAxisSize: MainAxisSize.min,
              children: [
                if (lead != null) ...[Icon(lead, size: 15, color: ink), const SizedBox(width: 6)],
                Flexible(
                  child: Text(
                    label,
                    maxLines: 1,
                    overflow: TextOverflow.ellipsis,
                    style: TextStyle(fontSize: 14, fontWeight: FontWeight.w600, color: ink),
                  ),
                ),
              ],
            ),
          ),
        ),
      );
    }

    Widget line(IconData i, String text, Color ink, {bool bold = false}) => Padding(
      padding: const EdgeInsets.only(top: 8),
      child: Row(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Padding(
            padding: const EdgeInsets.only(top: 2),
            child: Icon(i, size: 13, color: ink),
          ),
          const SizedBox(width: 6),
          Expanded(
            child: Text(
              text,
              style: TextStyle(fontSize: 12.5, color: ink, fontWeight: bold ? FontWeight.w700 : FontWeight.w400),
            ),
          ),
        ],
      ),
    );

    Widget fields(List<AiCardField> xs) => Table(
      columnWidths: const {0: IntrinsicColumnWidth(), 1: FlexColumnWidth()},
      children: [
        for (final f in xs)
          TableRow(
            children: [
              Padding(
                padding: const EdgeInsets.only(right: 12, bottom: 6),
                child: Text(f.label, style: TextStyle(fontSize: 13, color: c.text3, height: 1.45)),
              ),
              Padding(
                padding: const EdgeInsets.only(bottom: 6),
                child: Text(f.value, style: TextStyle(fontSize: 13.5, color: c.text, height: 1.45)),
              ),
            ],
          ),
      ],
    );

    Widget item(AiCardItem x) {
      final on = !_skip.contains(x.id);
      return GestureDetector(
        behavior: HitTestBehavior.opaque,
        onTap: _busy || !p.mobileAllowed ? null : () => setState(() => on ? _skip.add(x.id) : _skip.remove(x.id)),
        child: Container(
          constraints: const BoxConstraints(minHeight: CcSize.mTouch),
          padding: const EdgeInsets.symmetric(vertical: 10),
          decoration: BoxDecoration(
            border: Border(top: BorderSide(color: c.hair)),
          ),
          child: Row(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              CcCheckMark(on: on),
              const SizedBox(width: 10),
              Expanded(
                child: Opacity(
                  opacity: on ? 1 : .5,
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.stretch,
                    children: [
                      Text(
                        x.description,
                        style: TextStyle(fontSize: 14.5, fontWeight: FontWeight.w600, color: c.text, height: 1.4),
                      ),
                      if (on && x.fields.isNotEmpty) ...[const SizedBox(height: 4), fields(x.fields)],
                      if (on && x.strongAuth)
                        Text(
                          l.aicCardStrongItem,
                          style: TextStyle(fontSize: 12, fontWeight: FontWeight.w600, color: c.inkRed),
                        ),
                    ],
                  ),
                ),
              ),
            ],
          ),
        ),
      );
    }

    final items = _all ? p.items : p.items.take(_shown).toList();

    return Container(
      padding: const EdgeInsets.fromLTRB(14, 12, 14, 12),
      decoration: BoxDecoration(
        color: c.glass2,
        borderRadius: BorderRadius.circular(20),
        border: Border.all(
          width: tainted || strong ? 1.5 : 1,
          color: tainted
              ? tint(c.orange, .55)
              : strong
              ? tint(c.red, .45)
              : c.stroke,
        ),
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          Row(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Container(
                width: 24,
                height: 24,
                alignment: Alignment.center,
                decoration: BoxDecoration(color: box, borderRadius: BorderRadius.circular(7)),
                child: Icon(icon, size: 14, color: _white),
              ),
              const SizedBox(width: 9),
              Expanded(
                child: Text(
                  several ? l.aicCardTitleN(p.items.length) : p.description,
                  style: TextStyle(fontSize: 15.5, fontWeight: FontWeight.w700, color: c.text, height: 1.4),
                ),
              ),
              const SizedBox(width: 8),
              Padding(
                padding: const EdgeInsets.only(top: 3),
                child: Text(
                  p.mobileAllowed ? valid : shortTime(p.createdAt, l, DateTime.now()),
                  style: TextStyle(fontSize: 11.5, color: c.text3),
                ),
              ),
            ],
          ),
          if (tainted)
            Container(
              margin: const EdgeInsets.only(top: 10),
              padding: const EdgeInsets.fromLTRB(12, 10, 12, 10),
              decoration: BoxDecoration(color: tint(c.orange, .12), borderRadius: BorderRadius.circular(12)),
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Row(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      Padding(
                        padding: const EdgeInsets.only(top: 1),
                        child: Icon(CupertinoIcons.exclamationmark_triangle, size: 14, color: c.inkOrange),
                      ),
                      const SizedBox(width: 6),
                      Expanded(
                        child: Text(
                          l.aicCardTaint,
                          style: TextStyle(fontSize: 13, fontWeight: FontWeight.w700, color: c.inkOrange),
                        ),
                      ),
                    ],
                  ),
                  const SizedBox(height: 4),
                  Text(
                    l.aicCardTaintRead(p.taintSources.map((s) => _taint(l, s.json ?? '')).join(l.rtDot)),
                    style: TextStyle(fontSize: 12.5, color: c.text2, height: 1.45),
                  ),
                ],
              ),
            ),
          if (p.total case final n?)
            line(CupertinoIcons.exclamationmark_triangle, l.aicCardTotal(n), c.inkOrange, bold: true),
          if (several) ...[
            Padding(
              padding: const EdgeInsets.only(top: 8, bottom: 8),
              child: Text(l.aicCardItems, style: TextStyle(fontSize: 12, color: c.text3, height: 1.45)),
            ),
            for (final x in items) item(x),
            if (items.length < p.items.length)
              GestureDetector(
                behavior: HitTestBehavior.opaque,
                onTap: () => setState(() => _all = true),
                child: Container(
                  height: CcSize.mTouch,
                  alignment: Alignment.centerLeft,
                  decoration: BoxDecoration(
                    border: Border(top: BorderSide(color: c.hair)),
                  ),
                  child: Text(
                    l.aicCardMoreItems(p.items.length - items.length),
                    style: TextStyle(fontSize: 13, fontWeight: FontWeight.w600, color: c.inkBlue),
                  ),
                ),
              ),
          ] else if (p.fields.isNotEmpty)
            Padding(padding: const EdgeInsets.only(top: 10), child: fields(p.fields)),
          if (strong && p.mobileAllowed) line(CupertinoIcons.lock, l.mAicCardStrong, c.inkRed, bold: true),
          if (p.reviewFailed) line(CupertinoIcons.checkmark_shield, l.aicCardReviewFailed, c.text2),
          if (p.rationale case final why? when why.isNotEmpty)
            line(CupertinoIcons.sparkles, l.aicCardWhy(why), c.text3),
          if (p.unexamined) line(CupertinoIcons.exclamationmark_circle, l.aicCardUnexamined, c.text3),
          if (!p.mobileAllowed)
            Container(
              margin: const EdgeInsets.only(top: 10),
              padding: const EdgeInsets.fromLTRB(12, 10, 12, 10),
              decoration: BoxDecoration(color: c.fill, borderRadius: BorderRadius.circular(12)),
              child: Row(
                children: [
                  Icon(CupertinoIcons.desktopcomputer, size: 14, color: c.text2),
                  const SizedBox(width: 8),
                  Expanded(
                    child: Text(l.mAicCardPc, style: TextStyle(fontSize: 13, color: c.text2)),
                  ),
                ],
              ),
            ),
          const SizedBox(height: 12),
          Row(
            children: [
              button(l.aicCardDeny, () => unawaited(_run(() => _decide(false)))),
              const SizedBox(width: 8),
              if (!p.mobileAllowed)
                button(l.mAicCardRemindPc, () => unawaited(_run(_remind, ok: true)), look: _Btn.link)
              else ...[
                if (p.canRemember) ...[
                  button(l.aicCardRemember, () => unawaited(_run(() => _decide(true, remember: true)))),
                  const SizedBox(width: 8),
                ],
                button(
                  approveLabel,
                  several && _chosen.isEmpty ? null : () => unawaited(_run(() => _decide(true))),
                  flex: 14,
                  look: strong ? _Btn.danger : _Btn.pri,
                  lead: strong ? CupertinoIcons.person : null,
                ),
              ],
            ],
          ),
          if (_note case final note?)
            Padding(
              padding: const EdgeInsets.only(top: 8),
              child: Text(note, style: TextStyle(fontSize: 12.5, color: _noteOk ? c.inkGreen : c.inkOrange)),
            ),
          if (p.canRemember && p.mobileAllowed)
            Padding(
              padding: const EdgeInsets.only(top: 8),
              child: Text(l.aicCardRememberNote, style: TextStyle(fontSize: 11.5, color: c.text3, height: 1.45)),
            ),
        ],
      ),
    );
  }
}

String _taint(L l, String s) => switch (s) {
  'ticket' => l.aicTaintTicket,
  'web' => l.aicTaintWeb,
  'executor_output' => l.aicTaintExecutorOutput,
  'files' => l.aicTaintFiles,
  'plugin' => l.aicTaintPlugin,
  'memory' => l.aicTaintMemory,
  'history' => l.aicTaintHistory,
  _ => s,
};

/// 「这张卡已作废 / 已过期」: the card was voided or ran out before the answer came; why, and that nothing was done.
Future<void> showAicGone(BuildContext context, AiApprovalOutcome out) {
  final l = L.of(context);
  final expired = out.status == AiApprovalOutcomeStatus.expired;
  final why = expired
      ? l.aicVoidExpired
      : switch (out.voidReason) {
          'interjected' => l.aicVoidInterjected,
          'stopped' => l.aicVoidStopped,
          _ => l.aicVoidOther,
        };
  return showCupertinoModalPopup<void>(
    context: context,
    builder: (sheet) {
      final c = sheet.cc;
      return CcSheet(
        children: [
          const SizedBox(height: 6),
          Center(
            child: Container(
              width: 56,
              height: 56,
              alignment: Alignment.center,
              decoration: BoxDecoration(color: c.fill, borderRadius: BorderRadius.circular(16)),
              child: Icon(expired ? CupertinoIcons.clock : CupertinoIcons.xmark, size: 26, color: c.text2),
            ),
          ),
          const SizedBox(height: 14),
          Text(
            expired ? l.mAicVoidExpired : l.mAicVoidTitle,
            textAlign: TextAlign.center,
            style: TextStyle(fontSize: 18, fontWeight: FontWeight.w700, color: c.text),
          ),
          const SizedBox(height: 8),
          Text(
            l.mAicVoidBody(why),
            textAlign: TextAlign.center,
            style: TextStyle(fontSize: 14.5, color: c.text2, height: 1.55),
          ),
          const SizedBox(height: 18),
          GestureDetector(
            onTap: () => Navigator.of(sheet).pop(),
            child: Container(
              height: CcSize.mBtnH,
              alignment: Alignment.center,
              decoration: BoxDecoration(color: c.fill, borderRadius: BorderRadius.circular(14)),
              child: Text(
                l.mAicVoidOk,
                style: TextStyle(fontSize: 16, fontWeight: FontWeight.w600, color: c.text),
              ),
            ),
          ),
        ],
      );
    },
  );
}

/// An answered, expired or voided card folded into one line of the conversation (PC AiSettledRow): 已确认 /
/// 已在手机上确认 / 已用登录钥匙确认 / 已取消 / 已过期 / 已作废, what, and who and when · what came of it (a voided one says why not).
class AicSettledRow extends StatelessWidget {
  const AicSettledRow(this.card, {super.key});
  final AiSettledCard card;

  @override
  Widget build(BuildContext context) {
    final l = L.of(context);
    final c = context.cc;
    final x = card;
    final ok = x.status == AiSettledCardStatus.approved;
    final state = ok && x.decidedVia == AiSettledCardDecidedVia.mobile
        ? l.aicSettledMobile
        : ok && x.decidedVia == AiSettledCardDecidedVia.sdk
        ? l.aicSettledSdk
        : switch (x.status) {
            AiSettledCardStatus.approved => l.aicSettledApproved,
            AiSettledCardStatus.denied => l.aicSettledDenied,
            AiSettledCardStatus.expired => l.aicSettledExpired,
            _ => l.aicSettledVoided,
          };
    final tail = switch (x.status) {
      AiSettledCardStatus.voided => l.aicSettledNotDone(switch (x.voidReason) {
        'interjected' => l.aicVoidInterjected,
        'stopped' => l.aicVoidStopped,
        _ => l.aicVoidOther,
      }),
      AiSettledCardStatus.expired => l.aicSettledNotDone(l.aicVoidExpired),
      AiSettledCardStatus.denied => null,
      _ => switch (x.outcome) {
        AiSettledCardOutcome.succeeded => l.aicSettledOutcomeSucceeded,
        AiSettledCardOutcome.failed => l.aicSettledOutcomeFailed,
        AiSettledCardOutcome.inDoubt => l.aicSettledOutcomeInDoubt,
        AiSettledCardOutcome.working => l.aicSettledOutcomeWorking,
        _ => l.aicSettledOutcomePending,
      },
    };
    final gone = x.status == AiSettledCardStatus.voided || x.status == AiSettledCardStatus.expired;
    final result = [if (!gone) shortTime(x.at, l, DateTime.now()), ?tail].join(l.rtDot);
    final ink = ok ? c.inkGreen : c.text3;
    return Container(
      padding: const EdgeInsets.fromLTRB(14, 10, 14, 10),
      decoration: BoxDecoration(color: c.fill, borderRadius: BorderRadius.circular(14)),
      child: Row(
        children: [
          Icon(
            ok
                ? CupertinoIcons.checkmark_alt
                : x.status == AiSettledCardStatus.expired
                ? CupertinoIcons.clock
                : CupertinoIcons.xmark,
            size: 13,
            color: ink,
          ),
          const SizedBox(width: 4),
          Text(
            state,
            style: TextStyle(fontSize: 13, fontWeight: FontWeight.w600, color: ok ? c.inkGreen : c.text2),
          ),
          const SizedBox(width: 10),
          Expanded(
            child: Text(
              x.description,
              maxLines: 1,
              overflow: TextOverflow.ellipsis,
              style: TextStyle(fontSize: 14, fontWeight: FontWeight.w700, color: c.text),
            ),
          ),
          const SizedBox(width: 8),
          Text(result, style: TextStyle(fontSize: 12, color: c.text3)),
        ],
      ),
    );
  }
}

/// What to say after answering a card; null when the answer counted (the computer's decidedNote).
String? decidedNote(AiApprovalOutcome out, L l) {
  final by = out.decidedByName;
  return switch (out.status) {
    AiApprovalOutcomeStatus.done => null,
    _ when by != null => l.aicCardBy(by),
    AiApprovalOutcomeStatus.approved => l.aicCardGoneApproved,
    AiApprovalOutcomeStatus.denied => l.aicCardGoneDenied,
    AiApprovalOutcomeStatus.expired => l.aicCardGoneExpired,
    AiApprovalOutcomeStatus.voided => l.aicCardGoneVoided,
    AiApprovalOutcomeStatus.notAllowed => l.aicCardGoneNotAllowed,
    _ => l.aicCardGoneOther,
  };
}

/// 「做了一步」的说法（PC ai-cards.tsx aic.tool.*）
String aicToolLabel(L l, String name, {String? about, String? did}) => switch (name) {
  _ when did != null => did,
  _ when about != null => l.aicToolSaw(about),
  'view_attachment' => l.aicToolViewAttachment,
  'search_logs' => l.aicToolSearchLogs,
  'find_tickets' => l.aicToolFindTickets,
  'read_ticket' => l.aicToolReadTicket,
  'list_releases' => l.aicToolListReleases,
  'intake_status' => l.aicToolIntakeStatus,
  'find_attention' => l.aicToolFindAttention,
  'post_result' => l.aicToolPostResult,
  'send_back' => l.aicToolSendBack,
  'tell_bot' => l.aicToolTellBot,
  'find_action' => l.aicToolFindAction,
  'do_action' => l.aicToolDoAction,
  'search_history' => l.aicToolSearchHistory,
  'start_topic' => l.aicToolStartTopic,
  'computer_run' => l.aicToolComputerRun,
  'computer_output' => l.aicToolComputerOutput,
  'computer_stop' => l.aicToolComputerStop,
  'computer_read_file' => l.aicToolComputerReadFile,
  'computer_list_files' => l.aicToolComputerListFiles,
  'computer_search' => l.aicToolComputerSearch,
  'computer_write_file' => l.aicToolComputerWriteFile,
  'computer_edit_file' => l.aicToolComputerEditFile,
  'computer_browser_open' => l.aicToolComputerBrowserOpen,
  'computer_browser_look' => l.aicToolComputerBrowserLook,
  'computer_browser_act' => l.aicToolComputerBrowserAct,
  _ => l.aicToolOther,
};

/// Under an answer: which of the caller's words it answers (重答, versions); only under the last part of one answer.
Map<int, AiItem?> _answerEnds(List<AiItem> items) {
  final out = <int, AiItem?>{};
  AiItem? user;
  AiItem? last;
  void close() {
    if (last != null) out[last!.id] = user;
    last = null;
  }

  for (final x in items) {
    switch (x.kind) {
      case AiItemKind.user:
        close();
        user = x;
      case AiItemKind.assistant:
        last = x;
      case AiItemKind.segment:
        close();
        user = null;
      default:
    }
  }
  close();
  return out;
}

/// One session's conversation, newest at the bottom; it scrolls up for what came before.
class AicFeed extends ConsumerStatefulWidget {
  const AicFeed({
    super.key,
    required this.sessionId,
    this.hello = false,
    this.bottom = 0,
    this.task,
    this.taskResult,
    this.head,
    this.tail,
    this.onUnbuilt,
    this.project,
    this.at,
    this.onAt,
  });
  final String sessionId;

  /// 这是哪个项目的对话
  final String? project;

  /// 停在说哪件事的那句；停好了（或者没说过，停在最后）叫一声 [onAt]
  final WorkAt? at;
  final VoidCallback? onAt;

  /// the main conversation: a routine's result card opens a ticket the way the page does
  final VoidCallback? onUnbuilt;

  /// a task's conversation (AC6-7d): tool calls fold into what it did, questions and the stop get their cards
  final AiTaskSummary? task;

  /// a task's last verdict: whether what it changed is committed goes by it
  final AiTaskResult? taskResult;

  /// under the conversation, before the running answer: a task's result card
  final Widget? tail;

  /// 对话最上面：做到哪一步、拆出去的几件
  final Widget? head;

  /// the main conversation: an empty one says who the AI colleague is
  final bool hello;

  /// room left under the last item (the input and the tab bar over it)
  final double bottom;

  @override
  ConsumerState<AicFeed> createState() => _AicFeedState();
}

class _AicFeedState extends ConsumerState<AicFeed> {
  String? _error;

  final _scroll = ScrollController();

  /// 要停在的那一条
  final _here = GlobalKey();
  var _seeking = false;

  AiSessionNotifier get _n => ref.read(aiSessionProvider(widget.sessionId).notifier);

  @override
  void dispose() {
    _scroll.dispose();
    super.dispose();
  }

  /// 列表只搭看得见的几条：一屏一屏往上翻，翻到那条为止
  Future<void> _seek(bool said) async {
    if (_seeking) return;
    _seeking = true;
    try {
      await WidgetsBinding.instance.endOfFrame;
      for (var i = 0; said && i < 60 && mounted && _scroll.hasClients && _here.currentContext == null; i++) {
        final p = _scroll.position;
        if (p.pixels >= p.maxScrollExtent) break;
        _scroll.jumpTo((p.pixels + p.viewportDimension * .8).clamp(0, p.maxScrollExtent));
        await WidgetsBinding.instance.endOfFrame;
      }
      final to = _here.currentContext;
      if (to != null && to.mounted) await Scrollable.ensureVisible(to, alignment: .4);
    } finally {
      _seeking = false;
      if (mounted) widget.onAt?.call();
    }
  }

  void _toTicket(String id) {
    final onUnbuilt = widget.onUnbuilt ?? () {};
    unawaited(
      openWork(
        context,
        WorkRef(type: WorkRefType.ticket, id: id),
        project: widget.project,
        onUnbuilt: onUnbuilt,
      ),
    );
  }

  void _toTask(String session) =>
      unawaited(openTaskSession(context, session, project: widget.project, onUnbuilt: widget.onUnbuilt ?? () {}));

  Future<void> _run(Future<void> Function() fn) async {
    final l = L.of(context);
    setState(() => _error = null);
    try {
      await fn();
    } on Object catch (e) {
      if (mounted) setState(() => _error = aicError(l, e));
    }
  }

  @override
  Widget build(BuildContext context) {
    final l = L.of(context);
    final c = context.cc;
    final v = ref.watch(aiSessionProvider(widget.sessionId));
    final d = v.detail;
    final items = d?.items ?? const <AiItem>[];
    final ends = _answerEnds(items);
    final opened = {
      for (final s in ref.watch(aiSessionsProvider).value ?? const <AiSessionSummary>[])
        if (s.task != null) s.id: s,
    };
    final at = widget.at;
    final here = at == null ? null : items.where((x) => _about(x, at, opened)).lastOrNull?.id;
    if (at != null && d != null) unawaited(_seek(here != null));
    final now = DateTime.now();
    final running = v.running;
    final waits = ref.watch(aiWaitsProvider(widget.sessionId)).value?.isNotEmpty ?? false;
    final small = TextStyle(fontSize: 12, color: c.text3);
    // 说一句「撤回」撤掉的，写在它自己那一条上
    final undid = {for (final x in items) ...?x.undid};
    final taken = ref.watch(takenBackProvider(widget.sessionId));
    Widget act(IconData icon, String label, VoidCallback? onTap) => GestureDetector(
      behavior: HitTestBehavior.opaque,
      onTap: onTap,
      child: Padding(
        padding: const EdgeInsets.symmetric(vertical: 6),
        child: Row(
          mainAxisSize: MainAxisSize.min,
          children: [
            Icon(icon, size: 12, color: onTap == null ? tint(c.text3, .5) : c.text3),
            const SizedBox(width: 4),
            Text(label, style: small.copyWith(color: onTap == null ? tint(c.text3, .5) : c.text3)),
          ],
        ),
      ),
    );
    Widget divider(String text, {VoidCallback? onTap}) => GestureDetector(
      onTap: onTap,
      child: Row(
        children: [
          Expanded(child: Container(height: 1, color: c.hair)),
          const SizedBox(width: 10),
          Flexible(
            flex: 4,
            child: Text(
              text,
              textAlign: TextAlign.center,
              style: TextStyle(fontSize: 11.5, color: c.text3),
            ),
          ),
          const SizedBox(width: 10),
          Expanded(child: Container(height: 1, color: c.hair)),
        ],
      ),
    );
    final say = TextStyle(fontSize: 14.5, color: c.text, height: 1.6);
    // cards answered since midnight, each folded into one line where it was answered (PC ai-colleague.tsx)
    // and in the main conversation the routines' results (AC7b), each where it was planned; what a card's button
    // leaves to the AI is said in this conversation, so the tool runs as the one who pressed it
    final night = widget.hello ? lastNight(ref.watch(ticketsProvider).value ?? const [], now) : null;
    final offers = widget.hello ? ref.watch(mainOffersProvider) : const <AiOffer>[];
    final later = <(DateTime, Widget)>[
      if (night != null)
        (night.at, AicNightBlock(night, key: const ValueKey('night'), onUnbuilt: widget.onUnbuilt ?? () {})),
      for (final x in [...?ref.watch(aiSessionGuardProvider(widget.sessionId)).value?.settled])
        (DateTime.parse(x.at), AicSettledRow(x, key: ValueKey('s${x.id}'))),
      if (widget.hello)
        for (final x in ref.watch(aiRoutineResultsProvider).value ?? const <AiRoutineResultItem>[])
          (
            x.plannedAt,
            AicRoutineResultBlock(
              x,
              key: ValueKey('r${x.id}'),
              onUnbuilt: widget.onUnbuilt ?? () {},
              ask: (text, r) => ref.read(aiSessionProvider(widget.sessionId).notifier).send(text, refs: [r]),
            ),
          ),
      for (final o in offers)
        (
          offerOf(o).at,
          AicOffer(o, key: ValueKey('o${offerOf(o)}'), onDone: () => ref.read(answeredOffersProvider.notifier).add(o)),
        ),
    ]..sort((a, b) => a.$1.compareTo(b.$1));
    List<Widget> settledUntil(String? at, {bool all = false}) {
      if (at == null && !all) return const [];
      final until = at == null ? null : DateTime.parse(at);
      final out = <Widget>[];
      while (later.isNotEmpty && (until == null || !later.first.$1.isAfter(until))) {
        out.add(later.removeAt(0).$2);
      }
      return out;
    }

    // a correction's card says who speaks when nothing in this turn did before; the words after it need not again
    final leadsTaught = <int>{};
    final underTaught = <int>{};
    AiItem? taught;
    var spoke = false;
    for (final x in items) {
      if (x.kind == AiItemKind.user) {
        taught = null;
        spoke = false;
      } else if (x.kind == AiItemKind.assistant) {
        if (taught != null) underTaught.add(x.id);
        spoke = true;
      } else if (x.taught != null) {
        if (!spoke) leadsTaught.add(x.id);
        taught = x;
        spoke = true;
      }
    }
    // it asked in passing why, after changing one ticket only: 「就这一张」 answers that (ai-colleague.tsx askedWhy)
    final last = items.lastOrNull;
    final askedWhy =
        !running &&
            last?.kind == AiItemKind.assistant &&
            RegExp('[?？]').hasMatch(last!.text) &&
            onlyThisOne(taught?.taught)
        ? last
        : null;

    // why it stopped, and what was left undone
    String ended(End e) => [
      aicEndReason(l, e),
      if (e.calls.where((k) => k.outcome == AiCallOutcome.notRun).length case final n when n > 0) l.aicEndNotRun(n),
      if (e.calls.where((k) => k.outcome == AiCallOutcome.inDoubt).length case final n when n > 0) l.aicEndInDoubt(n),
    ].join(' · ');

    Widget one(AiItem x) => switch (x.kind) {
      AiItemKind.material => const SizedBox.shrink(),
      // how far the things opened here are (docs/10 §17.13 第 13 条)
      AiItemKind.report => AicReportCard(x.report, project: widget.project, onUnbuilt: widget.onUnbuilt ?? () {}),
      AiItemKind.segment => divider(x.text),
      AiItemKind.compaction => divider(
        l.aicCompacted(x.covered ?? 0),
        onTap: d!.hasMore ? () => unawaited(_run(_n.older)) : null,
      ),
      AiItemKind.user => Column(
        crossAxisAlignment: CrossAxisAlignment.end,
        children: [
          if (x.handedFrom case final from?)
            Padding(
              padding: const EdgeInsets.only(bottom: 4),
              child: Text(switch (from.kind) {
                AiHandedFromKind.project => l.handoffFromProject(from.name ?? ''),
                AiHandedFromKind.outside => l.mGlOutside,
                _ => l.handoffFromHome,
              }, style: small),
            ),
          for (final r in x.refs ?? const <AiRef>[]) ...[AicRefQuote(r), const SizedBox(height: 6)],
          AicBubble(x.text, masked: x.masked ?? false),
        ],
      ),
      // what was handed over: its state, not what the AI did (第 43 条)
      AiItemKind.tool when x.requestId != null => RequestCard(id: x.requestId!, onTask: _toTask, onTicket: _toTicket),
      AiItemKind.tool when x.handoff != null => AicHandoff(x.handoff!, onUnbuilt: widget.onUnbuilt ?? () {}),
      // corrected once (第 21 条): what was done about it, each line to be undone
      AiItemKind.tool when x.taught != null && widget.task == null => Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          if (leadsTaught.contains(x.id)) ...[
            AicLine([l.aicWho, if (x.at != null) shortTime(x.at!, l, now)].join(' · ')),
            const SizedBox(height: 10),
          ],
          AicTaught(
            key: ValueKey('t${x.id}'),
            item: x,
            taught: x.taught!,
            sessionId: widget.sessionId,
            // nobody has said anything since
            onAlways: running || items.any((y) => y.id > x.id && y.kind == AiItemKind.user)
                ? null
                : () => unawaited(_run(() => _n.send(l.teachAlways))),
          ),
        ],
      ),
      AiItemKind.tool when x.logLookup != null => LookupRow(x.logLookup!, goesOn: widget.task != null),
      AiItemKind.tool when x.open != null && (x.tool?.outcome ?? AiCallOutcome.done) == AiCallOutcome.done =>
        AicOpenRow(
          name: x.open!.name,
          onOpen: openAt(context, ref, x.open!, onUnbuilt: widget.onUnbuilt ?? () {}),
        ),
      // a task it opened: how far it is
      AiItemKind.tool when widget.task == null && opened[x.taskSessionId]?.task != null => AicTaskLine(
        title: opened[x.taskSessionId]!.title,
        task: opened[x.taskSessionId]!.task!,
        onOpen: () => _toTask(x.taskSessionId!),
      ),
      AiItemKind.tool => AicToolRow(
        x.tool,
        undo: x.undo == null
            ? null
            : x.undo!.done || undid.contains(x.undo!.run)
            ? DidItemState.undone
            : taken[x.undo!.run] ?? DidItemState.can,
        onUndo: () => _run(() => ref.read(takenBackProvider(widget.sessionId).notifier).undo([x.undo!.run])),
      ),
      AiItemKind.turnEnd
          when const {
            AiTurnEndReason.modelError,
            AiTurnEndReason.tooManyChanges,
            AiTurnEndReason.readOnly,
            AiTurnEndReason.monthUsedUp,
            AiTurnEndReason.dayUsedUp,
          }.contains(x.end?.reason) =>
        Container(
          padding: const EdgeInsets.symmetric(horizontal: 13, vertical: 11),
          decoration: BoxDecoration(color: c.orange.withValues(alpha: 0.11), borderRadius: BorderRadius.circular(14)),
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              Row(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Padding(
                    padding: const EdgeInsets.only(top: 3),
                    child: Icon(CupertinoIcons.exclamationmark_triangle, size: 14, color: c.inkOrange),
                  ),
                  const SizedBox(width: 8),
                  Expanded(
                    child: Text(ended(x.end!), style: TextStyle(fontSize: 14, height: 1.5, color: c.inkOrange)),
                  ),
                ],
              ),
              if (x.end!.reason == AiTurnEndReason.tooManyChanges && !running && x.id == items.last.id) ...[
                const SizedBox(height: 10),
                CcPrimaryButton(
                  label: l.aicEndGoOn,
                  secondary: true,
                  onPressed: () => unawaited(_run(() => _n.send(l.aicEndGoOn))),
                ),
              ],
            ],
          ),
        ),
      AiItemKind.turnEnd when x.end != null => Row(
        children: [
          Icon(CupertinoIcons.exclamationmark_triangle, size: 12, color: c.inkOrange),
          const SizedBox(width: 6),
          Expanded(
            child: Text(ended(x.end!), style: small.copyWith(color: c.inkOrange)),
          ),
        ],
      ),
      AiItemKind.assistant => Builder(
        builder: (_) {
          final u = ends[x.id];
          final ver = u?.versions;
          final readOnly = u?.readOnly ?? false;
          return Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              // under what it did about a correction, who speaks is said above that already
              if (!(underTaught.contains(x.id) && ver == null)) ...[
                AicLine(
                  [
                    l.aicWho,
                    if (x.at != null) shortTime(x.at!, l, now),
                    if (ver != null) l.aicVersion(ver.at),
                  ].join(' · '),
                ),
                const SizedBox(height: 8),
              ],
              Text.rich(
                TextSpan(
                  children: [
                    ...aiTextSpans(x.text),
                    if (x.aborted ?? false)
                      TextSpan(
                        text: ' ${l.aicAborted}',
                        style: TextStyle(color: c.text3),
                      ),
                  ],
                ),
                style: say,
              ),
              if (x.backup ?? false)
                Padding(
                  padding: const EdgeInsets.only(top: 6),
                  child: Row(
                    children: [
                      Icon(CupertinoIcons.refresh, size: 12, color: c.text3),
                      const SizedBox(width: 6),
                      Expanded(child: Text(l.aicBackup, style: small)),
                    ],
                  ),
                ),
              if (identical(x, askedWhy))
                Padding(
                  padding: const EdgeInsets.only(top: 8),
                  child: AicSayChip(l.teachJustThis, onTap: () => unawaited(_run(() => _n.send(l.teachJustThis)))),
                ),
              if (u != null)
                Wrap(
                  spacing: 12,
                  crossAxisAlignment: WrapCrossAlignment.center,
                  children: [
                    if (ver != null)
                      Row(
                        mainAxisSize: MainAxisSize.min,
                        children: [
                          act(
                            CupertinoIcons.chevron_left,
                            '',
                            running || ver.at <= 1
                                ? null
                                : () => unawaited(_run(() => _n.selectAttempt(u.id, ver.at - 1))),
                          ),
                          Text('${ver.at} / ${ver.of}', style: small),
                          act(
                            CupertinoIcons.chevron_right,
                            '',
                            running || ver.at >= ver.of
                                ? null
                                : () => unawaited(_run(() => _n.selectAttempt(u.id, ver.at + 1))),
                          ),
                        ],
                      ),
                    if (readOnly)
                      act(
                        CupertinoIcons.refresh,
                        l.aicActRegenerate,
                        running ? null : () => unawaited(_run(() => _n.regenerate(u.id))),
                      ),
                    if (!readOnly) Text(l.aicActNoRegenerate, style: small),
                  ],
                ),
            ],
          );
        },
      ),
      _ => const SizedBox.shrink(),
    };

    // a task: tool calls in a row fold into one block (what it read, changed and ran); the reported steps are in the
    // head; a question is a card, and the stop says how far it got (PC ai-colleague.tsx)
    final t = widget.task;
    final lastEnd = items.where((x) => x.kind == AiItemKind.turnEnd).lastOrNull;
    final body = <Widget>[];
    var tools = <AiItem>[];
    void flush() {
      if (tools.isEmpty) return;
      body.add(
        AicTaskDid(
          key: ValueKey('d${tools.first.id}'),
          items: tools,
          line: one,
          fate: aicChangeFate(t!, widget.taskResult, tools.last.at, l),
        ),
      );
      tools = [];
    }

    for (final (i, x) in items.indexed) {
      body.addAll(settledUntil(x.at));
      if (x.kind == AiItemKind.material) continue;
      if (t != null &&
          x.kind == AiItemKind.tool &&
          x.question == null &&
          x.requestId == null &&
          x.logLookup == null &&
          x.form == null) {
        if (x.steps == null) tools.add(x);
        continue;
      }
      flush();
      final draft = x.layoutDraft;
      if (draft != null) {
        body.add(
          CcGlass(
            padding: const EdgeInsets.all(14),
            // 改的是事项页：没有一整张能画的卡，写清改了哪几样
            child: draft.view.spec == null && draft.changes == null
                ? Text(l.errorLayoutDraftNotFound)
                : Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    spacing: 8,
                    children: [
                      Text(l.lyDraft, style: TextStyle(color: c.orange, fontSize: 12)),
                      Text(
                        draft.note,
                        style: TextStyle(color: c.text, fontWeight: FontWeight.w600),
                      ),
                      if (draft.changes case final changes?) ...[
                        for (final x in changes) Text(x, style: TextStyle(fontSize: 14, color: c.text2, height: 1.5)),
                        Text(l.ipDraftNote, style: small),
                      ] else ...[
                        UiLayout(view: draft.view),
                        Text(l.lyDraftSource, style: small),
                      ],
                      if (!draft.canSave) Text(l.errorLayoutForbidden, style: small),
                      if (draft.savedNo case final no?) Text(l.lyDraftSavedAs(no), style: small),
                      Row(
                        children: [
                          if (draft.changes == null)
                            Expanded(
                              child: CupertinoButton(
                                onPressed: !draft.canSave
                                    ? null
                                    : () => showCupertinoDialog<void>(
                                        context: context,
                                        builder: (context) => CupertinoAlertDialog(
                                          content: Text(l.lyDraftHint),
                                          actions: [
                                            CupertinoDialogAction(
                                              onPressed: () => Navigator.pop(context),
                                              child: Text(l.lyBack),
                                            ),
                                          ],
                                        ),
                                      ),
                                child: Text(l.lyDraftPc),
                              ),
                            ),
                          Expanded(
                            child: CupertinoButton.filled(
                              onPressed: !draft.canSave || draft.savedNo != null
                                  ? null
                                  : () => unawaited(
                                      _run(() async {
                                        await pressCard(
                                          context,
                                          ref,
                                          AiRef(kind: AiRefKind.cardAction, draftId: draft.draftId),
                                          ask: () async {},
                                          onUnbuilt: widget.onUnbuilt ?? () {},
                                        );
                                        await _n.refresh(x.id);
                                      }),
                                    ),
                              child: Text(draft.changes == null ? l.lySave : l.ipDraftUse),
                            ),
                          ),
                        ],
                      ),
                    ],
                  ),
          ),
        );
      } else if (x.form case final form?) {
        body.add(
          AicFormCard(
            form,
            onOpen: () => unawaited(
              _run(() async {
                // 存好了：重读这一条，卡就变成做完
                if (await openAccountForm(context, ref, form)) await _n.refresh(x.id);
              }),
            ),
          ),
        );
      } else if (x.kind == AiItemKind.brief && x.brief != null) {
        body.add(AicTaskBrief(x.brief!));
      } else if (t != null && x.question != null) {
        final answered = items.skip(i + 1).any((y) => y.kind == AiItemKind.user);
        body.add(
          AicTaskQuestion(
            item: x,
            state: answered
                ? AicQuestionState.answered
                : aiTaskStopped(t)
                ? AicQuestionState.voided
                : t.state == AiTaskStateT.asking
                ? AicQuestionState.live
                : AicQuestionState.answered,
            busy: running,
            onAnswer: (a) => unawaited(_run(() => _n.send(a))),
          ),
        );
      } else if (t?.state == AiTaskStateT.stopped &&
          identical(x, lastEnd) &&
          x.end?.reason == AiTurnEndReason.stopped) {
        body.add(AicTaskStopped(item: x, items: items.take(i).toList(), task: t!));
      } else if (running && identical(x, items.last) && (x.aborted ?? false) && x.text.isEmpty) {
        // it failed before a word and is answering again: nothing to say yet
      } else {
        body.add(x.id == here ? KeyedSubtree(key: _here, child: one(x)) : one(x));
        bool hidden(AiItem? y) => y?.logLookup != null && lookupHidden(y!.logLookup!);
        if (hidden(x) && !hidden(items.elementAtOrNull(i + 1))) body.add(const LookupHiddenNote());
      }
    }
    flush();

    final flow = <Widget>[
      if (v.failed && d == null) Text(l.aicFailed, style: TextStyle(fontSize: 13, color: c.text3)),
      if (d != null && d.hasMore && items.firstOrNull?.kind != AiItemKind.compaction)
        Center(
          child: CupertinoButton(
            padding: EdgeInsets.zero,
            minimumSize: const Size(0, CcSize.mTouch),
            onPressed: () => unawaited(_run(_n.older)),
            child: Text(l.aicOlder, style: TextStyle(fontSize: 12, color: c.inkBlue)),
          ),
        ),
      if (widget.hello && d != null && items.isEmpty && night == null && offers.isEmpty) ...[
        AicLine([l.aicWho, shortTime(d.session.createdAt, l, now)].join(' · ')),
        Text(l.mAicHello, style: say),
        const TeamTaughtRow(),
      ],
      ...body,
      ...settledUntil(null, all: true),
      ?widget.tail,
      if (running)
        Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            AicLine(l.aicAnswering),
            const SizedBox(height: 8),
            if (v.streaming?.text.isNotEmpty ?? false)
              Text.rich(
                TextSpan(children: aiTextSpans(v.streaming!.text)),
                style: v.streaming!.live ? say : say.copyWith(color: c.text3),
              )
            else
              AicThinking(waiting: v.turnWaiting, asking: d?.turn?.asking ?? false),
            if (v.streaming != null && !v.streaming!.live) ...[
              const SizedBox(height: 6),
              Row(
                children: [
                  CupertinoActivityIndicator(radius: 6, color: c.inkOrange),
                  const SizedBox(width: 6),
                  Text(
                    l.aicRetrying,
                    style: TextStyle(fontSize: 12, fontWeight: FontWeight.w600, color: c.inkOrange),
                  ),
                ],
              ),
            ],
          ],
        ),
      if (d != null && d.approvals.isNotEmpty)
        AicLine(d.approvals.length == 1 ? l.aicCardLine : l.aicCardLines(d.approvals.length)),
      for (final p in d?.approvals ?? const <AiApprovalCard>[])
        AicCard(key: ValueKey(p.id), card: p, sessionId: widget.sessionId),
      if (v.late case final by?)
        Container(
          padding: const EdgeInsets.symmetric(horizontal: 13, vertical: 11),
          decoration: BoxDecoration(color: c.blue.withValues(alpha: 0.11), borderRadius: BorderRadius.circular(14)),
          child: Row(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Padding(
                padding: const EdgeInsets.only(top: 3),
                child: Icon(CupertinoIcons.checkmark_alt, size: 14, color: c.inkBlue),
              ),
              const SizedBox(width: 8),
              Expanded(
                child: Text(l.aicCardBy(by), style: TextStyle(fontSize: 14, height: 1.5, color: c.inkBlue)),
              ),
            ],
          ),
        ),
      if (aicLineText(l, v.line) case final line? when d!.queued.every((q) => q.clientMsgId == null))
        Row(
          children: [
            Icon(CupertinoIcons.clock, size: 12, color: c.text3),
            const SizedBox(width: 6),
            Expanded(
              child: Text(line, style: TextStyle(fontSize: 12, color: c.text3)),
            ),
          ],
        ),
      for (final q in d?.queued ?? const <AiQueued>[])
        Column(
          crossAxisAlignment: CrossAxisAlignment.end,
          children: [
            AicBubble(q.text, dim: true, masked: q.masked ?? false),
            const SizedBox(height: 4),
            Text.rich(
              TextSpan(
                children: [
                  if (q.clientMsgId case final id?) ...[
                    TextSpan(
                      text: aicLineText(l, v.line) == null ? '${l.mAicQueuedLead} ' : '${aicLineText(l, v.line)} · ',
                    ),
                    WidgetSpan(
                      alignment: PlaceholderAlignment.middle,
                      child: GestureDetector(
                        onTap: () => unawaited(_run(() => _n.withdraw(id))),
                        child: Text(
                          l.aicWithdraw,
                          style: TextStyle(fontSize: 11, fontWeight: FontWeight.w600, color: c.inkBlue),
                        ),
                      ),
                    ),
                  ] else
                    TextSpan(text: l.aicQueuedRead),
                ],
              ),
              style: TextStyle(fontSize: 11, color: c.text3),
            ),
          ],
        ),
      for (final s in v.sent)
        if (!(d?.queued.any((q) => q.clientMsgId == s.clientMsgId) ?? false))
          Column(
            crossAxisAlignment: CrossAxisAlignment.end,
            children: [
              AicBubble(s.text, dim: true),
              const SizedBox(height: 4),
              Text(l.aicSending, style: TextStyle(fontSize: 11, color: c.text3)),
            ],
          ),
      if (_error != null) Text(_error!, style: TextStyle(fontSize: 12, color: c.inkRed)),
    ];
    // newest at the bottom: the list grows upwards from it
    return ShaderMask(
      blendMode: BlendMode.dstIn,
      shaderCallback: (r) => LinearGradient(
        begin: Alignment.topCenter,
        end: Alignment.bottomCenter,
        colors: const [Color(0x00000000), Color(0xFF000000)],
        stops: [4 / r.height, 24 / r.height],
      ).createShader(r),
      // 有 [head] 的从上往下读：话少的时候贴着上边
      child: Align(
        alignment: Alignment.topCenter,
        child: ListView.separated(
          controller: _scroll,
          reverse: true,
          shrinkWrap: widget.head != null,
          padding: EdgeInsets.fromLTRB(18, widget.head == null ? 24 : 8, 18, widget.bottom + (waits ? aicWaitH : 0)),
          itemCount: flow.length + (widget.head == null ? 0 : 1),
          separatorBuilder: (_, _) => const SizedBox(height: 10),
          itemBuilder: (_, i) => i == flow.length ? widget.head! : flow[flow.length - 1 - i],
        ),
      ),
    );
  }
}

/// How much of the feed the line of [AicWaits] takes while it is closed.
const aicWaitH = 42.0;

/// 输入框上面一行「在等 3 件事，都做完就告诉你」，右边「取消」；两条以上收成「在等 2 件」，点开列出来（ai-waits.tsx）
class AicWaits extends ConsumerStatefulWidget {
  const AicWaits(this.sessionId, {super.key});
  final String sessionId;

  @override
  ConsumerState<AicWaits> createState() => _AicWaitsState();
}

class _AicWaitsState extends ConsumerState<AicWaits> {
  var _open = false;
  var _busy = false;
  String? _error;

  Future<void> _cancel(String id) async {
    final l = L.of(context);
    final ws = ref.read(authProvider).workspaceId;
    if (_busy || ws == null) return;
    setState(() {
      _busy = true;
      _error = null;
    });
    try {
      await ref.read(apiProvider).ai.deleteWorkspacesAiWaitsById(ws: ws, id: id);
    } on Object catch (e) {
      if (mounted) setState(() => _error = aicError(l, ApiFailure.from(e)));
    }
    if (!mounted) return;
    ref.invalidate(aiWaitsProvider(widget.sessionId));
    setState(() => _busy = false);
  }

  @override
  Widget build(BuildContext context) {
    final l = L.of(context);
    final c = context.cc;
    final items = ref.watch(aiWaitsProvider(widget.sessionId)).value ?? const <AiWait>[];
    if (items.isEmpty) return const SizedBox.shrink();
    final small = TextStyle(fontSize: 12, color: c.text2);
    String text(AiWait w) => switch (w.until) {
      null => l.aiWaitTime(aicDayTime(w.dueAt, l)),
      AiWaitUntilT.approved => l.aiWaitApproved(w.count),
      AiWaitUntilT.usable => l.aiWaitUsable(w.count),
      _ => l.aiWaitReady(w.count),
    };
    Widget line(List<Widget> children, {VoidCallback? onTap}) => GestureDetector(
      behavior: HitTestBehavior.opaque,
      onTap: onTap,
      child: SizedBox(
        height: 34,
        child: Row(
          children: [
            Icon(CupertinoIcons.clock, size: 12, color: c.text3),
            const SizedBox(width: 6),
            ...children,
          ],
        ),
      ),
    );
    final many = items.length > 1;
    return Padding(
      padding: const EdgeInsets.only(bottom: 8),
      child: CcGlass(
        overlay: true,
        radius: 14,
        padding: const EdgeInsets.symmetric(horizontal: 12),
        child: Column(
          mainAxisSize: MainAxisSize.min,
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            if (many)
              line([Text(l.aiWaitMany(items.length), style: small)], onTap: () => setState(() => _open = !_open)),
            if (!many || _open)
              for (final w in items)
                line([
                  Expanded(
                    child: Text.rich(
                      TextSpan(
                        text: text(w),
                        style: small,
                        children: [
                          TextSpan(
                            text: '  ${w.next}',
                            style: TextStyle(color: c.text3),
                          ),
                        ],
                      ),
                      maxLines: 1,
                      overflow: TextOverflow.ellipsis,
                    ),
                  ),
                  GestureDetector(
                    behavior: HitTestBehavior.opaque,
                    onTap: _busy ? null : () => unawaited(_cancel(w.id)),
                    child: Padding(
                      padding: const EdgeInsets.fromLTRB(12, 9, 0, 9),
                      child: Text(
                        l.aiWaitCancel,
                        style: TextStyle(fontSize: 12, fontWeight: FontWeight.w600, color: c.blue),
                      ),
                    ),
                  ),
                ]),
            if (_error != null)
              Padding(
                padding: const EdgeInsets.only(bottom: 8),
                child: Text(_error!, style: TextStyle(fontSize: 12, color: c.inkRed)),
              ),
          ],
        ),
      ),
    );
  }
}

/// `.aicmp`: the input with the AI's colors around it; while an answer is on its way it steers, and the red
/// button stops it.
class AicComposer extends ConsumerStatefulWidget {
  const AicComposer({super.key, required this.sessionId, required this.placeholder, this.plain = false});
  final String sessionId;
  final String placeholder;

  /// `.cmp` of 第一次打开: a plain edge, the blue button
  final bool plain;

  @override
  ConsumerState<AicComposer> createState() => _AicComposerState();
}

class _AicComposerState extends ConsumerState<AicComposer> {
  final _text = TextEditingController();
  final _focus = FocusNode();
  var _busy = false;
  String? _error;

  @override
  void initState() {
    super.initState();
    _text.addListener(() => setState(() {}));
    // words left before this input was on screen (a search with no result, home_page.dart)
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (mounted) _take(ref.read(aiDraftProvider(widget.sessionId)));
    });
  }

  void _take(String? t) {
    if (t == null) return;
    _text.value = TextEditingValue(
      text: t,
      selection: TextSelection.collapsed(offset: t.length),
    );
    _focus.requestFocus();
    ref.read(aiDraftProvider(widget.sessionId).notifier).taken();
  }

  @override
  void dispose() {
    _text.dispose();
    _focus.dispose();
    super.dispose();
  }

  Future<void> _run(Future<void> Function() fn, {bool clear = false}) async {
    if (_busy) return;
    final l = L.of(context);
    setState(() {
      _busy = true;
      _error = null;
    });
    try {
      await fn();
      if (clear) _text.clear();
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
    final v = ref.watch(aiSessionProvider(widget.sessionId));
    final n = ref.read(aiSessionProvider(widget.sessionId).notifier);
    ref.listen(aiDraftProvider(widget.sessionId), (_, t) => _take(t));
    final running = v.running;
    final words = _text.text.trim();
    final canSend = !_busy && words.isNotEmpty && v.detail != null;
    void send() {
      if (canSend) unawaited(_run(() => n.send(words), clear: true));
    }

    return Column(
      mainAxisSize: MainAxisSize.min,
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        if (_error != null)
          Padding(
            padding: const EdgeInsets.only(left: 6, bottom: 6),
            child: Text(_error!, style: TextStyle(fontSize: 12, color: c.inkRed)),
          ),
        AicWaits(widget.sessionId),
        AicInputBar(
          controller: _text,
          focusNode: _focus,
          placeholder: running ? l.aicPhSteer : widget.placeholder,
          maxLength: 100000,
          plain: widget.plain,
          onSubmitted: send,
          button: AicSendButton(
            label: running && words.isEmpty ? l.aicStop : l.aicSend,
            plain: widget.plain,
            stop: running && words.isEmpty,
            busy: _busy,
            lit: canSend || (running && !widget.plain),
            // while answering, words written are said in between; with none the button stops it
            onTap: running
                ? (_busy
                      ? null
                      : words.isEmpty
                      ? () => unawaited(_run(n.stop))
                      : () => unawaited(_run(() => n.send(words), clear: true)))
                : (canSend ? send : null),
          ),
        ),
      ],
    );
  }
}

/// The input of `.aicmp` and `.cmp` (教它一句 in 「AI 记住的」 has it too): the words, then the [button].
class AicInputBar extends StatelessWidget {
  const AicInputBar({
    super.key,
    required this.controller,
    required this.placeholder,
    required this.maxLength,
    required this.onSubmitted,
    required this.button,
    this.focusNode,
    this.plain = false,
    this.lead,
  });
  final TextEditingController controller;

  /// 输入框最左边：说的是哪件
  final Widget? lead;
  final FocusNode? focusNode;
  final String placeholder;
  final int maxLength;
  final VoidCallback onSubmitted;
  final Widget button;
  final bool plain;

  @override
  Widget build(BuildContext context) {
    final c = context.cc;
    return CustomPaint(
      foregroundPainter: plain ? null : _AiEdge(),
      child: Container(
        constraints: const BoxConstraints(minHeight: CcSize.mInputH),
        padding: EdgeInsets.fromLTRB(plain ? 14 : 16, 4, 4, 4),
        decoration: BoxDecoration(
          color: plain ? c.well : c.glass2,
          borderRadius: BorderRadius.circular(plain ? 16 : 18),
          border: plain ? Border.all(color: c.hair) : null,
        ),
        child: Row(
          crossAxisAlignment: CrossAxisAlignment.end,
          children: [
            if (lead != null) ...[lead!, const SizedBox(width: 8)],
            Expanded(
              child: CupertinoTextField(
                controller: controller,
                focusNode: focusNode,
                placeholder: placeholder,
                placeholderStyle: TextStyle(fontSize: 14.5, color: c.text3, overflow: TextOverflow.ellipsis),
                style: TextStyle(fontSize: 14.5, color: c.text),
                decoration: null,
                padding: const EdgeInsets.symmetric(vertical: 9),
                minLines: 1,
                maxLines: controller.text.isEmpty ? 1 : 4,
                maxLength: maxLength,
                textInputAction: TextInputAction.send,
                onSubmitted: (_) => onSubmitted(),
              ),
            ),
            const SizedBox(width: 8),
            button,
          ],
        ),
      ),
    );
  }
}

/// `.snd`: the arrow at the end of [AicInputBar]; red with a square while it stops an answer.
class AicSendButton extends StatelessWidget {
  const AicSendButton({
    super.key,
    required this.label,
    required this.onTap,
    required this.lit,
    this.busy = false,
    this.stop = false,
    this.plain = false,
  });
  final String label;
  final VoidCallback? onTap;

  /// full color: there is something to send
  final bool lit;
  final bool busy;
  final bool stop;
  final bool plain;

  @override
  Widget build(BuildContext context) {
    final c = context.cc;
    return Semantics(
      button: true,
      label: label,
      child: GestureDetector(
        behavior: HitTestBehavior.opaque,
        onTap: onTap,
        child: Container(
          width: plain ? 34 : 38,
          height: plain ? 34 : 38,
          decoration: BoxDecoration(
            borderRadius: BorderRadius.circular(13),
            color: stop
                ? c.btnDangerBg
                : plain
                ? (lit ? c.btnPriBg : tint(c.btnPriBg, .45))
                : null,
            gradient: stop || plain
                ? null
                : LinearGradient(
                    colors: [for (final x in ccAiTones) lit ? x : tint(x, .45)],
                    stops: const [0, .55, 1],
                    begin: Alignment.topLeft,
                    end: Alignment.bottomRight,
                  ),
          ),
          child: stop
              ? Center(
                  child: Container(
                    width: 11,
                    height: 11,
                    decoration: BoxDecoration(color: _white, borderRadius: BorderRadius.circular(3)),
                  ),
                )
              : busy
              ? const CupertinoActivityIndicator(color: _white, radius: 8)
              : const Icon(CupertinoIcons.arrow_up, size: 17, color: _white),
        ),
      ),
    );
  }
}

/// `.aicmp::before`: a 1.5 px edge in the AI's colors.
class _AiEdge extends CustomPainter {
  @override
  void paint(Canvas canvas, Size size) {
    final r = RRect.fromRectAndRadius(Offset.zero & size, const Radius.circular(18)).inflate(.75);
    canvas.drawRRect(
      r,
      Paint()
        ..style = PaintingStyle.stroke
        ..strokeWidth = 1.5
        ..shader = const LinearGradient(colors: ccAiTones).createShader(Offset.zero & size),
    );
  }

  @override
  bool shouldRepaint(_AiEdge old) => false;
}
