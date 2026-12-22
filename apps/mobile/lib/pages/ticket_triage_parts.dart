// 手机端工单页的「团队同事收单分诊」区域与交互面板（AC9e，定稿图 `移动端-工单-团队同事分诊卡` screens 1–4）：
// - TicketTriageSection：分诊卡（进行中/排队中/已完成/失败）、历史折叠条、补充信息卡（站内 form / 原单评论）
// - AssigneePickerSheet：换一个负责人底部面板（候选列表 + 搜索其他成员 + 顺手提规则勾选 + 主按钮，行高 ≥ 48pt）
// - 其他字段改值面板（严重程度 / 类型 / 标签 / 项目）、重新分诊弹窗、提规则弹窗
import 'package:cupertino_ui/cupertino_ui.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:url_launcher/url_launcher.dart';

import '../api/export.dart' hide Key;
import '../core/theme.dart';
import '../core/ticket.dart';
import '../core/triage.dart';
import '../gen/tokens.dart';
import '../l10n/app_localizations.dart';
import '../ui/page_parts.dart';
import '../ui/widgets.dart';
import '../ui_spec/ui_card.dart';

/// 工单对话页顶部的团队同事分诊区（01 §10.17）
class TicketTriageSection extends ConsumerStatefulWidget {
  const TicketTriageSection({
    super.key,
    required this.ticket,
    this.onOpenTicketRef,
  });

  final TicketDetail ticket;
  final void Function(String ref)? onOpenTicketRef;

  @override
  ConsumerState<TicketTriageSection> createState() => _TicketTriageSectionState();
}

class _TicketTriageSectionState extends ConsumerState<TicketTriageSection> {
  var _busy = false;
  String? _error;
  String? _toast;

  TicketTriageNotifier get _n => ref.read(ticketTriageProvider(widget.ticket.id).notifier);

  Future<void> _run(Future<void> Function() fn, {String? successToast}) async {
    if (_busy) return;
    setState(() {
      _busy = true;
      _error = null;
      _toast = null;
    });
    try {
      await fn();
      if (mounted && successToast != null) {
        setState(() => _toast = successToast);
      }
    } on Object catch (e) {
      if (mounted) setState(() => _error = triageErrorText(L.of(context), e));
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  TriageFieldKey? _toApiKey(TriageSuggestionViewKey k) => switch (k) {
    TriageSuggestionViewKey.project => TriageFieldKey.project,
    TriageSuggestionViewKey.kind => TriageFieldKey.kind,
    TriageSuggestionViewKey.severity => TriageFieldKey.severity,
    TriageSuggestionViewKey.assignee => TriageFieldKey.assignee,
    TriageSuggestionViewKey.labels => TriageFieldKey.labels,
    TriageSuggestionViewKey.$unknown => null,
  };

  String _fieldLabel(L l, TriageSuggestionViewKey k) => switch (k) {
    TriageSuggestionViewKey.project => l.triageFieldProject,
    TriageSuggestionViewKey.kind => l.triageFieldKind,
    TriageSuggestionViewKey.severity => l.triageFieldSeverity,
    TriageSuggestionViewKey.assignee => l.triageFieldAssignee,
    TriageSuggestionViewKey.labels => l.triageFieldLabels,
    TriageSuggestionViewKey.$unknown => '',
  };

  String _formatDecisionValue(L l, TriageSuggestionViewKey k, dynamic v, TicketTriageView view) {
    if (v == null) return '';
    if (v is List) return v.map((e) => '$e').join('、');
    final s = '$v';
    if (k == TriageSuggestionViewKey.kind) {
      return s == 'requirement' ? l.triageKindRequirement : l.triageKindBug;
    }
    if (k == TriageSuggestionViewKey.assignee) {
      final hit = view.assigneeCandidates.where((c) => c.userId == s).firstOrNull;
      if (hit != null) return hit.name;
    }
    return s;
  }

  String _failedReason(L l, TriageResultViewErrorCode? code) => switch (code) {
    TriageResultViewErrorCode.modelUnavailable => l.triageErrorModelUnavailable,
    TriageResultViewErrorCode.timeout => l.triageErrorTimeout,
    TriageResultViewErrorCode.invalidOutput => l.triageErrorInvalidOutput,
    TriageResultViewErrorCode.overLimit => l.triageErrorOverLimit,
    TriageResultViewErrorCode.internal || TriageResultViewErrorCode.$unknown || null => l.triageErrorInternal,
  };

  Future<void> _openChangeSheet(TicketTriageView view, TriageResultView latest, TriageSuggestionView s) async {
    final apiKey = _toApiKey(s.key);
    if (apiKey == null) return;
    final l = L.of(context);
    switch (s.key) {
      case TriageSuggestionViewKey.assignee:
        final res = await showCupertinoModalPopup<({String userId, String name, String? ruleText})>(
          context: context,
          builder: (_) => AssigneePickerSheet(
            candidates: view.assigneeCandidates,
            suggestedUserId: s.value is String ? s.value as String : null,
            ticketNo: widget.ticket.no,
          ),
        );
        if (res == null || !mounted) return;
        await _run(
          () async {
            await _n.change(latest.id, TriageFieldKey.assignee, res.userId);
            if (res.ruleText != null && res.ruleText!.trim().isNotEmpty) {
              await _n.proposeRule(res.ruleText!.trim());
            }
          },
          successToast: res.ruleText != null && res.ruleText!.trim().isNotEmpty
              ? l.triageRuleSubmittedToast
              : l.triageFieldNotifiedAssignee(res.name),
        );
      case TriageSuggestionViewKey.severity:
        final cur = s.decision?.value?.toString() ?? s.value?.toString() ?? '';
        final picked = await _showSimplePickSheet(
          title: l.triageChangeTitle(l.triageFieldSeverity),
          options: const [('P0', 'P0'), ('P1', 'P1'), ('P2', 'P2'), ('P3', 'P3')],
          selected: cur,
        );
        if (picked != null && mounted) {
          await _run(() => _n.change(latest.id, TriageFieldKey.severity, picked));
        }
      case TriageSuggestionViewKey.kind:
        final cur = s.decision?.value?.toString() ?? s.value?.toString() ?? '';
        final picked = await _showSimplePickSheet(
          title: l.triageChangeTitle(l.triageFieldKind),
          options: [('bug', l.triageKindBug), ('requirement', l.triageKindRequirement)],
          selected: cur,
        );
        if (picked != null && mounted) {
          await _run(() => _n.change(latest.id, TriageFieldKey.kind, picked));
        }
      case TriageSuggestionViewKey.labels:
        final initial = <String>[
          if (s.value is List) ...[for (final x in s.value as List) '$x'],
        ];
        final picked = await showCupertinoModalPopup<List<String>>(
          context: context,
          builder: (_) => _LabelsPickerSheet(catalog: view.labelsCatalog, initial: initial),
        );
        if (picked != null && mounted) {
          await _run(() => _n.change(latest.id, TriageFieldKey.labels, picked));
        }
      case TriageSuggestionViewKey.project:
        final projects = await ref.read(triageProjectsProvider.future);
        if (!mounted || projects.isEmpty) return;
        final cur = s.decision?.value?.toString() ?? s.value?.toString() ?? widget.ticket.projectId;
        final picked = await _showSimplePickSheet(
          title: l.triageChangeTitle(l.triageFieldProject),
          options: [for (final p in projects) (p.id, p.name)],
          selected: cur,
        );
        if (picked != null && mounted) {
          await _run(() => _n.change(latest.id, TriageFieldKey.project, picked));
        }
      case TriageSuggestionViewKey.$unknown:
        break;
    }
  }

  Future<String?> _showSimplePickSheet({
    required String title,
    required List<(String, String)> options,
    required String selected,
  }) {
    final l = L.of(context);
    final c = context.cc;
    return showCupertinoModalPopup<String>(
      context: context,
      builder: (ctx) => CcSheet(
        children: [
          Row(
            children: [
              Expanded(
                child: Text(title, style: TextStyle(fontSize: 16, fontWeight: FontWeight.w700, color: c.text)),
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
          const SizedBox(height: 6),
          CcCard(
            children: [
              for (final (val, label) in options)
                GestureDetector(
                  behavior: HitTestBehavior.opaque,
                  onTap: () => Navigator.of(ctx).pop(val),
                  child: ConstrainedBox(
                    constraints: const BoxConstraints(minHeight: 48),
                    child: Padding(
                      padding: const EdgeInsets.symmetric(vertical: 10),
                      child: Row(
                        children: [
                          Expanded(
                            child: Text(
                              label,
                              style: TextStyle(
                                fontSize: 15,
                                fontWeight: val == selected ? FontWeight.w600 : FontWeight.w400,
                                color: c.text,
                              ),
                            ),
                          ),
                          CcRadio(on: val == selected),
                        ],
                      ),
                    ),
                  ),
                ),
            ],
          ),
        ],
      ),
    );
  }

  Future<void> _openRetriageSheet(TicketTriageView view) async {
    final note = await showCupertinoModalPopup<String>(
      context: context,
      builder: (_) => _RetriageSheet(
        remaining: view.teamAgent.hourlyRemaining,
        limit: view.teamAgent.hourlyLimit,
      ),
    );
    if (note == null || !mounted) return;
    await _run(() => _n.retriage(note: note));
  }

  Future<void> _openProposeRuleSheet(String prefill) async {
    final l = L.of(context);
    final text = await showCupertinoModalPopup<String>(
      context: context,
      builder: (_) => _ProposeRuleSheet(ticketNo: widget.ticket.no, initial: prefill),
    );
    if (text == null || text.trim().isEmpty || !mounted) return;
    await _run(() => _n.proposeRule(text.trim()), successToast: l.triageRuleSubmittedToast);
  }

  @override
  Widget build(BuildContext context) {
    final async = ref.watch(ticketTriageProvider(widget.ticket.id));
    final view = async.value;
    if (view == null) return const SizedBox.shrink();
    final latest = view.latest;
    final hasAny = latest != null || view.history.isNotEmpty || view.infoRequests.isNotEmpty;
    if (!hasAny) return const SizedBox.shrink();

    final l = L.of(context);
    final c = context.cc;
    final agentName = (view.teamAgent.name?.trim().isNotEmpty ?? false) ? view.teamAgent.name!.trim() : l.teamAgentDefaultName;
    final olderHistory = [
      for (final h in view.history)
        if (h.id != latest?.id) h,
    ];

    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        // 顶部细分隔线「团队同事 · 分诊」
        Padding(
          padding: const EdgeInsets.symmetric(vertical: 10),
          child: Row(
            children: [
              Expanded(child: Container(height: 1, color: c.hair)),
              Padding(
                padding: const EdgeInsets.symmetric(horizontal: 10),
                child: Text(l.triageCardHeader(agentName), style: TextStyle(fontSize: 12, color: c.text3)),
              ),
              Expanded(child: Container(height: 1, color: c.hair)),
            ],
          ),
        ),
        // 更早的分诊折叠条
        for (final h in olderHistory)
          Padding(
            padding: const EdgeInsets.only(bottom: 8),
            child: CcPill(
              icon: CupertinoIcons.clock,
              iconColor: c.text3,
              text: l.triageHistoryItem(shortTimeOf(h.finishedAt ?? h.queuedAt, l), h.runNo),
            ),
          ),
        // 最新一次分诊卡
        if (latest != null) _buildLatestCard(context, view, latest, agentName),
        // 补充信息请求卡（站内表单 / 原单评论）
        for (final req in view.infoRequests) ...[
          const SizedBox(height: 10),
          _buildInfoRequestCard(context, view, req, agentName),
        ],
        // 第 1 轮在等负责人 / 没等分诊条
        if (widget.ticket.rounds.isEmpty && widget.ticket.missingFixer) ...[
          const SizedBox(height: 10),
          CcPill(
            icon: CupertinoIcons.person_crop_circle_badge_exclam,
            iconColor: c.inkOrange,
            text: l.triageRoundWaitOwner,
          ),
        ] else if (latest?.status == TriageResultViewStatus.failed) ...[
          const SizedBox(height: 10),
          CcPill(
            icon: CupertinoIcons.arrow_right_circle,
            iconColor: c.text3,
            text: l.mTriageRound1NoWait,
          ),
        ],
        if (_error != null) CcErrorText(_error!),
        if (_toast != null) ...[
          const SizedBox(height: 8),
          CcToast(icon: CupertinoIcons.checkmark_circle_fill, iconColor: c.inkGreen, text: _toast!),
        ],
      ],
    );
  }

  Widget _buildLatestCard(BuildContext context, TicketTriageView view, TriageResultView latest, String agentName) {
    final l = L.of(context);
    final c = context.cc;

    // 1. 失败卡（移动端-工单-团队同事分诊卡 screen 3）
    if (latest.status == TriageResultViewStatus.failed) {
      final at = shortTimeOf(latest.finishedAt ?? latest.queuedAt, l);
      return CcGlass(
        radius: 18,
        padding: const EdgeInsets.all(14),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Row(
              children: [
                const CcTeamAvatar(size: 26),
                const SizedBox(width: 8),
                Expanded(
                  child: Text(
                    l.mTriageFailedTitle(agentName),
                    maxLines: 1,
                    overflow: TextOverflow.ellipsis,
                    style: TextStyle(fontSize: 15, fontWeight: FontWeight.w700, color: c.text),
                  ),
                ),
                Text(at, style: TextStyle(fontSize: 12, color: c.text3)),
              ],
            ),
            const SizedBox(height: 10),
            Container(
              width: double.infinity,
              padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 10),
              decoration: BoxDecoration(
                color: tint(c.red, .09),
                borderRadius: BorderRadius.circular(12),
                border: Border.all(color: tint(c.red, .24)),
              ),
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Text(
                    _failedReason(l, latest.errorCode),
                    style: TextStyle(fontSize: 13.5, fontWeight: FontWeight.w600, color: c.inkRed, height: 1.45),
                  ),
                  const SizedBox(height: 4),
                  Text(
                    l.triageFailedNotBlocking,
                    style: TextStyle(fontSize: 12.5, color: c.text2, height: 1.45),
                  ),
                ],
              ),
            ),
            if (view.canTriage) ...[
              const SizedBox(height: 10),
              Row(
                children: [
                  UiCardPill(
                    label: l.triageActionRetriage,
                    primary: true,
                    disabled: _busy,
                    onTap: () => _openRetriageSheet(view),
                  ),
                  const SizedBox(width: 8),
                  Expanded(
                    child: Text(
                      l.mTriageFailedRetryHint,
                      style: TextStyle(fontSize: 12, color: c.text3),
                    ),
                  ),
                ],
              ),
            ],
          ],
        ),
      );
    }

    // 2. 分诊中（4 步进度）
    if (latest.status == TriageResultViewStatus.running) {
      final progressSpec = UiSpec(
        root: 'root',
        elements: {
          'root': const UiElement(type: 'card', props: {}, children: ['p']),
          'p': UiElement(
            type: 'progress',
            props: {
              'steps': [
                {'label': l.triageStepRead, 'state': 'done'},
                {'label': l.triageStepSimilar, 'state': 'current'},
                {'label': l.triageStepJudge, 'state': 'todo'},
                {'label': l.triageStepWrite, 'state': 'todo'},
              ],
            },
          ),
        },
      );
      return UiCard(
        spec: progressSpec,
        team: true,
        title: l.triageCardHeader(agentName),
        note: l.triageStatusRunning,
        footer: l.triageRunningWaitHint(view.teamAgent.waitBeforeFixMin),
      );
    }

    // 3. 排队中
    if (latest.status == TriageResultViewStatus.queued) {
      final q = view.queue;
      final desc = q != null
          ? l.triageQueuedDesc(shortTimeOf(q.estimatedAt, l), q.position)
          : l.triageQueuedDescShort;
      return CcGlass(
        radius: 18,
        padding: const EdgeInsets.all(14),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Row(
              children: [
                const CcTeamAvatar(size: 26),
                const SizedBox(width: 8),
                Expanded(
                  child: Text(
                    l.triageCardHeader(agentName),
                    style: TextStyle(fontSize: 15, fontWeight: FontWeight.w700, color: c.text),
                  ),
                ),
                CcTag(l.triageStatusQueued, tone: CcTagTone.neutral),
              ],
            ),
            const SizedBox(height: 8),
            Text(desc, style: TextStyle(fontSize: 13.5, color: c.text2, height: 1.5)),
            const SizedBox(height: 4),
            Text(l.triageQueuedNotBlocking, style: TextStyle(fontSize: 12, color: c.text3)),
          ],
        ),
      );
    }

    // 4. 已完成的分诊卡（UiSpec `suggestion` 场合，screen 1）
    final cardSpec = latest.card;
    if (cardSpec == null) return const SizedBox.shrink();

    final controls = <String, UiFieldControl>{};
    var hasPending = false;
    for (final s in latest.suggestions) {
      final keyStr = s.key.json ?? '';
      final apiKey = _toApiKey(s.key);
      if (keyStr.isEmpty || apiKey == null) continue;
      final canAct = switch (s.key) {
        TriageSuggestionViewKey.assignee => view.canAssign,
        TriageSuggestionViewKey.project => view.canChangeProject,
        _ => view.canTriage,
      };
      final disabledTip = switch (s.key) {
        TriageSuggestionViewKey.assignee when !view.canAssign => l.triageDisabledNoAssignPerm,
        TriageSuggestionViewKey.project when !view.canChangeProject => l.triageDisabledProjectLocked,
        _ => null,
      };
      final dec = s.decision;
      UiFieldState st;
      String? statusText;
      var showPropose = false;
      var canUndo = false;
      if (dec != null && dec.action != TriageDecisionViewAction.undone) {
        final at = shortTimeOf(dec.createdAt, l);
        final who = dec.byUserName ?? '';
        switch (dec.action) {
          case TriageDecisionViewAction.appliedAuto:
            st = UiFieldState.autoApplied;
            statusText = l.triageFieldAutoApplied;
            canUndo = canAct;
          case TriageDecisionViewAction.adopted:
            st = UiFieldState.adopted;
            statusText = l.triageFieldAdoptedBy(at, who);
            canUndo = canAct;
          case TriageDecisionViewAction.changed:
            st = UiFieldState.changed;
            final disp = _formatDecisionValue(l, s.key, dec.value, view);
            statusText = l.triageFieldChangedBy(at, disp, who);
            canUndo = canAct;
            showPropose = true;
          case TriageDecisionViewAction.undone || TriageDecisionViewAction.$unknown:
            st = UiFieldState.pending;
        }
      } else if (s.sameAsCurrent) {
        st = UiFieldState.same;
        statusText = l.triageFieldNoChange;
      } else {
        st = UiFieldState.pending;
        hasPending = true;
      }

      controls[keyStr] = UiFieldControl(
        state: st,
        statusText: statusText,
        ruleText: s.ruleText,
        canAct: canAct,
        disabledTip: disabledTip,
        canUndo: canUndo,
        showProposeRule: showPropose,
        busy: _busy,
        onAdopt: canAct ? () => _run(() => _n.adopt(latest.id, apiKey)) : null,
        onChange: canAct ? () => _openChangeSheet(view, latest, s) : null,
        onUndo: canUndo ? () => _run(() => _n.undo(latest.id, apiKey)) : null,
        onProposeRule: showPropose
            ? () {
                final disp = _formatDecisionValue(l, s.key, dec?.value, view);
                _openProposeRuleSheet(l.triageRulePrefill(_fieldLabel(l, s.key), disp));
              }
            : null,
      );
    }

    // missing 零件里的状态/动作插槽
    final req = view.infoRequests.where((r) => r.triageResultId == latest.id).firstOrNull;
    Widget? missingSlot;
    if (req != null) {
      missingSlot = _buildMissingSlot(context, view, req);
    }

    final skillNote = latest.skill != null
        ? l.triageCardSkillNote(latest.skill!.name, latest.skill!.version)
        : (latest.finishedAt != null ? shortTimeOf(latest.finishedAt!, l) : null);

    return UiCard(
      spec: cardSpec,
      team: true,
      title: l.triageCardHeader(agentName),
      note: skillNote,
      headerRight: view.canTriage
          ? GestureDetector(
              behavior: HitTestBehavior.opaque,
              onTap: _busy ? null : () => _openRetriageSheet(view),
              child: ConstrainedBox(
                constraints: const BoxConstraints(minWidth: CcSize.mTouch, minHeight: CcSize.mTouch),
                child: Center(
                  child: Text(
                    l.triageActionRetriage,
                    style: TextStyle(fontSize: 12.5, fontWeight: FontWeight.w600, color: _busy ? c.text3 : c.inkBlue),
                  ),
                ),
              ),
            )
          : null,
      fieldControls: controls,
      missingStatus: missingSlot,
      footer: hasPending ? l.triageCardFooterPending : l.triageCardFooterDecided,
      busy: _busy,
      onRef: widget.onOpenTicketRef,
      onLink: (href) {
        if (href.startsWith('http://') || href.startsWith('https://')) {
          launchUrl(Uri.parse(href));
        } else if (widget.onOpenTicketRef != null) {
          widget.onOpenTicketRef!(href);
        }
      },
    );
  }

  Widget _buildMissingSlot(BuildContext context, TicketTriageView view, TriageInfoRequestSummary req) {
    final l = L.of(context);
    final c = context.cc;
    return switch (req.status) {
      TriageInfoRequestSummaryStatus.pendingConfirm => Row(
        children: [
          Expanded(
            child: Text(l.triageMissingPendingConfirm, style: TextStyle(fontSize: 12, color: c.inkOrange)),
          ),
          if (view.canTriage)
            UiCardPill(
              label: l.triageInfoSendNow,
              primary: true,
              disabled: _busy,
              onTap: () => _run(() => _n.confirmInfoRequest(req.id)),
            ),
        ],
      ),
      TriageInfoRequestSummaryStatus.sent => Text(
        req.channel == TriageInfoRequestSummaryChannel.sourceComment
            ? l.triageMissingSentSource
            : l.triageMissingSentInApp,
        style: TextStyle(fontSize: 12, color: c.text2),
      ),
      TriageInfoRequestSummaryStatus.answered => Text(
        l.triageMissingAnswered,
        style: TextStyle(fontSize: 12, fontWeight: FontWeight.w600, color: c.inkGreen),
      ),
      TriageInfoRequestSummaryStatus.failed => Row(
        children: [
          Expanded(
            child: Text(l.triageInfoSendFailed, style: TextStyle(fontSize: 12, color: c.inkRed)),
          ),
          if (view.canTriage)
            UiCardPill(
              label: l.triageInfoResend,
              disabled: _busy,
              onTap: () => _run(() => _n.resendInfoRequest(req.id)),
            ),
        ],
      ),
      TriageInfoRequestSummaryStatus.unsupported => Text(
        l.triageInfoUnsupported,
        style: TextStyle(fontSize: 12, color: c.text3),
      ),
      TriageInfoRequestSummaryStatus.cancelled || TriageInfoRequestSummaryStatus.$unknown => Text(
        l.triageInfoSkippedNote,
        style: TextStyle(fontSize: 12, color: c.text3),
      ),
    };
  }

  Widget _buildInfoRequestCard(
    BuildContext context,
    TicketTriageView view,
    TriageInfoRequestSummary req,
    String agentName,
  ) {
    final l = L.of(context);
    final c = context.cc;

    // 1. 站内表单卡（移动端-工单-团队同事分诊卡 screen 4）
    if (req.channel == TriageInfoRequestSummaryChannel.inApp) {
      if (req.status == TriageInfoRequestSummaryStatus.sent && req.form != null && req.canAnswer) {
        return UiFormCard(
          spec: req.form!,
          team: true,
          title: l.triageAskFormTitle(req.keys.length, agentName),
          note: l.mTriageFormToYou(shortTimeOf(req.sentAt ?? req.createdAt, l)),
          busy: _busy,
          onSubmit: (values) => _run(() => _n.answerInfoRequest(req.id, values)),
          onSkip: () => _run(() => _n.skipInfoRequest(req.id)),
        );
      }
      if (req.status == TriageInfoRequestSummaryStatus.answered) {
        final entries = req.answer?.entries.toList() ?? const <MapEntry<String, String>>[];
        return CcGlass(
          radius: 18,
          padding: const EdgeInsets.all(14),
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Row(
                children: [
                  const CcTeamAvatar(size: 24),
                  const SizedBox(width: 8),
                  Expanded(
                    child: Text(
                      l.triageInfoInAppAnsweredTitle(agentName),
                      style: TextStyle(fontSize: 14, fontWeight: FontWeight.w700, color: c.text),
                    ),
                  ),
                  CcTag(l.triageMissingAnswered, tone: CcTagTone.green),
                ],
              ),
              if (entries.isNotEmpty) ...[
                const SizedBox(height: 8),
                Container(
                  width: double.infinity,
                  padding: const EdgeInsets.all(10),
                  decoration: BoxDecoration(color: c.fill, borderRadius: BorderRadius.circular(10)),
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      for (final e in entries)
                        Padding(
                          padding: const EdgeInsets.symmetric(vertical: 2),
                          child: Text(
                            '${_askKeyName(l, e.key)}：${e.value}',
                            style: TextStyle(fontSize: 13, color: c.text2, height: 1.45),
                          ),
                        ),
                    ],
                  ),
                ),
              ],
              const SizedBox(height: 6),
              Text(l.triageInfoRepliedRetriagedInApp, style: TextStyle(fontSize: 12, color: c.inkGreen)),
            ],
          ),
        );
      }
      if (req.status == TriageInfoRequestSummaryStatus.sent && !req.canAnswer) {
        return CcPill(
          icon: CupertinoIcons.chat_bubble_text,
          iconColor: c.inkOrange,
          text: l.triageInfoFormFooterOther,
        );
      }
      return const SizedBox.shrink();
    }

    // 2. 原单评论渠道（Jira 等外部来源）
    final isConfirm = req.status == TriageInfoRequestSummaryStatus.pendingConfirm;
    final no = widget.ticket.source?.externalKey ?? widget.ticket.no;
    return CcGlass(
      radius: 18,
      padding: const EdgeInsets.all(14),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Row(
            children: [
              const CcTeamAvatar(size: 24),
              const SizedBox(width: 8),
              Expanded(
                child: Text(
                  l.triageInfoSourceTitle(agentName),
                  style: TextStyle(fontSize: 14, fontWeight: FontWeight.w700, color: c.text),
                ),
              ),
              if (req.status == TriageInfoRequestSummaryStatus.answered)
                CcTag(l.triageMissingAnswered, tone: CcTagTone.green)
              else if (req.status == TriageInfoRequestSummaryStatus.failed)
                CcTag(l.triageInfoSendFailed, tone: CcTagTone.red)
              else if (isConfirm)
                CcTag(l.triageMissingPendingConfirm, tone: CcTagTone.orange),
            ],
          ),
          const SizedBox(height: 4),
          Text(
            isConfirm ? l.triageInfoSourceSubConfirm(no) : l.triageInfoSourceSubSent(no),
            style: TextStyle(fontSize: 12, color: c.text3),
          ),
          if (req.body.isNotEmpty) ...[
            const SizedBox(height: 8),
            Container(
              width: double.infinity,
              padding: const EdgeInsets.all(10),
              decoration: BoxDecoration(color: c.fill, borderRadius: BorderRadius.circular(10)),
              child: Text(req.body, style: TextStyle(fontSize: 13, color: c.text2, height: 1.5)),
            ),
          ],
          const SizedBox(height: 8),
          if (isConfirm && view.canTriage)
            Row(
              children: [
                Expanded(
                  child: Text(l.triageInfoSourceFooter, style: TextStyle(fontSize: 12, color: c.text3)),
                ),
                UiCardPill(
                  label: l.triageInfoSendNow,
                  primary: true,
                  disabled: _busy,
                  onTap: () => _run(() => _n.confirmInfoRequest(req.id)),
                ),
              ],
            )
          else if (req.status == TriageInfoRequestSummaryStatus.failed && view.canTriage)
            Row(
              children: [
                Expanded(
                  child: Text(l.triageInfoSendFailed, style: TextStyle(fontSize: 12, color: c.inkRed)),
                ),
                UiCardPill(
                  label: l.triageInfoResend,
                  disabled: _busy,
                  onTap: () => _run(() => _n.resendInfoRequest(req.id)),
                ),
              ],
            )
          else if (req.status == TriageInfoRequestSummaryStatus.answered && req.answeredAt != null)
            Text(
              l.triageInfoRepliedRetriaged(
                shortTimeOf(req.answeredAt!, l),
                req.replyAuthor ?? l.triageInfoReporter,
              ),
              style: TextStyle(fontSize: 12, color: c.inkGreen),
            )
          else if (req.status == TriageInfoRequestSummaryStatus.unsupported)
            Text(l.triageInfoUnsupported, style: TextStyle(fontSize: 12, color: c.text3))
          else
            Text(l.triageInfoSourceFooter, style: TextStyle(fontSize: 12, color: c.text3)),
        ],
      ),
    );
  }
}

String _askKeyName(L l, String key) => switch (key) {
  'repro_steps' => l.triageAskNameReproSteps,
  'account' => l.triageAskNameAccount,
  'environment' => l.triageAskNameEnvironment,
  'expected' => l.triageAskNameExpected,
  'frequency' => l.triageAskNameFrequency,
  'screenshot' => l.triageAskNameScreenshot,
  'error_text' => l.triageAskNameErrorText,
  _ => key,
};

// ---------- 选人底部面板（移动端-工单-团队同事分诊卡 screen 2） ----------

class AssigneePickerSheet extends ConsumerStatefulWidget {
  const AssigneePickerSheet({
    super.key,
    required this.candidates,
    required this.ticketNo,
    this.suggestedUserId,
  });

  final List<TriageAssigneeCandidate> candidates;
  final String ticketNo;
  final String? suggestedUserId;

  @override
  ConsumerState<AssigneePickerSheet> createState() => _AssigneePickerSheetState();
}

class _AssigneePickerSheetState extends ConsumerState<AssigneePickerSheet> {
  late String? _selectedId = widget.suggestedUserId ?? widget.candidates.firstOrNull?.userId;
  late String _selectedName = widget.candidates
          .where((c) => c.userId == _selectedId)
          .firstOrNull
          ?.name ??
      widget.candidates.firstOrNull?.name ??
      '';
  final _search = TextEditingController();
  final _ruleCtrl = TextEditingController();
  var _proposeRule = false;
  var _query = '';

  @override
  void dispose() {
    _search.dispose();
    _ruleCtrl.dispose();
    super.dispose();
  }

  String _reasonText(L l, TriageAssigneeCandidateReasonCode code) => switch (code) {
    TriageAssigneeCandidateReasonCode.sourceIdentity => l.triageCandidateReasonSourceIdentity,
    TriageAssigneeCandidateReasonCode.similarTicket => l.triageCandidateReasonSimilarTicket,
    TriageAssigneeCandidateReasonCode.projectLead => l.triageCandidateReasonProjectLead,
    TriageAssigneeCandidateReasonCode.$unknown => '',
  };

  void _pick(String userId, String name) {
    setState(() {
      _selectedId = userId;
      _selectedName = name;
      if (_proposeRule && _ruleCtrl.text.trim().isEmpty) {
        _ruleCtrl.text = L.of(context).triageRulePrefill(L.of(context).triageFieldAssignee, name);
      }
    });
  }

  @override
  Widget build(BuildContext context) {
    final l = L.of(context);
    final c = context.cc;
    final members = ref.watch(triageMembersProvider).value ?? const <Member>[];
    final candIds = {for (final x in widget.candidates) x.userId};
    final q = _query.trim().toLowerCase();
    final extraMembers = [
      for (final m in members)
        if (!candIds.contains(m.userId) &&
            (q.isEmpty
                ? false
                : (m.displayName.toLowerCase().contains(q) || m.email.toLowerCase().contains(q))))
          m,
    ];

    return CcSheet(
      children: [
        // 标题行：换一个负责人 + 取消
        Row(
          children: [
            Expanded(
              child: Text(
                l.mTriageAssigneeSheetTitle,
                style: TextStyle(fontSize: 17, fontWeight: FontWeight.w700, color: c.text),
              ),
            ),
            GestureDetector(
              behavior: HitTestBehavior.opaque,
              onTap: () => Navigator.of(context).pop(),
              child: ConstrainedBox(
                constraints: const BoxConstraints(minWidth: CcSize.mTouch, minHeight: CcSize.mTouch),
                child: Center(
                  child: Text(l.plActionCancel, style: TextStyle(fontSize: 15, color: c.inkBlue)),
                ),
              ),
            ),
          ],
        ),
        Text(l.mTriageAssigneeSheetSub, style: TextStyle(fontSize: 12.5, color: c.text3)),
        const SizedBox(height: 10),
        // 系统算出来的候选列表（行高 ≥ 48pt）
        if (widget.candidates.isNotEmpty)
          CcCard(
            children: [
              for (final cand in widget.candidates)
                GestureDetector(
                  behavior: HitTestBehavior.opaque,
                  onTap: () => _pick(cand.userId, cand.name),
                  child: ConstrainedBox(
                    constraints: const BoxConstraints(minHeight: 56),
                    child: Padding(
                      padding: const EdgeInsets.symmetric(vertical: 8),
                      child: Row(
                        children: [
                          CcAvatar(name: cand.name, size: 34),
                          const SizedBox(width: 10),
                          Expanded(
                            child: Column(
                              crossAxisAlignment: CrossAxisAlignment.start,
                              children: [
                                Row(
                                  children: [
                                    Flexible(
                                      child: Text(
                                        cand.name,
                                        maxLines: 1,
                                        overflow: TextOverflow.ellipsis,
                                        style: TextStyle(fontSize: 15, fontWeight: FontWeight.w600, color: c.text),
                                      ),
                                    ),
                                    if (cand.userId == widget.suggestedUserId) ...[
                                      const SizedBox(width: 6),
                                      CcTag(l.triageChangeSuggestedTag, tone: CcTagTone.blue),
                                    ],
                                  ],
                                ),
                                const SizedBox(height: 2),
                                Text(
                                  '${_reasonText(l, cand.reasonCode)} · ${l.triageCandidateOpenTickets(cand.openTickets)}',
                                  maxLines: 1,
                                  overflow: TextOverflow.ellipsis,
                                  style: TextStyle(fontSize: 12, color: c.text3),
                                ),
                              ],
                            ),
                          ),
                          const SizedBox(width: 8),
                          CcRadio(on: _selectedId == cand.userId),
                        ],
                      ),
                    ),
                  ),
                ),
            ],
          ),
        const SizedBox(height: 10),
        // 搜索其他成员
        Container(
          constraints: const BoxConstraints(minHeight: 48),
          padding: const EdgeInsets.symmetric(horizontal: 12),
          decoration: BoxDecoration(
            color: c.well,
            borderRadius: BorderRadius.circular(CcSize.rLg),
            border: Border.all(color: c.hair),
          ),
          child: Row(
            children: [
              Icon(CupertinoIcons.search, size: 17, color: c.text3),
              const SizedBox(width: 8),
              Expanded(
                child: CupertinoTextField.borderless(
                  controller: _search,
                  placeholder: l.triageChangeSearchMembers,
                  placeholderStyle: TextStyle(color: c.text3, fontSize: 15),
                  style: TextStyle(color: c.text, fontSize: 15),
                  onChanged: (v) => setState(() => _query = v),
                ),
              ),
            ],
          ),
        ),
        if (extraMembers.isNotEmpty) ...[
          const SizedBox(height: 8),
          CcCard(
            children: [
              for (final m in extraMembers)
                GestureDetector(
                  behavior: HitTestBehavior.opaque,
                  onTap: () => _pick(m.userId, m.displayName),
                  child: ConstrainedBox(
                    constraints: const BoxConstraints(minHeight: 52),
                    child: Padding(
                      padding: const EdgeInsets.symmetric(vertical: 8),
                      child: Row(
                        children: [
                          CcAvatar(name: m.displayName, size: 32),
                          const SizedBox(width: 10),
                          Expanded(
                            child: Column(
                              crossAxisAlignment: CrossAxisAlignment.start,
                              children: [
                                Text(m.displayName, style: TextStyle(fontSize: 15, fontWeight: FontWeight.w600, color: c.text)),
                                Text(m.email, style: TextStyle(fontSize: 12, color: c.text3)),
                              ],
                            ),
                          ),
                          CcRadio(on: _selectedId == m.userId),
                        ],
                      ),
                    ),
                  ),
                ),
            ],
          ),
        ],
        const SizedBox(height: 10),
        // 顺手提一条分诊规则（行高 ≥ 48pt）
        GestureDetector(
          behavior: HitTestBehavior.opaque,
          onTap: () {
            setState(() {
              _proposeRule = !_proposeRule;
              if (_proposeRule && _ruleCtrl.text.trim().isEmpty && _selectedName.isNotEmpty) {
                _ruleCtrl.text = l.triageRulePrefill(l.triageFieldAssignee, _selectedName);
              }
            });
          },
          child: ConstrainedBox(
            constraints: const BoxConstraints(minHeight: 48),
            child: Row(
              children: [
                AnimatedContainer(
                  duration: CcDur.fast,
                  width: 22,
                  height: 22,
                  alignment: Alignment.center,
                  decoration: BoxDecoration(
                    color: _proposeRule ? c.btnPriBg : c.glass2,
                    borderRadius: BorderRadius.circular(6),
                    border: _proposeRule ? null : Border.all(color: c.borderCtlHover, width: 1.5),
                  ),
                  child: _proposeRule
                      ? const Icon(CupertinoIcons.checkmark_alt, size: 14, color: Color(0xFFFFFFFF))
                      : null,
                ),
                const SizedBox(width: 10),
                Expanded(
                  child: Text(l.mTriageProposeRuleCheck, style: TextStyle(fontSize: 14, color: c.text)),
                ),
              ],
            ),
          ),
        ),
        if (_proposeRule) ...[
          const SizedBox(height: 4),
          Container(
            decoration: BoxDecoration(
              color: c.well,
              borderRadius: BorderRadius.circular(CcSize.rMd),
              border: Border.all(color: c.hair),
            ),
            child: CupertinoTextField.borderless(
              controller: _ruleCtrl,
              minLines: 2,
              maxLines: 3,
              padding: const EdgeInsets.symmetric(horizontal: 11, vertical: 9),
              placeholder: l.triageRuleTextPh,
              placeholderStyle: TextStyle(color: c.text3, fontSize: 14),
              style: TextStyle(color: c.text, fontSize: 14),
            ),
          ),
        ],
        const SizedBox(height: 12),
        CcPrimaryButton(
          label: _selectedName.isNotEmpty ? l.mTriageAssignBtn(_selectedName) : l.triageChangeSave,
          onPressed: _selectedId == null
              ? null
              : () => Navigator.of(context).pop((
                  userId: _selectedId!,
                  name: _selectedName,
                  ruleText: _proposeRule ? _ruleCtrl.text.trim() : null,
                )),
        ),
        if (_selectedName.isNotEmpty) ...[
          const SizedBox(height: 8),
          Text(
            l.mTriageAssignHint(_selectedName),
            textAlign: TextAlign.center,
            style: TextStyle(fontSize: 12, color: c.text3),
          ),
        ],
      ],
    );
  }
}

// ---------- 标签多选面板 ----------

class _LabelsPickerSheet extends StatefulWidget {
  const _LabelsPickerSheet({required this.catalog, required this.initial});
  final List<String> catalog;
  final List<String> initial;

  @override
  State<_LabelsPickerSheet> createState() => _LabelsPickerSheetState();
}

class _LabelsPickerSheetState extends State<_LabelsPickerSheet> {
  late final Set<String> _picked = {...widget.initial};

  @override
  Widget build(BuildContext context) {
    final l = L.of(context);
    final c = context.cc;
    final all = {...widget.catalog, ..._picked}.toList();
    return CcSheet(
      children: [
        Row(
          children: [
            Expanded(
              child: Text(
                l.triageChangeTitle(l.triageFieldLabels),
                style: TextStyle(fontSize: 16, fontWeight: FontWeight.w700, color: c.text),
              ),
            ),
            GestureDetector(
              behavior: HitTestBehavior.opaque,
              onTap: () => Navigator.of(context).pop(),
              child: ConstrainedBox(
                constraints: const BoxConstraints(minWidth: CcSize.mTouch, minHeight: CcSize.mTouch),
                child: Center(
                  child: Text(l.plActionCancel, style: TextStyle(fontSize: 15, color: c.inkBlue)),
                ),
              ),
            ),
          ],
        ),
        Text(l.triageChangeLabelsHint, style: TextStyle(fontSize: 12.5, color: c.text3)),
        const SizedBox(height: 12),
        Wrap(
          spacing: 8,
          runSpacing: 8,
          children: [
            for (final tag in all)
              GestureDetector(
                behavior: HitTestBehavior.opaque,
                onTap: () => setState(() {
                  if (_picked.contains(tag)) {
                    _picked.remove(tag);
                  } else if (_picked.length < 3) {
                    _picked.add(tag);
                  }
                }),
                child: ConstrainedBox(
                  constraints: const BoxConstraints(minHeight: CcSize.mTouch),
                  child: Center(
                    widthFactor: 1,
                    child: CcChip(label: tag, on: _picked.contains(tag)),
                  ),
                ),
              ),
          ],
        ),
        const SizedBox(height: 16),
        CcPrimaryButton(
          label: l.triageChangeSave,
          onPressed: _picked.isEmpty ? null : () => Navigator.of(context).pop(_picked.toList()),
        ),
      ],
    );
  }
}

// ---------- 重新分诊面板 ----------

class _RetriageSheet extends StatefulWidget {
  const _RetriageSheet({required this.remaining, required this.limit});
  final int remaining;
  final int limit;

  @override
  State<_RetriageSheet> createState() => _RetriageSheetState();
}

class _RetriageSheetState extends State<_RetriageSheet> {
  final _ctrl = TextEditingController();

  @override
  void dispose() {
    _ctrl.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final l = L.of(context);
    final c = context.cc;
    return CcSheet(
      children: [
        Row(
          children: [
            Expanded(
              child: Text(
                l.triageRetriageTitle,
                style: TextStyle(fontSize: 17, fontWeight: FontWeight.w700, color: c.text),
              ),
            ),
            GestureDetector(
              behavior: HitTestBehavior.opaque,
              onTap: () => Navigator.of(context).pop(),
              child: ConstrainedBox(
                constraints: const BoxConstraints(minWidth: CcSize.mTouch, minHeight: CcSize.mTouch),
                child: Center(
                  child: Text(l.plActionCancel, style: TextStyle(fontSize: 15, color: c.inkBlue)),
                ),
              ),
            ),
          ],
        ),
        Text(l.triageRetriageHint, style: TextStyle(fontSize: 13, color: c.text2, height: 1.45)),
        const SizedBox(height: 10),
        Container(
          decoration: BoxDecoration(
            color: c.well,
            borderRadius: BorderRadius.circular(CcSize.rMd),
            border: Border.all(color: c.hair),
          ),
          child: CupertinoTextField.borderless(
            controller: _ctrl,
            minLines: 2,
            maxLines: 4,
            maxLength: 500,
            padding: const EdgeInsets.symmetric(horizontal: 11, vertical: 10),
            placeholder: l.triageRetriageNotePh,
            placeholderStyle: TextStyle(color: c.text3, fontSize: 14),
            style: TextStyle(color: c.text, fontSize: 14),
          ),
        ),
        const SizedBox(height: 6),
        Text(
          l.triageRetriageQuota(widget.remaining, widget.limit),
          style: TextStyle(fontSize: 12, color: c.text3),
        ),
        const SizedBox(height: 12),
        CcPrimaryButton(
          label: l.triageActionRetriage,
          onPressed: () => Navigator.of(context).pop(_ctrl.text),
        ),
      ],
    );
  }
}

// ---------- 提一条分诊规则面板 ----------

class _ProposeRuleSheet extends StatefulWidget {
  const _ProposeRuleSheet({required this.ticketNo, required this.initial});
  final String ticketNo;
  final String initial;

  @override
  State<_ProposeRuleSheet> createState() => _ProposeRuleSheetState();
}

class _ProposeRuleSheetState extends State<_ProposeRuleSheet> {
  late final _ctrl = TextEditingController(text: widget.initial);

  @override
  void dispose() {
    _ctrl.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final l = L.of(context);
    final c = context.cc;
    return CcSheet(
      children: [
        Row(
          children: [
            Expanded(
              child: Text(
                l.triageRuleProposeTitle,
                style: TextStyle(fontSize: 17, fontWeight: FontWeight.w700, color: c.text),
              ),
            ),
            GestureDetector(
              behavior: HitTestBehavior.opaque,
              onTap: () => Navigator.of(context).pop(),
              child: ConstrainedBox(
                constraints: const BoxConstraints(minWidth: CcSize.mTouch, minHeight: CcSize.mTouch),
                child: Center(
                  child: Text(l.plActionCancel, style: TextStyle(fontSize: 15, color: c.inkBlue)),
                ),
              ),
            ),
          ],
        ),
        Text(l.triageRuleFromTicket(widget.ticketNo), style: TextStyle(fontSize: 12.5, color: c.text3)),
        const SizedBox(height: 10),
        Container(
          decoration: BoxDecoration(
            color: c.well,
            borderRadius: BorderRadius.circular(CcSize.rMd),
            border: Border.all(color: c.hair),
          ),
          child: CupertinoTextField.borderless(
            controller: _ctrl,
            minLines: 2,
            maxLines: 4,
            maxLength: 200,
            padding: const EdgeInsets.symmetric(horizontal: 11, vertical: 10),
            placeholder: l.triageRuleTextPh,
            placeholderStyle: TextStyle(color: c.text3, fontSize: 14),
            style: TextStyle(color: c.text, fontSize: 14),
            onChanged: (_) => setState(() {}),
          ),
        ),
        const SizedBox(height: 6),
        Text(l.triageRuleScopeHint, style: TextStyle(fontSize: 12, color: c.text3, height: 1.45)),
        const SizedBox(height: 12),
        CcPrimaryButton(
          label: l.triageRuleSubmitToAdmin,
          onPressed: _ctrl.text.trim().isEmpty ? null : () => Navigator.of(context).pop(_ctrl.text.trim()),
        ),
      ],
    );
  }
}
