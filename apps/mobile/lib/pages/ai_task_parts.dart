// AI 同事 · 任务（06 §16.2 D6、§16.12；定稿图 `移动端-AI同事-任务页`、`移动端-AI同事-结果卡`）：页头的状态和步骤、
// 任务信息浮层、停止前的确认，对话里的任务单 / 做过的事 / 提问 / 停之前做到哪了，一轮做完的结果卡和证据浮层。
// 照 PC 的 packages/workbench-ui/src/ai-task.tsx、ai-result.tsx 移植；状态、步骤、判定、核对都是服务端给的，这里只管怎么显示。
import 'dart:async';

import 'package:cupertino_ui/cupertino_ui.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../api/export.dart';
import '../core/ai_colleague.dart';
import '../core/session.dart' show ApiFailure;
import '../core/theme.dart';
import '../core/tickets.dart' show shortTime;
import '../gen/tokens.dart';
import '../l10n/app_localizations.dart';
import '../ui/page_parts.dart';
import '../ui/widgets.dart';
import 'ai_colleague_parts.dart' show aicToolLabel;
import 'ai_computer_parts.dart' show AicComputerViewPage, AicTaskPcRow;
import '../tabs/code/change_page.dart';
import 'card_press.dart' show sendBackHere;
import 'review_dock.dart' show TintButton, sendToPc, showFailure;
import 'ticket_page.dart';

const _white = Color(0xFFFFFFFF);

/// 现在做到第几步（core-protocol stepNow）：在做的那步，没有就是下一步；没列或都做完了为空
({int n, int of, String title})? aiStepNow(List<AiTaskStep> steps) {
  final doing = steps.indexWhere((s) => s.state == AiTaskStepState.doing);
  final at = doing < 0 ? steps.indexWhere((s) => s.state == AiTaskStepState.todo) : doing;
  return at < 0 ? null : (n: at + 1, of: steps.length, title: steps[at].title);
}

/// 做到哪了，一行写完（10 §17.15 第 4 条）；没列步骤的没有（ai-task.tsx progressOf）
String? aiTaskProgress(List<AiTaskStep> steps, L l) => switch (aiStepNow(steps)) {
  _ when steps.isEmpty => null,
  final now? => l.aicTaskStepsAt(now.n, now.of, now.title),
  null => l.aicTaskStepsDone(steps.length),
};

/// 计划写好了，等他点头（10 §17.15）
bool aiPlanWaits(AiTaskSummary? x) => x?.plan == AiTaskSummaryPlan.waiting && !aiTaskStopped(x!);

int _minutes(String from, DateTime to) => to.difference(DateTime.parse(from)).inMinutes.clamp(0, 1 << 30);

bool aiTaskStopped(AiTaskSummary x) => x.state == AiTaskStateT.stopped || x.state == AiTaskStateT.failed;

String aiTaskStateLabel(AiTaskStateT s, L l) => switch (s) {
  AiTaskStateT.stopped => l.aicTaskStateStopped,
  AiTaskStateT.failed => l.aicTaskStateFailed,
  AiTaskStateT.cancelled => l.aicTaskStateCancelled,
  AiTaskStateT.done => l.aicTaskStateDone,
  AiTaskStateT.review => l.aicTaskStateReview,
  AiTaskStateT.asking => l.aicTaskStateAsking,
  AiTaskStateT.noCredit => l.aicTaskStateNoCredit,
  AiTaskStateT.queued => l.aicTaskStateQueued,
  AiTaskStateT.stuck => l.aicTaskStateStuck,
  _ => l.aicTaskStateRunning,
};

/// 并到的那件：有单号写单号，没有写标题
String aiIntoName(AiMergedInto m) => m.no ?? m.title;

/// 状态那个词；和别的合成一件做的写并到了哪（10 §17.13 第 32 条），还没停的是在保存代码（ai-task.tsx stateOf）
String aiTaskState(AiTaskSummary x, L l) => switch (x.merged) {
  final to? when x.state == AiTaskStateT.cancelled => l.aicTaskMerged(aiIntoName(to)),
  final to? => l.aicTaskMerging(aiIntoName(to)),
  null => aiTaskStateLabel(x.state, l),
};

CcTagTone _tagTone(AiTaskStateT s) => switch (s) {
  AiTaskStateT.stopped || AiTaskStateT.failed => CcTagTone.red,
  AiTaskStateT.cancelled => CcTagTone.neutral,
  AiTaskStateT.done => CcTagTone.green,
  AiTaskStateT.review ||
  AiTaskStateT.asking ||
  AiTaskStateT.noCredit ||
  AiTaskStateT.queued ||
  AiTaskStateT.stuck => CcTagTone.orange,
  _ => CcTagTone.teal,
};

/// 列表里任务行前面的圆点（ai-task.tsx TaskDot）
Color aiTaskDot(AiTaskStateT s, CcColors c) => switch (s) {
  AiTaskStateT.stopped || AiTaskStateT.failed => c.red,
  AiTaskStateT.cancelled || AiTaskStateT.done => c.text3,
  AiTaskStateT.review => c.blue,
  AiTaskStateT.asking || AiTaskStateT.noCredit || AiTaskStateT.queued || AiTaskStateT.stuck => c.orange,
  _ => c.teal,
};

/// 要你管的：第二行标橙
bool aiTaskNeedsYou(AiTaskStateT s) => s == AiTaskStateT.asking || s == AiTaskStateT.stuck;

/// 列表里任务行的第二行：在问你 · 停在第 3 / 6 步（ai-task.tsx taskSub）
String aiTaskSub(AiTaskSummary x, L l, DateTime now) {
  if (x.merged != null) return aiTaskState(x, l);
  if (x.state == AiTaskStateT.asking && aiPlanWaits(x)) return l.aicTaskPlanWaiting;
  final at = aiStepNow(x.steps);
  return switch (x.state) {
    AiTaskStateT.stopped when x.stoppedAt != null => l.aicTaskListStopped(shortTime(x.stoppedAt!, l, now)),
    AiTaskStateT.stuck => l.aicTaskListStuck(_minutes(x.lastActivityAt ?? x.startedAt, now)),
    AiTaskStateT.asking when at != null => l.aicTaskListAsking(at.n, at.of),
    AiTaskStateT.running when at != null => l.aicTaskListRunning(at.n, at.of),
    _ => aiTaskStateLabel(x.state, l),
  };
}

// ---------- 页头 ----------

enum _St { ok, run, ask, stop, todo }

/// 标题、状态、负责人一行、做到第几步、「看画面」「停止 / 接着做」、任务信息条
class AicTaskHead extends StatelessWidget {
  const AicTaskHead({
    super.key,
    required this.title,
    required this.task,
    required this.detail,
    required this.busy,
    required this.onView,
    required this.onStop,
    required this.onGoOn,
    required this.onInfo,
    this.onInto,
  });
  final String title;
  final AiTaskSummary task;
  final AiTaskDetail? detail;
  final bool busy;

  /// 这个任务有电脑才能看画面
  final VoidCallback? onView;
  final VoidCallback onStop;
  final VoidCallback onGoOn;
  final VoidCallback onInfo;

  /// 去看并到的那件；看不了的没有
  final VoidCallback? onInto;

  @override
  Widget build(BuildContext context) {
    final l = L.of(context);
    final c = context.cc;
    final x = task;
    final now = DateTime.now();
    final stopped = aiTaskStopped(x);
    final merged = x.merged;
    // 在并过去的已经停住了，没有什么可停、可接着做的
    final ended = merged != null || stopped || x.state == AiTaskStateT.done || x.state == AiTaskStateT.cancelled;
    final sub = [
      l.aicTaskHeadProxy,
      if (stopped && x.stoppedAt != null) ...[
        l.aicTaskHeadStoppedAt(shortTime(x.stoppedAt!, l, now)),
        l.aicTaskHeadRanTotal(_minutes(x.startedAt, DateTime.parse(x.stoppedAt!))),
      ] else if (x.state == AiTaskStateT.review) ...[
        l.mAicTaskRoundDone,
        l.aicTaskHeadRanTotal(_minutes(x.startedAt, DateTime.parse(x.lastActivityAt ?? x.startedAt))),
      ] else ...[
        if (x.lastActivityAt != null) l.aicTaskHeadLast(shortTime(x.lastActivityAt!, l, now)),
        ended
            ? l.aicTaskHeadRanTotal(_minutes(x.startedAt, DateTime.parse(x.lastActivityAt ?? x.startedAt)))
            : l.aicTaskHeadRan(_minutes(x.startedAt, now)),
      ],
    ];
    final left = switch (x.mergeLeft) {
      null => null,
      AiTaskSummaryMergeLeft.own => l.mergeLeftOwn,
      _ => l.mergeLeftTask,
    };
    final brief = detail?.brief;
    final files = detail?.changes.fold(0, (n, ch) => n + ch.files) ?? 0;
    final strip = [
      ?brief?.workItem?.no,
      l.mAicTaskStripFiles(files),
      if (brief != null && brief.acceptance.isNotEmpty) l.mAicTaskStripChecks(brief.acceptance.length),
    ].join(' · ');
    return Padding(
      padding: const EdgeInsets.fromLTRB(18, 2, 18, 0),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Row(
            children: [
              Expanded(
                child: Text(
                  title,
                  maxLines: 1,
                  overflow: TextOverflow.ellipsis,
                  style: TextStyle(fontSize: 18, fontWeight: FontWeight.w700, color: c.text),
                ),
              ),
              const SizedBox(width: 8),
              CcTag(aiTaskState(x, l), tone: _tagTone(x.state)),
            ],
          ),
          const SizedBox(height: 5),
          Text.rich(
            TextSpan(
              children: [
                TextSpan(
                  text: l.aicTaskHeadOwner(x.ownerName),
                  style: TextStyle(fontWeight: FontWeight.w600, color: c.text2),
                ),
                TextSpan(text: ' · ${sub.join(' · ')}'),
              ],
            ),
            maxLines: 1,
            overflow: TextOverflow.ellipsis,
            style: TextStyle(fontSize: 12.5, color: c.text3),
          ),
          if (left != null) ...[
            const SizedBox(height: 3),
            Text(left, style: TextStyle(fontSize: 12.5, color: c.text3)),
          ],
          const SizedBox(height: 9),
          if (x.steps.isNotEmpty) _Progress(task: x, onTap: onInfo),
          if (onView != null || stopped || !ended || onInto != null) ...[
            const SizedBox(height: 2),
            Row(
              children: [
                if (onView != null) ...[
                  _Pill(icon: CupertinoIcons.eye, label: l.aicTaskView, onTap: onView),
                  const SizedBox(width: 8),
                ],
                if (merged != null) ...[
                  if (onInto != null) _Pill(label: l.aicTaskMergedOpen(aiIntoName(merged)), onTap: onInto),
                ] else if (stopped)
                  _Pill(
                    icon: CupertinoIcons.play_fill,
                    label: l.aicTaskGoOn,
                    bg: c.btnPriBg,
                    ink: _white,
                    onTap: busy ? null : onGoOn,
                  )
                else if (!ended)
                  _Pill(label: l.aicTaskStopBtn, bg: tint(c.red, .14), ink: c.inkRed, onTap: busy ? null : onStop),
              ],
            ),
            const SizedBox(height: 2),
          ] else
            const SizedBox(height: 12),
          GestureDetector(
            behavior: HitTestBehavior.opaque,
            onTap: onInfo,
            child: Container(
              height: 44,
              padding: const EdgeInsets.symmetric(horizontal: 12),
              decoration: BoxDecoration(
                color: c.well,
                borderRadius: BorderRadius.circular(12),
                border: Border.all(color: c.hair),
              ),
              child: Row(
                children: [
                  Icon(CupertinoIcons.list_bullet, size: 14, color: c.text3),
                  const SizedBox(width: 8),
                  Expanded(
                    child: Text(
                      strip,
                      maxLines: 1,
                      overflow: TextOverflow.ellipsis,
                      style: TextStyle(fontSize: 13, color: c.text2),
                    ),
                  ),
                  const SizedBox(width: 8),
                  Text(l.mAicTaskInfo, style: TextStyle(fontSize: 13, color: c.text2)),
                  const SizedBox(width: 2),
                  Icon(CupertinoIcons.chevron_right, size: 12, color: c.text3),
                ],
              ),
            ),
          ),
        ],
      ),
    );
  }
}

/// 页头的小按钮：看画面（毛玻璃）、停止（红）、接着做（蓝）
class _Pill extends StatelessWidget {
  const _Pill({required this.label, this.icon, this.bg, this.ink, this.onTap});
  final String label;
  final IconData? icon;
  final Color? bg;
  final Color? ink;
  final VoidCallback? onTap;

  @override
  Widget build(BuildContext context) {
    final c = context.cc;
    final fg = ink ?? c.text;
    return Opacity(
      opacity: onTap == null ? .5 : 1,
      child: GestureDetector(
        behavior: HitTestBehavior.opaque,
        onTap: onTap,
        // 32 high to the eye, the whole 44 to the finger
        child: Padding(
          padding: const EdgeInsets.symmetric(vertical: (CcSize.mTouch - 32) / 2),
          child: Container(
            height: 32,
            padding: const EdgeInsets.symmetric(horizontal: 13),
            decoration: BoxDecoration(
              color: bg ?? c.glass2,
              borderRadius: BorderRadius.circular(16),
              border: bg == null ? Border.all(color: c.stroke) : null,
            ),
            child: Row(
              mainAxisSize: MainAxisSize.min,
              children: [
                if (icon != null) ...[Icon(icon, size: 14, color: fg), const SizedBox(width: 6)],
                Text(
                  label,
                  style: TextStyle(fontSize: 13.5, fontWeight: FontWeight.w600, color: fg),
                ),
              ],
            ),
          ),
        ),
      ),
    );
  }
}

/// 在做的那一步：任务停着就停在那，在问人就等人（ai-task.tsx lookOfStep）
_St _stepLook(AiTaskStepState s, AiTaskStateT state) => switch (s) {
  AiTaskStepState.done => _St.ok,
  AiTaskStepState.doing => switch (state) {
    AiTaskStateT.asking || AiTaskStateT.review => _St.ask,
    AiTaskStateT.stopped ||
    AiTaskStateT.failed ||
    AiTaskStateT.noCredit ||
    AiTaskStateT.cancelled ||
    AiTaskStateT.done => _St.stop,
    _ => _St.run,
  },
  _ => _St.todo,
};

/// 一步：圆标和名字；名字长了换行，[one] 只占一行
class _StepRow extends StatelessWidget {
  const _StepRow({required this.look, required this.text, this.right, this.one = false});
  final _St look;
  final String text;
  final Widget? right;
  final bool one;

  @override
  Widget build(BuildContext context) {
    final c = context.cc;
    final (Color? fill, Color ink) = switch (look) {
      _St.ok => (c.green, c.text2),
      _St.run => (null, c.inkTeal),
      _St.ask => (c.orange, c.inkOrange),
      _St.stop => (c.red, c.inkRed),
      _St.todo => (null, c.text3),
    };
    return Row(
      children: [
        Container(
          width: 16,
          height: 16,
          decoration: BoxDecoration(
            color: fill ?? (look == _St.todo ? c.fill : null),
            shape: BoxShape.circle,
            border: look == _St.run ? Border.all(color: c.teal, width: 2) : null,
          ),
          child: switch (look) {
            _St.ok => const Icon(CupertinoIcons.checkmark_alt, size: 11, color: _white),
            _St.ask => const Icon(CupertinoIcons.question, size: 10, color: _white),
            _St.stop => const Icon(CupertinoIcons.xmark, size: 9, color: _white),
            _ => null,
          },
        ),
        const SizedBox(width: 8),
        Expanded(
          child: Text(
            text,
            maxLines: one ? 1 : null,
            overflow: one ? TextOverflow.ellipsis : null,
            style: TextStyle(
              fontSize: 13.5,
              height: 1.4,
              fontWeight: look == _St.todo || look == _St.ok ? FontWeight.w500 : FontWeight.w700,
              color: ink,
            ),
          ),
        ),
        if (right != null) ...[const SizedBox(width: 8), right!],
      ],
    );
  }
}

/// 页头下面一行：做到第几步了；点了去任务信息看每一步
class _Progress extends StatelessWidget {
  const _Progress({required this.task, required this.onTap});
  final AiTaskSummary task;
  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) {
    final l = L.of(context);
    final now = aiStepNow(task.steps);
    return GestureDetector(
      behavior: HitTestBehavior.opaque,
      onTap: onTap,
      child: ConstrainedBox(
        constraints: const BoxConstraints(minHeight: 32),
        child: _StepRow(
          look: now == null ? _St.ok : _stepLook(AiTaskStepState.doing, task.state),
          text: aiTaskProgress(task.steps, l)!,
          one: true,
        ),
      ),
    );
  }
}

/// 主对话里的一行进度：从这段对话开的那件事做到哪了；点了打开它（ai-task.tsx TaskLine）
class AicTaskLine extends StatelessWidget {
  const AicTaskLine({super.key, this.title, required this.task, required this.onOpen});
  final String? title;
  final AiTaskSummary task;
  final VoidCallback onOpen;

  @override
  Widget build(BuildContext context) {
    final l = L.of(context);
    final c = context.cc;
    return GestureDetector(
      behavior: HitTestBehavior.opaque,
      onTap: onOpen,
      child: ConstrainedBox(
        constraints: const BoxConstraints(minHeight: CcSize.mTouch),
        child: Row(
          children: [
            Container(
              width: 8,
              height: 8,
              decoration: BoxDecoration(color: aiTaskDot(task.state, c), shape: BoxShape.circle),
            ),
            const SizedBox(width: 10),
            if (title != null) ...[
              Flexible(
                child: Text(
                  title!,
                  maxLines: 1,
                  overflow: TextOverflow.ellipsis,
                  style: TextStyle(fontSize: 14, fontWeight: FontWeight.w600, color: c.text),
                ),
              ),
              const SizedBox(width: 8),
            ],
            Flexible(
              child: Text(
                aiTaskProgress(task.steps, l) ?? aiTaskSub(task, l, DateTime.now()),
                maxLines: 1,
                overflow: TextOverflow.ellipsis,
                style: TextStyle(fontSize: 12.5, color: c.text2),
              ),
            ),
          ],
        ),
      ),
    );
  }
}

// ---------- 先看计划 ----------

/// AI 先写的计划（10 §17.15 第 23 条；定稿图 移动端-项目-看任务 第 3 屏）：只显示最新的一版
class AicPlanCard extends StatelessWidget {
  const AicPlanCard(this.plan, {super.key});
  final AiTaskPlan plan;

  @override
  Widget build(BuildContext context) {
    final l = L.of(context);
    final c = context.cc;
    final words = TextStyle(fontSize: 14, color: c.text, height: 1.5);
    Widget part(String title, List<String> lines, {bool first = false}) => Container(
      padding: const EdgeInsets.symmetric(vertical: 11),
      decoration: first
          ? null
          : BoxDecoration(
              border: Border(top: BorderSide(color: c.hair)),
            ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        spacing: 4,
        children: [
          Text(
            title,
            style: TextStyle(fontSize: 12.5, fontWeight: FontWeight.w600, color: c.text3),
          ),
          for (final x in lines) Text(x, style: words),
        ],
      ),
    );
    return CcGlass(
      raised: true,
      padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 3),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          part(l.aicTaskPlanSteps, [for (final (i, x) in plan.steps.indexed) '${i + 1}. $x'], first: true),
          if (plan.notDoing.isNotEmpty) part(l.aicTaskPlanNotDoing, plan.notDoing),
          part(l.aicTaskPlanDoneWhen, plan.doneWhen),
          if (plan.touches.isNotEmpty)
            part(l.aicTaskPlanTouches, [for (final x in plan.touches) l.aicTaskPlanTouch(x.what, x.where)]),
        ],
      ),
    );
  }
}

/// 底栏：点头以前改不了代码，「就按这个做」，和改计划的输入框
class AicPlanDock extends StatelessWidget {
  const AicPlanDock({super.key, required this.onAgree, required this.composer});
  final VoidCallback? onAgree;
  final Widget composer;

  /// 比只有输入框时多占的高度
  static const more = 30 + CcSize.mBtnH + 30;

  @override
  Widget build(BuildContext context) {
    final l = L.of(context);
    final c = context.cc;
    return CcGlass(
      blur: true,
      shadow: true,
      radius: CcSize.mBarR,
      padding: const EdgeInsets.all(10),
      child: Column(
        mainAxisSize: MainAxisSize.min,
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          Text(
            l.aicTaskPlanLocked,
            textAlign: TextAlign.center,
            style: TextStyle(fontSize: 12.5, color: c.text2),
          ),
          const SizedBox(height: 8),
          CcPrimaryButton(label: l.aicTaskPlanAgree, onPressed: onAgree),
          const SizedBox(height: 10),
          composer,
        ],
      ),
    );
  }
}

// ---------- 任务信息、停止 ----------

/// 任务信息：来源、代码改动（按仓库）、验收检查、子任务、这个任务的电脑
class AicTaskInfoSheet extends ConsumerStatefulWidget {
  const AicTaskInfoSheet({super.key, required this.sessionId, required this.onUnbuilt, required this.onOpenSession});
  final String sessionId;
  final VoidCallback onUnbuilt;
  final void Function(String id) onOpenSession;

  @override
  ConsumerState<AicTaskInfoSheet> createState() => _AicTaskInfoSheetState();
}

class _AicTaskInfoSheetState extends ConsumerState<AicTaskInfoSheet> {
  @override
  Widget build(BuildContext context) {
    final l = L.of(context);
    final c = context.cc;
    final d = ref.watch(aiTaskProvider(widget.sessionId)).value;
    if (d == null) {
      return const CcSheet(children: [Center(child: CupertinoActivityIndicator())]);
    }
    final w = d.brief?.workItem;
    final r = d.result;
    final stopped = aiTaskStopped(d.task);
    final bug = w?.kind == TicketKind.bug;
    final nav = Navigator.of(context);
    void push(Widget page) => nav
      ..pop()
      ..push(CupertinoPageRoute<void>(builder: (_) => page));
    final link = TextStyle(fontSize: 13, fontWeight: FontWeight.w600, color: c.inkBlue);
    final row = TextStyle(fontSize: 15, color: c.text);
    final small = TextStyle(fontSize: 12.5, color: c.text3);
    Widget section(String title, {String? note, String? action, VoidCallback? onTap}) => Padding(
      padding: const EdgeInsets.fromLTRB(4, 16, 4, 8),
      child: Row(
        children: [
          Expanded(
            child: Text(
              title,
              style: TextStyle(fontSize: 13, fontWeight: FontWeight.w700, color: c.text2),
            ),
          ),
          if (note != null)
            Text(
              note,
              style: TextStyle(fontSize: 12.5, fontWeight: FontWeight.w600, color: c.text3),
            ),
          if (action != null)
            GestureDetector(
              behavior: HitTestBehavior.opaque,
              onTap: onTap,
              child: Text(action, style: link),
            ),
        ],
      ),
    );
    final acc = r?.acceptance;
    return CcSheet(
      children: [
        Padding(
          padding: const EdgeInsets.fromLTRB(4, 4, 4, 0),
          child: Text(
            l.mAicTaskInfo,
            style: TextStyle(fontSize: 20, fontWeight: FontWeight.w800, color: c.text),
          ),
        ),
        if (d.task.steps.isNotEmpty) ...[
          section(l.aicTaskSteps),
          CcCard(
            children: [
              Padding(
                padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 10),
                child: Column(
                  spacing: 10,
                  children: [
                    for (final s in d.task.steps)
                      _StepRow(
                        look: _stepLook(s.state, d.task.state),
                        text: s.title,
                        right: switch (s.ms) {
                          null => null,
                          final ms when ms < 60000 => Text(l.aicTaskStepsMsShort, style: small),
                          final ms => Text(l.aicTaskStepsMs((ms / 60000).round()), style: small),
                        },
                      ),
                  ],
                ),
              ),
            ],
          ),
        ],
        // 点过头的计划，还能回来看
        if (d.plan != null && d.task.plan == null) ...[section(l.aicTaskPlanAgreed), AicPlanCard(d.plan!)],
        if (w != null) ...[
          section(
            l.aicTaskSrcTitle,
            action: bug ? l.aicTaskSrcOpenBug : l.aicTaskSrcOpenRequirement,
            onTap: () => push(TicketPage(id: w.id, onUnbuilt: widget.onUnbuilt)),
          ),
          CcCard(
            children: [
              Padding(
                padding: const EdgeInsets.symmetric(vertical: 12),
                child: Row(
                  children: [
                    Container(
                      width: 32,
                      height: 32,
                      decoration: BoxDecoration(color: c.btnPriBg, borderRadius: BorderRadius.circular(9)),
                      child: const Icon(CupertinoIcons.list_bullet, size: 16, color: _white),
                    ),
                    const SizedBox(width: 12),
                    Expanded(
                      child: Column(
                        crossAxisAlignment: CrossAxisAlignment.start,
                        children: [
                          Text(
                            '${w.no} ${w.title}',
                            maxLines: 1,
                            overflow: TextOverflow.ellipsis,
                            style: TextStyle(fontSize: 15, fontWeight: FontWeight.w700, color: c.text),
                          ),
                          const SizedBox(height: 2),
                          Text(w.kindName, style: small),
                        ],
                      ),
                    ),
                  ],
                ),
              ),
            ],
          ),
        ],
        section(
          l.aicTaskChanges,
          action: r == null ? null : l.mAicTaskOpenChanges,
          onTap: r == null ? null : () => push(_change(r.ticketId)),
        ),
        CcCard(
          children: [
            if (d.changes.isEmpty)
              Padding(
                padding: const EdgeInsets.symmetric(vertical: 14),
                child: SizedBox(
                  width: double.infinity,
                  child: Text(l.aicTaskChangesNone, style: small),
                ),
              ),
            for (final ch in d.changes)
              Padding(
                padding: const EdgeInsets.symmetric(vertical: 13),
                child: Row(
                  children: [
                    Container(
                      width: 28,
                      height: 28,
                      decoration: BoxDecoration(color: c.fill, borderRadius: BorderRadius.circular(8)),
                      child: Icon(CupertinoIcons.chevron_left_slash_chevron_right, size: 13, color: c.text2),
                    ),
                    const SizedBox(width: 12),
                    Expanded(
                      child: Text(
                        ch.repo.isEmpty ? l.aicTaskChangesRoot : ch.repo,
                        maxLines: 1,
                        overflow: TextOverflow.ellipsis,
                        style: row,
                      ),
                    ),
                    Text(l.aicTaskChangesRow(ch.added, ch.files, ch.removed), style: small),
                  ],
                ),
              ),
          ],
        ),
        if (r != null) ...[
          section(_checkName(r, bug, l)),
          CcCard(
            children: [
              if (acc == null)
                Padding(
                  padding: const EdgeInsets.symmetric(vertical: 14),
                  child: SizedBox(
                    width: double.infinity,
                    child: Text(l.aicResAccNone(_checkName(r, bug, l)), style: small),
                  ),
                )
              else ...[
                Padding(
                  padding: const EdgeInsets.symmetric(vertical: 12),
                  child: SizedBox(
                    width: double.infinity,
                    child: Text(l.aicResAccExpected(acc.expected), style: TextStyle(fontSize: 14, color: c.text2)),
                  ),
                ),
                _Kv(
                  l.aicResAccAuthor,
                  acc.authorKind == AcceptanceCheckViewAuthorKind.human
                      ? l.aicResAccByHuman
                      : l.aicResAccByBlindSession,
                ),
                _Kv(
                  l.aicResAccConfirmed,
                  acc.confirmedBy != null
                      ? l.aicResAccConfirmedBy(
                          acc.confirmedAt == null ? '' : shortTime(acc.confirmedAt!, l, DateTime.now()),
                          acc.confirmedBy!,
                        )
                      : acc.needConfirm
                      ? l.aicResAccNotYet
                      : l.aicResAccNotNeeded,
                ),
              ],
            ],
          ),
          Padding(
            padding: const EdgeInsets.fromLTRB(4, 10, 4, 0),
            child: Text(l.aicResAccFoot, style: small),
          ),
        ] else ...[
          section(
            l.aicTaskChecks,
            note: d.checksRun
                ? l.aicTaskChecksRan
                : stopped
                ? l.aicTaskChecksStopped
                : l.aicTaskChecksNotYet,
          ),
          CcCard(
            children: [
              if (stopped || (d.brief?.acceptance ?? const []).isEmpty)
                Padding(
                  padding: const EdgeInsets.symmetric(vertical: 14),
                  child: SizedBox(
                    width: double.infinity,
                    child: Text(stopped ? l.aicTaskChecksLater : l.aicTaskChecksNone, style: small),
                  ),
                )
              else
                for (final a in d.brief!.acceptance)
                  Padding(
                    padding: const EdgeInsets.symmetric(vertical: 13),
                    child: Row(
                      children: [
                        Container(
                          width: 18,
                          height: 18,
                          decoration: BoxDecoration(
                            shape: BoxShape.circle,
                            border: Border.all(color: c.borderCtl, width: 1.5),
                          ),
                        ),
                        const SizedBox(width: 12),
                        Expanded(child: Text(a, style: row)),
                      ],
                    ),
                  ),
            ],
          ),
          if (!stopped)
            Padding(
              padding: const EdgeInsets.fromLTRB(4, 10, 4, 0),
              child: Text(l.aicTaskChecksFoot, style: small),
            ),
        ],
        if (d.subtasks.isNotEmpty) ...[
          section(l.aicTaskSubtasks(d.subtasks.length)),
          CcCard(
            children: [
              for (final s in d.subtasks)
                GestureDetector(
                  behavior: HitTestBehavior.opaque,
                  onTap: () {
                    nav.pop();
                    widget.onOpenSession(s.sessionId);
                  },
                  child: Padding(
                    padding: const EdgeInsets.symmetric(vertical: 13),
                    child: Row(
                      children: [
                        Expanded(
                          child: Text(
                            s.title ?? l.aicTopicUntitled,
                            maxLines: 1,
                            overflow: TextOverflow.ellipsis,
                            style: row,
                          ),
                        ),
                        CcTag(aiTaskStateLabel(s.state, l), tone: _tagTone(s.state)),
                      ],
                    ),
                  ),
                ),
            ],
          ),
        ],
        section(l.aicTaskPc),
        CcCard(
          children: [
            AicTaskPcRow(
              pc: d.computer,
              aiUsing: d.task.state == AiTaskStateT.running,
              onView: (pc) => push(AicComputerViewPage(pc: pc, sessionId: widget.sessionId)),
            ),
          ],
        ),
      ],
    );
  }

  Widget _change(String ticketId) => Builder(
    builder: (context) => ChangePage(
      id: ticketId,
      onUnbuilt: widget.onUnbuilt,
      onLog: () => Navigator.of(context).pushReplacement(
        CupertinoPageRoute<void>(
          builder: (_) => TicketPage(id: ticketId, tab: 'log', onUnbuilt: widget.onUnbuilt),
        ),
      ),
    ),
  );
}

class _Kv extends StatelessWidget {
  const _Kv(this.k, this.v);
  final String k;
  final String v;

  @override
  Widget build(BuildContext context) {
    final c = context.cc;
    return Padding(
      padding: const EdgeInsets.symmetric(vertical: 12),
      child: Row(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          SizedBox(
            width: 88,
            child: Text(k, style: TextStyle(fontSize: 14, color: c.text3)),
          ),
          Expanded(
            child: Text(v, style: TextStyle(fontSize: 14, color: c.text)),
          ),
        ],
      ),
    );
  }
}

/// 「停止」先确认一次，防误触：已做的不撤销、正在跑的命令会被打断、停了可以接着做。返回要不要停。
Future<bool> confirmTaskStop(BuildContext context, {String? doing}) async {
  final l = L.of(context);
  final c = context.cc;
  Widget line(IconData icon, Color color, String text) => Padding(
    padding: const EdgeInsets.symmetric(vertical: 10),
    child: Row(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        Padding(
          padding: const EdgeInsets.only(top: 2),
          child: Icon(icon, size: 17, color: color),
        ),
        const SizedBox(width: 12),
        Expanded(
          child: Text(text, style: TextStyle(fontSize: 15, color: c.text2, height: 1.45)),
        ),
      ],
    ),
  );
  final ok = await showCupertinoModalPopup<bool>(
    context: context,
    builder: (sheet) => CcSheet(
      children: [
        const SizedBox(height: 6),
        Center(
          child: Container(
            width: 52,
            height: 52,
            decoration: BoxDecoration(color: tint(c.red, .14), borderRadius: BorderRadius.circular(14)),
            child: Center(
              child: Container(
                width: 18,
                height: 18,
                decoration: BoxDecoration(color: c.btnDangerBg, borderRadius: BorderRadius.circular(4)),
              ),
            ),
          ),
        ),
        const SizedBox(height: 14),
        Text(
          l.mAicTaskStopTitle,
          textAlign: TextAlign.center,
          style: TextStyle(fontSize: 20, fontWeight: FontWeight.w800, color: c.text),
        ),
        const SizedBox(height: 6),
        Text(
          doing == null ? l.mAicTaskStopSubIdle : l.mAicTaskStopSub(doing),
          textAlign: TextAlign.center,
          style: TextStyle(fontSize: 14, color: c.text3),
        ),
        const SizedBox(height: 16),
        CcCard(
          children: [
            line(CupertinoIcons.checkmark_alt, c.inkGreen, l.mAicTaskStopKeep),
            line(CupertinoIcons.exclamationmark_triangle, c.inkOrange, l.mAicTaskStopCut),
            line(CupertinoIcons.arrow_counterclockwise, c.text3, l.mAicTaskStopLater),
          ],
        ),
        const SizedBox(height: 16),
        CcPrimaryButton(label: l.mAicTaskStopConfirm, danger: true, onPressed: () => Navigator.of(sheet).pop(true)),
        const SizedBox(height: 10),
        CcPrimaryButton(label: l.mAicTaskStopCancel, secondary: true, onPressed: () => Navigator.of(sheet).pop(false)),
      ],
    ),
  );
  return ok ?? false;
}

// ---------- 对话里 ----------

/// 任务单：会话的第一条，系统按工作项拼的；AI 补充的单独标出
class AicTaskBrief extends StatelessWidget {
  const AicTaskBrief(this.brief, {super.key});
  final AiTaskBrief brief;

  @override
  Widget build(BuildContext context) {
    final l = L.of(context);
    final c = context.cc;
    final b = brief;
    final at = shortTime(b.at, l, DateTime.now());
    final w = b.workItem;
    return Container(
      padding: const EdgeInsets.fromLTRB(16, 14, 16, 14),
      decoration: BoxDecoration(
        color: c.well,
        borderRadius: BorderRadius.circular(CcSize.mGroupR),
        border: Border.all(color: c.hair),
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Row(
            children: [
              Expanded(
                child: Text(
                  l.aicTaskBrief,
                  style: TextStyle(fontSize: 14, fontWeight: FontWeight.w700, color: c.text),
                ),
              ),
              Text(
                w == null ? at : l.aicTaskBriefFrom(at, w.kindName, w.no),
                style: TextStyle(fontSize: 12, color: c.text3),
              ),
            ],
          ),
          const SizedBox(height: 8),
          Text(b.goal, style: TextStyle(fontSize: 14, color: c.text2, height: 1.55)),
          if (b.how != null) ...[
            const SizedBox(height: 6),
            Text(l.aicTaskBriefHow(b.how!), style: TextStyle(fontSize: 12.5, color: c.text3, height: 1.5)),
          ],
          if (b.aiNotes != null) ...[
            const SizedBox(height: 6),
            Text(l.aicTaskBriefAi(b.aiNotes!), style: TextStyle(fontSize: 12.5, color: c.text3, height: 1.5)),
          ],
        ],
      ),
    );
  }
}

const _reads = {'computer_read_file', 'computer_list_files', 'computer_search'};

/// 一串工具调用里的事实：看了几个文件、改了几个文件几行、跑了几条命令（ai-task.tsx didOf）
({int read, int changed, int added, int removed, int runs, int failedRuns, int pending, List<AiItem> rest}) aicDidOf(
  List<AiItem> items,
) {
  final read = <int>{};
  final changed = <String, (int, int)>{};
  var runs = 0, failedRuns = 0, pending = 0;
  final rest = <AiItem>[];
  for (final x in items) {
    if (x.change case final ch?) {
      final (a, r) = changed[ch.path] ?? (0, 0);
      changed[ch.path] = (a + ch.added, r + ch.removed);
    } else if (x.command case final cmd?) {
      runs += 1;
      if (cmd.exitCode == null) {
        pending += 1;
      } else if (cmd.exitCode != 0) {
        failedRuns += 1;
      }
    } else if (_reads.contains(x.tool?.name) && (x.tool?.outcome ?? AiCallOutcome.done) == AiCallOutcome.done) {
      read.add(x.id);
    } else {
      rest.add(x);
    }
  }
  return (
    read: read.length,
    changed: changed.length,
    added: changed.values.fold(0, (n, v) => n + v.$1),
    removed: changed.values.fold(0, (n, v) => n + v.$2),
    runs: runs,
    failedRuns: failedRuns,
    pending: pending,
    rest: rest,
  );
}

class _DidRow extends StatelessWidget {
  const _DidRow({required this.icon, required this.what, this.sub, this.right});
  final IconData icon;
  final String what;
  final String? sub;
  final String? right;

  @override
  Widget build(BuildContext context) {
    final c = context.cc;
    return Padding(
      padding: const EdgeInsets.symmetric(vertical: 7),
      child: Row(
        children: [
          Icon(icon, size: 14, color: c.text2),
          const SizedBox(width: 10),
          Text(
            what,
            style: TextStyle(fontSize: 14, fontWeight: FontWeight.w600, color: c.text),
          ),
          if (sub != null) ...[
            const SizedBox(width: 8),
            Expanded(
              child: Text(
                sub!,
                maxLines: 1,
                overflow: TextOverflow.ellipsis,
                style: TextStyle(fontSize: 12.5, color: c.text3),
              ),
            ),
          ] else
            const Spacer(),
          if (right != null) Text(right!, style: TextStyle(fontSize: 12.5, color: c.text3)),
        ],
      ),
    );
  }
}

/// 一段改动后来怎么样了（和 PC ai-data.ts changeFate 同一套）：最近一次判定之前的改动都在那次提交里，之后的还没提交；
/// 做完了又没有判定的说不清，返回空，只写行数
String? aicChangeFate(AiTaskSummary x, AiTaskResult? result, String? at, L l) {
  if (result != null && (at == null || !DateTime.parse(at).isAfter(DateTime.parse(result.checkedAt)))) {
    return switch (result.stage) {
      AiTaskResultStage.review => l.aicTaskDidSubmitted,
      AiTaskResultStage.rejected => l.aicTaskDidRejected,
      _ => l.aicTaskDidApproved,
    };
  }
  if (x.state == AiTaskStateT.review) return l.aicTaskDidSubmitted;
  return x.state == AiTaskStateT.done ? null : l.aicTaskDidOpen;
}

/// 连在一起的几次工具调用收成一块：看了几个文件、改了几个文件、跑了几条命令；别的工具照常一行
class AicTaskDid extends StatelessWidget {
  const AicTaskDid({super.key, required this.items, required this.line, this.fate});
  final List<AiItem> items;
  final Widget Function(AiItem x) line;

  /// 这些改动后来怎么样了；空：说不清，只写行数
  final String? fate;

  @override
  Widget build(BuildContext context) {
    final l = L.of(context);
    final c = context.cc;
    final d = aicDidOf(items);
    final rows = [
      if (d.read > 0) _DidRow(icon: CupertinoIcons.doc, what: l.aicTaskDidRead(d.read)),
      if (d.changed > 0)
        _DidRow(
          icon: CupertinoIcons.chevron_left_slash_chevron_right,
          what: l.aicTaskDidChange(d.changed),
          sub: [l.aicTaskDidLines(d.added, d.removed), ?fate].join(' · '),
        ),
      if (d.runs > 0)
        _DidRow(
          icon: CupertinoIcons.chevron_right_square,
          what: l.aicTaskDidRun(d.runs),
          sub: d.pending > 0
              ? l.aicTaskDidRunPending
              : d.failedRuns > 0
              ? l.aicTaskDidRunFailed(d.failedRuns)
              : l.aicTaskDidRunOk,
        ),
    ];
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        if (rows.isNotEmpty)
          Container(
            padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 5),
            decoration: BoxDecoration(
              color: c.well,
              borderRadius: BorderRadius.circular(14),
              border: Border.all(color: c.hair),
            ),
            child: Column(children: rows),
          ),
        for (final (i, x) in d.rest.indexed) ...[if (rows.isNotEmpty || i > 0) const SizedBox(height: 10), line(x)],
      ],
    );
  }
}

enum AicQuestionState { live, voided, answered }

/// AI 停下来问人：还没答的是一张卡，点个回答就发出去；停了以后作废；答过的收成一行
class AicTaskQuestion extends StatelessWidget {
  const AicTaskQuestion({
    super.key,
    required this.item,
    required this.state,
    required this.busy,
    required this.onAnswer,
  });
  final AiItem item;
  final AicQuestionState state;
  final bool busy;
  final void Function(String text) onAnswer;

  @override
  Widget build(BuildContext context) {
    final l = L.of(context);
    final c = context.cc;
    final q = item.question!;
    switch (state) {
      case AicQuestionState.answered:
        return Row(
          children: [
            Icon(CupertinoIcons.question_circle, size: 12, color: c.text3),
            const SizedBox(width: 6),
            Expanded(
              child: Text(l.aicTaskQAsked(q.text), style: TextStyle(fontSize: 12, color: c.text3)),
            ),
          ],
        );
      case AicQuestionState.voided:
        return CcGlass(
          raised: true,
          padding: const EdgeInsets.fromLTRB(16, 14, 16, 14),
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Row(
                children: [
                  Expanded(
                    child: Text(
                      q.text,
                      style: TextStyle(
                        fontSize: 15,
                        fontWeight: FontWeight.w600,
                        color: c.text3,
                        decoration: TextDecoration.lineThrough,
                      ),
                    ),
                  ),
                  CcTag(l.aicTaskQVoided),
                ],
              ),
              const SizedBox(height: 6),
              Text(l.aicTaskQVoidedSub, style: TextStyle(fontSize: 13, color: c.text3, height: 1.5)),
            ],
          ),
        );
      case AicQuestionState.live:
        return Container(
          padding: const EdgeInsets.fromLTRB(16, 14, 16, 16),
          decoration: BoxDecoration(
            color: c.glass2,
            borderRadius: BorderRadius.circular(CcSize.mGroupR),
            border: Border.all(color: tint(c.orange, .6), width: 1.5),
          ),
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              Row(
                children: [
                  Container(
                    width: 22,
                    height: 22,
                    decoration: BoxDecoration(color: c.btnWarnBg, shape: BoxShape.circle),
                    child: const Icon(CupertinoIcons.question, size: 13, color: _white),
                  ),
                  const SizedBox(width: 10),
                  Expanded(
                    child: Text(
                      q.text,
                      style: TextStyle(fontSize: 16, fontWeight: FontWeight.w700, color: c.text),
                    ),
                  ),
                  if (item.at != null)
                    Text(shortTime(item.at!, l, DateTime.now()), style: TextStyle(fontSize: 12, color: c.text3)),
                ],
              ),
              if (q.why != null) ...[
                const SizedBox(height: 8),
                Text(q.why!, style: TextStyle(fontSize: 14, color: c.text2, height: 1.5)),
              ],
              for (final (i, o) in q.options.indexed) ...[
                SizedBox(height: i == 0 ? 14 : 10),
                CcPrimaryButton(label: o, secondary: i > 0, onPressed: busy ? null : () => onAnswer(o)),
              ],
            ],
          ),
        );
    }
  }
}

/// 已停止 · 停之前做到哪了：已完成 / 没做 / 不确定，都按记录算，不由 AI 说
class AicTaskStopped extends StatelessWidget {
  const AicTaskStopped({super.key, required this.item, required this.items, required this.task});
  final AiItem item;
  final List<AiItem> items;
  final AiTaskSummary task;

  @override
  Widget build(BuildContext context) {
    final l = L.of(context);
    final c = context.cc;
    final e = item.end!;
    final d = aicDidOf([
      for (final x in items)
        if (x.kind == AiItemKind.tool) x,
    ]);
    final done = [
      if (d.read > 0) _DidRow(icon: CupertinoIcons.doc, what: l.aicTaskDidRead(d.read)),
      if (d.changed > 0)
        _DidRow(
          icon: CupertinoIcons.chevron_left_slash_chevron_right,
          what: l.aicTaskDidChange(d.changed),
          right: l.aicTaskStopUncommitted,
        ),
      if (d.runs - d.pending > 0)
        _DidRow(icon: CupertinoIcons.chevron_right_square, what: l.aicTaskDidRun(d.runs - d.pending)),
    ];
    // 没做：排着没开始的调用、没做完的步骤，和系统检查
    final notDone = [
      for (final k in e.calls)
        if (k.outcome == AiCallOutcome.notRun)
          _DidRow(
            icon: CupertinoIcons.chevron_right_square,
            what: aicToolLabel(l, k.tool),
            right: l.aicTaskStopNotStarted,
          ),
      for (final s in task.steps)
        if (s.state != AiTaskStepState.done) _DidRow(icon: CupertinoIcons.eye, what: s.title),
      _DidRow(icon: CupertinoIcons.shield, what: l.aicTaskStepCheck),
    ];
    final unsure = [
      for (final k in e.calls)
        if (k.outcome == AiCallOutcome.inDoubt)
          _DidRow(
            icon: CupertinoIcons.chevron_right_square,
            what: aicToolLabel(l, k.tool),
            right: l.aicTaskStopInFlight,
          ),
    ];
    Widget box(String title, Color ink, Color bg, List<Widget> rows) => Container(
      width: double.infinity,
      padding: const EdgeInsets.fromLTRB(14, 10, 14, 6),
      decoration: BoxDecoration(color: bg, borderRadius: BorderRadius.circular(12)),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Text(
            title,
            style: TextStyle(fontSize: 12.5, fontWeight: FontWeight.w700, color: ink),
          ),
          const SizedBox(height: 2),
          if (rows.isEmpty)
            Padding(
              padding: const EdgeInsets.symmetric(vertical: 6),
              child: Text(l.aicTaskStopNothing, style: TextStyle(fontSize: 12.5, color: c.text3)),
            )
          else
            ...rows,
        ],
      ),
    );
    return Container(
      padding: const EdgeInsets.fromLTRB(16, 14, 16, 14),
      decoration: BoxDecoration(
        color: c.glass2,
        borderRadius: BorderRadius.circular(CcSize.mGroupR),
        border: Border.all(color: tint(c.red, .45), width: 1.5),
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Row(
            children: [
              Container(
                width: 22,
                height: 22,
                decoration: BoxDecoration(color: c.btnDangerBg, borderRadius: BorderRadius.circular(6)),
                child: Center(
                  child: Container(
                    width: 8,
                    height: 8,
                    decoration: BoxDecoration(color: _white, borderRadius: BorderRadius.circular(2)),
                  ),
                ),
              ),
              const SizedBox(width: 10),
              Expanded(
                child: Text(
                  l.mAicTaskStoppedTitle,
                  style: TextStyle(fontSize: 16, fontWeight: FontWeight.w700, color: c.text),
                ),
              ),
              if (item.at != null)
                Text(shortTime(item.at!, l, DateTime.now()), style: TextStyle(fontSize: 12, color: c.text3)),
            ],
          ),
          const SizedBox(height: 12),
          box(l.aicTaskStopDone, c.inkGreen, tint(c.green, .1), done),
          const SizedBox(height: 8),
          box(l.aicTaskStopNotDone, c.text2, c.fill, notDone),
          if (unsure.isNotEmpty) ...[
            const SizedBox(height: 8),
            box(l.aicTaskStopUnsure, c.inkOrange, tint(c.orange, .12), unsure),
          ],
          const SizedBox(height: 10),
          Text(
            [if (unsure.isNotEmpty) l.aicTaskStopUnsureSub, l.aicTaskStopFoot].join(''),
            style: TextStyle(fontSize: 13, color: c.text2, height: 1.5),
          ),
        ],
      ),
    );
  }
}

// ---------- 结果卡 ----------

/// 撤掉改动、改之前跑：要失败才对
/// 改动还没合入任何分支的阶段，后面的阶段自己会写到了哪
const _unmerged = {AiTaskResultStage.review, AiTaskResultStage.rejected, AiTaskResultStage.merge};
final _mustFail = RegExp(r'^(base-|reverse-|browser-base)');

/// 验收检查按工作项类型叫：Bug 叫复现检查，需求叫验收检查
String _checkName(AiTaskResult r, bool bug, L l) => switch (r.acceptance?.kind) {
  AcceptanceCheckViewKind.repro => l.aicResCheckNameRepro,
  AcceptanceCheckViewKind.acceptance => l.aicResCheckNameAcceptance,
  _ => bug ? l.aicResCheckNameRepro : l.aicResCheckNameAcceptance,
};

/// 一项检查叫什么：同一种在几个仓库都跑了，带上仓库名（ai-result.tsx evName）
String _evName(AiEvidence e, AiTaskResult r, bool bug, L l) {
  final check = _checkName(r, bug, l);
  final name = switch (e.kind) {
    'base-accept' => l.aicResCkBaseAccept(check),
    'head-accept' => l.aicResCkHeadAccept(check),
    'reverse-accept' => l.aicResCkReverseAccept,
    'base-repro' => l.aicResCkBaseRepro,
    'head-repro' => l.aicResCkHeadRepro,
    'reverse-repro' => l.aicResCkReverseRepro,
    'browser-base' || 'base-browser' => l.aicResCkBaseBrowser,
    'browser-head' || 'head-browser' => l.aicResCkHeadBrowser,
    'head-tests' => l.aicResCkHeadTests,
    'head-typecheck' => l.aicResCkHeadTypecheck,
    'head-build' => l.aicResCkHeadBuild,
    'head-ratchet' => l.aicResCkHeadRatchet,
    _ => l.aicResCkOther,
  };
  return r.evidence.where((x) => x.kind == e.kind).length > 1 ? '$name · ${e.repo}' : name;
}

String _evResult(AiEvidence e, L l) {
  if (e.kind.startsWith('reverse-')) return e.ok ? l.aicResRReversedOk : l.aicResRReversedBad;
  if (_mustFail.hasMatch(e.kind)) return e.ok ? l.aicResRFailedOk : l.aicResRFailedBad;
  return e.ok ? l.aicResRPass : l.aicResRFail(e.exitCode ?? '?');
}

String _reason(String r, L l) => switch (r) {
  'protected:touched_existing_tests' => l.aicResReasonProtectedTouchedExistingTests,
  'protected:high_risk_path' => l.aicResReasonProtectedHighRiskPath,
  'protected:dependency_change' => l.aicResReasonProtectedDependencyChange,
  'protected:ci_config' => l.aicResReasonProtectedCiConfig,
  'protected:generated_file' => l.aicResReasonProtectedGeneratedFile,
  'protected:stopped_for_tests' => l.aicResReasonProtectedStoppedForTests,
  'protected:acceptance_check' => l.aicResReasonProtectedAcceptanceCheck,
  'no_acceptance' => l.aicResReasonNoAcceptance,
  'no_repro' => l.aicResReasonNoRepro,
  'no_reverse' => l.aicResReasonNoReverse,
  'acceptance_not_failing_before' => l.aicResReasonAcceptanceNotFailingBefore,
  'acceptance_not_failing_reversed' => l.aicResReasonAcceptanceNotFailingReversed,
  'facts.not_via_git_proxy' => l.aicResReasonFactsNotViaGitProxy,
  'facts.head_mismatch' => l.aicResReasonFactsHeadMismatch,
  'facts.no_changes' => l.aicResReasonFactsNoChanges,
  'facts' => l.aicResReasonFacts,
  _ => l.aicResReasonOther(r),
};

String _short(String commit) => commit
    .split(' ')
    .map((x) {
      final at = x.indexOf('@');
      if (at < 0) return x.length > 7 ? x.substring(0, 7) : x;
      final sha = x.substring(at + 1);
      return '${x.substring(0, at)}@${sha.length > 7 ? sha.substring(0, 7) : sha}';
    })
    .join(' ');

String _fileName(String path) => path.split('/').last;

class _EvChip extends StatelessWidget {
  const _EvChip(this.n, this.onTap);
  final int n;
  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) {
    final c = context.cc;
    return GestureDetector(
      behavior: HitTestBehavior.opaque,
      onTap: onTap,
      child: Container(
        padding: const EdgeInsets.symmetric(horizontal: 7, vertical: 3),
        decoration: BoxDecoration(
          color: c.fill,
          borderRadius: BorderRadius.circular(6),
          border: Border.all(color: c.hair),
        ),
        child: Text(
          L.of(context).aicResEv(n),
          style: TextStyle(fontSize: 11.5, fontWeight: FontWeight.w600, color: c.text2),
        ),
      ),
    );
  }
}

/// 检查逐项前面的圆点：过了绿勾，没过红叉
class _Ck extends StatelessWidget {
  const _Ck(this.ok);
  final bool ok;

  @override
  Widget build(BuildContext context) {
    final c = context.cc;
    return Container(
      width: 18,
      height: 18,
      decoration: BoxDecoration(color: ok ? c.green : c.red, shape: BoxShape.circle),
      child: Icon(ok ? CupertinoIcons.checkmark_alt : CupertinoIcons.xmark, size: ok ? 12 : 10, color: _white),
    );
  }
}

/// 点开的证据：这项检查跑了什么、结果、在哪跑、哪次提交
Future<void> showAicEvidence(BuildContext context, AiEvidence e, String name) {
  final l = L.of(context);
  final c = context.cc;
  Widget kv(String k, Widget v) => Padding(
    padding: const EdgeInsets.symmetric(vertical: 13),
    child: Row(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        SizedBox(
          width: 82,
          child: Text(k, style: TextStyle(fontSize: 14.5, color: c.text3)),
        ),
        Expanded(child: v),
      ],
    ),
  );
  final val = TextStyle(fontSize: 14.5, color: c.text, height: 1.45);
  return showCupertinoModalPopup<void>(
    context: context,
    builder: (_) => CcSheet(
      children: [
        Padding(
          padding: const EdgeInsets.fromLTRB(4, 4, 4, 0),
          child: Row(
            children: [
              CcTag(l.aicResEv(e.no)),
              const SizedBox(width: 10),
              Expanded(
                child: Text(
                  name,
                  style: TextStyle(fontSize: 20, fontWeight: FontWeight.w800, color: c.text),
                ),
              ),
              _Ck(e.ok),
            ],
          ),
        ),
        const SizedBox(height: 14),
        CcCard(
          children: [
            kv(
              l.mAicResEvResult,
              Text(
                _evResult(e, l),
                style: TextStyle(fontSize: 14.5, fontWeight: FontWeight.w700, color: e.ok ? c.inkGreen : c.inkRed),
              ),
            ),
            kv(l.mAicResEvWhere, Text(l.mAicResEvWhereV, style: val)),
            kv(
              l.mAicResEvCommit,
              Text(
                l.mAicResEvCommitV(
                  shortTime(e.at, l, DateTime.now()),
                  e.exitCode ?? '—',
                  e.commitSha.length > 7 ? e.commitSha.substring(0, 7) : e.commitSha,
                ),
                style: val,
              ),
            ),
          ],
        ),
        if (e.command.isNotEmpty) ...[
          CcSection(l.mAicResEvCmd),
          Container(
            padding: const EdgeInsets.all(14),
            decoration: BoxDecoration(color: c.codeBg, borderRadius: BorderRadius.circular(12)),
            child: Text(
              e.command,
              style: TextStyle(fontSize: 12.5, color: c.text2, fontFamily: 'Menlo', height: 1.5),
            ),
          ),
        ],
      ],
    ),
  );
}

/// 审核以后的步骤按项目流程来（同 PC 右栏「接下来」）：有测试段是合入 → 发测试 → 复测；没有的合回主分支，有正式段再发正式
List<AiTaskResultStage> _nextOf(DeliveryStages s) => [
  AiTaskResultStage.review,
  AiTaskResultStage.merge,
  if (s.test || s.production) AiTaskResultStage.release,
  if (s.test) AiTaskResultStage.retest,
];

/// 一轮的结果卡：放在任务对话的最后（ai-result.tsx TaskResultCard）。按钮在页面底栏（[AicResultDock]）。
class AicTaskResultCard extends StatelessWidget {
  const AicTaskResultCard({super.key, required this.result, required this.bug, required this.onOpenTicket});
  final AiTaskResult result;

  /// 来源是 Bug：验收检查叫复现检查
  final bool bug;
  final void Function(String id) onOpenTicket;

  @override
  Widget build(BuildContext context) {
    final l = L.of(context);
    final c = context.cc;
    final r = result;
    final now = DateTime.now();
    final (Color edge, CcTagTone tone, IconData vIcon, String verdict) = switch (r.result) {
      AiTaskResultResult.pass => (c.green, CcTagTone.green, CupertinoIcons.checkmark_alt, l.aicResVerdictPass),
      AiTaskResultResult.fail => (c.red, CcTagTone.red, CupertinoIcons.xmark, l.aicResVerdictFail),
      _ => (c.orange, CcTagTone.orange, CupertinoIcons.question_circle, l.aicResVerdictNeedsHuman),
    };
    final locked = r.files.where((f) => f.protected).toList();
    final prot = r.reasons.where((x) => x.startsWith('protected:')).toList();
    final why = r.reasons.where((x) => !x.startsWith('protected:') && !x.startsWith('failed:')).toList();
    final repos = {for (final f in r.files) f.path.split('/').first};
    final added = r.files.fold(0, (n, f) => n + f.added);
    final removed = r.files.fold(0, (n, f) => n + f.removed);
    void ev(AiEvidence e) => unawaited(showAicEvidence(context, e, _evName(e, r, bug, l)));
    AiEvidence? byNo(int n) => r.evidence.where((e) => e.no == n).firstOrNull;
    final small = TextStyle(fontSize: 12.5, color: c.text3);
    final head = TextStyle(fontSize: 12.5, fontWeight: FontWeight.w600, color: c.text3);
    final next = _nextOf(r.stages);
    final test = r.stages.test;
    final at = next.indexOf(r.stage);
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        Row(
          children: [
            Container(
              width: 22,
              height: 22,
              decoration: BoxDecoration(color: c.fill, borderRadius: BorderRadius.circular(6)),
              child: Icon(CupertinoIcons.shield, size: 13, color: c.text2),
            ),
            const SizedBox(width: 8),
            Expanded(child: Text(l.mAicResSys, style: small)),
          ],
        ),
        const SizedBox(height: 10),
        Container(
          padding: const EdgeInsets.fromLTRB(16, 14, 16, 14),
          decoration: BoxDecoration(
            color: c.glass2,
            borderRadius: BorderRadius.circular(CcSize.mGroupR),
            border: Border.all(color: tint(edge, .55), width: 1.5),
          ),
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              Row(
                children: [
                  Container(
                    width: 28,
                    height: 28,
                    decoration: BoxDecoration(color: c.fill, borderRadius: BorderRadius.circular(8)),
                    child: Icon(CupertinoIcons.shield, size: 15, color: c.text2),
                  ),
                  const SizedBox(width: 10),
                  Expanded(
                    child: Text(
                      l.aicResTitle(r.roundNo),
                      style: TextStyle(fontSize: 16, fontWeight: FontWeight.w700, color: c.text),
                    ),
                  ),
                  Text(shortTime(r.checkedAt, l, now), style: small),
                ],
              ),
              const SizedBox(height: 10),
              Row(
                children: [
                  CcTag(verdict, tone: tone, icon: vIcon),
                  const SizedBox(width: 6),
                  CcTag(
                    r.level.name.toUpperCase(),
                    tone: switch (r.level) {
                      AiTaskResultLevel.l2 => CcTagTone.red,
                      AiTaskResultLevel.l1 => CcTagTone.blue,
                      _ => CcTagTone.neutral,
                    },
                  ),
                  const SizedBox(width: 10),
                  Expanded(
                    child: Text(
                      _short(r.commit),
                      textAlign: TextAlign.right,
                      maxLines: 1,
                      overflow: TextOverflow.ellipsis,
                      style: small.copyWith(fontFamily: 'Menlo'),
                    ),
                  ),
                ],
              ),
              if (prot.isNotEmpty) ...[
                const SizedBox(height: 12),
                Container(
                  padding: const EdgeInsets.fromLTRB(14, 10, 14, 12),
                  decoration: BoxDecoration(color: tint(c.orange, .12), borderRadius: BorderRadius.circular(12)),
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      Row(
                        children: [
                          Icon(CupertinoIcons.lock, size: 14, color: c.inkOrange),
                          const SizedBox(width: 6),
                          Expanded(
                            child: Text(
                              locked.isNotEmpty
                                  ? l.aicResProtFile(_fileName(locked.first.path))
                                  : _reason(prot.first, l),
                              style: TextStyle(fontSize: 14, fontWeight: FontWeight.w700, color: c.inkOrange),
                            ),
                          ),
                        ],
                      ),
                      const SizedBox(height: 4),
                      Text(l.aicResProtSub, style: TextStyle(fontSize: 13, color: c.text2, height: 1.45)),
                    ],
                  ),
                ),
              ],
              if (why.isNotEmpty) ...[
                const SizedBox(height: 10),
                Text(
                  l.aicResWhy(why.map((x) => _reason(x.split(':').first, l)).join(l.aicResSep)),
                  style: TextStyle(fontSize: 13, color: c.text2, height: 1.45),
                ),
              ],
              const SizedBox(height: 14),
              Text(r.evidence.isEmpty ? l.aicResNoChecks : l.mAicResChecks(r.evidence.length), style: head),
              for (final e in r.evidence)
                Padding(
                  padding: const EdgeInsets.only(top: 10),
                  child: Row(
                    children: [
                      _Ck(e.ok),
                      const SizedBox(width: 10),
                      Expanded(
                        child: Text.rich(
                          TextSpan(
                            text: _evName(e, r, bug, l),
                            style: TextStyle(fontSize: 14, fontWeight: FontWeight.w600, color: c.text),
                            children: [
                              TextSpan(
                                text: '  ${_evResult(e, l)}',
                                style: e.ok
                                    ? small
                                    : TextStyle(fontSize: 12.5, fontWeight: FontWeight.w600, color: c.inkRed),
                              ),
                            ],
                          ),
                          maxLines: 1,
                          overflow: TextOverflow.ellipsis,
                        ),
                      ),
                      const SizedBox(width: 8),
                      _EvChip(e.no, () => ev(e)),
                    ],
                  ),
                ),
              const SizedBox(height: 16),
              Container(height: 1, color: c.hair),
              const SizedBox(height: 14),
              Row(
                children: [
                  Expanded(
                    child: Text(
                      repos.length == 1 ? l.aicResFilesIn(repos.first) : l.aicResFiles,
                      maxLines: 1,
                      overflow: TextOverflow.ellipsis,
                      style: head,
                    ),
                  ),
                  GestureDetector(
                    behavior: HitTestBehavior.opaque,
                    onTap: () => onOpenTicket(r.ticketId),
                    child: Text(
                      l.mAicTaskOpenChanges,
                      style: TextStyle(fontSize: 13, fontWeight: FontWeight.w600, color: c.inkBlue),
                    ),
                  ),
                ],
              ),
              for (final f in r.files)
                Padding(
                  padding: const EdgeInsets.only(top: 9),
                  child: Row(
                    children: [
                      Icon(
                        f.protected ? CupertinoIcons.lock : CupertinoIcons.doc,
                        size: 14,
                        color: f.protected ? c.inkOrange : c.text3,
                      ),
                      const SizedBox(width: 8),
                      Expanded(
                        child: Text(
                          _fileName(f.path),
                          maxLines: 1,
                          overflow: TextOverflow.ellipsis,
                          style: TextStyle(
                            fontSize: 13.5,
                            fontFamily: 'Menlo',
                            fontWeight: f.protected ? FontWeight.w700 : FontWeight.w400,
                            color: f.protected ? c.inkOrange : c.text,
                          ),
                        ),
                      ),
                      Text('+${f.added} −${f.removed}', style: small.copyWith(fontFamily: 'Menlo')),
                    ],
                  ),
                ),
              const SizedBox(height: 8),
              Text(
                [
                  l.aicResFilesFoot(added, r.files.length, removed),
                  if (_unmerged.contains(r.stage)) l.aicResFilesUnmerged,
                ].join(l.rtDot),
                style: small,
              ),
              if (r.claims.isNotEmpty) ...[
                const SizedBox(height: 14),
                Container(
                  padding: const EdgeInsets.fromLTRB(14, 12, 14, 12),
                  decoration: BoxDecoration(color: tint(c.purple, .08), borderRadius: BorderRadius.circular(12)),
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.stretch,
                    children: [
                      Row(
                        children: [
                          Icon(CupertinoIcons.sparkles, size: 14, color: c.inkPurple),
                          const SizedBox(width: 6),
                          Text(
                            l.aicResSay,
                            style: TextStyle(fontSize: 14, fontWeight: FontWeight.w700, color: c.inkPurple),
                          ),
                        ],
                      ),
                      const SizedBox(height: 4),
                      Text(l.aicResSaySub, style: TextStyle(fontSize: 12, color: c.text3)),
                      for (final cl in r.claims) ...[
                        const SizedBox(height: 10),
                        Text.rich(
                          TextSpan(
                            text: cl.text,
                            children: [
                              for (final n in cl.evidence)
                                if (byNo(n) case final e?)
                                  WidgetSpan(
                                    alignment: PlaceholderAlignment.middle,
                                    child: Padding(
                                      padding: const EdgeInsets.only(left: 6),
                                      child: _EvChip(n, () => ev(e)),
                                    ),
                                  ),
                            ],
                          ),
                          style: TextStyle(
                            fontSize: 14.5,
                            height: 1.55,
                            color: cl.unverified == Unverified.conflict ? c.inkRed : c.text,
                            decoration: cl.unverified == Unverified.conflict ? TextDecoration.lineThrough : null,
                          ),
                        ),
                        if (cl.unverified case final u?) ...[
                          const SizedBox(height: 4),
                          Container(
                            padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 4),
                            decoration: BoxDecoration(
                              color: tint(u == Unverified.conflict ? c.red : c.orange, .12),
                              borderRadius: BorderRadius.circular(6),
                            ),
                            child: Row(
                              children: [
                                Icon(
                                  CupertinoIcons.exclamationmark_triangle,
                                  size: 11,
                                  color: u == Unverified.conflict ? c.inkRed : c.inkOrange,
                                ),
                                const SizedBox(width: 4),
                                Expanded(
                                  child: Text(
                                    switch (u) {
                                      Unverified.noCite => l.aicResUnverifiedNoCite,
                                      Unverified.notThisCommit => l.aicResUnverifiedNotThisCommit,
                                      _ => l.aicResUnverifiedConflict,
                                    },
                                    style: TextStyle(
                                      fontSize: 12,
                                      fontWeight: FontWeight.w700,
                                      color: u == Unverified.conflict ? c.inkRed : c.inkOrange,
                                    ),
                                  ),
                                ),
                              ],
                            ),
                          ),
                        ],
                      ],
                    ],
                  ),
                ),
              ],
              if (r.secondReview != null) ...[
                const SizedBox(height: 12),
                Row(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Padding(
                      padding: const EdgeInsets.only(top: 2),
                      child: Icon(CupertinoIcons.eye, size: 13, color: c.text3),
                    ),
                    const SizedBox(width: 6),
                    Expanded(child: Text(l.aicResSecond(r.secondReview!), style: small.copyWith(height: 1.45))),
                  ],
                ),
              ],
            ],
          ),
        ),
        const SizedBox(height: 10),
        Container(
          padding: const EdgeInsets.fromLTRB(16, 12, 16, 12),
          decoration: BoxDecoration(
            color: c.well,
            borderRadius: BorderRadius.circular(14),
            border: Border.all(color: c.hair),
          ),
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Text(l.aicResNext, style: head),
              const SizedBox(height: 6),
              if (r.stage == AiTaskResultStage.rejected)
                Text(l.aicResStageRejected, style: TextStyle(fontSize: 14, color: c.text2))
              else
                Wrap(
                  crossAxisAlignment: WrapCrossAlignment.center,
                  children: [
                    for (final (i, s) in next.indexed) ...[
                      if (i > 0)
                        Padding(
                          padding: const EdgeInsets.symmetric(horizontal: 6),
                          child: Icon(CupertinoIcons.chevron_right, size: 11, color: c.text3),
                        ),
                      Text(
                        switch (s) {
                          AiTaskResultStage.review => l.aicResNextReview,
                          AiTaskResultStage.merge => test ? l.aicResNextMerge : l.aicResNextMergeMain,
                          AiTaskResultStage.release => test ? l.aicResNextRelease : l.aicResNextReleaseProd,
                          _ => l.aicResNextRetest,
                        },
                        style: TextStyle(
                          fontSize: 14,
                          fontWeight: i == at ? FontWeight.w700 : FontWeight.w500,
                          color: i == at
                              ? c.inkOrange
                              : r.stage == AiTaskResultStage.fixed || (at >= 0 && i < at)
                              ? c.inkGreen
                              : c.text2,
                        ),
                      ),
                    ],
                  ],
                ),
              if (r.stage != AiTaskResultStage.review) ...[
                const SizedBox(height: 10),
                Row(
                  children: [
                    Expanded(
                      child: Text(switch (r.stage) {
                        AiTaskResultStage.merge => l.aicResStageMerge,
                        AiTaskResultStage.release => test ? l.aicResStageRelease : l.aicResStageReleaseProd,
                        AiTaskResultStage.retest => l.aicResStageRetest,
                        AiTaskResultStage.fixed =>
                          test
                              ? l.aicResStageFixed
                              : r.stages.production
                              ? l.aicResStageFixedProd
                              : l.aicResStageFixedMain,
                        _ => l.aicResStageRejected,
                      }, style: TextStyle(fontSize: 13, color: c.text2)),
                    ),
                    GestureDetector(
                      behavior: HitTestBehavior.opaque,
                      onTap: () => onOpenTicket(r.ticketId),
                      child: Text(
                        l.aicResBtnTicket,
                        style: TextStyle(fontSize: 13, fontWeight: FontWeight.w600, color: c.inkBlue),
                      ),
                    ),
                  ],
                ),
              ],
            ],
          ),
        ),
      ],
    );
  }
}

/// 等你审核时页面底栏换成结果的按钮：L2 或改了受保护文件的「打回」「在电脑上提醒我」；没过的「看没过的检查」
/// 「停下交给我」；其余「打回」「去审核」。审核、打回都在工单里做，和电脑上一样。
class AicResultDock extends ConsumerStatefulWidget {
  const AicResultDock({super.key, required this.result, required this.bug, required this.onUnbuilt});
  final AiTaskResult result;
  final bool bug;
  final VoidCallback onUnbuilt;

  /// 底栏占的高度：页面给对话流留出这么多
  static const room = 22 + 20 + 26 + CcSize.mBtnH + 20;

  @override
  ConsumerState<AicResultDock> createState() => _AicResultDockState();
}

class _AicResultDockState extends ConsumerState<AicResultDock> {
  var _busy = false;

  void _ticket() => Navigator.of(context).push(
    CupertinoPageRoute<void>(
      builder: (_) => TicketPage(id: widget.result.ticketId, onUnbuilt: widget.onUnbuilt),
    ),
  );

  /// 打回：工单里等审核的这一轮出打回浮层；读不到就打开工单
  Future<void> _reject() async {
    setState(() => _busy = true);
    try {
      await sendBackHere(context, ref, widget.result.ticketId, onUnbuilt: widget.onUnbuilt);
    } on ApiFailure catch (f) {
      if (mounted) await showFailure(context, f);
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final l = L.of(context);
    final c = context.cc;
    final r = widget.result;
    final locked = r.level == AiTaskResultLevel.l2 || r.reasons.any((x) => x.startsWith('protected:'));
    final prot = r.files.any((f) => f.protected) || r.reasons.any((x) => x.startsWith('protected:'));
    final (Widget left, Widget right) = r.result == AiTaskResultResult.fail
        ? (
            CcPrimaryButton(
              icon: CupertinoIcons.exclamationmark_triangle,
              label: l.aicResBtnFailed,
              secondary: true,
              onPressed: () {
                final bad = r.evidence.where((e) => !e.ok).firstOrNull;
                if (bad != null) unawaited(showAicEvidence(context, bad, _evName(bad, r, widget.bug, l)));
              },
            ),
            CcPrimaryButton(label: l.aicResBtnTake, secondary: true, onPressed: _ticket),
          )
        : (
            TintButton(
              icon: CupertinoIcons.arrow_uturn_left,
              label: l.mTkReject,
              onTap: _busy ? null : () => unawaited(_reject()),
            ),
            locked
                ? CcPrimaryButton(
                    icon: CupertinoIcons.desktopcomputer,
                    label: l.mAicCardRemindPc,
                    secondary: true,
                    onPressed: () => unawaited(sendToPc(context, ref, r.ticketId)),
                  )
                : CcPrimaryButton(icon: CupertinoIcons.checkmark_alt, label: l.aicResBtnReview, onPressed: _ticket),
          );
    return Padding(
      padding: const EdgeInsets.fromLTRB(10, 0, 10, 22),
      child: CcGlass(
        blur: true,
        shadow: true,
        radius: CcSize.mBarR,
        padding: const EdgeInsets.all(10),
        child: Column(
          mainAxisSize: MainAxisSize.min,
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            if (locked && r.result != AiTaskResultResult.fail)
              Padding(
                padding: const EdgeInsets.fromLTRB(6, 2, 6, 10),
                child: Row(
                  children: [
                    Icon(CupertinoIcons.lock, size: 13, color: c.inkOrange),
                    const SizedBox(width: 6),
                    Expanded(
                      child: Text(
                        prot ? l.mAicResL2Prot : l.mAicResL2,
                        maxLines: 1,
                        overflow: TextOverflow.ellipsis,
                        style: TextStyle(fontSize: 12.5, fontWeight: FontWeight.w600, color: c.inkOrange),
                      ),
                    ),
                  ],
                ),
              ),
            Row(
              children: [
                Expanded(flex: 2, child: left),
                const SizedBox(width: 10),
                Expanded(flex: 3, child: right),
              ],
            ),
          ],
        ),
      ),
    );
  }
}
