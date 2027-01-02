// One ticket on the phone (定稿图 `移动端` screen 2, `移动端-审核与排队`, `移动端-代码与审核` screen 3): the detail, read
// again after every action, and its conversation as a list of items. The items follow the computer's ticketVM
// (packages/workbench-ui/src/ticket-map.ts) for what the phone shows; where they differ, the computer is right.
import 'dart:async';

import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../api/export.dart';
import 'attachments.dart' show AttachedFile, TicketFileAttached;
import '../l10n/app_localizations.dart';
import 'ai_colleague.dart' show tellSession;
import 'evidence.dart' show reasonText;
import 'local_store.dart';
import 'logs.dart' show lookupHidden, lookupRound;
import 'push.dart' show newUuid;
import 'session.dart';
import 'tickets.dart' show shortTime, ticketsProvider;
import 'work.dart';

/// One ticket's detail; the actions on it return the detail as it is afterwards.
final ticketProvider = AsyncNotifierProvider.autoDispose.family<TicketNotifier, TicketDetail, String>(
  TicketNotifier.new,
);

class TicketNotifier extends AsyncNotifier<TicketDetail> {
  TicketNotifier(this.id);
  final String id;

  String get _ws => ref.read(authProvider).workspaceId!;

  /// When the detail on screen was read from the server (from the phone's copy, when it was kept; 07 M3h).
  DateTime? readAt;

  @override
  Future<TicketDetail> build() async {
    final ws = ref.watch(authProvider.select((a) => a.workspaceId));
    if (ws == null) throw ApiFailure('auth.signed_out', '');
    final api = ref.read(apiProvider);
    final kept = ref.read(localStoreProvider);
    try {
      final d = await api.tickets.getWorkspacesTicketsById(ws: ws, id: id);
      readAt = DateTime.now();
      await kept.write(ws, 'ticket/$id', d);
      return d;
    } on Object catch (e) {
      final f = ApiFailure.from(e);
      final k = f.offline ? await kept.read(ws, 'ticket/$id') : null;
      if (k != null) {
        readAt = k.at;
        return TicketDetail.fromJson(k.body! as Map<String, Object?>);
      }
      // gone, or no longer theirs to see (the server hides it as not found): not kept either
      if (f.code == 'ticket.not_found' || f.code == 'auth.forbidden') {
        await kept.remove(ws, 'ticket/$id');
      }
      throw f;
    }
  }

  Future<void> reload() async {
    ref.invalidateSelf(asReload: true);
    try {
      await future;
    } on ApiFailure {
      // shown from the provider's error
    }
  }

  Future<void> _took(Future<TicketDetail> Function(CcApi api) call) async {
    final kept = ref.read(localStoreProvider);
    final ws = _ws;
    try {
      final d = await call(ref.read(apiProvider));
      state = AsyncData(d);
      readAt = DateTime.now();
      await kept.write(ws, 'ticket/$id', d);
    } on Object catch (e) {
      throw ApiFailure.from(e);
    }
    // the list's groups and the tab's badge change with it
    ref.invalidate(ticketsProvider);
    ref.invalidate(workProvider);
  }

  /// 打回 this round under this number: pressed again without an answer to the first, it is not sent back twice
  /// (10 §13.2)
  ({int round, int rev, String key})? _back;

  /// 审核通过 or 打回 the round in review, as it was delivered when the page read it; a send-back may say which
  /// code line it is about. [acceptFailedChecks]: the reviewer ticked that checks did not hold (06 §5.7).
  Future<void> review({
    required bool approve,
    bool acceptFailedChecks = false,
    String? comment,
    ReviewRequestRejectCategory? category,
    ReviewLocation? location,
    List<String> attachmentIds = const [],
  }) async {
    final d = state.requireValue;
    final r = d.rounds.last;
    final back = _back;
    final key = back != null && back.round == r.roundNo && back.rev == r.reviewRev ? back.key : newUuid();
    _back = (round: r.roundNo, rev: r.reviewRev, key: key);
    try {
      await _took(
        (api) => api.tickets.postWorkspacesTicketsByIdReview(
          ws: _ws,
          id: id,
          idempotencyKey: key,
          body: ReviewRequest(
            decision: approve ? ReviewRequestDecision.approve : ReviewRequestDecision.reject,
            roundNo: r.roundNo,
            deliveryDigest: r.delivery!.deliveryDigest,
            reviewRev: r.reviewRev,
            acceptFailedChecks: acceptFailedChecks ? true : null,
            comment: comment,
            rejectCategory: category,
            location: location,
            attachmentIds: attachmentIds.isEmpty ? null : attachmentIds,
            // passing it takes the acceptance check that was shown along (06 §16.20.1 U8)
            acceptanceVersion: approve ? r.acceptance?.version : null,
          ),
        ),
      );
    } on ApiFailure catch (f) {
      // refused: what the page shows is stale (someone else confirmed, reviewed or the bot delivered again)
      if (!f.offline) unawaited(reload());
      rethrow;
    }
  }

  /// 合到一起: [into] goes on with it, and is what comes back (06 §16.22).
  Future<TicketDetail> merge(String into) async {
    try {
      final next = await ref
          .read(apiProvider)
          .tickets
          .postWorkspacesTicketsByIdMerge(
            ws: _ws,
            id: id,
            body: MergeTicketRequest(into: into, rev: state.requireValue.rev),
          );
      if (ref.mounted) {
        ref.invalidate(ticketsProvider);
        ref.invalidate(workProvider);
      }
      return next;
    } on Object catch (e) {
      throw ApiFailure.from(e);
    }
  }

  /// 停下这一轮
  Future<void> stop() => _took((api) => api.tickets.postWorkspacesTicketsByIdStop(ws: _ws, id: id));

  /// 从头再来一轮: a round that was stopped
  Future<void> restart() => _took((api) => api.tickets.postWorkspacesTicketsByIdRestart(ws: _ws, id: id));

  /// 我来接手: the AI stops and the caller changes it on their own computer
  Future<void> takeOver() => _did((api) => api.tickets.postWorkspacesTicketsByIdTakeover(ws: _ws, id: id));

  /// 交还给 AI
  Future<void> giveBack() => _did((api) => api.tickets.postWorkspacesTicketsByIdTakeoverCancel(ws: _ws, id: id));

  /// 交给 AI 检查: what the caller pushed, checked like a round of the AI's
  Future<void> handIn(SelfDeliveryRequest body) =>
      _did((api) => api.tickets.postWorkspacesTicketsByIdSelfDelivery(ws: _ws, id: id, body: body));

  /// 我在原单确认了
  Future<void> platformDone(String report) => _took(
    (api) => api.tickets.postWorkspacesTicketsByIdPlatformConfirm(
      ws: _ws,
      id: id,
      body: PlatformConfirmRequest(externalId: report),
    ),
  );

  /// 原单撤回或关闭以后：仍然继续修，或者取消这件
  Future<void> recall({required bool keep}) => _took(
    (api) => api.tickets.postWorkspacesTicketsByIdSourceRecall(
      ws: _ws,
      id: id,
      body: SourceRecallRequest(decision: keep ? SourceRecallRequestDecision.keep : SourceRecallRequestDecision.cancel),
    ),
  );

  /// 换个项目
  Future<void> moveTo(String project) => _did(
    (api) => api.tickets.postWorkspacesTicketsByIdProject(
      ws: _ws,
      id: id,
      body: ChangeTicketProjectRequest(projectId: project),
    ),
  );

  /// 独立复核的一个疑点：附到打回、不是问题，空的是撤销
  Future<void> markDoubt(int round, String finding, MarkFindingRequestMark? mark) => _did(
    (api) => api.tickets.putWorkspacesTicketsByIdRoundsByNoSecondReviewFindingsByFinding(
      ws: _ws,
      id: id,
      no: round,
      finding: finding,
      body: MarkFindingRequest(mark: mark),
    ),
  );

  /// 独立复核没跑成的，再跑一次
  Future<void> recheck(int round) =>
      _did((api) => api.tickets.postWorkspacesTicketsByIdRoundsByNoSecondReviewRetry(ws: _ws, id: id, no: round));

  /// An action that hands back no detail: it is read again, also when it was refused.
  Future<void> _did(Future<Object?> Function(CcApi api) call) async {
    try {
      await call(ref.read(apiProvider));
    } on Object catch (e) {
      throw ApiFailure.from(e);
    } finally {
      await reload();
      if (ref.mounted) {
        ref.invalidate(ticketsProvider);
        ref.invalidate(workProvider);
      }
    }
  }

  /// 不是: the two are never offered to be put together again.
  Future<void> notSame(String other) => _took(
    (api) => api.tickets.postWorkspacesTicketsByIdNotSame(
      ws: _ws,
      id: id,
      body: NotSameRequest(ticketId: other, rev: state.requireValue.rev),
    ),
  );

  /// 「发到 PC」: a notice on the caller's own computer that opens this ticket's change there.
  Future<void> sendToPc() async {
    try {
      await ref.read(apiProvider).tickets.postWorkspacesTicketsByIdSendToPc(ws: _ws, id: id);
    } on Object catch (e) {
      throw ApiFailure.from(e);
    }
  }

  /// Sends the Bot back to the step that stopped, in the same round, with what the caller adds (06 §3.1 重试).
  Future<void> retry(String note, {bool done = false}) => _took(
    (api) => api.tickets.postWorkspacesTicketsByIdRetry(
      ws: _ws,
      id: id,
      body: RetryRoundRequest(note: note.isEmpty ? null : note, alreadyDone: done ? true : null),
    ),
  );

  /// 「重新开一轮」 of the approved [round], whose delivery has not started (06 §5.1a). With a [comment] the round is
  /// sent back and the Bot works again from [restartFrom]; without, the same change goes through the new workflow.
  Future<void> reopen(int round, {String? comment, String? restartFrom}) async {
    try {
      await _took(
        (api) => api.tickets.postWorkspacesTicketsByIdReopen(
          ws: _ws,
          id: id,
          body: ReopenRoundRequest(
            roundNo: round,
            mode: comment == null ? ReopenRoundRequestMode.keep : ReopenRoundRequestMode.redo,
            comment: comment,
            restartFrom: restartFrom,
          ),
        ),
      );
    } on ApiFailure catch (f) {
      if (!f.offline) unawaited(reload());
      rethrow;
    }
  }

  /// 做: lets the one action it left alone through, once (06 §16.20.1 U2). [strong]: the person was checked on this
  /// phone first.
  Future<void> doLater(String actionId, {bool strong = false}) async {
    try {
      await ref
          .read(apiProvider)
          .aiGuard
          .postWorkspacesAiGuardBlockedByIdRelease(
            ws: _ws,
            id: actionId,
            body: ReleaseAiBlockedRequest(strongAuth: strong ? true : null),
          );
    } on Object catch (e) {
      throw ApiFailure.from(e);
    } finally {
      await reload();
    }
  }

  /// 停下了: tells the task that asked and still listens, or starts the round again with what was said.
  Future<void> answerHalted(String text) async {
    final session = haltedOf(state.requireValue)?.session;
    if (session == null) return retry(text);
    await tellSession(ref, session, text);
    await reload();
    ref.invalidate(ticketsProvider);
    ref.invalidate(workProvider);
  }

  /// Marks an approved / delivered ticket complete (05 step 14, 06 §17.1 #5).
  Future<void> complete({bool confirmUnfinished = false}) => _took(
    (api) => api.tickets.postWorkspacesTicketsByIdComplete(
      ws: _ws,
      id: id,
      body: CompleteTicketRequest(confirmUnfinished: confirmUnfinished ? true : null),
    ),
  );
}

/// The status tag under the title, as the computer's list and rail say it.
({String text, bool orange, bool blue, bool green}) statusOf(TicketDetail d, L l) {
  final last = d.rounds.isEmpty ? null : d.rounds.last;
  final round = d.currentRound;
  final halted = haltedOf(d);
  final unpaid = unpaidOf(d);
  final human = last?.executor == RoundExecutor.human && d.status == TicketDetailStatus.fixing;
  final text = switch (d.status) {
    TicketDetailStatus.pending => l.wbStatusPending,
    _ when queued(d) => l.wbStatusPending,
    _ when halted?.plan ?? false => l.wbStatusPlanWaiting,
    _ when halted != null => halted.what == null ? l.wbStatusTaskAsking : l.wbStatusMissing(halted.what!),
    _ when unpaid => l.wbStatusNoCredit,
    TicketDetailStatus.fixing => human ? l.wbStatusHuman(round) : l.wbStatusFixing(round),
    TicketDetailStatus.needsHelp => l.wbStatusNeedsHelp(round),
    TicketDetailStatus.inReview when !d.isAssignee && d.assignees.isNotEmpty => l.wbStatusInReviewBy(
      d.assignees.map((x) => x.displayName).join(l.ikSep),
    ),
    TicketDetailStatus.inReview => last?.delivery?.diagnosis != null ? l.wbStatusInReviewNoCode : l.wbStatusInReview,
    TicketDetailStatus.rework => l.wbStatusRework(round),
    TicketDetailStatus.approved => l.wbStatusApproved(round),
    TicketDetailStatus.done => d.closeReason == 'no_code_fix' ? l.wbStatusDoneNoCode : l.wbStatusDone,
    _ => '',
  };
  return (
    text: text,
    orange: halted != null || unpaid || d.status == TicketDetailStatus.needsHelp,
    blue: d.status == TicketDetailStatus.inReview && d.isAssignee,
    green: d.status == TicketDetailStatus.approved || d.status == TicketDetailStatus.done,
  );
}

/// [shortTime] as of now.
String shortTimeOf(String iso, L l) => shortTime(iso, l, DateTime.now());

/// The last round has not been picked up yet (排队中, 06 §3.1: a state of the round, not of the ticket).
bool queued(TicketDetail d) => d.rounds.isNotEmpty && d.rounds.last.status == TicketRoundStatus.queued;

/// The round the caller may approve or send back now, with its delivery.
TicketRound? reviewable(TicketDetail d) {
  if (d.rounds.isEmpty) return null;
  final r = d.rounds.last;
  // the server asks the same check before it does it (the action list's 打回)
  return r.delivery != null && d.actions.any((a) => a.id == 'item.send_back' && a.can) ? r : null;
}

/// The round that waits for its reviewer, whoever looks at it: its result comes before the conversation
/// (01 §10.22).
TicketRound? resultRound(TicketDetail d) {
  final r = d.rounds.lastOrNull;
  return r != null &&
          d.status == TicketDetailStatus.inReview &&
          r.status == TicketRoundStatus.delivered &&
          r.delivery != null
      ? r
      : null;
}

/// What a round stopped for, as the AI named it (core-protocol round-reason.ts missingOf); null: another reason.
String? missingOf(String reason) => RegExp(r'(?:^|: )stopped: missing (.+)$', dotAll: true).firstMatch(reason)?[1];

/// It really stopped (06 §16.20.1 U1): only a person has what is missing.
class Halted {
  const Halted({
    required this.what,
    required this.why,
    required this.options,
    required this.access,
    required this.session,
    this.plan = false,
  });

  /// null: it asks something else, in its conversation
  final String? what;
  final String? why;
  final List<String> options;

  /// an account or a permission is missing: it can be added on the phone
  final bool access;

  /// the task that asked and still listens; null: the round has to be started again
  final String? session;

  /// it waits for a nod on its plan (10 §17.15)
  final bool plan;
}

/// The model's account has no money left: the Bot goes on by itself once that is paid (ticket-map.ts `unpaid`).
bool unpaidOf(TicketDetail d) {
  final r = d.rounds.lastOrNull;
  return d.noCredit && r?.executor == RoundExecutor.bot && r?.status == TicketRoundStatus.fixing;
}

Halted? haltedOf(TicketDetail d) {
  final r = d.rounds.lastOrNull;
  if (r == null) return null;
  final task = d.roundTask;
  final asking = task?.state == AiTaskStateT.asking && r.status == TicketRoundStatus.fixing;
  final asked = asking ? task!.asked : null;
  final plan = asking && asked == null && task!.plan == RoundTaskViewPlan.waiting;
  final what =
      asked?.text ??
      (d.status == TicketDetailStatus.needsHelp && r.executor == RoundExecutor.bot ? missingOf(r.reason ?? '') : null);
  if (!asking && what == null) return null;
  return Halted(
    what: what,
    why: asked?.why,
    options: asked?.options ?? const [],
    access: asked?.blocked == AiQuestionBlocked.access,
    session: (asked != null || plan) && d.isAssignee ? task!.sessionId : null,
    plan: plan,
  );
}

/// What the reviewer changed of what was settled for them: its place in the list → what it should be. Forgotten
/// once another delivery is there.
final resultChangesProvider = NotifierProvider.autoDispose.family<ResultChanges, Map<int, String>, String>(
  ResultChanges.new,
);

class ResultChanges extends Notifier<Map<int, String>> {
  ResultChanges(this.id);
  final String id;

  @override
  Map<int, String> build() {
    ref.watch(ticketProvider(id).select((v) => v.value?.rounds.lastOrNull?.delivery?.deliveryDigest));
    return const {};
  }

  /// null takes the change back
  void put(int i, String? to) => state = {
    for (final x in state.entries)
      if (x.key != i) x.key: x.value,
    i: ?to,
  };
}

/// The changes as one opinion: one new round for all of them (ticket-result.tsx ResultBar).
String redoText(L l, List<DeliveryDecision> decided, Map<int, String> changes) => [
  l.wbResultRedoHead,
  for (final i in changes.keys.toList()..sort()) l.wbResultRedoLine(decided[i].chose, decided[i].question, changes[i]!),
].join('\n');

/// What passing the round leads to, said before the click (afterApproveText in ticket-map.ts, 06 §16.20.1 U9).
String afterApproveText(L l, TicketDetail d) => switch (d.afterApprove?.goes) {
  AfterApproveGoes.test => switch (d.afterApprove!.testerName) {
    final who? => l.wbResultAutoTest(who),
    _ => l.wbResultAutoTestOnly,
  },
  AfterApproveGoes.testReview => l.wbResultAutoTestReview,
  AfterApproveGoes.main => l.wbResultAutoMain,
  AfterApproveGoes.mainReview => l.wbResultAutoMainReview,
  AfterApproveGoes.done => l.wbResultAutoDone,
  _ => d.stages?.test ?? false ? l.wbResultAfterTest : l.wbResultAfterMain,
};

/// What a round's delivery says about its change: how many files, lines added and removed, the first commit.
({int files, int added, int deleted, String sha}) changeOf(DeliveryCard c) => (
  files: c.repos.fold(0, (s, r) => s + r.files.length),
  added: c.repos.fold(0, (s, r) => s + r.added),
  deleted: c.repos.fold(0, (s, r) => s + r.deleted),
  sha: c.repos.isEmpty ? '' : c.repos.first.headSha.substring(0, 7),
);

/// Why a change is L2 (06 §5.7 item 2), as the lock card names it.
String? riskReason(L l, String key) => switch (key) {
  'multi_repo' => l.mTkRiskMultiRepo,
  'touched_existing_tests' => l.mTkRiskTouchedExistingTests,
  'high_risk_path' => l.mTkRiskHighRiskPath,
  'dependency_change' => l.mTkRiskDependencyChange,
  'ci_config' => l.mTkRiskCiConfig,
  'generated_file' => l.mTkRiskGeneratedFile,
  'large_change' => l.mTkRiskLargeChange,
  'stopped_for_tests' => l.mTkRiskStoppedForTests,
  'acceptance_check' => l.mTkRiskAcceptanceCheck,
  _ => null,
};

String checkLabel(L l, String key) => switch (key) {
  'repro_fails_before' => l.wbCheckReproFailsBefore,
  'repro_passes_after' => l.wbCheckReproPassesAfter,
  'repro_fails_reversed' => l.wbCheckReproFailsReversed,
  'acceptance_fails_before' => l.wbCheckAcceptanceFailsBefore,
  'acceptance_passes_after' => l.wbCheckAcceptancePassesAfter,
  'acceptance_fails_reversed' => l.wbCheckAcceptanceFailsReversed,
  'browser_fails_before' => l.wbCheckBrowserFailsBefore,
  'browser_passes_after' => l.wbCheckBrowserPassesAfter,
  'replacement_invariants' => l.wbCheckReplacementInvariants,
  'typecheck' => l.wbCheckTypecheck,
  'tests' => l.wbCheckTests,
  'ratchet' => l.wbCheckRatchet,
  'build' => l.wbCheckBuild,
  'diagnosis_tests' => l.wbCheckDiagnosisTests,
  _ => key,
};

/// Why the page shows nothing about the fix, in the reviewer's words (06 §16.21 第 22 条).
String noPageText(L l, NoPage x) => switch (x.code) {
  NoPageCode.noBrowser => l.wbNoPageNoBrowser,
  NoPageCode.account => l.wbNoPageAccount,
  NoPageCode.baseBuild => l.wbNoPageBaseBuild,
  NoPageCode.signIn => l.wbNoPageSignIn,
  NoPageCode.env => l.wbNoPageEnv,
  NoPageCode.lost => l.wbNoPageLost,
  NoPageCode.assets => l.wbNoPageAssets,
  NoPageCode.notBefore => l.wbNoPageNotBefore,
  NoPageCode.beforeBroke => l.wbNoPageBeforeBroke,
  NoPageCode.afterBroke => l.wbNoPageAfterBroke,
  NoPageCode.aiSkipped => l.wbNoPageAiSkipped(x.note ?? ''),
  NoPageCode.$unknown => l.rvEvTestedNone,
};

/// The same as one line among the checks of a delivery.
String noPageLine(L l, NoPage x) =>
    x.code == NoPageCode.aiSkipped ? noPageText(l, x) : l.wbNoPageLine(noPageText(l, x));

/// What did not hold, in words: 「类型检查没过」.
String failedCheckLabel(L l, String key) => switch (key) {
  'repro_fails_before' => l.wbCheckFailedReproFailsBefore,
  'repro_passes_after' => l.wbCheckFailedReproPassesAfter,
  'repro_fails_reversed' => l.wbCheckFailedReproFailsReversed,
  'acceptance_fails_before' => l.wbCheckFailedAcceptanceFailsBefore,
  'acceptance_passes_after' => l.wbCheckFailedAcceptancePassesAfter,
  'acceptance_fails_reversed' => l.wbCheckFailedAcceptanceFailsReversed,
  'browser_fails_before' => l.wbCheckFailedBrowserFailsBefore,
  'browser_passes_after' => l.wbCheckFailedBrowserPassesAfter,
  'build' => l.wbCheckFailedBuild,
  'typecheck' => l.wbCheckFailedTypecheck,
  'tests' => l.wbCheckFailedTests,
  'ratchet' => l.wbCheckFailedRatchet,
  _ => key,
};

/// The start of a 打回 over checks that did not hold: which, where and what their log says.
String failedChecksDraft(L l, List<FailedCheck> failed) => [
  l.wbApproveSendBackNote,
  for (final x in failed)
    '- ${[failedCheckLabel(l, x.key), if (x.repo != null) l.wbCheckFailedRepo(x.repo!), if (x.line != null) x.line!].join(' · ')}',
].join('\n');

/// One line of the conversation.
sealed class FlowItem {
  const FlowItem();
}

/// 「第 N 轮 · 时间 开始」 and the other thin lines between items.
class FlowDivider extends FlowItem {
  const FlowDivider(this.text);
  final String text;
}

/// What a person said: what a ticket was made with, or a reason the round was sent back with.
class FlowUser extends FlowItem {
  const FlowUser(this.text, this.note, {this.files = const [], this.opening = false});
  final String text;
  final String note;

  /// the pictures and recordings it took along
  final List<AttachedFile> files;

  /// what a ticket made by hand was made with: the triage comes after it
  final bool opening;
}

/// A round's steps, and its delivery once there is one.
class FlowBot extends FlowItem {
  const FlowBot({required this.round, required this.steps, required this.done, this.delivery, this.response});
  final int round;
  final List<String> steps;

  /// how far the steps got: all of them once delivered
  final List<bool> done;
  final DeliveryCard? delivery;

  /// 回应上轮: what the Bot did about the reason the round before was sent back with
  final String? response;
}

/// A server's log the AI looked at in this round.
class FlowLookup extends FlowItem {
  const FlowLookup(this.x, {this.hidden = false});
  final LogLookup x;

  /// the last in a row, and the reader may not see what one of them found
  final bool hidden;
}

/// 这一轮做到哪一步：修它的那段对话自己列的步骤，没有就用流程的那几步；交出来了就是都做完了
List<AiTaskStep> stepsOf(TicketDetail d, TicketRound r, L l) {
  final own = r == d.rounds.lastOrNull ? d.roundTask?.steps ?? const <AiTaskStep>[] : const <AiTaskStep>[];
  final over = r.delivery != null;
  AiTaskStep step(String title, AiTaskStepState at, [int? ms]) =>
      AiTaskStep(title: title, state: over ? AiTaskStepState.done : at, ms: ms);
  if (own.isNotEmpty) return [for (final s in own) step(s.title, s.state, s.ms)];
  return [
    for (final s in r.steps)
      step(
        _stepTitle(l, s),
        s.status == 'done' || s.status.startsWith('skipped')
            ? AiTaskStepState.done
            : s.status == 'pending'
            ? AiTaskStepState.todo
            : AiTaskStepState.doing,
      ),
  ];
}

/// 排队中: the round has not started.
class FlowQueued extends FlowItem {
  const FlowQueued({required this.round});
  final int round;
}

String _stepTitle(L l, Steps2 s) =>
    s.title ??
    switch (s.key) {
      'prepare' => l.wbStepPrepare,
      'fix' => l.wbStepFix,
      'verify' => l.wbStepVerify,
      _ => s.key,
    };

/// The conversation: each round's start, the reason it was sent back with, its steps and
/// delivery, and how it ended. [lookups], the first one first: before the steps of the round they were made in, those
/// made once it was delivered after them.
List<FlowItem> flowOf(TicketDetail d, L l, DateTime now, [List<LogLookup> lookups = const []]) {
  final out = <FlowItem>[];
  void looked(List<LogLookup> xs) {
    for (final x in xs) {
      out.add(FlowLookup(x, hidden: x == xs.last && xs.any(lookupHidden)));
    }
  }

  String at(String iso) => shortTime(iso, l, now);
  for (final (i, r) in d.rounds.indexed) {
    final prev = i > 0 ? d.rounds[i - 1] : null;
    // 「重新开一轮」 with the same change: the round before stays approved
    final kept = r.cause == 'manual_restart' && prev?.review?.result == Result.approved;
    out.add(FlowDivider(l.wbFlowRound(at(r.startedAt), kept ? 'reopened_keep' : r.cause, r.roundNo)));
    // a ticket made by hand opens with what its maker wrote: nothing else shows it before the delivery
    if (i == 0 && d.source == null) {
      final env = r.reproEnv.name;
      out.add(
        FlowUser(
          d.body,
          [
            if (d.createdByName case final name?) l.wbFlowCreatedNote(at(r.startedAt), name),
            env == null ? l.wbFlowCreatedOff : l.wbFlowCreatedIn(env),
          ].join(' · '),
          files: [for (final x in d.attachments) x.attached],
          opening: true,
        ),
      );
    }
    if (prev?.review?.result == Result.rejected) {
      out.add(
        FlowUser(
          prev!.review!.comment ?? '',
          l.wbFlowRejectedNote(at(prev.review!.at), prev.roundNo),
          files: [for (final x in prev.review!.attachments) (id: x.id, name: x.name, recording: false)],
        ),
      );
    }
    final its = lookups.where((x) => lookupRound(d, x) == i);
    final end = r.delivery == null ? null : DateTime.parse(r.delivery!.deliveredAt);
    bool after(LogLookup x) => end != null && DateTime.parse(x.at).isAfter(end);
    looked(its.where((x) => !after(x)).toList());
    if (r.status == TicketRoundStatus.queued) {
      out.add(FlowQueued(round: r.roundNo));
      continue;
    }
    final steps = r.steps.isEmpty
        ? [l.wbStepPrepare, l.wbStepFix, l.wbStepVerify]
        : [for (final s in r.steps) _stepTitle(l, s)];
    final delivered = r.delivery != null;
    out.add(
      FlowBot(
        round: r.roundNo,
        steps: steps,
        done: r.steps.isEmpty
            ? List.filled(steps.length, delivered)
            : [for (final s in r.steps) delivered || s.status == 'done' || s.status.startsWith('skipped')],
        delivery: r.delivery,
        response: prev?.review?.result == Result.rejected && r.executor == RoundExecutor.bot
            ? r.delivery?.summary
            : null,
      ),
    );
    looked(its.where(after).toList());
    if (r.status == TicketRoundStatus.stopped && r.reason == 'stopped') {
      out.add(FlowDivider(l.wbFlowRoundStopped(r.roundNo)));
    } else if (r == d.rounds.last && unpaidOf(d)) {
      out.add(FlowDivider(l.wbFlowNoCredit));
    } else if (r.status == TicketRoundStatus.needsHelp && (r != d.rounds.last || haltedOf(d) == null)) {
      out.add(FlowDivider(l.wbStepNeedsHelp(reasonText(r.reason ?? '', l))));
    }
    if (r.review?.result == Result.approved) {
      out.add(
        FlowDivider(
          r.delivery?.diagnosis != null ? l.wbFlowClosedNoCode(at(r.review!.at)) : l.wbFlowApproved(at(r.review!.at)),
        ),
      );
    }
  }
  return out;
}
