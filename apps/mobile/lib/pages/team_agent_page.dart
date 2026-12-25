// 手机端「设置 → 团队同事」（AC9e，定稿图 `移动端-设置-团队同事` screen 1）：总开关、它能做什么（读单/写卡常开 +
// 问提单人开关）、分诊结果怎么用（5 项只读）、页脚提示「问法、限额、模型和 Skill 到电脑上改。」
import 'package:cupertino_ui/cupertino_ui.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../api/export.dart';
import '../core/lessons.dart';
import '../core/theme.dart';
import '../core/triage.dart';
import '../l10n/app_localizations.dart';
import '../ui/page_parts.dart';
import '../ui/widgets.dart';
import '../ui_spec/ui_card.dart';
import 'notify_page.dart' show CcSwitch;

class TeamAgentPage extends ConsumerStatefulWidget {
  const TeamAgentPage({super.key});

  @override
  ConsumerState<TeamAgentPage> createState() => _TeamAgentPageState();
}

class _TeamAgentPageState extends ConsumerState<TeamAgentPage> {
  var _busy = false;
  String? _error;

  Future<void> _save(Future<void> Function() fn) async {
    if (_busy) return;
    setState(() {
      _busy = true;
      _error = null;
    });
    try {
      await fn();
    } on Object catch (e) {
      if (mounted) setState(() => _error = triageErrorText(L.of(context), e));
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final l = L.of(context);
    final c = context.cc;
    final async = ref.watch(teamAgentProvider);
    final view = async.value;
    final learn = ref.watch(aiSettingsProvider).value;
    final saved = ref.watch(sameStatsProvider).value?.joined ?? 0;

    return CcPushedPage(
      child: Column(
        children: [
          CcNavBar(back: l.setTitle, title: l.teamAgentDefaultName),
          Expanded(
            child: view == null
                ? Center(
                    child: async.hasError
                        ? Column(
                            mainAxisSize: MainAxisSize.min,
                            children: [
                              Text(l.mHomeLoadFailed, style: TextStyle(fontSize: 15, color: c.text2)),
                              CupertinoButton(
                                onPressed: () => ref.invalidate(teamAgentProvider),
                                child: Text(l.mHomeRetry),
                              ),
                            ],
                          )
                        : const CupertinoActivityIndicator(),
                  )
                : ListView(
                    padding: const EdgeInsets.fromLTRB(16, 4, 16, 40),
                    children: [
                      // 顶部主开关卡
                      CcGlass(
                        raised: true,
                        padding: const EdgeInsets.all(14),
                        child: Row(
                          children: [
                            const CcTeamAvatar(size: 40),
                            const SizedBox(width: 12),
                            Expanded(
                              child: Column(
                                crossAxisAlignment: CrossAxisAlignment.start,
                                children: [
                                  Text(
                                    (view.settings.name?.trim().isNotEmpty ?? false)
                                        ? view.settings.name!.trim()
                                        : l.teamAgentDefaultName,
                                    style: TextStyle(fontSize: 16, fontWeight: FontWeight.w700, color: c.text),
                                  ),
                                  const SizedBox(height: 2),
                                  Text(l.mTaSub, style: TextStyle(fontSize: 13, color: c.text2)),
                                ],
                              ),
                            ),
                            const SizedBox(width: 8),
                            CcSwitch(
                              value: view.settings.enabled,
                              onChanged: (view.canManage && !_busy)
                                  ? (v) => _save(() => ref.read(teamAgentProvider.notifier).setEnabled(v))
                                  : null,
                            ),
                          ],
                        ),
                      ),
                      if (_error != null) CcErrorText(_error!),
                      // 从打回里自己学（SE8）：没读到就不出这一行
                      if (learn != null) ...[
                        const SizedBox(height: 12),
                        CcCard(
                          children: [
                            ConstrainedBox(
                              constraints: const BoxConstraints(minHeight: 52),
                              child: Padding(
                                padding: const EdgeInsets.symmetric(vertical: 8),
                                child: Row(
                                  children: [
                                    Expanded(
                                      child: Text(l.taLearnOn, style: TextStyle(fontSize: 15, color: c.text)),
                                    ),
                                    CcSwitch(
                                      value: learn.learnFromFeedback,
                                      onChanged: learn.canEdit && !_busy
                                          ? (v) => _save(() => ref.read(aiSettingsProvider.notifier).setLearn(v))
                                          : null,
                                    ),
                                  ],
                                ),
                              ),
                            ),
                          ],
                        ),
                        // 同一个问题合到一起修（06 §16.22）
                        const SizedBox(height: 12),
                        CcCard(
                          children: [
                            ConstrainedBox(
                              constraints: const BoxConstraints(minHeight: 52),
                              child: Padding(
                                padding: const EdgeInsets.symmetric(vertical: 8),
                                child: Row(
                                  children: [
                                    Expanded(
                                      child: Column(
                                        crossAxisAlignment: CrossAxisAlignment.start,
                                        children: [
                                          Text(l.sameSetOn, style: TextStyle(fontSize: 15, color: c.text)),
                                          const SizedBox(height: 2),
                                          Text(
                                            saved > 0 ? l.sameSetCount(saved) : l.sameSetSub,
                                            style: TextStyle(fontSize: 12, color: c.text3, height: 1.45),
                                          ),
                                        ],
                                      ),
                                    ),
                                    const SizedBox(width: 10),
                                    CcSwitch(
                                      value: learn.joinSame,
                                      onChanged: learn.canEdit && !_busy
                                          ? (v) => _save(() => ref.read(aiSettingsProvider.notifier).setJoinSame(v))
                                          : null,
                                    ),
                                  ],
                                ),
                              ),
                            ),
                          ],
                        ),
                      ],
                      // 它能做什么
                      CcSection(l.taCapsTitle),
                      CcCard(
                        children: [
                          _LockedCapRow(label: l.taCapReadTickets, tag: l.taCapAlwaysOn),
                          _LockedCapRow(label: l.taCapWriteCard, tag: l.taCapAlwaysOn),
                          ConstrainedBox(
                            constraints: const BoxConstraints(minHeight: 52),
                            child: Padding(
                              padding: const EdgeInsets.symmetric(vertical: 8),
                              child: Row(
                                children: [
                                  Expanded(
                                    child: Text(l.taCapAskReporter, style: TextStyle(fontSize: 15, color: c.text)),
                                  ),
                                  CcSwitch(
                                    value: view.settings.ask.mode != TeamAgentAskMode.off,
                                    onChanged: (view.canManage && !_busy)
                                        ? (v) => _save(() => ref.read(teamAgentProvider.notifier).setAskEnabled(v))
                                        : null,
                                  ),
                                ],
                              ),
                            ),
                          ),
                        ],
                      ),
                      // 分诊结果怎么用（只读）
                      CcSection(l.taApplyTitle),
                      CcCard(
                        children: [
                          _ApplyReadRow(
                            label: l.triageFieldLabels,
                            auto: view.settings.apply.labels == TeamAgentApplyLabels.auto,
                          ),
                          _ApplyReadRow(
                            label: l.triageFieldKind,
                            auto: view.settings.apply.kind == TeamAgentApplyKind.auto,
                          ),
                          _ApplyReadRow(
                            label: l.triageFieldSeverity,
                            auto: view.settings.apply.severity == TeamAgentApplySeverity.auto,
                          ),
                          _ApplyReadRow(
                            label: l.triageFieldProject,
                            auto: view.settings.apply.project == TeamAgentApplyProject.auto,
                          ),
                          _ApplyReadRow(
                            label: l.triageFieldAssignee,
                            auto: view.settings.apply.assignee == TeamAgentApplyAssignee.auto,
                          ),
                        ],
                      ),
                      Padding(
                        padding: const EdgeInsets.fromLTRB(4, 12, 4, 0),
                        child: Text(l.mTaPcOnlyHint, style: TextStyle(fontSize: 12.5, color: c.text3, height: 1.5)),
                      ),
                    ],
                  ),
          ),
        ],
      ),
    );
  }
}

class _LockedCapRow extends StatelessWidget {
  const _LockedCapRow({required this.label, required this.tag});
  final String label;
  final String tag;

  @override
  Widget build(BuildContext context) {
    final c = context.cc;
    return ConstrainedBox(
      constraints: const BoxConstraints(minHeight: 52),
      child: Padding(
        padding: const EdgeInsets.symmetric(vertical: 10),
        child: Row(
          children: [
            Expanded(
              child: Text(label, style: TextStyle(fontSize: 15, color: c.text)),
            ),
            Icon(CupertinoIcons.lock, size: 13, color: c.text3),
            const SizedBox(width: 5),
            Text(tag, style: TextStyle(fontSize: 13.5, color: c.text3)),
          ],
        ),
      ),
    );
  }
}

class _ApplyReadRow extends StatelessWidget {
  const _ApplyReadRow({required this.label, required this.auto});
  final String label;
  final bool auto;

  @override
  Widget build(BuildContext context) {
    final l = L.of(context);
    final c = context.cc;
    return ConstrainedBox(
      constraints: const BoxConstraints(minHeight: 48),
      child: Padding(
        padding: const EdgeInsets.symmetric(vertical: 10),
        child: Row(
          children: [
            Expanded(
              child: Text(label, style: TextStyle(fontSize: 15, color: c.text)),
            ),
            Text(
              auto ? l.taApplyAuto : l.taApplySuggest,
              style: TextStyle(
                fontSize: 13.5,
                fontWeight: auto ? FontWeight.w600 : FontWeight.w400,
                color: auto ? c.inkGreen : c.text3,
              ),
            ),
          ],
        ),
      ),
    );
  }
}
