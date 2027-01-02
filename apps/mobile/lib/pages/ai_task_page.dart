// AI 同事 · 一个任务（06 §16.2 D6、§16.12；定稿图 `移动端-AI同事-任务页`、`移动端-AI同事-结果卡`）：页头看状态和步骤、
// 能看画面和停止，任务信息在浮层里；对话里是任务单、做过的事、提问和一轮的结果卡。等你审核时底栏换成结果的按钮。
// 和电脑上 AI 同事页的任务是同一个会话（packages/workbench-ui/src/ai-colleague.tsx）。
import 'dart:async';

import 'package:cupertino_ui/cupertino_ui.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../api/export.dart';
import '../core/ai_colleague.dart';
import '../core/session.dart' show ApiFailure;
import '../core/theme.dart';
import '../gen/tokens.dart';
import '../l10n/app_localizations.dart';
import '../ui/page_parts.dart';
import 'ai_colleague_parts.dart';
import 'ai_computer_parts.dart' show AicComputerViewPage;
import 'ai_task_parts.dart';
import '../tabs/code/change_page.dart';
import 'review_dock.dart' show showFailure;
import 'ticket_page.dart';

class AiTaskPage extends ConsumerStatefulWidget {
  const AiTaskPage({super.key, required this.id, required this.onUnbuilt, required this.onOpen});
  final String id;
  final VoidCallback onUnbuilt;

  /// another session (a subtask, a fork)
  final void Function(String id) onOpen;

  @override
  ConsumerState<AiTaskPage> createState() => _AiTaskPageState();
}

class _AiTaskPageState extends ConsumerState<AiTaskPage> {
  var _busy = false;

  Future<void> _do(Future<void> Function() fn) async {
    setState(() => _busy = true);
    try {
      await fn();
    } on Object catch (e) {
      if (mounted) await showFailure(context, ApiFailure.from(e));
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  Future<void> _stop(List<AiItem> items) async {
    final l = L.of(context);
    final last = items.lastOrNull;
    final tool = last?.kind == AiItemKind.tool ? last?.tool : null;
    final doing = tool == null ? null : aicToolLabel(l, tool.name, about: tool.about, did: tool.did);
    if (!await confirmTaskStop(context, doing: doing)) return;
    await _do(ref.read(aiSessionProvider(widget.id).notifier).stop);
  }

  /// 「就按这个做」：点的是看到的那一版；刚改过的会被拒，重读一次就看到新的
  Future<void> _agree(AiTaskPlan plan) async {
    try {
      await ref.read(aiTaskProvider(widget.id).notifier).agree(plan.version);
    } finally {
      ref
        ..invalidate(aiTaskProvider(widget.id))
        ..invalidate(aiSessionsProvider);
    }
  }

  void _openTicket(String ticketId) => Navigator.of(context).push(
    CupertinoPageRoute<void>(
      builder: (ctx) => ChangePage(
        id: ticketId,
        onUnbuilt: widget.onUnbuilt,
        onLog: () => Navigator.of(ctx).pushReplacement(
          CupertinoPageRoute<void>(
            builder: (_) => TicketPage(id: ticketId, tab: 'log', onUnbuilt: widget.onUnbuilt),
          ),
        ),
      ),
    ),
  );

  @override
  Widget build(BuildContext context) {
    final l = L.of(context);
    final c = context.cc;
    final s =
        ref.watch(aiSessionProvider(widget.id).select((v) => v.detail?.session)) ??
        ref.watch(aiSessionsProvider).value?.where((x) => x.id == widget.id).firstOrNull;
    final items = ref.watch(aiSessionProvider(widget.id).select((v) => v.detail?.items)) ?? const <AiItem>[];
    final detail = ref.watch(aiTaskProvider(widget.id)).value;
    final task = detail?.task ?? s?.task;
    final r = detail?.result;
    final bug = detail?.brief?.workItem?.kind == TicketKind.bug;
    final pad = MediaQuery.paddingOf(context).bottom;
    final plan = aiPlanWaits(task) ? detail?.plan : null;
    final dock = plan == null && r != null && r.stage == AiTaskResultStage.review;
    final pc = detail?.computer;
    return CcPushedPage(
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          CcNavBar(back: l.mAicListTitle, title: l.aicGroupTasks),
          if (task == null)
            const Padding(padding: EdgeInsets.all(20), child: CupertinoActivityIndicator())
          else
            AicTaskHead(
              title: s?.title ?? l.aicTopicUntitled,
              task: task,
              detail: detail,
              busy: _busy,
              onView: pc == null || pc.state != ComputerSummaryState.online
                  ? null
                  : () => Navigator.of(context).push(
                      CupertinoPageRoute<void>(
                        builder: (_) => AicComputerViewPage(pc: pc, sessionId: widget.id),
                      ),
                    ),
              onStop: () => unawaited(_stop(items)),
              onInto: switch (task.merged) {
                AiMergedInto(:final ticketId?) => () => Navigator.of(context).push(
                  CupertinoPageRoute<void>(
                    builder: (_) => TicketPage(id: ticketId, onUnbuilt: widget.onUnbuilt),
                  ),
                ),
                AiMergedInto(:final sessionId?) => () => widget.onOpen(sessionId),
                _ => null,
              },
              onGoOn: () =>
                  unawaited(_do(() => ref.read(aiSessionProvider(widget.id).notifier).send(l.aicTaskGoOnSay))),
              onInfo: () => unawaited(
                showCupertinoModalPopup<void>(
                  context: context,
                  builder: (_) =>
                      AicTaskInfoSheet(sessionId: widget.id, onUnbuilt: widget.onUnbuilt, onOpenSession: widget.onOpen),
                ),
              ),
            ),
          const SizedBox(height: 4),
          Container(height: 1, color: c.hair),
          Expanded(
            child: Stack(
              children: [
                Positioned.fill(
                  child: AicFeed(
                    sessionId: widget.id,
                    task: task,
                    taskResult: r,
                    tail: plan != null
                        ? AicPlanCard(plan)
                        : r == null
                        ? null
                        : AicTaskResultCard(result: r, bug: bug, onOpenTicket: _openTicket),
                    bottom: dock
                        ? AicResultDock.room + pad
                        : 12 + pad + CcSize.mInputH + 14 + (plan == null ? 0 : AicPlanDock.more),
                    onForked: widget.onOpen,
                  ),
                ),
                if (dock)
                  Positioned(
                    left: 0,
                    right: 0,
                    bottom: pad,
                    child: AicResultDock(result: r, bug: bug, onUnbuilt: widget.onUnbuilt),
                  )
                else if (plan != null)
                  Positioned(
                    left: 10,
                    right: 10,
                    bottom: 12 + pad,
                    child: AicPlanDock(
                      onAgree: _busy ? null : () => unawaited(_do(() => _agree(plan))),
                      composer: AicComposer(sessionId: widget.id, placeholder: l.aicTaskPhPlan, plain: true),
                    ),
                  )
                else
                  Positioned(
                    left: 14,
                    right: 14,
                    bottom: 12 + pad,
                    child: AicComposer(
                      sessionId: widget.id,
                      placeholder: switch (task?.state) {
                        AiTaskStateT.asking => l.aicTaskPhAsking,
                        AiTaskStateT.stopped || AiTaskStateT.failed => l.aicTaskPhStopped,
                        _ => l.aicPhSteer,
                      },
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
