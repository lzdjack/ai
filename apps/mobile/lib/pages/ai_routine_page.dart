// AI 同事的定时（AC7a，图「移动端-AI同事-定时」第 2 屏）：每次跑的结果按时间排，能暂停、继续、删除；
// 要改几点跑、做什么回主对话说。照 Skill 交了结果卡（AC7b）的，这里和主对话里都画那张卡（lib/ui_spec/ui_card.dart），
// 卡上的按钮登记过的直接做，别的发进主对话按点的人走。照 packages/workbench-ui/src/ai-routine.tsx。
import 'dart:async';

import 'package:cupertino_ui/cupertino_ui.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:url_launcher/url_launcher.dart';

import '../api/export.dart';
import '../core/ai_colleague.dart';
import '../core/ai_text.dart';
import '../core/session.dart';
import '../core/theme.dart';
import '../core/tickets.dart' show ticketsProvider;
import '../l10n/app_localizations.dart';
import '../ui/page_parts.dart';
import '../ui/tab_bar.dart' show CcTab;
import '../ui/widgets.dart';
import '../ui_spec/ui_card.dart';
import 'card_press.dart';
import 'shell_page.dart' show shellTabProvider;
import 'review_dock.dart' show showFailure;
import 'all_work_page.dart';
import 'open_work.dart';
import 'work_parts.dart' show backLabel, pushPage;

String _two(int n) => n.toString().padLeft(2, '0');

String _weekday(L l, int d) => switch (d) {
  0 => l.aiRoutineWeekday0,
  1 => l.aiRoutineWeekday1,
  2 => l.aiRoutineWeekday2,
  3 => l.aiRoutineWeekday3,
  4 => l.aiRoutineWeekday4,
  5 => l.aiRoutineWeekday5,
  _ => l.aiRoutineWeekday6,
};

/// 几点跑：规则里的钟点按建的时候本人的时区写
String routineWhen(AiRoutineRule r, L l) {
  final time = r.time ?? '09:00';
  return switch (r.kind) {
    AiRoutineRuleKind.once => l.aiRoutineRuleOnce(aicDayTime(r.at ?? DateTime.now(), l)),
    AiRoutineRuleKind.weekly => l.aiRoutineRuleWeekly(_weekday(l, r.weekday ?? 1), time),
    AiRoutineRuleKind.hourly => l.aiRoutineRuleHourly(r.everyHours ?? 1, time),
    AiRoutineRuleKind.weekdays => l.aiRoutineRuleWeekdays(time),
    _ => l.aiRoutineRuleDaily(time),
  };
}

/// 今天、明天、昨天几点，再远写几月几日（手机的时区）
String aicDayTime(DateTime at, L l) {
  final d = at.toLocal();
  final now = DateTime.now();
  final diff = DateTime(d.year, d.month, d.day).difference(DateTime(now.year, now.month, now.day)).inHours ~/ 24;
  final hm = '${_two(d.hour)}:${_two(d.minute)}';
  return switch (diff) {
    0 => l.aicRoutineToday(hm),
    1 => l.aicRoutineTomorrow(hm),
    -1 => l.wbTimeYesterday(hm),
    _ => l.aicRoutineDate(d.day, hm, d.month),
  };
}

/// 下一次什么时候，或为什么停着
String routineSub(AiRoutine r, L l) {
  if (r.status == AiRoutineStatus.paused) {
    return switch (r.pauseReason) {
      AiRoutinePauseReason.unseen => l.aicRoutinePausedUnseen,
      AiRoutinePauseReason.ownerLeft => l.aicRoutinePausedOwnerLeft,
      _ => l.aicRoutinePausedByUser,
    };
  }
  final next = r.nextAt;
  return next == null ? l.aicRoutineOver : l.aicRoutineNext(aicDayTime(next, l));
}

String _toolName(AiRoutineTools t, L l) => switch (t) {
  AiRoutineTools.findTickets => l.aiRoutineToolFindTickets,
  AiRoutineTools.readTicket => l.aiRoutineToolReadTicket,
  AiRoutineTools.listReleases => l.aiRoutineToolListReleases,
  AiRoutineTools.findAttention => l.aiRoutineToolFindAttention,
  _ => l.aiRoutineToolIntakeStatus,
};

String _reason(String? r, L l) => switch (r) {
  'timeout' => l.aiRoutineReasonTimeout,
  'stopped' => l.aiRoutineReasonStopped,
  'time_limit' => l.aiRoutineReasonTimeLimit,
  'model_error' => l.aiRoutineReasonModelError,
  'no_model' => l.aiRoutineReasonNoModel,
  'month_used_up' => l.aiRoutineReasonMonthUsedUp,
  'day_used_up' => l.aiRoutineReasonDayUsedUp,
  'rejected' => l.aiRoutineReasonRejected,
  'owner_left' => l.aiRoutineReasonOwnerLeft,
  _ => l.aiRoutineReasonOther,
};

/// 一次跑：会话里每次以一条（看不见的）安排开头；没跑的那次不进会话（ai-routine.tsx runsOf）
typedef _Run = ({AiRoutineRun run, List<AiItem> items});

List<_Run> _runsOf(List<AiRoutineRun> runs, List<AiItem> items) {
  final parts = <List<AiItem>>[];
  for (final x in items) {
    if (x.kind == AiItemKind.user) {
      parts.add([]);
    } else if (parts.isNotEmpty) {
      parts.last.add(x);
    }
  }
  final ran = runs.where((r) => r.outcome != AiRoutineRunOutcome.skipped).toList();
  final off = ran.length - parts.length;
  return [
    for (final r in runs)
      (
        run: r,
        items: switch (r.outcome == AiRoutineRunOutcome.skipped ? -1 : ran.indexOf(r) - off) {
          final i when i >= 0 && i < parts.length => parts[i],
          _ => const <AiItem>[],
        },
      ),
  ];
}

/// 结果卡上按钮要交给 AI 的：把按钮上的字连同「点的是哪张卡哪一块哪一条」的引用发进主对话
typedef AicCardAsk = Future<void> Function(String label, AiRef ref);

/// 定时交的一张结果卡（ai-routine.tsx ResultCard）：工单号开工单（不在手上的列表里就去工单页），网址用浏览器开，
/// 站内的 /tickets 去工单页；按钮见 card_press.dart
class AicResultCard extends ConsumerStatefulWidget {
  const AicResultCard({
    super.key,
    required this.result,
    required this.runId,
    required this.title,
    required this.onUnbuilt,
    this.ask,
  });
  final AiRoutineResultAiRoutineResultCard result;
  final String runId;
  final String title;
  final VoidCallback onUnbuilt;
  final AicCardAsk? ask;

  @override
  ConsumerState<AicResultCard> createState() => _AicResultCardState();
}

class _AicResultCardState extends ConsumerState<AicResultCard> {
  String? _done;
  String? _failed;

  Future<void> _press(AicCardAsk ask, UiAction a) async {
    setState(() => _done = _failed = null);
    final at = AiRef(kind: AiRefKind.cardAction, resultId: widget.runId, block: a.block, item: a.item);
    try {
      final done = await pressCard(context, ref, at, ask: () => ask(a.label, at), onUnbuilt: widget.onUnbuilt);
      if (mounted) setState(() => _done = done);
    } on ApiFailure catch (f) {
      if (mounted) setState(() => _failed = f.offline ? L.of(context).mLoginServerDown : f.message);
    }
  }

  @override
  Widget build(BuildContext context) {
    final l = L.of(context);
    final result = widget.result;
    void tickets() => unawaited(pushPage<void>(context, AllWorkPage(onUnbuilt: widget.onUnbuilt), title: l.mWorkAll));

    final ask = widget.ask;
    final card = UiCard(
      spec: result.spec,
      title: widget.title,
      note: result.skill == null ? null : l.aicRoutineBySkill(result.skill!.name),
      onRef: (r) {
        final no = r.startsWith('ticket:') ? r.substring(7) : null;
        final t = no == null
            ? null
            : (ref.read(ticketsProvider).value ?? const <TicketSummary>[]).where((x) => x.no == no).firstOrNull;
        if (t == null) return tickets();
        unawaited(
          openWork(
            context,
            WorkRef(type: WorkRefType.ticket, id: t.id),
            onUnbuilt: widget.onUnbuilt,
          ),
        );
      },
      onLink: (href) {
        if (href.startsWith('http://') || href.startsWith('https://')) {
          unawaited(launchUrl(Uri.parse(href), mode: LaunchMode.externalApplication));
        } else if (href.startsWith('/tickets')) {
          tickets();
        }
      },
      onAction: ask == null ? null : (a) => unawaited(_press(ask, a)),
    );
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      spacing: 8,
      children: [card, if (_done case final x?) CardDone(x), if (_failed case final x?) CcErrorText(x)],
    );
  }
}

/// 主对话里的一次定时结果（ai-routine.tsx AiRoutineResultBlock）：分隔线「今天 09:00 · 早报」，下面是交的卡、
/// AI 那句话，或没跑成的一行灰字；不进模型的上下文
class AicRoutineResultBlock extends StatelessWidget {
  const AicRoutineResultBlock(this.x, {super.key, required this.onUnbuilt, this.ask});
  final AiRoutineResultItem x;
  final VoidCallback onUnbuilt;
  final AicCardAsk? ask;

  @override
  Widget build(BuildContext context) {
    final l = L.of(context);
    final c = context.cc;
    final r = x.result;
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        Row(
          children: [
            Expanded(child: Container(height: 1, color: c.hair)),
            const SizedBox(width: 10),
            Flexible(
              flex: 3,
              child: Text(
                l.aicRoutineResultDivider(x.title, aicDayTime(x.plannedAt, l)),
                maxLines: 1,
                overflow: TextOverflow.ellipsis,
                style: TextStyle(fontSize: 11.5, color: c.text3),
              ),
            ),
            const SizedBox(width: 10),
            Expanded(child: Container(height: 1, color: c.hair)),
          ],
        ),
        const SizedBox(height: 10),
        if (r is AiRoutineResultAiRoutineResultCard)
          AicResultCard(result: r, runId: x.id, title: x.title, onUnbuilt: onUnbuilt, ask: ask)
        else if (r is AiRoutineResultAiRoutineResultText)
          _Said(text: r.text),
        if (x.outcome != AiRoutineResultItemOutcome.done) ...[
          if (r != null) const SizedBox(height: 8),
          _Miss(
            text: x.outcome == AiRoutineResultItemOutcome.skipped
                ? l.aicRoutineSkipped(_reason(x.reason, l))
                : l.aicRoutineFailed(_reason(x.reason, l)),
          ),
        ],
      ],
    );
  }
}

/// AI 同事这次说的（没交卡时）
class _Said extends StatelessWidget {
  const _Said({required this.text, this.at});
  final String text;
  final String? at;

  @override
  Widget build(BuildContext context) {
    final l = L.of(context);
    final c = context.cc;
    return CcGlass(
      radius: 18,
      padding: const EdgeInsets.all(14),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Text([l.aicWho, ?at].join(' · '), style: TextStyle(fontSize: 12, color: c.text3)),
          const SizedBox(height: 6),
          Text.rich(
            TextSpan(children: aiTextSpans(text)),
            style: TextStyle(fontSize: 15, color: c.text, height: 1.5),
          ),
        ],
      ),
    );
  }
}

class AiRoutinePage extends ConsumerStatefulWidget {
  const AiRoutinePage({super.key, required this.id, required this.onUnbuilt});
  final String id;
  final VoidCallback onUnbuilt;

  @override
  ConsumerState<AiRoutinePage> createState() => _AiRoutinePageState();
}

class _AiRoutinePageState extends ConsumerState<AiRoutinePage> {
  var _busy = false;
  var _seen = false;

  Future<void> _act(Future<void> Function(AiClient ai, String ws) fn, {bool pop = false}) async {
    if (_busy) return;
    setState(() => _busy = true);
    try {
      await fn(ref.read(apiProvider).ai, ref.read(authProvider).workspaceId!);
      ref.invalidate(aiRoutinesProvider);
      ref.invalidate(aiRoutineProvider(widget.id));
      ref.invalidate(aiFeedProvider);
      if (pop && mounted) Navigator.of(context).pop();
    } on Object catch (e) {
      if (mounted) await showFailure(context, ApiFailure.from(e));
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  /// 卡上的按钮：发进主对话，按点的人走正常的调工具流程，再回到主对话看确认卡（ai-colleague.tsx 同）
  Future<void> _ask(String label, AiRef r) async {
    final main = ref.read(aiSessionsProvider).value?.where((s) => s.kind == AiSessionSummaryKind.main).firstOrNull;
    if (main == null) return;
    await ref.read(aiSessionProvider(main.id).notifier).send(label, refs: [r]);
    if (!mounted) return;
    Navigator.of(context).popUntil((x) => x.isFirst);
    ref.read(shellTabProvider.notifier).select(CcTab.ai);
  }

  Future<void> _delete() async {
    final l = L.of(context);
    final ok = await showCupertinoDialog<bool>(
      context: context,
      builder: (ctx) => CupertinoAlertDialog(
        title: Text(l.aicRoutineDelete),
        actions: [
          CupertinoDialogAction(onPressed: () => Navigator.of(ctx).pop(false), child: Text(l.plActionCancel)),
          CupertinoDialogAction(
            isDestructiveAction: true,
            onPressed: () => Navigator.of(ctx).pop(true),
            child: Text(l.aicRoutineDelete),
          ),
        ],
      ),
    );
    if (ok == true) {
      await _act((ai, ws) => ai.deleteWorkspacesAiRoutinesById(ws: ws, id: widget.id), pop: true);
    }
  }

  void _tools(AiRoutine r) {
    final l = L.of(context);
    unawaited(
      showCupertinoDialog<void>(
        context: context,
        builder: (ctx) => CupertinoAlertDialog(
          title: Text(l.aiRoutineFieldTools),
          content: Padding(
            padding: const EdgeInsets.only(top: 8),
            child: Text('${r.tools.map((x) => _toolName(x, l)).join(l.aiRoutineSep)}\n\n${l.aicRoutineToolsNote}'),
          ),
          actions: [CupertinoDialogAction(onPressed: () => Navigator.of(ctx).pop(), child: Text(l.mAicVoidOk))],
        ),
      ),
    );
  }

  @override
  Widget build(BuildContext context) {
    final l = L.of(context);
    final c = context.cc;
    final r = ref.watch(aiRoutinesProvider).value?.where((x) => x.id == widget.id).firstOrNull;
    final detail = ref.watch(aiRoutineProvider(widget.id)).value;
    final items = r == null
        ? const <AiItem>[]
        : ref.watch(aiSessionProvider(r.sessionId).select((v) => v.detail?.items)) ?? const <AiItem>[];
    if (r != null && r.unseenRuns > 0 && !_seen) {
      // 打开看了：没人看的次数清零
      _seen = true;
      final ws = ref.read(authProvider).workspaceId!;
      unawaited(
        ref.read(apiProvider).ai.postWorkspacesAiRoutinesByIdSeen(ws: ws, id: r.id).then((_) {
          ref.invalidate(aiRoutinesProvider);
          ref.invalidate(aiFeedProvider);
        }, onError: (_) {}),
      );
    }
    final runs = detail == null ? const <_Run>[] : _runsOf(detail.runs, items);
    final active = r?.status == AiRoutineStatus.active;
    return CcPushedPage(
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          CcNavBar(back: backLabel(context), title: l.aicGroupRoutines),
          if (r != null)
            Padding(
              padding: const EdgeInsets.fromLTRB(18, 2, 18, 0),
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Row(
                    children: [
                      Expanded(
                        child: Text(
                          r.title,
                          maxLines: 1,
                          overflow: TextOverflow.ellipsis,
                          style: TextStyle(fontSize: 18, fontWeight: FontWeight.w700, color: c.text),
                        ),
                      ),
                      _Tag(
                        text: active ? l.aicRoutineStatusActive : l.aicRoutineStatusPaused,
                        ink: active ? c.inkGreen : c.text2,
                        bg: active ? c.green.withValues(alpha: 0.14) : c.fill,
                      ),
                    ],
                  ),
                  const SizedBox(height: 4),
                  Text(
                    '${routineWhen(r.rule, l)} · ${routineSub(r, l)}',
                    maxLines: 1,
                    overflow: TextOverflow.ellipsis,
                    style: TextStyle(fontSize: 12.5, color: c.text3),
                  ),
                  if (r.skill case final sk?) ...[
                    const SizedBox(height: 2),
                    Text(
                      l.aicRoutineSkillNote(sk.name, sk.version),
                      maxLines: 1,
                      overflow: TextOverflow.ellipsis,
                      style: TextStyle(fontSize: 12.5, color: c.text3),
                    ),
                  ],
                  const SizedBox(height: 12),
                  Row(
                    children: [
                      if (active || r.nextAt != null || r.rule.kind != AiRoutineRuleKind.once)
                        _Btn(
                          text: active ? l.aicRoutinePause : l.aicRoutineResume,
                          ink: c.text,
                          bg: c.glass2,
                          onTap: _busy
                              ? null
                              : () => unawaited(
                                  _act(
                                    (ai, ws) => ai.patchWorkspacesAiRoutinesById(
                                      ws: ws,
                                      id: r.id,
                                      body: UpdateAiRoutineRequest(
                                        status: active
                                            ? UpdateAiRoutineRequestStatus.paused
                                            : UpdateAiRoutineRequestStatus.active,
                                      ),
                                    ),
                                  ),
                                ),
                        ),
                      const SizedBox(width: 8),
                      _Btn(
                        text: l.aicRoutineDelete,
                        ink: c.inkRed,
                        bg: c.red.withValues(alpha: 0.12),
                        onTap: _busy ? null : () => unawaited(_delete()),
                      ),
                      const Spacer(),
                      GestureDetector(
                        onTap: () => _tools(r),
                        child: Container(
                          height: 32,
                          padding: const EdgeInsets.symmetric(horizontal: 12),
                          decoration: BoxDecoration(color: c.fill, borderRadius: BorderRadius.circular(999)),
                          child: Row(
                            mainAxisSize: MainAxisSize.min,
                            children: [
                              Icon(CupertinoIcons.lock, size: 13, color: c.text2),
                              const SizedBox(width: 5),
                              Text(
                                l.mAicRoutineToolsN(r.tools.length),
                                style: TextStyle(fontSize: 13, fontWeight: FontWeight.w600, color: c.text2),
                              ),
                            ],
                          ),
                        ),
                      ),
                    ],
                  ),
                ],
              ),
            ),
          Expanded(
            child: ListView(
              reverse: true,
              padding: EdgeInsets.fromLTRB(18, 12, 18, 12 + MediaQuery.paddingOf(context).bottom),
              children: [
                Container(
                  padding: const EdgeInsets.all(14),
                  decoration: BoxDecoration(color: c.fill, borderRadius: BorderRadius.circular(16)),
                  child: Row(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      Padding(
                        padding: const EdgeInsets.only(top: 2),
                        child: Icon(CupertinoIcons.bell, size: 14, color: c.text3),
                      ),
                      const SizedBox(width: 8),
                      Expanded(
                        child: Text(l.mAicRoutineNote, style: TextStyle(fontSize: 12.5, color: c.text2, height: 1.5)),
                      ),
                    ],
                  ),
                ),
                const SizedBox(height: 16),
                if (r != null && r.status == AiRoutineStatus.paused && r.pauseReason != null)
                  if (r.pauseReason != AiRoutinePauseReason.byUser)
                    Padding(
                      padding: const EdgeInsets.only(bottom: 16),
                      child: _Miss(
                        text: r.pauseReason == AiRoutinePauseReason.unseen
                            ? l.aicRoutinePausedNoteUnseen
                            : l.aicRoutinePausedNoteOwnerLeft,
                      ),
                    ),
                if (runs.isEmpty && r != null)
                  Padding(
                    padding: const EdgeInsets.symmetric(vertical: 40),
                    child: Text(
                      r.nextAt != null ? l.aicRoutineNoneYet(aicDayTime(r.nextAt!, l)) : l.aicRoutineNone,
                      textAlign: TextAlign.center,
                      style: TextStyle(fontSize: 13, color: c.text3),
                    ),
                  ),
                for (final x in runs.reversed)
                  _RunBlock(run: x, title: r?.title ?? '', onUnbuilt: widget.onUnbuilt, ask: _ask),
              ],
            ),
          ),
        ],
      ),
    );
  }
}

class _RunBlock extends StatelessWidget {
  const _RunBlock({required this.run, required this.title, required this.onUnbuilt, required this.ask});
  final _Run run;
  final String title;
  final VoidCallback onUnbuilt;
  final AicCardAsk ask;

  @override
  Widget build(BuildContext context) {
    final l = L.of(context);
    final c = context.cc;
    final said = run.items.where((x) => x.kind == AiItemKind.assistant && x.text.isNotEmpty).lastOrNull;
    final o = run.run.outcome;
    return Padding(
      padding: const EdgeInsets.only(bottom: 16),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          Row(
            children: [
              Expanded(child: Container(height: 1, color: c.hair)),
              Padding(
                padding: const EdgeInsets.symmetric(horizontal: 10),
                child: Text(aicDayTime(run.run.plannedAt, l), style: TextStyle(fontSize: 12, color: c.text3)),
              ),
              Expanded(child: Container(height: 1, color: c.hair)),
            ],
          ),
          const SizedBox(height: 10),
          if (run.run.result case final AiRoutineResultAiRoutineResultCard card)
            AicResultCard(result: card, runId: run.run.id, title: title, onUnbuilt: onUnbuilt, ask: ask)
          else if (said != null)
            _Said(text: said.text, at: said.at == null ? null : aicDayTime(DateTime.parse(said.at!), l)),
          if (o == AiRoutineRunOutcome.failed || o == AiRoutineRunOutcome.skipped) ...[
            if (said != null || run.run.result != null) const SizedBox(height: 8),
            _Miss(
              text: o == AiRoutineRunOutcome.skipped
                  ? l.aicRoutineSkipped(_reason(run.run.reason, l))
                  : l.aicRoutineFailed(_reason(run.run.reason, l)),
            ),
          ] else if (o == null)
            Text(
              l.aicRoutineRunning,
              textAlign: TextAlign.center,
              style: TextStyle(fontSize: 12.5, color: c.text3),
            ),
        ],
      ),
    );
  }
}

class _Miss extends StatelessWidget {
  const _Miss({required this.text});
  final String text;

  @override
  Widget build(BuildContext context) {
    final c = context.cc;
    return Container(
      padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 11),
      decoration: BoxDecoration(color: c.fill, borderRadius: BorderRadius.circular(14)),
      child: Row(
        children: [
          Icon(CupertinoIcons.clock, size: 14, color: c.text2),
          const SizedBox(width: 7),
          Expanded(
            child: Text(text, style: TextStyle(fontSize: 13, color: c.text2)),
          ),
        ],
      ),
    );
  }
}

class _Tag extends StatelessWidget {
  const _Tag({required this.text, required this.ink, required this.bg});
  final String text;
  final Color ink;
  final Color bg;

  @override
  Widget build(BuildContext context) => Container(
    padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 3),
    decoration: BoxDecoration(color: bg, borderRadius: BorderRadius.circular(7)),
    child: Text(
      text,
      style: TextStyle(fontSize: 12, fontWeight: FontWeight.w600, color: ink),
    ),
  );
}

class _Btn extends StatelessWidget {
  const _Btn({required this.text, required this.ink, required this.bg, required this.onTap});
  final String text;
  final Color ink;
  final Color bg;
  final VoidCallback? onTap;

  @override
  Widget build(BuildContext context) => GestureDetector(
    onTap: onTap,
    child: Container(
      height: 32,
      padding: const EdgeInsets.symmetric(horizontal: 14),
      alignment: Alignment.center,
      decoration: BoxDecoration(
        color: bg,
        borderRadius: BorderRadius.circular(999),
        border: Border.all(color: context.cc.borderCtl),
      ),
      child: Text(
        text,
        style: TextStyle(fontSize: 13, fontWeight: FontWeight.w600, color: ink),
      ),
    ),
  );
}
