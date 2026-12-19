// 手机端「设置 → 团队同事」与「分诊规则」批准页（AC9e，定稿图 `移动端-设置-团队同事` screens 1–2）：
// - TeamAgentPage：总开关、分诊规则入口（带待批准徽标）、它能做什么（读单/写卡常开 + 问提单人开关）、
//   分诊结果怎么用（5 项只读）、页脚提示「问法、限额、模型和 Skill 到电脑上改。」
// - TriageRulesPage：等你批准（48pt「不批 / 批准」大按钮）、在用（带「停用」）、页脚说明。
import 'package:cupertino_ui/cupertino_ui.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../api/export.dart';
import '../core/theme.dart';
import '../core/ticket.dart' show shortTimeOf;
import '../core/triage.dart';
import '../gen/tokens.dart';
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
    final stats = ref.watch(teamAgentStatsProvider).value;
    final view = async.value;
    final pendingRules = stats?.rulesPending ?? 0;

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
                      const SizedBox(height: 12),
                      // 分诊规则入口
                      CcGroup(
                        rows: [
                          CcIconRow(
                            icon: CupertinoIcons.flag_fill,
                            color: c.orange,
                            label: l.taRulesTitle,
                            onTap: () => Navigator.of(context).push(
                              CupertinoPageRoute<void>(builder: (_) => TriageRulesPage(canManage: view.canManage)),
                            ),
                            trailing: Row(
                              mainAxisSize: MainAxisSize.min,
                              children: [
                                if (pendingRules > 0) ...[
                                  CcTag(l.mTaRulesPendingBadge(pendingRules), tone: CcTagTone.orange),
                                  const SizedBox(width: 6),
                                ],
                                Icon(CupertinoIcons.chevron_right, size: 15, color: c.text3),
                              ],
                            ),
                          ),
                        ],
                      ),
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
                        child: Text(
                          l.mTaPcOnlyHint,
                          style: TextStyle(fontSize: 12.5, color: c.text3, height: 1.5),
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

// ---------- 分诊规则批准 / 停用页（定稿图 `移动端-设置-团队同事` screen 2） ----------

class TriageRulesPage extends ConsumerStatefulWidget {
  const TriageRulesPage({super.key, required this.canManage});
  final bool canManage;

  @override
  ConsumerState<TriageRulesPage> createState() => _TriageRulesPageState();
}

class _TriageRulesPageState extends ConsumerState<TriageRulesPage> {
  var _busy = false;
  String? _error;

  Future<void> _run(Future<void> Function() fn) async {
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

  Future<void> _reject(TriageRuleRow r) async {
    final l = L.of(context);
    final c = context.cc;
    final ctrl = TextEditingController();
    final reason = await showCupertinoModalPopup<String>(
      context: context,
      builder: (ctx) => CcSheet(
        children: [
          Row(
            children: [
              Expanded(
                child: Text(l.taRulesRejectTitle, style: TextStyle(fontSize: 16, fontWeight: FontWeight.w700, color: c.text)),
              ),
              GestureDetector(
                behavior: HitTestBehavior.opaque,
                onTap: () => Navigator.of(ctx).pop(),
                child: ConstrainedBox(
                  constraints: const BoxConstraints(minWidth: CcSize.mTouch, minHeight: CcSize.mTouch),
                  child: Center(
                    child: Text(l.plActionCancel, style: TextStyle(fontSize: 15, color: c.inkBlue)),
                  ),
                ),
              ),
            ],
          ),
          const SizedBox(height: 8),
          Container(
            decoration: BoxDecoration(
              color: c.well,
              borderRadius: BorderRadius.circular(CcSize.rMd),
              border: Border.all(color: c.hair),
            ),
            child: CupertinoTextField.borderless(
              controller: ctrl,
              minLines: 2,
              maxLines: 3,
              padding: const EdgeInsets.symmetric(horizontal: 11, vertical: 10),
              placeholder: l.taRulesRejectReasonPh,
              placeholderStyle: TextStyle(color: c.text3, fontSize: 14),
              style: TextStyle(color: c.text, fontSize: 14),
            ),
          ),
          const SizedBox(height: 12),
          CcPrimaryButton(
            label: l.taRulesReject,
            onPressed: () => Navigator.of(ctx).pop(ctrl.text),
          ),
        ],
      ),
    );
    ctrl.dispose();
    if (reason == null || !mounted) return;
    await _run(() => ref.read(triageRulesProvider.notifier).reject(r.id, reason: reason));
  }

  @override
  Widget build(BuildContext context) {
    final l = L.of(context);
    final c = context.cc;
    final async = ref.watch(triageRulesProvider);
    final list = async.value;
    final items = list?.items ?? const <TriageRuleRow>[];
    final pending = items.where((r) => r.status == TriageRuleRowStatus.pending).toList();
    final active = items.where((r) => r.status == TriageRuleRowStatus.active).toList();

    return CcPushedPage(
      child: Column(
        children: [
          CcNavBar(back: l.teamAgentDefaultName, title: l.taRulesTitle),
          Expanded(
            child: list == null
                ? Center(
                    child: async.hasError
                        ? CupertinoButton(
                            onPressed: () => ref.invalidate(triageRulesProvider),
                            child: Text(l.mHomeRetry),
                          )
                        : const CupertinoActivityIndicator(),
                  )
                : ListView(
                    padding: const EdgeInsets.fromLTRB(16, 4, 16, 40),
                    children: [
                      if (_error != null) CcErrorText(_error!),
                      if (pending.isNotEmpty) ...[
                        CcSection(l.mTaRulesPendingSection, note: '${pending.length}'),
                        for (final r in pending) ...[
                          CcGlass(
                            raised: true,
                            padding: const EdgeInsets.all(14),
                            child: Column(
                              crossAxisAlignment: CrossAxisAlignment.start,
                              children: [
                                Text(
                                  r.text,
                                  style: TextStyle(fontSize: 15, fontWeight: FontWeight.w600, color: c.text, height: 1.45),
                                ),
                                const SizedBox(height: 5),
                                Text(
                                  '${l.taRulesProposedBy(r.fromTicketNo ?? '', r.proposedByName ?? l.taRulesMember)} · ${shortTimeOf(r.createdAt, l)}',
                                  style: TextStyle(fontSize: 12.5, color: c.text3),
                                ),
                                if (widget.canManage) ...[
                                  const SizedBox(height: 12),
                                  Row(
                                    children: [
                                      Expanded(
                                        child: GestureDetector(
                                          behavior: HitTestBehavior.opaque,
                                          onTap: _busy ? null : () => _reject(r),
                                          child: Container(
                                            height: 48,
                                            alignment: Alignment.center,
                                            decoration: BoxDecoration(
                                              color: c.fill,
                                              borderRadius: BorderRadius.circular(CcSize.rLg),
                                              border: Border.all(color: c.borderCtl),
                                            ),
                                            child: Text(
                                              l.taRulesReject,
                                              style: TextStyle(
                                                fontSize: 15,
                                                fontWeight: FontWeight.w600,
                                                color: _busy ? c.text3 : c.text,
                                              ),
                                            ),
                                          ),
                                        ),
                                      ),
                                      const SizedBox(width: 10),
                                      Expanded(
                                        child: GestureDetector(
                                          behavior: HitTestBehavior.opaque,
                                          onTap: _busy
                                              ? null
                                              : () => _run(() => ref.read(triageRulesProvider.notifier).approve(r.id)),
                                          child: Container(
                                            height: 48,
                                            alignment: Alignment.center,
                                            decoration: BoxDecoration(
                                              color: _busy ? tint(c.btnPriBg, .5) : c.btnPriBg,
                                              borderRadius: BorderRadius.circular(CcSize.rLg),
                                            ),
                                            child: Row(
                                              mainAxisSize: MainAxisSize.min,
                                              children: [
                                                const Icon(CupertinoIcons.checkmark_alt, size: 16, color: Color(0xFFFFFFFF)),
                                                const SizedBox(width: 5),
                                                Text(
                                                  l.taRulesApprove,
                                                  style: const TextStyle(
                                                    fontSize: 15,
                                                    fontWeight: FontWeight.w600,
                                                    color: Color(0xFFFFFFFF),
                                                  ),
                                                ),
                                              ],
                                            ),
                                          ),
                                        ),
                                      ),
                                    ],
                                  ),
                                ],
                              ],
                            ),
                          ),
                          const SizedBox(height: 10),
                        ],
                      ],
                      if (active.isNotEmpty) ...[
                        CcSection(l.mTaRulesActiveSection, note: '${active.length}'),
                        CcCard(
                          children: [
                            for (final r in active)
                              ConstrainedBox(
                                constraints: const BoxConstraints(minHeight: 56),
                                child: Padding(
                                  padding: const EdgeInsets.symmetric(vertical: 10),
                                  child: Row(
                                    children: [
                                      Expanded(
                                        child: Column(
                                          crossAxisAlignment: CrossAxisAlignment.start,
                                          children: [
                                            Text(
                                              r.text,
                                              style: TextStyle(fontSize: 14.5, color: c.text, height: 1.45),
                                            ),
                                            const SizedBox(height: 3),
                                            Text(
                                              l.taRulesActiveMeta(r.usedCount, r.decidedByName ?? l.taRulesAdmin),
                                              style: TextStyle(fontSize: 12, color: c.text3),
                                            ),
                                          ],
                                        ),
                                      ),
                                      if (widget.canManage) ...[
                                        const SizedBox(width: 8),
                                        GestureDetector(
                                          behavior: HitTestBehavior.opaque,
                                          onTap: _busy
                                              ? null
                                              : () => _run(() => ref.read(triageRulesProvider.notifier).disable(r.id)),
                                          child: ConstrainedBox(
                                            constraints: const BoxConstraints(
                                              minWidth: CcSize.mTouch,
                                              minHeight: CcSize.mTouch,
                                            ),
                                            child: Center(
                                              child: Text(
                                                l.taRulesDisable,
                                                style: TextStyle(
                                                  fontSize: 13.5,
                                                  fontWeight: FontWeight.w600,
                                                  color: _busy ? c.text3 : c.inkRed,
                                                ),
                                              ),
                                            ),
                                          ),
                                        ),
                                      ],
                                    ],
                                  ),
                                ),
                              ),
                          ],
                        ),
                      ],
                      if (pending.isEmpty && active.isEmpty)
                        Padding(
                          padding: const EdgeInsets.symmetric(vertical: 32),
                          child: Center(
                            child: Text(l.taRulesEmpty, style: TextStyle(fontSize: 14, color: c.text3)),
                          ),
                        ),
                      Padding(
                        padding: const EdgeInsets.fromLTRB(4, 12, 4, 0),
                        child: Text(
                          l.mTaRulesFooter,
                          style: TextStyle(fontSize: 12.5, color: c.text3, height: 1.5),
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
