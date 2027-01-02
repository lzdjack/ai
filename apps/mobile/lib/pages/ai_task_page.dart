// 点开一件没有单子的任务（docs/10 §17.16；定稿图 移动端-项目-看任务）：和有单子的同一个样子，中间是它自己的对话：任务单、
// 做过的事、提问、计划和结果。和电脑上是同一段对话（packages/workbench-ui/src/ai-colleague.tsx）。
import 'dart:async';

import 'package:cupertino_ui/cupertino_ui.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../api/export.dart';
import '../core/ai_colleague.dart';
import '../core/session.dart';
import '../core/work.dart';
import '../core/work_detail.dart';
import '../l10n/app_localizations.dart';
import '../ui/page_parts.dart';
import 'ai_colleague_parts.dart';
import 'ai_computer_parts.dart' show AicComputerViewPage;
import 'ai_task_parts.dart';
import 'review_dock.dart' show showFailure;
import 'task_parts.dart';
import 'task_tabs.dart' show openTaskCode;
import 'ticket_page.dart';
import 'work_dock.dart';
import 'work_parts.dart' show DataLine, backLabel;

class AiTaskPage extends ConsumerStatefulWidget {
  const AiTaskPage({super.key, required this.id, required this.onUnbuilt, required this.onOpen});

  /// 它的那段对话
  final String id;
  final VoidCallback onUnbuilt;

  /// 另一件任务的对话
  final void Function(String id) onOpen;

  @override
  ConsumerState<AiTaskPage> createState() => _AiTaskPageState();
}

class _AiTaskPageState extends ConsumerState<AiTaskPage> {
  Future<void> _goOn() async {
    try {
      await ref.read(aiSessionProvider(widget.id).notifier).send(L.of(context).aicTaskGoOnSay);
    } on Object catch (e) {
      if (mounted) await showFailure(context, ApiFailure.from(e));
    }
  }

  void _push(Widget page) => unawaited(Navigator.of(context).push(CupertinoPageRoute<void>(builder: (_) => page)));

  void _info() => _push(AicTaskInfoPage(sessionId: widget.id, onUnbuilt: widget.onUnbuilt));

  void _code(String ticketId) => openTaskCode(context, ticketId, onUnbuilt: widget.onUnbuilt);

  @override
  Widget build(BuildContext context) {
    final l = L.of(context);
    final s =
        ref.watch(aiSessionProvider(widget.id).select((v) => v.detail?.session)) ??
        ref.watch(aiSessionsProvider).value?.where((x) => x.id == widget.id).firstOrNull;
    final read = ref.watch(aiTaskProvider(widget.id));
    final detail = read.value;
    final task = detail?.task ?? s?.task;
    if (task == null) {
      return CcPushedPage(
        child: Column(
          children: [
            CcNavBar(back: backLabel(context)),
            Expanded(
              child: TaskNone(error: read.error, onRetry: () => ref.invalidate(aiTaskProvider(widget.id))),
            ),
          ],
        ),
      );
    }
    final at = (type: WorkRefType.task, id: task.id);
    final work = ref.watch(workDetailProvider(at)).value;
    // 做了一步、问了一句，底下该做什么也跟着变
    ref.listen(aiTaskProvider(widget.id).select((v) => (v.value?.task.state, v.value?.task.plan)), (was, now) {
      if (was != null && was != now) ref.invalidate(workDetailProvider(at));
    });
    final me = ref.watch(authProvider.select((a) => a.me?.displayName)) ?? '';
    final r = detail?.result;
    final bug = detail?.brief?.workItem?.kind == TicketKind.bug;
    final plan = aiPlanWaits(task) ? detail?.plan : null;
    final pc = detail?.computer;
    final ticket = detail?.brief?.workItem;
    final changed = detail?.changes.isNotEmpty ?? false;
    final into = switch (task.merged) {
      AiMergedInto(:final ticketId?) => () => _push(TicketPage(id: ticketId, onUnbuilt: widget.onUnbuilt)),
      AiMergedInto(:final sessionId?) => () => widget.onOpen(sessionId),
      _ => null,
    };
    final rows = [
      if (into != null)
        DataLine(
          icon: CupertinoIcons.arrow_merge,
          title: aiTaskState(task, l),
          // 代码留在哪
          sub: switch (task.mergeLeft) {
            null => aiIntoName(task.merged!),
            AiTaskSummaryMergeLeft.own => l.mergeLeftOwn,
            _ => l.mergeLeftTask,
          },
          onTap: into,
        ),
      if (pc != null && pc.state == ComputerSummaryState.online)
        DataLine(
          icon: CupertinoIcons.desktopcomputer,
          title: l.mTkWatching,
          sub: l.mTkWatch,
          onTap: () => _push(AicComputerViewPage(pc: pc, sessionId: widget.id)),
        ),
      if (aiTaskStopped(task) && into == null)
        DataLine(icon: CupertinoIcons.play, title: l.aicTaskGoOn, onTap: () => unawaited(_goOn())),
    ];
    return CcPushedPage(
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          CcNavBar(
            back: backLabel(context),
            trailing: OpenPill(
              onTap: () => unawaited(
                showOpenSheet(
                  context,
                  own: [
                    if (ticket != null && changed)
                      (
                        icon: CupertinoIcons.chevron_left_slash_chevron_right,
                        name: l.mTkPageCode,
                        from: null,
                        onTap: () => _code(ticket.id),
                      ),
                    (icon: CupertinoIcons.info_circle, name: l.mAicTaskInfo, from: null, onTap: _info),
                  ],
                ),
              ),
            ),
          ),
          Padding(
            padding: const EdgeInsets.symmetric(horizontal: 16),
            child: TaskTitle(
              title: work?.row.title ?? s?.title ?? l.aicTopicUntitled,
              tag: work == null ? aiTaskState(task, l) : workGroupText(l, work.row.group),
              tone: work == null ? CcTagTone.neutral : groupTone(work.row.group),
              who: whoLine(l, work?.row, by: work?.row.by ?? task.ownerName, platform: '', me: me),
            ),
          ),
          Expanded(
            child: DockedPage(
              builder: (room) => AicFeed(
                sessionId: widget.id,
                task: task,
                taskResult: r,
                head: Column(
                  crossAxisAlignment: CrossAxisAlignment.stretch,
                  children: [
                    TaskSteps(steps: task.steps, state: task.state),
                    if (rows.isNotEmpty) ...[CcCard(children: rows), const SizedBox(height: 12)],
                    if (work != null && work.children.isNotEmpty) TaskChildren(work.children),
                  ],
                ),
                tail: plan != null
                    ? AicPlanCard(plan)
                    : r == null
                    ? null
                    : AicTaskResultCard(result: r, bug: bug, onOpenTicket: _code),
                bottom: room,
              ),
              dock: work == null
                  ? Padding(
                      padding: const EdgeInsets.fromLTRB(10, 0, 10, 22),
                      child: AicComposer(sessionId: widget.id, placeholder: l.workSayMore),
                    )
                  : WorkDock(at: at),
            ),
          ),
        ],
      ),
    );
  }
}
