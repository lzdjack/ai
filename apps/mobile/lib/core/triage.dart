// 团队同事收单分诊与设置的状态管理（AC9e，06 §16.18）：
// - ticketTriageProvider(ticketId)：一张单的分诊卡、采纳/改/撤销/重新分诊、补充信息表单与评论操作
// - teamAgentProvider / triageRulesProvider / teamAgentStatsProvider：手机端团队同事开关与规则批准/停用
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../api/export.dart' hide Key;
import '../api/models/key.dart' as api_key;
import '../l10n/app_localizations.dart';
import 'session.dart';
import 'ticket.dart';
import 'tickets.dart';

typedef TriageFieldKey = api_key.Key;

/// 把分诊与团队同事相关的服务端错误码翻成用户能看懂的文案
String triageErrorText(L l, Object err) {
  final f = err is ApiFailure ? err : ApiFailure.from(err);
  if (f.offline) return l.mLoginServerDown;
  return switch (f.code) {
    'team_agent.invalid_settings' => l.errorTeamAgentInvalidSettings,
    'triage.rule_not_found' => l.errorTriageRuleNotFound,
    'triage.rule_text_invalid' => l.errorTriageRuleTextInvalid,
    'triage.rule_not_pending' => l.errorTriageRuleNotPending,
    'triage.rule_not_active' => l.errorTriageRuleNotActive,
    'triage.rule_not_editable' => l.errorTriageRuleNotEditable,
    'triage.disabled' => l.errorTriageDisabled,
    'triage.ticket_closed' => l.errorTriageTicketClosed,
    'triage.already_running' => l.errorTriageAlreadyRunning,
    'triage.note_invalid' => l.errorTriageNoteInvalid,
    'triage.result_not_found' => l.errorTriageResultNotFound,
    'triage.not_latest' => l.errorTriageNotLatest,
    'triage.not_ready' => l.errorTriageNotReady,
    'triage.suggestion_not_found' => l.errorTriageSuggestionNotFound,
    'triage.already_decided' => l.errorTriageAlreadyDecided,
    'triage.same_as_current' => l.errorTriageSameAsCurrent,
    'triage.value_conflict' => l.errorTriageValueConflict,
    'triage.project_locked' => l.errorTriageProjectLocked,
    'triage.assignee_exists' => l.errorTriageAssigneeExists,
    'triage.invalid_value' => l.errorTriageInvalidValue,
    'triage.nothing_to_undo' => l.errorTriageNothingToUndo,
    'triage.info_request_not_found' => l.errorTriageInfoRequestNotFound,
    'triage.info_request_not_pending' => l.errorTriageInfoRequestNotPending,
    'triage.info_request_not_failed' => l.errorTriageInfoRequestNotFailed,
    'triage.info_request_closed' => l.errorTriageInfoRequestClosed,
    'triage.info_request_creator_only' => l.errorTriageInfoRequestCreatorOnly,
    'triage.info_request_answer_invalid' => l.errorTriageInfoRequestAnswerInvalid,
    _ => f.message.isNotEmpty ? f.message : l.mHomeLoadFailed,
  };
}

/// 一张工单的分诊视图（最新结果、历史、补充信息请求、候选人、标签表、权限）
final ticketTriageProvider = AsyncNotifierProvider.autoDispose.family<TicketTriageNotifier, TicketTriageView?, String>(
  TicketTriageNotifier.new,
);

class TicketTriageNotifier extends AsyncNotifier<TicketTriageView?> {
  TicketTriageNotifier(this.ticketId);
  final String ticketId;

  String get _ws => ref.read(authProvider).workspaceId!;

  @override
  Future<TicketTriageView?> build() async {
    final ws = ref.watch(authProvider.select((a) => a.workspaceId));
    if (ws == null) return null;
    try {
      return await ref.read(apiProvider).tickets.getWorkspacesTicketsByIdTriage(ws: ws, id: ticketId);
    } on Object {
      return null;
    }
  }

  Future<void> reload() async {
    ref.invalidateSelf(asReload: true);
    try {
      await future;
    } on Object {
      // handled gracefully
    }
  }

  Future<TicketTriageView> _mutate(Future<TicketTriageView> Function(CcApi api) call) async {
    try {
      final view = await call(ref.read(apiProvider));
      state = AsyncData(view);
      ref.invalidate(ticketProvider(ticketId));
      ref.invalidate(ticketsProvider);
      return view;
    } on Object catch (e) {
      throw ApiFailure.from(e);
    }
  }

  Future<TicketTriageView> adopt(String resultId, TriageFieldKey key) => _mutate(
    (api) => api.tickets.postWorkspacesTicketsByIdTriageByResultIdFieldsByKeyAdopt(
      ws: _ws,
      id: ticketId,
      resultId: resultId,
      key: key,
    ),
  );

  Future<TicketTriageView> change(String resultId, TriageFieldKey key, Object value) => _mutate(
    (api) => api.tickets.postWorkspacesTicketsByIdTriageByResultIdFieldsByKeyChange(
      ws: _ws,
      id: ticketId,
      resultId: resultId,
      key: key,
      body: ChangeTriageFieldRequest(value: value),
    ),
  );

  Future<TicketTriageView> undo(String resultId, TriageFieldKey key) => _mutate(
    (api) => api.tickets.postWorkspacesTicketsByIdTriageByResultIdFieldsByKeyUndo(
      ws: _ws,
      id: ticketId,
      resultId: resultId,
      key: key,
    ),
  );

  Future<TicketTriageView> retriage({String? note}) => _mutate(
    (api) => api.tickets.postWorkspacesTicketsByIdTriageRetriage(
      ws: _ws,
      id: ticketId,
      body: RetriageRequest(note: (note ?? '').trim().isEmpty ? null : note!.trim()),
    ),
  );

  Future<TicketTriageView> answerInfoRequest(String reqId, Map<String, Object?> answers) => _mutate(
    (api) => api.tickets.postWorkspacesTicketsByIdInfoRequestsByReqIdAnswer(
      ws: _ws,
      id: ticketId,
      reqId: reqId,
      body: AnswerInfoRequestRequest(answers: answers),
    ),
  );

  Future<TicketTriageView> skipInfoRequest(String reqId) => _mutate(
    (api) => api.tickets.postWorkspacesTicketsByIdInfoRequestsByReqIdSkip(
      ws: _ws,
      id: ticketId,
      reqId: reqId,
    ),
  );

  Future<TicketTriageView> confirmInfoRequest(String reqId) => _mutate(
    (api) => api.tickets.postWorkspacesTicketsByIdInfoRequestsByReqIdConfirm(
      ws: _ws,
      id: ticketId,
      reqId: reqId,
    ),
  );

  Future<TicketTriageView> resendInfoRequest(String reqId) => _mutate(
    (api) => api.tickets.postWorkspacesTicketsByIdInfoRequestsByReqIdResend(
      ws: _ws,
      id: ticketId,
      reqId: reqId,
    ),
  );

  Future<TriageRuleRow> proposeRule(String text) async {
    try {
      final row = await ref.read(apiProvider).teamAgent.postWorkspacesTeamAgentRules(
        ws: _ws,
        body: CreateTriageRuleRequest(text: text.trim(), fromTicketId: ticketId),
      );
      ref.invalidate(triageRulesProvider);
      ref.invalidate(teamAgentStatsProvider);
      return row;
    } on Object catch (e) {
      throw ApiFailure.from(e);
    }
  }
}

/// 空间团队同事设置（手机端只读加总开关和「问提单人」开关）
final teamAgentProvider = AsyncNotifierProvider<TeamAgentNotifier, TeamAgentView>(TeamAgentNotifier.new);

class TeamAgentNotifier extends AsyncNotifier<TeamAgentView> {
  String get _ws => ref.read(authProvider).workspaceId!;

  @override
  Future<TeamAgentView> build() async {
    final ws = ref.watch(authProvider.select((a) => a.workspaceId));
    if (ws == null) throw ApiFailure('auth.signed_out', '');
    try {
      return await ref.read(apiProvider).teamAgent.getWorkspacesTeamAgent(ws: ws);
    } on Object catch (e) {
      throw ApiFailure.from(e);
    }
  }

  Future<TeamAgentView> setEnabled(bool enabled) async {
    final cur = state.value;
    try {
      final next = await ref.read(apiProvider).teamAgent.patchWorkspacesTeamAgent(
        ws: _ws,
        body: UpdateTeamAgentRequest(rev: cur?.rev, enabled: enabled),
      );
      state = AsyncData(next);
      return next;
    } on Object catch (e) {
      throw ApiFailure.from(e);
    }
  }

  Future<TeamAgentView> setAskEnabled(bool enabled) async {
    final cur = state.value;
    try {
      final next = await ref.read(apiProvider).teamAgent.patchWorkspacesTeamAgent(
        ws: _ws,
        body: UpdateTeamAgentRequest(
          rev: cur?.rev,
          ask: Ask(mode: enabled ? Mode.auto : Mode.off),
        ),
      );
      state = AsyncData(next);
      return next;
    } on Object catch (e) {
      throw ApiFailure.from(e);
    }
  }
}

/// 团队同事最近 7 天统计（用来展示待批准规则数徽标）
final teamAgentStatsProvider = FutureProvider.autoDispose<TeamAgentStats?>((ref) async {
  final ws = ref.watch(authProvider.select((a) => a.workspaceId));
  if (ws == null) return null;
  try {
    return await ref.read(apiProvider).teamAgent.getWorkspacesTeamAgentStats(ws: ws, days: 7);
  } on Object {
    return null;
  }
});

/// 团队同事分诊规则列表（待批准 + 在用）
final triageRulesProvider = AsyncNotifierProvider<TriageRulesNotifier, TriageRuleList>(TriageRulesNotifier.new);

class TriageRulesNotifier extends AsyncNotifier<TriageRuleList> {
  String get _ws => ref.read(authProvider).workspaceId!;

  @override
  Future<TriageRuleList> build() async {
    final ws = ref.watch(authProvider.select((a) => a.workspaceId));
    if (ws == null) throw ApiFailure('auth.signed_out', '');
    try {
      return await ref.read(apiProvider).teamAgent.getWorkspacesTeamAgentRules(ws: ws);
    } on Object catch (e) {
      throw ApiFailure.from(e);
    }
  }

  Future<void> _reload() async {
    ref.invalidate(teamAgentStatsProvider);
    ref.invalidateSelf(asReload: true);
    await future;
  }

  Future<void> approve(String id) async {
    try {
      await ref.read(apiProvider).teamAgent.postWorkspacesTeamAgentRulesByIdApprove(ws: _ws, id: id);
      await _reload();
    } on Object catch (e) {
      throw ApiFailure.from(e);
    }
  }

  Future<void> reject(String id, {String? reason}) async {
    try {
      await ref.read(apiProvider).teamAgent.postWorkspacesTeamAgentRulesByIdReject(
        ws: _ws,
        id: id,
        body: RejectTriageRuleRequest(reason: (reason ?? '').trim().isEmpty ? null : reason!.trim()),
      );
      await _reload();
    } on Object catch (e) {
      throw ApiFailure.from(e);
    }
  }

  Future<void> disable(String id) async {
    try {
      await ref.read(apiProvider).teamAgent.postWorkspacesTeamAgentRulesByIdDisable(ws: _ws, id: id);
      await _reload();
    } on Object catch (e) {
      throw ApiFailure.from(e);
    }
  }
}

/// 选人底部面板「搜索其他成员」用的空间成员列表
final triageMembersProvider = FutureProvider.autoDispose<List<Member>>((ref) async {
  final ws = ref.watch(authProvider.select((a) => a.workspaceId));
  if (ws == null) return const [];
  try {
    final res = await ref.read(apiProvider).members.getWorkspacesMembers(ws: ws);
    return res.items.where((m) => m.status == MemberStatus.active).toList();
  } on Object {
    return const [];
  }
});

/// 项目列表：改「项目」的选项、工单头上的项目名
final triageProjectsProvider = FutureProvider.autoDispose<List<ProjectRow>>((ref) async {
  final ws = ref.watch(authProvider.select((a) => a.workspaceId));
  if (ws == null) return const [];
  try {
    return (await ref.read(apiProvider).projects.getWorkspacesProjects(ws: ws)).items;
  } on Object {
    return const [];
  }
});
