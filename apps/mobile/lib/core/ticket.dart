// One ticket on the phone (定稿图 `移动端` screen 2, `移动端-审核与排队`, `移动端-代码与审核` screen 3): the detail, read
// again after every action, and its conversation as a list of items. The items follow the computer's ticketVM
// (packages/workbench-ui/src/ticket-map.ts) for what the phone shows; where they differ, the computer is right.
import 'dart:async';

import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../api/export.dart';
import 'attachments.dart' show AttachedFile, TicketFileAttached;
import '../l10n/app_localizations.dart';
import 'local_store.dart';
import 'session.dart';
import 'tickets.dart' show shortTime, ticketsProvider;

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
  }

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
    try {
      await _took(
        (api) => api.tickets.postWorkspacesTicketsByIdReview(
          ws: _ws,
          id: id,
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
          ),
        ),
      );
    } on ApiFailure catch (f) {
      // refused: what the page shows is stale (someone else confirmed, reviewed or the bot delivered again)
      if (!f.offline) unawaited(reload());
      rethrow;
    }
  }

  /// 「发到 PC」: a notice on the caller's own computer that opens this ticket's change there.
  Future<void> sendToPc() async {
    try {
      await ref.read(apiProvider).tickets.postWorkspacesTicketsByIdSendToPc(ws: _ws, id: id);
    } on Object catch (e) {
      throw ApiFailure.from(e);
    }
  }

  /// Sends the Bot back to the step that stopped, in the same round, with what the caller adds (06 §3.1 重试).
  Future<void> retry(String note) => _took(
    (api) => api.tickets.postWorkspacesTicketsByIdRetry(
      ws: _ws,
      id: id,
      body: RetryRoundRequest(note: note.isEmpty ? null : note),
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

  /// Confirms the current round's acceptance check (01 §10.15, 06 §16.12), then refreshes the ticket detail.
  Future<void> confirmAcceptance(String checkId, int version) async {
    final api = ref.read(apiProvider);
    final ws = _ws;
    try {
      await api.ai.postWorkspacesAiAcceptanceChecksByIdConfirm(
        ws: ws,
        id: checkId,
        body: ConfirmAcceptanceRequest(version: version),
      );
    } on Object catch (e) {
      throw ApiFailure.from(e);
    }
    await _took((a) => a.tickets.getWorkspacesTicketsById(ws: ws, id: id));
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
  final human = last?.executor == RoundExecutor.human && d.status == TicketDetailStatus.fixing;
  final text = switch (d.status) {
    TicketDetailStatus.pending => l.wbStatusPending,
    _ when queued(d) => l.wbStatusPending,
    _ when d.roundTask?.state == AiTaskStateT.asking && last?.status == TicketRoundStatus.fixing =>
      l.wbStatusTaskAsking,
    TicketDetailStatus.fixing => human ? l.wbStatusHuman(round) : l.wbStatusFixing(round),
    TicketDetailStatus.needsHelp => l.wbStatusNeedsHelp(round),
    TicketDetailStatus.inReview =>
      last?.delivery?.diagnosis != null ? l.wbStatusInReviewNoCode : l.wbStatusInReview(round),
    TicketDetailStatus.rework => l.wbStatusRework(round),
    TicketDetailStatus.approved => l.wbStatusApproved(round),
    TicketDetailStatus.done => d.closeReason == 'no_code_fix' ? l.wbStatusDoneNoCode : l.wbStatusDone,
    _ => '',
  };
  return (
    text: text,
    orange: d.status == TicketDetailStatus.needsHelp,
    blue: d.status == TicketDetailStatus.inReview,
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
  return d.status == TicketDetailStatus.inReview &&
          d.isAssignee &&
          r.status == TicketRoundStatus.delivered &&
          r.delivery != null
      ? r
      : null;
}

/// The active round's acceptance check, if any (01 §10.18, 06 §16.12).
AcceptanceCheckView? activeAcceptance(TicketDetail d) => d.rounds.isEmpty ? null : d.rounds.last.acceptance;

/// True when the round has an acceptance check that requires human confirmation before approval.
bool acceptanceBlocked(TicketRound? r) {
  final c = r?.acceptance;
  return c != null && c.needConfirm && c.confirmedBy == null;
}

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
  'diagnosis_tests' => l.wbCheckDiagnosisTests,
  _ => key,
};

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
/// delivery, and how it ended.
List<FlowItem> flowOf(TicketDetail d, L l, DateTime now) {
  final out = <FlowItem>[];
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
    if (r.status == TicketRoundStatus.stopped && r.reason == 'stopped') {
      out.add(FlowDivider(l.wbFlowRoundStopped(r.roundNo)));
    } else if (r.status == TicketRoundStatus.needsHelp) {
      out.add(FlowDivider(l.wbStepNeedsHelp(r.reason ?? '')));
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
