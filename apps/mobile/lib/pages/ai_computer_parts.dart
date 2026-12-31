// AI 同事 · 电脑（定稿图 `移动端-AI同事-电脑与看画面`；06 §16.8，AC5-4）：主对话标题下的「电脑休眠中」小标签，点开是
// 「电脑」弹层（我的电脑、任务用的电脑），看画面是只能看的一页。接手只在电脑上做（ai-computer.tsx ComputerViewDialog）。
import 'dart:convert';
import 'dart:typed_data';

import 'package:cupertino_ui/cupertino_ui.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../api/export.dart';
import '../core/ai_colleague.dart';
import '../core/computer.dart';
import '../core/theme.dart';
import '../core/tickets.dart' show shortTime;
import '../gen/tokens.dart';
import '../l10n/app_localizations.dart';
import '../ui/page_parts.dart';
import 'ai_colleague_parts.dart' show aicToolLabel;

enum _Tone { gray, teal, queue, green }

/// 电脑图标的渐变（同 PC 的 .aic-pc-ic）
List<Color> _grad(_Tone t) => switch (t) {
  _Tone.gray => const [Color(0xFF8E9AAF), Color(0xFF5B6478)],
  _Tone.teal => const [Color(0xFF5AC8FA), Color(0xFF1F8FE0)],
  _Tone.queue => const [Color(0xFFC7CBD4), Color(0xFF9298A6)],
  _Tone.green => const [Color(0xFF34C759), Color(0xFF1E9E45)],
};

/// 一台电脑的样子：图标颜色、状态、说明（ai-computer.tsx lookOf）
({_Tone tone, String title, String sub, String chip}) _look(ComputerSummary pc, L l, {required bool aiUsing}) {
  if (pc.kind == ComputerSummaryKind.device) {
    final on = pc.state == ComputerSummaryState.online;
    return (
      tone: on ? _Tone.green : _Tone.gray,
      title: on ? l.aicPcLocalOn : l.aicPcLocalOff,
      sub: on
          ? (pc.isolation == ComputerSummaryIsolation.host ? l.aicPcLocalHost : l.aicPcLocalSandbox)
          : l.aicPcLocalOffSub,
      chip: on ? l.mAicPcLocalOn : l.mAicPcLocalOff,
    );
  }
  return switch (pc.state) {
    ComputerSummaryState.online => (
      tone: _Tone.teal,
      title: aiUsing ? l.aicPcOnAi : l.aicPcOn,
      sub: l.aicPcOnSub,
      chip: l.mAicPcOn,
    ),
    ComputerSummaryState.starting => (
      tone: _Tone.teal,
      title: l.aicPcWaking,
      sub: l.aicPcWakingSub,
      chip: l.mAicPcWaking,
    ),
    ComputerSummaryState.queued => (
      tone: _Tone.queue,
      title: l.aicPcQueued,
      sub: l.aicPcQueuedSub,
      chip: l.mAicPcQueued,
    ),
    _ => (tone: _Tone.gray, title: l.aicPcAsleep, sub: l.aicPcAsleepSub, chip: l.mAicPcAsleep),
  };
}

/// 主对话标题下的电脑小标签；没有电脑时不显示
class AicComputerChip extends ConsumerWidget {
  const AicComputerChip({super.key, required this.sessionId});
  final String sessionId;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final l = L.of(context);
    final c = context.cc;
    final pc = myComputer(ref.watch(computersProvider).value ?? const []);
    if (pc == null) return const SizedBox.shrink();
    final running = ref.watch(aiSessionProvider(sessionId).select((v) => v.detail?.turn != null));
    final x = _look(pc, l, aiUsing: running);
    final on = pc.state == ComputerSummaryState.online || pc.state == ComputerSummaryState.starting;
    return GestureDetector(
      behavior: HitTestBehavior.opaque,
      onTap: () => showCupertinoModalPopup<void>(
        context: context,
        builder: (_) => AicComputerSheet(sessionId: sessionId),
      ),
      child: Container(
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
              decoration: BoxDecoration(color: on ? c.teal : c.text3, shape: BoxShape.circle),
            ),
            const SizedBox(width: 6),
            Text(
              x.chip,
              style: TextStyle(fontSize: 12, fontWeight: FontWeight.w600, color: on ? c.inkTeal : c.text2),
            ),
          ],
        ),
      ),
    );
  }
}

/// 「电脑」弹层：我的电脑，和任务用的电脑（开着的能看画面）
class AicComputerSheet extends ConsumerWidget {
  const AicComputerSheet({super.key, required this.sessionId});
  final String sessionId;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final l = L.of(context);
    final c = context.cc;
    final all = ref.watch(computersProvider).value ?? const <ComputerSummary>[];
    final mine = myComputer(all);
    final tasks = taskComputers(all);
    final running = ref.watch(aiSessionProvider(sessionId).select((v) => v.detail?.turn != null));
    void view(ComputerSummary pc) {
      Navigator.of(context)
        ..pop()
        ..push(
          CupertinoPageRoute<void>(
            builder: (_) => AicComputerViewPage(pc: pc, sessionId: sessionId),
          ),
        );
    }

    return CcSheet(
      children: [
        Padding(
          padding: const EdgeInsets.fromLTRB(4, 4, 4, 2),
          child: Text(
            l.mAicPcSheet,
            style: TextStyle(fontSize: 20, fontWeight: FontWeight.w800, color: c.text),
          ),
        ),
        if (mine != null) ...[CcSection(l.mAicPcMine), _MineCard(pc: mine, aiUsing: running, onView: () => view(mine))],
        if (tasks.isNotEmpty) ...[
          CcSection(l.mAicPcTasks),
          CcCard(
            children: [for (final pc in tasks) _TaskRow(pc: pc, onView: () => view(pc))],
          ),
        ],
        Padding(
          padding: const EdgeInsets.only(top: 14),
          child: Text(
            l.mAicPcFoot,
            textAlign: TextAlign.center,
            style: TextStyle(fontSize: 12.5, color: c.text3),
          ),
        ),
      ],
    );
  }
}

class _PcIcon extends StatelessWidget {
  const _PcIcon(this.tone);
  final _Tone tone;

  @override
  Widget build(BuildContext context) => Container(
    width: 32,
    height: 32,
    decoration: BoxDecoration(
      borderRadius: BorderRadius.circular(9),
      gradient: LinearGradient(colors: _grad(tone), begin: const Alignment(-.35, -1), end: const Alignment(.35, 1)),
    ),
    child: const Icon(CupertinoIcons.desktopcomputer, size: 17, color: Color(0xFFFFFFFF)),
  );
}

class _MineCard extends StatelessWidget {
  const _MineCard({required this.pc, required this.aiUsing, required this.onView});
  final ComputerSummary pc;
  final bool aiUsing;
  final VoidCallback onView;

  @override
  Widget build(BuildContext context) {
    final l = L.of(context);
    final c = context.cc;
    final x = _look(pc, l, aiUsing: aiUsing);
    final on = pc.state == ComputerSummaryState.online;
    final kv = <(String, String)>[
      if (pc.kind == ComputerSummaryKind.device)
        (l.aicPcBrowser, l.aicPcBrowserOwn)
      else if (pc.lastActiveAt != null)
        (l.aicPcLastUsed, shortTime(pc.lastActiveAt!.toIso8601String(), l, DateTime.now())),
      if (pc.state == ComputerSummaryState.queued) ('', l.aicPcQueuedFoot),
    ];
    return CcCard(
      children: [
        Padding(
          padding: const EdgeInsets.symmetric(vertical: 12),
          child: Row(
            children: [
              _PcIcon(x.tone),
              const SizedBox(width: 12),
              Expanded(
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Text(
                      x.title,
                      style: TextStyle(fontSize: 16, fontWeight: FontWeight.w700, color: c.text),
                    ),
                    const SizedBox(height: 2),
                    Text(x.sub, style: TextStyle(fontSize: 13, color: c.text2)),
                  ],
                ),
              ),
              if (on) ...[const SizedBox(width: 8), _ViewButton(onTap: onView)],
            ],
          ),
        ),
        for (final (k, v) in kv)
          Padding(
            padding: const EdgeInsets.fromLTRB(44, 0, 0, 0),
            child: SizedBox(
              height: 48,
              child: Row(
                children: [
                  if (k.isNotEmpty) Text(k, style: TextStyle(fontSize: 15, color: c.text2)),
                  const Spacer(),
                  Flexible(
                    child: Text(
                      v,
                      textAlign: TextAlign.end,
                      overflow: TextOverflow.ellipsis,
                      style: TextStyle(fontSize: 13.5, color: c.text3),
                    ),
                  ),
                ],
              ),
            ),
          ),
      ],
    );
  }
}

class _TaskRow extends StatelessWidget {
  const _TaskRow({required this.pc, required this.onView});
  final ComputerSummary pc;
  final VoidCallback onView;

  @override
  Widget build(BuildContext context) {
    final l = L.of(context);
    final c = context.cc;
    final x = _look(pc, l, aiUsing: false);
    return Padding(
      padding: const EdgeInsets.symmetric(vertical: 12),
      child: Row(
        children: [
          _PcIcon(x.tone),
          const SizedBox(width: 12),
          Expanded(
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Text(
                  l.aicViewTitleTask,
                  style: TextStyle(fontSize: 16, fontWeight: FontWeight.w700, color: c.text),
                ),
                const SizedBox(height: 2),
                Text(x.title, style: TextStyle(fontSize: 13, color: c.text2)),
              ],
            ),
          ),
          if (pc.state == ComputerSummaryState.online) _ViewButton(onTap: onView),
        ],
      ),
    );
  }
}

/// 任务信息里「这个任务的电脑」一行（AC6-7d，同 PC TaskRail）：开着的能看画面；还没用过电脑时灰色说明
class AicTaskPcRow extends StatelessWidget {
  const AicTaskPcRow({super.key, required this.pc, required this.aiUsing, required this.onView});
  final ComputerSummary? pc;
  final bool aiUsing;
  final void Function(ComputerSummary pc) onView;

  @override
  Widget build(BuildContext context) {
    final l = L.of(context);
    final c = context.cc;
    final p = pc;
    final x = p == null ? null : _look(p, l, aiUsing: aiUsing);
    return Padding(
      padding: const EdgeInsets.symmetric(vertical: 12),
      child: Row(
        children: [
          _PcIcon(x?.tone ?? _Tone.gray),
          const SizedBox(width: 12),
          Expanded(
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Text(
                  x?.title ?? l.aicTaskPcNone,
                  style: TextStyle(fontSize: 15, fontWeight: FontWeight.w700, color: c.text),
                ),
                const SizedBox(height: 2),
                Text(
                  x == null ? l.aicTaskPcNoneSub : l.mAicTaskPcKeep,
                  style: TextStyle(fontSize: 12.5, color: c.text3),
                ),
              ],
            ),
          ),
          if (p != null && p.state == ComputerSummaryState.online) _ViewButton(onTap: () => onView(p)),
        ],
      ),
    );
  }
}

class _ViewButton extends StatelessWidget {
  const _ViewButton({required this.onTap});
  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) {
    final c = context.cc;
    return GestureDetector(
      behavior: HitTestBehavior.opaque,
      onTap: onTap,
      child: Container(
        height: CcSize.mBtnSmH,
        padding: const EdgeInsets.symmetric(horizontal: 14),
        decoration: BoxDecoration(color: c.fill, borderRadius: BorderRadius.circular(CcSize.mBtnSmH / 2)),
        child: Row(
          mainAxisSize: MainAxisSize.min,
          children: [
            Icon(CupertinoIcons.eye, size: 15, color: c.text),
            const SizedBox(width: 6),
            Text(
              L.of(context).aicPcView,
              style: TextStyle(fontSize: 14, fontWeight: FontWeight.w600, color: c.text),
            ),
          ],
        ),
      ),
    );
  }
}

/// 看画面 · 只能看：实时画面、AI 走到哪一步；要接手到电脑上
class AicComputerViewPage extends ConsumerWidget {
  const AicComputerViewPage({super.key, required this.pc, required this.sessionId});
  final ComputerSummary pc;
  final String sessionId;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final l = L.of(context);
    final c = context.cc;
    final v = ref.watch(computerViewProvider(pc.id)).value;
    final items = ref.watch(aiSessionProvider(sessionId).select((s) => s.detail?.items)) ?? const <AiItem>[];
    final running = ref.watch(aiSessionProvider(sessionId).select((s) => s.detail?.turn != null));
    final last = items.where((x) => x.kind == AiItemKind.tool && x.tool != null).lastOrNull;
    final holder = v?.holder ?? ComputerViewHolder.none;
    final device = pc.kind == ComputerSummaryKind.device;
    final title = device
        ? l.aicViewTitleLocal
        : (pc.kind == ComputerSummaryKind.personal ? l.aicViewTitle : l.aicViewTitleTask);
    final image = v == null || v.image.isEmpty ? null : base64Decode(v.image);
    return CcPushedPage(
      child: Column(
        children: [
          CcNavBar(back: l.aicMain, title: l.mAicViewTitle),
          Expanded(
            child: ListView(
              padding: const EdgeInsets.fromLTRB(16, 4, 16, 40),
              children: [
                Row(
                  children: [
                    Expanded(
                      child: Text(
                        title,
                        overflow: TextOverflow.ellipsis,
                        style: TextStyle(fontSize: 22, fontWeight: FontWeight.w800, color: c.text),
                      ),
                    ),
                    if (holder != ComputerViewHolder.none)
                      CcTag(holder == ComputerViewHolder.human ? l.aicViewTagMe : l.aicViewTagAi, tone: CcTagTone.blue),
                  ],
                ),
                const SizedBox(height: 4),
                Text(device ? l.aicViewSubLocal : l.aicViewSubServer, style: TextStyle(fontSize: 13, color: c.text2)),
                const SizedBox(height: 14),
                _Screen(view: v, image: image),
                const SizedBox(height: 8),
                Row(
                  children: [
                    Container(
                      width: 7,
                      height: 7,
                      decoration: BoxDecoration(
                        color: v?.state == ComputerViewState.online ? c.green : c.text3,
                        shape: BoxShape.circle,
                      ),
                    ),
                    const SizedBox(width: 6),
                    Text(l.aicViewLive, style: TextStyle(fontSize: 13, color: c.text2)),
                    const Spacer(),
                    if (image != null)
                      GestureDetector(
                        behavior: HitTestBehavior.opaque,
                        onTap: () => Navigator.of(
                          context,
                        ).push(CupertinoPageRoute<void>(fullscreenDialog: true, builder: (_) => _Sideways(id: pc.id))),
                        child: Row(
                          children: [
                            Icon(CupertinoIcons.arrow_up_left_arrow_down_right, size: 13, color: c.text2),
                            const SizedBox(width: 5),
                            Text(l.mAicViewLandscape, style: TextStyle(fontSize: 13, color: c.text2)),
                          ],
                        ),
                      ),
                  ],
                ),
                if (last != null) ...[
                  const SizedBox(height: 10),
                  CcSection(l.mAicViewNow),
                  CcCard(
                    children: [
                      Padding(
                        padding: const EdgeInsets.symmetric(vertical: 13),
                        child: Row(
                          children: [
                            _StepDot(
                              running: running && holder != ComputerViewHolder.human,
                              failed: last.tool!.outcome == AiCallOutcome.failed,
                            ),
                            const SizedBox(width: 12),
                            Expanded(
                              child: Column(
                                crossAxisAlignment: CrossAxisAlignment.start,
                                children: [
                                  Text(
                                    aicToolLabel(l, last.tool!.name, about: last.tool!.about, did: last.tool!.did),
                                    style: TextStyle(fontSize: 16, fontWeight: FontWeight.w700, color: c.text),
                                  ),
                                  if (holder == ComputerViewHolder.human) ...[
                                    const SizedBox(height: 2),
                                    Text(l.mAicViewTook, style: TextStyle(fontSize: 13, color: c.text2)),
                                  ],
                                ],
                              ),
                            ),
                          ],
                        ),
                      ),
                    ],
                  ),
                ],
                const SizedBox(height: 14),
                Container(
                  padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 13),
                  decoration: BoxDecoration(color: c.fill, borderRadius: BorderRadius.circular(CcSize.mGroupR)),
                  child: Row(
                    children: [
                      Icon(CupertinoIcons.desktopcomputer, size: 16, color: c.text2),
                      const SizedBox(width: 8),
                      Expanded(
                        child: Text(l.mAicViewPcOnly, style: TextStyle(fontSize: 14, color: c.text2)),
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

/// 画面：网址一行，下面是这一帧；AI 刚点过的地方画个圈
class _Screen extends StatelessWidget {
  const _Screen({required this.view, required this.image});
  final ComputerView? view;
  final Uint8List? image;

  @override
  Widget build(BuildContext context) {
    final l = L.of(context);
    final c = context.cc;
    final v = view;
    final online = v?.state == ComputerViewState.online;
    return ClipRRect(
      borderRadius: BorderRadius.circular(CcSize.mGroupR),
      child: Container(
        decoration: BoxDecoration(
          color: c.glass2,
          border: Border.all(color: c.stroke),
          borderRadius: BorderRadius.circular(CcSize.mGroupR),
        ),
        child: Column(
          children: [
            Container(
              height: 34,
              padding: const EdgeInsets.symmetric(horizontal: 12),
              decoration: BoxDecoration(
                border: Border(bottom: BorderSide(color: c.hair)),
              ),
              child: Row(
                children: [
                  Icon(CupertinoIcons.globe, size: 13, color: c.text3),
                  const SizedBox(width: 6),
                  Expanded(
                    child: Text(
                      v?.url ?? '',
                      overflow: TextOverflow.ellipsis,
                      style: TextStyle(fontSize: 12, fontFamily: 'Menlo', color: c.text2),
                    ),
                  ),
                ],
              ),
            ),
            AspectRatio(
              aspectRatio: 1280 / 800,
              child: image != null
                  ? LayoutBuilder(
                      builder: (_, box) {
                        final p = v?.aiPoint;
                        return Stack(
                          children: [
                            Positioned.fill(child: Image.memory(image!, gaplessPlayback: true, fit: BoxFit.contain)),
                            if (p != null)
                              Positioned(
                                left: (p.x + p.w / 2) * box.maxWidth - 12,
                                top: (p.y + p.h / 2) * box.maxHeight - 12,
                                child: Container(
                                  width: 24,
                                  height: 24,
                                  decoration: BoxDecoration(
                                    shape: BoxShape.circle,
                                    border: Border.all(color: c.teal, width: 2),
                                    boxShadow: [BoxShadow(color: tint(c.teal, .22), spreadRadius: 5)],
                                  ),
                                ),
                              ),
                          ],
                        );
                      },
                    )
                  : Center(
                      child: Column(
                        mainAxisSize: MainAxisSize.min,
                        children: [
                          Text(
                            online ? l.aicViewNoPage : l.aicViewOff,
                            style: TextStyle(fontSize: 15, fontWeight: FontWeight.w600, color: c.text2),
                          ),
                          const SizedBox(height: 4),
                          Text(
                            online ? l.aicViewNoPageSub : l.aicViewOffSub,
                            style: TextStyle(fontSize: 12.5, color: c.text3),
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
}

class _StepDot extends StatelessWidget {
  const _StepDot({required this.running, required this.failed});
  final bool running;
  final bool failed;

  @override
  Widget build(BuildContext context) {
    final c = context.cc;
    if (running) return const SizedBox(width: 22, height: 22, child: CupertinoActivityIndicator(radius: 9));
    return Container(
      width: 22,
      height: 22,
      decoration: BoxDecoration(color: failed ? c.btnDangerBg : c.green, shape: BoxShape.circle),
      child: Icon(
        failed ? CupertinoIcons.exclamationmark : CupertinoIcons.checkmark_alt,
        size: 13,
        color: const Color(0xFFFFFFFF),
      ),
    );
  }
}

/// 横过来看：整屏只放画面，转 90 度
class _Sideways extends ConsumerWidget {
  const _Sideways({required this.id});
  final String id;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final v = ref.watch(computerViewProvider(id)).value;
    final image = v == null || v.image.isEmpty ? null : base64Decode(v.image);
    return GestureDetector(
      onTap: () => Navigator.of(context).pop(),
      child: Container(
        color: const Color(0xFF000000),
        alignment: Alignment.center,
        child: image == null
            ? const CupertinoActivityIndicator()
            : RotatedBox(quarterTurns: 1, child: Image.memory(image, gaplessPlayback: true, fit: BoxFit.contain)),
      ),
    );
  }
}
