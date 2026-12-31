// Releases on the phone (定稿图 `移动端-发布`, `移动端-发布-负责人审批`, `移动端-大包与紧急回滚` screen 1, `移动端-证据报错发布` screen 3): one
// ticket's delivery as the release tab and the Dock「发布」detail show it, a cross-repo bundle's units, and the rows of
// the Dock list. Ported from the computer: releaseVM and bundleVM from packages/workbench-ui/src/tabs/code/release-map.ts,
// releaseRowVM and groupReleases from release-list.tsx, the actions from apps/desktop/src/renderer/release-tab.tsx.
// The phone leaves out what it does not show (the stage table, the log lines, account lines, picking the tester);
// where the two differ, the computer is right.
import 'dart:async';

import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../api/export.dart';
import '../l10n/app_localizations.dart';
import 'evidence.dart' show pluginUnsure, reasonText;
import 'onboarding.dart' show writableProjects;
import 'push.dart' show newUuid;
import 'session.dart';
import 'ticket.dart';
import 'tickets.dart' show shortTime, ticketsProvider;

enum StepTone { ok, run, err, wait, you }

enum TagTone { blue, green, orange, red, teal, gray }

class Tagged {
  const Tagged(this.tone, this.text);
  final TagTone tone;
  final String text;
}

/// One environment's card: live → new version, and a line under it.
class EnvCard {
  const EnvCard({
    required this.name,
    required this.on,
    required this.tag,
    required this.from,
    this.fromStruck = false,
    this.to,
    required this.note,
  });
  final String name;
  final bool on;
  final Tagged tag;
  final String from;

  /// the version this ticket released, taken off by an emergency rollback
  final bool fromStruck;

  /// the new version, or a hint like 打包后读出
  final ({String text, bool mono, bool struck})? to;
  final String note;
}

class StepVM {
  const StepVM(this.name, this.tone, this.sub);
  final String name;
  final StepTone tone;
  final String sub;
}

sealed class PkgVM {
  const PkgVM();
}

class PkgRows extends PkgVM {
  const PkgRows({required this.title, required this.ref, required this.rows});
  final String title;
  final String ref;

  /// change: the row links to the ticket's change
  final List<({bool ok, String title, String sub, bool change})> rows;
}

class PkgFailure extends PkgVM {
  const PkgFailure({required this.title, required this.lines, required this.copy});
  final String title;
  final List<({String text, bool err})> lines;
  final String copy;
}

sealed class SideVM {
  const SideVM();
}

class SideTester extends SideVM {
  const SideTester({required this.name, required this.sub, this.hint, this.start, this.entry, this.note});
  final String name;
  final String sub;
  final String? hint;

  /// [missing]: what the project still has to set up before it can start
  final ({String label, String who, bool enabled, String? missing})? start;
  final String? entry;
  final String? note;
}

class SideReview extends SideVM {
  const SideReview({
    required this.waiting,
    required this.reviewer,
    required this.sub,
    required this.canAct,
    required this.note,
    required this.head,
  });
  final String waiting;
  final String reviewer;
  final String sub;
  final bool canAct;
  final String note;
  final String head;
}

class SideRetry extends SideVM {
  const SideRetry({required this.tester, required this.sub, required this.label, required this.note});
  final String tester;
  final String sub;
  final String label;
  final String note;
}

class SideNotify extends SideVM {
  const SideNotify({required this.names, required this.note});
  final String names;
  final String note;
}

/// A step of the template waits for a person in charge (人工确认); its name and words are the template's own.
class ApprovalVM {
  const ApprovalVM({
    required this.title,
    required this.desc,
    required this.waiting,
    required this.avatar,
    required this.who,
    required this.sub,
    required this.canAct,
    required this.note,
    required this.records,
  });
  final String title;
  final String desc;
  final String waiting;
  final String avatar;
  final String who;
  final String sub;
  final bool canAct;

  /// what happens after 通过
  final String note;

  /// what approvers said on this ticket before, newest first
  final List<({Tagged tag, String version, String who, String comment})> records;
}

class WaitBannerVM {
  const WaitBannerVM({
    required this.title,
    required this.body,
    required this.tag,
    required this.noRunner,
    this.unsure = false,
    this.retry,
  });
  final String title;
  final String body;
  final String tag;
  final bool noRunner;

  /// a plugin's step nobody knows the end of
  final bool unsure;

  /// a plugin's step that stopped and the caller may run again
  final String? retry;
}

class TrunkStepVM {
  const TrunkStepVM({required this.name, required this.tone, required this.sub, this.tag, this.mono = false});
  final String name;
  final StepTone tone;
  final String sub;
  final Tagged? tag;
  final bool mono;
}

class TrunkVM {
  const TrunkVM({
    required this.title,
    required this.subtitle,
    required this.branch,
    required this.steps,
    required this.merged,
    required this.canComplete,
    required this.completed,
    required this.repos,
    required this.start,
    this.mrBranch,
  });
  final String title;
  final String subtitle;
  final String branch;
  final List<TrunkStepVM> steps;
  final bool merged;
  final bool canComplete;
  final bool completed;

  /// several repositories go in one after another: who reviews each and where it stands; empty for one
  final List<({String name, String sub, Tagged tag})> repos;

  /// nothing started yet and the caller may begin the merge
  final ({String label, String note})? start;
  final String? mrBranch;
}

class ReleaseVM {
  const ReleaseVM({
    required this.stage,
    required this.round,
    required this.title,
    required this.meta,
    required this.history,
    required this.pill,
    required this.envs,
    required this.steps,
    required this.rollback,
    required this.pkg,
    required this.side,
    required this.approval,
    required this.retest,
    required this.passed,
    required this.gates,
    required this.mainRequest,
    required this.prod,
    required this.bundle,
    required this.retryKey,
    required this.reviewHead,
    required this.hasTest,
    required this.hasProd,
    this.waitBanner,
    this.trunk,
  });
  final ReleaseStage stage;
  final int round;
  final String title;
  final String meta;
  final int history;
  final Tagged pill;
  final List<EnvCard> envs;
  final List<StepVM> steps;

  /// production was rolled back past this ticket's release: what is live instead, and why
  final ({String id, String title, String sub})? rollback;
  final PkgVM pkg;
  final SideVM side;

  /// an approval step waiting now, when this stage is the one it holds up
  final ApprovalVM? approval;

  /// the test release waiting on the caller's 复测 (the computer's rail record with `decide`)
  final ({String taskId, String version, String sha})? retest;

  /// who passed this round's test release, and when (the production header's 「王某 11:20 复测通过」)
  final ({String who, String at})? passed;
  final List<({String label, bool ok})> gates;
  final ({String label, String note})? mainRequest;

  /// merges: the same click merges it back to main first
  final ({bool enabled, bool merges, String who}) prod;
  final BundleVM? bundle;

  /// node key to retry from
  final String? retryKey;

  /// the MR the caller reviews (its head is what they approve)
  final String? reviewHead;

  /// whether the template / project has a test or production environment (06 §17.1 #5)
  final bool hasTest;
  final bool hasProd;

  /// orange wait banner when a delivery step is waiting on a release runner
  final WaitBannerVM? waitBanner;

  /// non-null when the project uses single-trunk direct merge (no test / prod stages)
  final TrunkVM? trunk;
}

class BundleUnitVM {
  const BundleUnitVM({
    required this.id,
    required this.name,
    required this.kind,
    required this.ver,
    required this.tag,
    required this.tone,
    required this.lines,
  });
  final String id;
  final String name;
  final String kind;

  /// library: the branch it merges to; others: live → new version
  final String ver;
  final Tagged tag;
  final StepTone tone;
  final List<({StepTone tone, String text})> lines;
}

class BundleVM {
  const BundleVM({
    required this.no,
    required this.meta,
    required this.pill,
    required this.units,
    required this.failed,
    required this.relay,
    required this.notify,
    required this.failedLines,
  });
  final String no;
  final String meta;
  final Tagged pill;
  final List<BundleUnitVM> units;
  final ({String unit, String title, String retry, String note})? failed;
  final String? relay;
  final ({bool sent, String text, String versions}) notify;

  /// the failed step's last lines, for the dark block under the failed unit
  final List<String> failedLines;
}

/// DELIVERY_STEPS in packages/core-protocol/src/api-delivery.ts
const deliverySteps = {
  ReleaseStage.test: [
    ['test_mr_trial', 'test_mr_open', 'test_mr_review', 'test_mr_merge'],
    ['test_build', 'test_publish'],
    ['test_release'],
    ['test_verify'],
    ['test_notify'],
  ],
  ReleaseStage.production: [
    ['main_mr_trial', 'main_mr_open', 'main_mr_review', 'main_mr_merge'],
    ['prod_build', 'prod_publish'],
    ['prod_release'],
    ['prod_verify'],
    ['prod_notify'],
  ],
};

String deliveryStepKey(String key) => key.split('@').first;

/// Which environment an approval step holds up: approvalStage in packages/core-protocol/src/api-delivery.ts
ReleaseStage approvalStage(List<String> keys, String gate) {
  final test = {...deliverySteps[ReleaseStage.test]!.expand((g) => g), 'retest'};
  return keys.indexOf(gate) > keys.lastIndexWhere((k) => test.contains(deliveryStepKey(k)))
      ? ReleaseStage.production
      : ReleaseStage.test;
}

String _two(int n) => n.toString().padLeft(2, '0');
String hm(String? iso) {
  if (iso == null) return '';
  final d = DateTime.parse(iso).toLocal();
  return '${_two(d.hour)}:${_two(d.minute)}';
}

String _gapName(DeliveryViewSetupGaps x, L l) => switch (x) {
  DeliveryViewSetupGaps.noTestBranch => l.relSetupNoTestBranch,
  DeliveryViewSetupGaps.noTestEnvironment => l.relSetupNoTestEnvironment,
  DeliveryViewSetupGaps.noProductionEnvironment => l.relSetupNoProductionEnvironment,
  _ => l.relSetupNoReleaseConfig,
};

/// 21:04 today, 昨天 21:04, or 12-20 21:04
String when(String? iso, L l, [DateTime? now]) {
  if (iso == null) return '';
  final short = shortTime(iso, l, now ?? DateTime.now());
  return short.contains(hm(iso)) ? short : '$short ${hm(iso)}';
}

String sha7(String? s) => s == null ? '' : (s.length > 7 ? s.substring(0, 7) : s);

/// 「tita release --app x --env TEST」 → 「tita release」; 「test · pnpm build」 → 「pnpm build」
String _shortCmd(String? c) => c == null || c.isEmpty ? '' : c.split(' · ').last.split(' ').take(2).join(' ');

String _took(L l, String? a, String? b) {
  if (a == null || b == null) return '';
  final s = DateTime.parse(b).difference(DateTime.parse(a)).inMilliseconds / 1000;
  final n = s.round() < 1 ? 1 : s.round();
  return n < 60 ? l.relTookS(n) : l.relTookMs(n ~/ 60, n % 60);
}

const _nodeOrder = [
  DeliveryNodeViewStatus.failed,
  DeliveryNodeViewStatus.waitingHuman,
  DeliveryNodeViewStatus.running,
  DeliveryNodeViewStatus.pending,
  DeliveryNodeViewStatus.cancelled,
  DeliveryNodeViewStatus.done,
  DeliveryNodeViewStatus.skipped,
];

/// A merge refused for a conflict is no failure to retry (06 §6.5): the trial merge runs again, or
/// the next round resolves it. Same as release-map.ts.
bool _failed(DeliveryNodeView n) => n.status == DeliveryNodeViewStatus.failed && n.conflict == null;

StepTone _groupTone(List<DeliveryNodeView> nodes) {
  if (nodes.any(_failed)) return StepTone.err;
  if (nodes.any((n) => n.status == DeliveryNodeViewStatus.waitingHuman)) return StepTone.you;
  if (nodes.isNotEmpty && nodes.every((n) => n.status == DeliveryNodeViewStatus.done)) return StepTone.ok;
  if (nodes.any((n) => n.status == DeliveryNodeViewStatus.running || n.status == DeliveryNodeViewStatus.done)) {
    return StepTone.run;
  }
  return StepTone.wait;
}

/// Names of a policy, as the settings write it: 修复人, 任何人, or the people it names.
String policyText(ActorPolicyView? p, Map<String, String> people, L l) {
  if (p == null) return '';
  return switch (p.type) {
    ActorPolicyViewType.users => () {
      final s = (p.users ?? const []).map((u) => people[u] ?? u).join(l.obListSep);
      return s.isEmpty ? l.relNobody : s;
    }(),
    ActorPolicyViewType.assignee => l.relPolicyAssignee,
    ActorPolicyViewType.anyone => l.relPolicyAnyone,
    ActorPolicyViewType.reporter => l.relPolicyReporter,
    _ => '',
  };
}

/// The plugin's step this release stands at.
DeliveryNodeView? _pluginStop(DeliveryView d) => d.flow?.status == 'running'
    ? d.nodes.where((n) => n.nodeKind == 'plugin_step' && n.error != null).firstOrNull
    : null;

/// The plugin's step that waits for somebody to answer its card.
DeliveryNodeView? _pluginAsks(DeliveryView d) =>
    d.flow?.status == 'running' ? d.nodes.where((n) => n.asks != null).firstOrNull : null;

/// What that step waits for, or why it stopped (docs/10 §13.6).
WaitBannerVM? _pluginBanner(DeliveryView d, L l, String Function(String) name) {
  if (_pluginAsks(d)?.asks case final asks?) {
    final title = l.releasePluginAsks(asks.userIds.map(name).join(l.obListSep));
    return WaitBannerVM(
      title: title,
      body: l.releasePluginAsksSub(asks.plugin, asks.title),
      tag: title,
      noRunner: false,
    );
  }
  final n = _pluginStop(d);
  if (n == null) return null;
  final failed = _failed(n);
  final step = n.title ?? '';
  return WaitBannerVM(
    title: failed ? l.releasePluginStopped(step) : l.releasePluginWaits(step),
    body: [reasonText(n.error!, l), if (failed && d.can.retry == null) l.relRetryNoRight].join(l.relSentenceSep),
    tag: failed ? l.releasePluginStopped(step) : l.releasePluginWaits(step),
    noRunner: false,
    unsure: pluginUnsure(n.error),
    retry: failed && d.can.retry == n.key ? n.key : null,
  );
}

/// The first line of a step error that a person can act on (engine errors can be long).
String _errLine(String? s) {
  final l = (s ?? '').split('\n').first.trim();
  return l.length > 60 ? '${l.substring(0, 60)}…' : l;
}

String _readback(L l, EnvRollbackReadback r) => switch (r) {
  EnvRollbackReadback.matched => l.relRbReadbackMatched,
  EnvRollbackReadback.mismatch => l.relRbReadbackMismatch,
  EnvRollbackReadback.unknown => l.relRbReadbackUnknown,
  _ => l.relRbReadbackPending,
};

String _stepName(L l, ReleaseStage stage, int i) => switch ((stage, i)) {
  (ReleaseStage.test, 0) => l.relStepMergeTest,
  (ReleaseStage.test, 2) => l.relStepReleaseTest,
  (ReleaseStage.test, 4) => l.relStepNotifyTester,
  (_, 0) => l.relStepMergeMain,
  (_, 1) => l.relStepBuild,
  (_, 2) => l.relStepReleaseProd,
  (_, 3) => l.relStepVerify,
  _ => l.relStepNotify,
};

ReleaseVM releaseVM(
  DeliveryView d, {
  required TicketDetail ticket,
  required String me,
  required L l,
  ReleaseStage? stage,
  DateTime? now,
}) {
  final at = now ?? DateTime.now();
  String name(String? id) => id == null ? l.relSomeone : (id == me ? l.relYou : (d.people[id] ?? l.relSomeone));
  String plain(String? id) => id == null ? '' : (d.people[id] ?? '');
  // a bundle runs each step once per unit (`test_build@<repo>`): a step stands where its least finished unit stands
  List<DeliveryNodeView> byStep(String k) => d.nodes.where((n) => deliveryStepKey(n.key) == k).toList();
  DeliveryNodeView? node(String k) {
    final ns = byStep(k)..sort((a, b) => _nodeOrder.indexOf(a.status) - _nodeOrder.indexOf(b.status));
    return ns.firstOrNull;
  }

  List<DeliveryNodeView> nodesOf(List<String> ks) => [for (final k in ks) ...byStep(k)];
  final testEnv = d.environments.where((e) => e.tier == 'test_gate').firstOrNull;
  final prodEnv = d.environments.where((e) => e.tier == 'production').firstOrNull;
  final cfg = d.config;
  // a project without a release configuration: say so where the name would stand, never leave a gap
  final testBranch = (cfg?.testBranch ?? '').ifEmpty(l.relBranchTestUnset);
  final mainBranch = (cfg?.mainBranch ?? '').ifEmpty(l.relBranchMainUnset);
  final people = d.people;
  final round = d.flow?.roundNo ?? ticket.currentRound;
  final rd = ticket.rounds.where((r) => r.roundNo == round).firstOrNull;
  final fix = rd?.delivery?.repos.firstOrNull;
  final files = rd?.delivery?.repos.fold<int>(0, (n, r) => n + r.files.length) ?? 0;

  final flowTasks = d.flow == null ? <ReleaseTaskView>[] : d.releaseTasks.where((x) => x.flowId == d.flow!.id).toList();
  ReleaseTaskView? taskOf(String? envId) => flowTasks.reversed.where((x) => x.environment.id == envId).firstOrNull;
  final testTask = d.flow == null ? null : taskOf(testEnv?.id);
  final prodTask = d.flow == null ? null : taskOf(prodEnv?.id);
  // an emergency rollback took this ticket's change off production
  final rolled = prodTask?.status == ReleaseTaskViewStatus.effective && (prodEnv?.rolledBack?.coversTicket ?? false)
      ? prodEnv!.rolledBack
      : null;
  final readback = rolled == null ? '' : _readback(l, rolled.readback);
  EnvCard rolledCard(String nm) => EnvCard(
    name: nm,
    on: true,
    tag: Tagged(TagTone.red, l.relEnvTagRolledBack),
    from: prodTask?.version ?? '',
    fromStruck: true,
    to: (text: rolled?.toVersion ?? l.relEnvNone, mono: true, struck: false),
    note: rolled == null ? '' : '${plain(rolled.operatorId)} · ${shortTime(rolled.finishedAt, l, at)}',
  );
  final toEnvMr = d.mergeRequests.where((m) => m.direction == MergeRequestViewDirection.toEnv).lastOrNull;
  final toMainMr = d.mergeRequests.where((m) => m.direction == MergeRequestViewDirection.toMain).lastOrNull;

  // the template may leave stages out (06 §5.1a, §17.1 #5): the server says which ones it runs
  bool inPlan(String k) => node(k) != null && node(k)!.status != DeliveryNodeViewStatus.skipped;
  final hasTest = d.stages.test;
  final hasProd = d.stages.production;
  final trunkOnly = !hasTest && !hasProd;
  // one click releases to production and merges to main with it (06 §16.20.1 U9)
  final prodAsk = node('prod_request');
  final once = !inPlan('main_request') && inPlan('prod_request') && hasTest;
  final mainStarted = (once ? prodAsk : node('main_request'))?.status == DeliveryNodeViewStatus.done;
  // an approval step (人工确认) waiting on its approvers, and the environment it holds up
  final keys = [for (final n in d.nodes) n.key];
  final waitingGate = d.flow?.status == 'running'
      ? d.nodes
            .where((n) => n.stage == DeliveryNodeViewStage.approval && n.status == DeliveryNodeViewStatus.waitingHuman)
            .firstOrNull
      : null;
  final gateStage = waitingGate == null ? null : approvalStage(keys, waitingGate.key);
  final st = stage ?? gateStage ?? (mainStarted || !hasTest ? ReleaseStage.production : ReleaseStage.test);
  final gate = gateStage == st ? waitingGate : null;
  String gateName(DeliveryNodeView n) =>
      n.step == 'upgrade_review' ? l.relApprovalUpgrade : (n.title ?? l.relApprovalStep);
  final test = st == ReleaseStage.test;
  final groups = deliverySteps[st]!;
  // retest passed and the merge back not asked for yet: the production release waits on that
  final awaitingMain = !test && d.flow?.status == 'running' && inPlan('main_request') && !mainStarted;
  final awaitingProd = !test && d.flow?.status == 'running' && once && !mainStarted;
  final cancelled = d.flow?.status == 'cancelled';
  // the merge ran into its target branch (06 §6.5): into main this release ended, the next round resolves it
  final conflictNode = nodesOf(test ? ['test_mr_trial', 'test_mr_merge'] : ['main_mr_trial', 'main_mr_merge'])
      .where((n) => n.conflict != null)
      .firstOrNull;
  final mainConflict = !test && cancelled && conflictNode != null;
  final task = test ? testTask : prodTask;
  final mr = test ? toEnvMr : toMainMr;
  final env = test ? testEnv : prodEnv;
  final other = test ? prodEnv : testEnv;
  // only this stage's failure: the other environment's card is not where it is retried
  final failed = d.nodes
      .where(
        (n) => _failed(n) && d.flow?.status == 'running' && groups.expand((g) => g).contains(deliveryStepKey(n.key)),
      )
      .firstOrNull;
  ReleaseStepView? stepOf(ReleaseStepViewSlot slot) => task?.steps.where((s) => s.slot == slot).lastOrNull;
  final retest = node('retest');
  final passedRec = d.testRecords
      .where((r) => r.result == TestRecordViewResult.passed && r.releaseTaskId == testTask?.id)
      .firstOrNull;

  // —— stepper ——
  // the MR's own repository decides (06 §7.1); before anything started, the main repository's
  final reviewers =
      node(test ? 'test_mr_review' : 'main_mr_review')?.approvers ?? (test ? cfg?.testReviewers : cfg?.mainReviewers);
  final steps = <StepVM>[];
  for (final (i, g) in groups.indexed) {
    final ns = nodesOf(g);
    final nm = _stepName(l, st, i);
    final tone = d.flow != null ? _groupTone(ns) : StepTone.wait;
    final err = ns.where(_failed).firstOrNull;
    if (mainConflict && tone != StepTone.ok && i == 0) {
      // the merge back ran into main: the next round resolves it
      steps.add(StepVM(nm, StepTone.err, l.relSubMainConflict(round + 1)));
      continue;
    }
    if (cancelled && tone != StepTone.ok) {
      // a flow sent back: the MR step shows who sent it back, the rest never ran
      steps.add(
        i == 0 && mr?.state == MergeRequestViewState.rejected
            ? StepVM(nm, StepTone.err, l.relSubMrRejected(plain(mr!.reviewerId)))
            : StepVM(nm, StepTone.wait, i == 4 ? l.relSubNotSent : l.relSubNotRun),
      );
      continue;
    }
    String sub;
    if (err != null) {
      sub = _errLine(err.error);
    } else if (i == 0) {
      sub = switch (tone) {
        StepTone.ok => l.relSubReviewed(plain(mr?.reviewerId)),
        StepTone.you => l.relSubWaitingReviewBranch(d.can.reviewMr ? l.relYou : policyText(reviewers, people, l)),
        _ when !test && once && !mainStarted => l.relSubWithProd,
        _ => reviewers == null ? 'MR' : l.relSubMrBy(policyText(reviewers, people, l)),
      };
    } else if (i == 1) {
      sub = switch (tone) {
        StepTone.ok => [
          _shortCmd(stepOf(ReleaseStepViewSlot.build)?.command).ifEmpty(l.relSubBuild),
          _took(l, ns.firstOrNull?.startedAt, ns.lastOrNull?.finishedAt),
        ].where((x) => x.isNotEmpty).join(' · '),
        StepTone.run => l.relSubBuilding,
        _ => l.relSubBuild,
      };
    } else if (i == 2) {
      sub = tone == StepTone.ok
          ? [
              _shortCmd(stepOf(ReleaseStepViewSlot.release)?.command).ifEmpty(l.relSubRelease),
              _took(l, ns.firstOrNull?.startedAt, ns.firstOrNull?.finishedAt),
            ].where((x) => x.isNotEmpty).join(' · ')
          : l.relSubRelease;
    } else if (i == 3) {
      sub = switch (tone) {
        StepTone.ok => l.relSubVerified,
        StepTone.run => l.relSubVerifying,
        _ => l.relSubVerify,
      };
    } else {
      sub = tone == StepTone.ok
          ? (test ? l.relSubNotified(when(ns.firstOrNull?.finishedAt, l, at), plain(d.testerId)) : l.relSubNotifiedAll)
          : failed != null
          ? l.relSubNotSent
          : l.relSubNotify;
    }
    if (err == null && failed != null && tone == StepTone.wait && i != 4) sub = l.relSubNotRun;
    if (gate != null && i == 0 && tone == StepTone.wait) sub = l.relSubAfterApproval;
    steps.add(StepVM(nm, tone, sub));
  }

  // —— status pill, title, meta ——
  final envName = env?.name ?? (test ? l.relEnvTest : l.relEnvProd);
  final done = steps.where((s) => s.tone == StepTone.ok).length;
  final failedStep = steps.where((s) => s.tone == StepTone.err).firstOrNull;
  final rejectedTest =
      testTask?.status == ReleaseTaskViewStatus.retestRejected ||
      d.testRecords.any((r) => r.result == TestRecordViewResult.rejected && r.releaseTaskId == testTask?.id);
  final Tagged pill;
  if (d.flow == null) {
    pill = Tagged(TagTone.gray, l.relPillBefore);
  } else if (test && retest?.status == DeliveryNodeViewStatus.done) {
    pill = Tagged(TagTone.green, l.relPillRetestPassed);
  } else if (mainConflict) {
    pill = Tagged(TagTone.red, l.relPillMainConflict);
  } else if (cancelled) {
    pill = mr?.state == MergeRequestViewState.rejected || (test && rejectedTest)
        ? Tagged(TagTone.red, l.relPillRejected)
        : Tagged(TagTone.gray, l.relPillCancelled);
  } else if (gate != null) {
    pill = Tagged(TagTone.orange, d.can.approve ? l.relPillApprovalYou : l.relPillApprovalWait);
  } else if (awaitingMain) {
    pill = Tagged(TagTone.orange, l.relPillMainRequest);
  } else if (awaitingProd) {
    pill = Tagged(TagTone.orange, d.can.releaseProd ? l.relPillReleaseYou : l.relPillReleaseWait);
  } else if (failedStep != null) {
    pill = Tagged(TagTone.red, l.relPillFailed(failedStep.name));
  } else if (_pluginStop(d) case final n? when _failed(n)) {
    pill = Tagged(TagTone.red, l.relPillFailed(n.title ?? ''));
  } else if (_pluginAsks(d) != null) {
    pill = Tagged(TagTone.orange, l.releasePluginAsksPill);
  } else if (test && retest?.status == DeliveryNodeViewStatus.waitingHuman) {
    pill = Tagged(TagTone.green, l.relPillPendingRetest);
  } else if (steps[0].tone == StepTone.you) {
    pill = Tagged(TagTone.orange, d.can.reviewMr ? l.relPillReviewYou : l.relPillReviewWait);
  } else if (!test && node('prod_request')?.status == DeliveryNodeViewStatus.waitingHuman) {
    pill = Tagged(TagTone.orange, d.can.releaseProd ? l.relPillReleaseYou : l.relPillReleaseWait);
  } else if (rolled != null && !test) {
    pill = Tagged(TagTone.red, l.relPillRolledBack);
  } else if (d.flow!.status == 'done') {
    pill = Tagged(TagTone.green, l.relPillEffective);
  } else {
    pill = Tagged(TagTone.teal, l.relPillRunning(done + 1 > 5 ? 5 : done + 1));
  }

  final approved = rd?.review;
  final title = l.relTitle(envName, round);
  final meta = awaitingMain || awaitingProd
      ? l.relMetaMainRequest(when(passedRec?.at, l, at), plain(passedRec?.testerId).ifEmpty(l.relSomeone))
      : task != null
      ? l.relMetaTask(when(task.createdAt, l, at), task.no, name(task.triggeredBy))
      : approved?.result == Result.approved
      ? l.relMetaBefore(when(approved!.at, l, at), sha7(fix?.headSha), name(approved.reviewerId))
      : l.relMetaNotApproved;

  // —— environment cards ——
  String liveOf(Environments? e) => e?.liveVersion ?? l.relEnvNone;
  EnvCard card(Environments? e, bool primary) {
    // by the stage it stands for: with neither environment set, both are null
    final isProd = primary != test;
    final nm = e?.name ?? (isProd ? l.relEnvProd : l.relEnvTest);
    final tk = isProd ? prodTask : testTask;
    if (isProd && rolled != null) return rolledCard(nm);
    if (!primary) {
      // the other environment: what has to happen before it moves
      if (isProd && prodTask?.status == ReleaseTaskViewStatus.effective) {
        return EnvCard(
          name: nm,
          on: true,
          tag: Tagged(TagTone.green, l.relEnvTagEffective),
          from: prodTask!.version ?? liveOf(e),
          note: shortTime(prodTask.createdAt, l, at),
        );
      }
      if (isProd) {
        return EnvCard(
          name: nm,
          on: false,
          tag: Tagged(TagTone.gray, l.relEnvTagNotReleased),
          from: liveOf(e),
          note: l.relEnvProdPath,
        );
      }
      return EnvCard(
        name: nm,
        on: true,
        tag: Tagged(TagTone.green, l.relEnvTagRetestPassed),
        from: testTask?.version ?? liveOf(e),
        note: passedRec == null ? '' : '${plain(passedRec.testerId)} · ${shortTime(passedRec.at, l, at)}',
      );
    }
    final effective =
        tk != null &&
        (tk.status == ReleaseTaskViewStatus.effective || tk.status == ReleaseTaskViewStatus.effectivePendingRetest);
    if (gate != null && !effective) {
      return EnvCard(
        name: nm,
        on: true,
        tag: Tagged(TagTone.gray, l.relEnvTagNotReleased),
        from: liveOf(e),
        to: (text: test ? l.relEnvAfterBuild : l.relEnvRebuild, mono: false, struck: false),
        note: l.relEnvAfterApproval,
      );
    }
    if (e == null && tk == null && !cancelled) {
      return EnvCard(
        name: nm,
        on: true,
        tag: Tagged(TagTone.orange, l.relEnvTagNotSet),
        from: liveOf(e),
        note: isProd ? l.relEnvNotSetProd : l.relEnvNotSet,
      );
    }
    if (d.flow == null || tk == null) {
      return EnvCard(
        name: nm,
        on: true,
        tag: Tagged(
          cancelled ? TagTone.gray : TagTone.orange,
          cancelled
              ? l.relEnvTagUnchanged
              : awaitingMain
              ? l.relEnvTagWaitMerge
              : !test
              ? l.relEnvTagWaitRelease
              : l.relEnvTagWaitStart,
        ),
        from: liveOf(e),
        to: (text: l.relEnvAfterBuild, mono: false, struck: false),
        note: !test ? l.relEnvOnMain(mainBranch) : '',
      );
    }
    if (failedStep != null) {
      return EnvCard(
        name: nm,
        on: true,
        tag: Tagged(TagTone.gray, l.relEnvTagUnchanged),
        from: liveOf(e),
        to: tk.version == null ? null : (text: tk.version!, mono: true, struck: true),
        note: l.relEnvNoEffect,
      );
    }
    if (effective && test && retest?.status == DeliveryNodeViewStatus.done) {
      return EnvCard(
        name: nm,
        on: true,
        tag: Tagged(TagTone.green, l.relEnvTagRetestPassed),
        from: tk.version ?? '',
        note: passedRec == null ? '' : '${plain(passedRec.testerId)} · ${shortTime(passedRec.at, l, at)}',
      );
    }
    if (effective && e?.liveVersion != null && e!.liveVersion != tk.version) {
      return EnvCard(
        name: nm,
        on: true,
        tag: Tagged(TagTone.gray, l.relEnvTagEffective),
        from: tk.version ?? '',
        note: l.relEnvNowLive(e.liveVersion!),
      );
    }
    if (effective) {
      return EnvCard(
        name: nm,
        on: true,
        tag: Tagged(TagTone.green, l.relEnvTagEffective),
        from: e?.liveVersion == tk.version ? (e?.previousVersion ?? l.relEnvNone) : liveOf(e),
        to: (text: tk.version ?? '', mono: true, struck: false),
        note: l.relEnvVerified,
      );
    }
    if (tk.status == ReleaseTaskViewStatus.waitingHuman && steps[0].tone == StepTone.ok) {
      return EnvCard(
        name: nm,
        on: true,
        tag: Tagged(TagTone.orange, l.relEnvTagWaitRelease),
        from: liveOf(e),
        to: (text: l.relEnvAfterBuild, mono: false, struck: false),
        note: l.relEnvOnMain(mainBranch),
      );
    }
    final verifying = steps[3].tone == StepTone.run;
    final merging = steps[0].tone != StepTone.ok;
    return EnvCard(
      name: nm,
      on: true,
      tag: merging
          ? Tagged(TagTone.orange, l.relEnvTagWaitMerge)
          : Tagged(verifying ? TagTone.teal : TagTone.blue, verifying ? l.relEnvTagVerifying : l.relEnvTagReleasing),
      from: liveOf(e),
      to: tk.version != null
          ? (text: tk.version!, mono: true, struck: false)
          : (text: l.relEnvAfterBuild, mono: false, struck: false),
      note: verifying ? l.relEnvVerifying : '',
    );
  }

  final envs = [card(env, true), card(other, false)];

  // —— the package, or the failure ——
  final PkgVM pkg;
  final failedTask = failed == null
      ? null
      : (flowTasks.where((x) => x.environment.id == env?.id && x.repo == failed.repo).lastOrNull ?? task);
  final failedRunStep = failedTask?.steps.where((s) => s.status == ReleaseStepViewStatus.failed).firstOrNull;
  if (failed != null) {
    final tail = (failedRunStep?.logTail ?? '').split('\n').where((x) => x.isNotEmpty).toList();
    final lines = [
      if (failedRunStep?.command != null) (text: '\$ ${failedRunStep!.command}', err: false),
      for (final t in tail.skip(tail.length > 6 ? tail.length - 6 : 0)) (text: t, err: false),
      for (final t in (failed.error ?? '').split('\n').where((x) => x.isNotEmpty).take(4)) (text: t, err: true),
    ];
    pkg = PkgFailure(
      title: l.relFailTitle(failedStep?.name ?? ''),
      lines: lines,
      copy: lines.map((x) => x.text).join('\n'),
    );
  } else if (!test && gate != null && prodTask?.status != ReleaseTaskViewStatus.effective) {
    pkg = PkgRows(
      title: l.relPkgToProd,
      ref: passedRec?.version == null ? '' : l.relPkgTestedVersion(passedRec!.version!),
      rows: [
        if (passedRec != null)
          (
            ok: true,
            title: l.relGateRetest,
            sub: [
              plain(passedRec.testerId),
              when(passedRec.at, l, at),
              if ((passedRec.comment ?? '').isNotEmpty) l.relPkgQuote(passedRec.comment!),
            ].where((x) => x.isNotEmpty).join(' · '),
            change: false,
          ),
        (
          ok: true,
          title: l.relPkgChange,
          sub: [
            l.relPkgFiles(files),
            if (rd?.review?.result == Result.approved) l.relPkgReviewed(plain(rd!.review!.reviewerId)),
          ].join(' · '),
          change: true,
        ),
      ],
    );
  } else if (!test) {
    pkg = PkgRows(
      title: l.relPkgVsTest,
      ref: prodTask?.buildCommit != null
          ? '$mainBranch@${sha7(prodTask!.buildCommit)}'
          : toMainMr != null
          ? '${toMainMr.sourceBranch} → ${toMainMr.targetBranch}'
          : '',
      rows: [
        (
          ok: true,
          title: l.relPkgSameAsTest,
          sub: toMainMr != null
              ? l.relPkgSameSubBranch(files, sha7(fix?.headSha), toMainMr.sourceBranch, toMainMr.targetBranch)
              : l.relPkgSameSub(files, sha7(fix?.headSha)),
          change: false,
        ),
      ],
    );
  } else {
    final merged = toEnvMr?.state == MergeRequestViewState.merged || steps[0].tone == StepTone.ok;
    pkg = PkgRows(
      title: merged ? l.relPkgSent : l.relPkgWillSend,
      ref: testTask?.buildCommit != null ? '$testBranch@${sha7(testTask!.buildCommit)}' : testBranch,
      rows: [
        merged
            ? (
                ok: true,
                title: l.relPkgIn,
                sub: toEnvMr != null
                    ? l.relPkgInSubBranch(toEnvMr.targetBranch, files, sha7(fix?.headSha), toEnvMr.sourceBranch)
                    : l.relPkgSameSub(files, sha7(fix?.headSha)),
                change: false,
              )
            : (
                ok: false,
                title: l.relPkgWillMr(testBranch),
                sub: l.relPkgWillMrSub(
                  files,
                  sha7(fix?.headSha),
                  policyText(cfg?.testReviewers, people, l).ifEmpty(l.relEnvTagNotSet),
                ),
                change: false,
              ),
      ],
    );
  }

  // —— the card under it ——
  final testerName = plain(d.testerId).ifEmpty(l.relSomeone);
  final SideVM side;
  if (failed != null) {
    side = SideRetry(
      tester: testerName,
      sub: l.relRetryNotNotified,
      label: l.relRetryLabel(failedStep?.name ?? ''),
      note: failed.key.endsWith('_merge') || failed.key.endsWith('_open') ? l.relRetryNoteMr : l.relRetryNote,
    );
  } else if (steps[0].tone == StepTone.you && mr != null) {
    side = SideReview(
      waiting: d.can.reviewMr ? l.relReviewYou : l.relReviewWait,
      reviewer: d.can.reviewMr ? plain(me) : policyText(reviewers, people, l),
      sub: test ? l.relReviewSubTest : l.relReviewSubMain,
      canAct: d.can.reviewMr,
      note: l.relReviewNote,
      head: mr.headSha ?? '',
    );
  } else if (!test) {
    side = SideNotify(names: l.relNotifyNames(testerName), note: l.relNotifyNote(envName));
  } else {
    // a release that ended is shown as it ended: nothing to start there
    final before = d.flow == null;
    final notified = steps[4].tone == StepTone.ok;
    side = SideTester(
      name: testerName,
      sub: before
          ? l.relTesterDefault
          : notified
          ? (retest?.status == DeliveryNodeViewStatus.done
                ? l.relTesterPassed(when(passedRec?.at, l, at))
                : l.relTesterNotified(when(node('test_notify')?.finishedAt, l, at)))
          : cancelled
          ? l.relTesterNotNotified
          : l.relTesterKeep,
      hint: before ? l.relTesterHint : null,
      start: before
          ? (
              label: l.relStart(testEnv?.name ?? l.relEnvTest),
              who: l.relStartWho(policyText(cfg?.testDeployers, people, l).ifEmpty(l.relEnvTagNotSet)),
              enabled: d.can.startTest,
              missing: d.setupGaps.isEmpty
                  ? null
                  : l.relSetupMissing(d.setupGaps.map((x) => _gapName(x, l)).join(l.relSetupSep)),
            )
          : null,
      entry: !before && notified ? testEnv?.entryUrl : null,
      note: !before && !notified && !cancelled ? l.relTesterNote(testerName) : null,
    );
  }

  // —— the approval step: who may decide, what follows, what was said before ——
  final ApprovalVM? approval;
  if (gate == null) {
    approval = null;
  } else {
    final upgrade = gate.step == 'upgrade_review';
    final open = gate.approvers == null || gate.approvers!.type == ActorPolicyViewType.anyone;
    final approvers = open
        ? (upgrade ? l.relApprovalReviewers : l.relApprovalReleasers)
        : policyText(gate.approvers, people, l);
    final next = keys
        .skip(keys.indexOf(gate.key) + 1)
        .map(deliveryStepKey)
        .where((k) => node(k)?.status != DeliveryNodeViewStatus.skipped)
        .firstOrNull;
    final assignees = ticket.assignees.map((a) => a.displayName).join(l.obListSep).ifEmpty(l.relPolicyAssignee);
    String tested(String flowId) =>
        d.releaseTasks.where((x) => x.flowId == flowId && x.environment.tier == 'test_gate').lastOrNull?.version ?? '';
    approval = ApprovalVM(
      title: gateName(gate),
      desc: upgrade ? l.relApprovalUpgradeDesc : (gate.description ?? ''),
      waiting: d.can.approve ? l.relReviewYou : l.relResApproval,
      avatar: d.can.approve ? plain(me) : approvers,
      who: d.can.approve ? '${l.relYou} · ${plain(me)}' : approvers,
      sub: gate.approvers?.type == ActorPolicyViewType.users
          ? l.relApprovalNamed
          : open
          ? l.relApprovalWho(approvers)
          : l.relApprovalWait(approvers),
      canAct: d.can.approve,
      note: [
        switch (next) {
          'main_request' => l.relApprovalThenMain(assignees),
          'prod_request' => l.relApprovalThenProd,
          _ => l.relApprovalThen,
        },
        l.mRelApprovalReject,
      ].join(),
      records: [
        for (final r in d.approvalRecords)
          (
            tag: r.result == ApprovalRecordViewResult.approved
                ? Tagged(TagTone.green, l.relRecPassed)
                : Tagged(TagTone.red, l.relRecRejected),
            version: tested(r.flowId),
            who: '${name(r.userId)} · ${shortTime(r.at, l, at)}',
            comment: r.comment ?? '',
          ),
      ],
    );
  }

  // —— 复测, the production gates ——
  final pending = d.testRecords.where((r) => r.result == TestRecordViewResult.pending && d.can.retest).firstOrNull;
  final pendingTask = pending == null ? null : d.releaseTasks.where((x) => x.id == pending.releaseTaskId).firstOrNull;
  // the template's own approval steps stand among the gates where the plan has them
  final mainAt = keys.indexWhere((k) => k.startsWith('main_'));
  List<({String label, bool ok})> approvalGates({required bool before}) => [
    for (final n in d.nodes)
      if (n.stage == DeliveryNodeViewStage.approval &&
          n.step == 'approve' &&
          n.status != DeliveryNodeViewStatus.skipped &&
          (mainAt < 0 || keys.indexOf(n.key) < mainAt) == before)
        (label: gateName(n), ok: !mainConflict && n.status == DeliveryNodeViewStatus.done),
  ];
  final gates = [
    (
      label: l.relGateCodeReview,
      // into main ran into a conflict: the next round passes review and retest again (06 §6.5)
      ok:
          !mainConflict &&
          (d.prodGates.codeReview ||
              ticket.status == TicketDetailStatus.approved ||
              ticket.status == TicketDetailStatus.done),
    ),
    (label: l.relGateRetest, ok: !mainConflict && d.prodGates.retest),
    ...approvalGates(before: true),
    // the click that releases merges it back too: nothing to wait for
    if (!once || mainStarted)
      (
        label: d.prodGates.mainMerged
            ? l.relGateMainMerged
            : node('main_mr_review')?.status == DeliveryNodeViewStatus.waitingHuman
            ? l.relGateMainWaiting
            : (d.can.requestMain ? l.relGateMain : l.relGateMainMerged),
        ok: !mainConflict && d.prodGates.mainMerged,
      ),
    ...approvalGates(before: false),
  ];

  final rollback = rolled != null && !test
      ? (
          id: rolled.id,
          title: l.relRbTitle(prodEnv?.name ?? l.relEnvProd, rolled.toVersion ?? ''),
          sub: [
            l.relRbBy(shortTime(rolled.finishedAt, l, at), plain(rolled.operatorId)),
            if (rolled.reason.isNotEmpty) '“${rolled.reason}”',
            readback,
          ].where((x) => x.isNotEmpty).join(' · '),
        )
      : null;

  // —— waiting on release runner (06 §17.1 #5) ——
  final activeNodes = d.flow?.status == 'running'
      ? d.nodes.where((n) => n.status == DeliveryNodeViewStatus.running || n.status == DeliveryNodeViewStatus.pending)
      : const <DeliveryNodeView>[];
  final noRunnerNode = activeNodes.where((n) => n.waitReason == DeliveryNodeViewWaitReason.noReleaseRunner).firstOrNull;
  final queueNode = noRunnerNode != null
      ? null
      : activeNodes.where((n) => n.waitReason == DeliveryNodeViewWaitReason.queue).firstOrNull;
  final WaitBannerVM? waitBanner = noRunnerNode != null
      ? WaitBannerVM(
          title: l.releaseWaitNoReleaseRunnerTitle,
          body: l.releaseWaitNoReleaseRunnerBody,
          tag: l.releaseWaitNoReleaseRunnerTag,
          noRunner: true,
        )
      : queueNode != null
      ? WaitBannerVM(
          title: l.releaseWaitQueueTag,
          body: l.releaseWaitQueueSub,
          tag: l.releaseWaitQueueTag,
          noRunner: false,
        )
      : _pluginBanner(d, l, name) ??
            // nobody here may start it again: it says whom to ask, instead of a button that does nothing
            (failed != null && d.can.retry == null
                ? WaitBannerVM(
                    title: l.relRetryFailed(failedStep?.name ?? ''),
                    body: l.relRetryNoRight,
                    tag: l.relRetryFailed(failedStep?.name ?? ''),
                    noRunner: false,
                  )
                : null);

  // —— single-trunk view (01 §10.18, 06 §17.1 #5) ——
  final trunkBranch = (cfg?.mainBranch ?? '').ifEmpty('main');
  TrunkVM? trunk;
  var effectivePill = pill;
  var effectiveTitle = title;
  if (trunkOnly) {
    // several repositories go in one after another: the steps are those of the one it stands at
    final repos = {for (final n in d.nodes) ?n.repo}.toList();
    bool over(DeliveryNodeView n) =>
        n.status == DeliveryNodeViewStatus.done || n.status == DeliveryNodeViewStatus.skipped;
    final at = d.nodes.where((n) => n.repo != null && !over(n)).firstOrNull?.repo ?? repos.lastOrNull;
    DeliveryNodeView? nodeAt(String k) => byStep(k).where((n) => n.repo == null || n.repo == at).firstOrNull;
    MergeRequestView? mrAt(String repo) =>
        d.mergeRequests.where((m) => m.direction == MergeRequestViewDirection.toMain && m.repo == repo).lastOrNull;
    final mainMr = at == null ? toMainMr : mrAt(at);
    final trial = nodeAt('main_mr_trial');
    final open = nodeAt('main_mr_open');
    final rev = nodeAt('main_mr_review');
    final merge = nodeAt('main_mr_merge');

    StepTone toneOf(DeliveryNodeView? n) {
      if (n == null) return StepTone.wait;
      if (_failed(n)) return StepTone.err;
      if (n.status == DeliveryNodeViewStatus.waitingHuman) return StepTone.you;
      if (n.status == DeliveryNodeViewStatus.done) return StepTone.ok;
      if (n.status == DeliveryNodeViewStatus.running) return StepTone.run;
      return StepTone.wait;
    }

    Tagged? tagOf(DeliveryNodeView? n, StepTone tone, {bool isReview = false}) {
      if (n?.waitReason == DeliveryNodeViewWaitReason.noReleaseRunner) {
        return Tagged(TagTone.orange, l.releaseWaitNoReleaseRunnerTag);
      }
      if (n?.waitReason == DeliveryNodeViewWaitReason.queue) {
        return Tagged(TagTone.orange, l.releaseWaitQueueTag);
      }
      if (tone == StepTone.ok) {
        return Tagged(TagTone.green, isReview ? l.relTrunkStepApproved : l.relTrunkStepOk);
      }
      if (tone == StepTone.err) return Tagged(TagTone.red, l.relTrunkStepFailed);
      if (tone == StepTone.you) {
        return Tagged(TagTone.orange, d.can.reviewMr ? l.relPillReviewYou : l.relPillReviewWait);
      }
      return null;
    }

    final mrBranch = mainMr != null
        ? '${mainMr.sourceBranch} → ${mainMr.targetBranch}'
        : (fix != null && fix.branch.isNotEmpty ? '${fix.branch} → $trunkBranch' : null);
    final trunkSteps = <TrunkStepVM>[];

    if (d.flow == null || trial?.status != DeliveryNodeViewStatus.skipped) {
      final tTone = toneOf(trial);
      final tSub = tTone == StepTone.ok
          ? [
              l.relTrunkStepTrialOk,
              _took(l, trial?.startedAt, trial?.finishedAt),
            ].where((x) => x.isNotEmpty).join(' · ')
          : tTone == StepTone.err
          ? _errLine(trial?.error)
          : trial?.waitReason == DeliveryNodeViewWaitReason.noReleaseRunner
          ? l.releaseWaitNoReleaseRunnerSub
          : l.relTrunkStepTrialIdle;
      trunkSteps.add(TrunkStepVM(name: l.relTrunkStepTrial, tone: tTone, sub: tSub, tag: tagOf(trial, tTone)));
    }
    if (d.flow == null || open?.status != DeliveryNodeViewStatus.skipped) {
      final oTone = toneOf(open);
      final oSub = oTone == StepTone.err
          ? _errLine(open?.error)
          : open?.waitReason == DeliveryNodeViewWaitReason.noReleaseRunner
          ? l.releaseWaitNoReleaseRunnerSub
          : (mrBranch ?? l.relTrunkStepOpen);
      trunkSteps.add(
        TrunkStepVM(
          name: l.relTrunkStepOpen,
          tone: oTone,
          sub: oSub,
          tag: tagOf(open, oTone),
          mono: mrBranch != null && oTone != StepTone.err,
        ),
      );
    }
    if (d.flow == null || rev?.status != DeliveryNodeViewStatus.skipped) {
      final rTone = toneOf(rev);
      final rSub = rTone == StepTone.ok
          ? [
              l.relTrunkStepReviewOk(plain(mainMr?.reviewerId).ifEmpty(l.relSomeone)),
              when(rev?.finishedAt, l, now),
            ].where((x) => x.isNotEmpty).join(' · ')
          : rTone == StepTone.you
          ? l.relSubWaitingReviewBranch(d.can.reviewMr ? l.relYou : policyText(reviewers, people, l))
          : rTone == StepTone.err
          ? _errLine(rev?.error)
          : l.relTrunkStepReviewIdle;
      trunkSteps.add(
        TrunkStepVM(name: l.relTrunkStepReview, tone: rTone, sub: rSub, tag: tagOf(rev, rTone, isReview: true)),
      );
    }
    if (d.flow == null || merge?.status != DeliveryNodeViewStatus.skipped) {
      final mTone = toneOf(merge);
      final mSub = mTone == StepTone.ok
          ? [
              l.relTrunkStepMergeOk(sha7(mainMr?.mergeSha ?? fix?.headSha)),
              when(merge?.finishedAt, l, now),
            ].where((x) => x.isNotEmpty).join(' · ')
          : mTone == StepTone.err
          ? _errLine(merge?.error)
          : merge?.waitReason == DeliveryNodeViewWaitReason.noReleaseRunner
          ? l.releaseWaitNoReleaseRunnerSub
          : merge?.waitReason == DeliveryNodeViewWaitReason.queue
          ? l.releaseWaitQueueSub
          : l.relTrunkStepMergeIdle;
      trunkSteps.add(
        TrunkStepVM(name: l.relTrunkStepMerge(trunkBranch), tone: mTone, sub: mSub, tag: tagOf(merge, mTone)),
      );
    }

    // 和 PC 同一组事实（release-map.ts 单主干 mainMerged）：服务端的 delivered 已含单主干合回主分支（06 §17.1 第 4 条）
    final merged =
        (repos.length < 2 &&
            (mainMr?.state == MergeRequestViewState.merged || merge?.status == DeliveryNodeViewStatus.done)) ||
        d.prodGates.mainMerged ||
        d.flow?.status == 'done' ||
        (ticket.completion?.delivered ?? false);
    final completed = ticket.status == TicketDetailStatus.done;
    final canComplete = merged && !completed && (ticket.completion?.can ?? ticket.isAssignee);

    effectiveTitle = l.relTrunkTitle(trunkBranch, round);
    if (merged) {
      effectivePill = Tagged(TagTone.green, l.relTrunkPillMerged);
    } else if (waitBanner != null && waitBanner.noRunner) {
      effectivePill = Tagged(TagTone.orange, l.releaseWaitNoReleaseRunnerPill);
    } else if (d.flow == null) {
      effectivePill = approved?.result == Result.approved || ticket.status == TicketDetailStatus.approved
          ? Tagged(TagTone.blue, l.relTrunkPillBefore)
          : Tagged(TagTone.gray, l.relTrunkPillNotApproved);
    } else if (failedStep == null &&
        !mainConflict &&
        !cancelled &&
        gate == null &&
        !awaitingMain &&
        steps[0].tone != StepTone.you) {
      effectivePill = Tagged(TagTone.teal, l.relTrunkPillRunning);
    }

    ({String name, String sub, Tagged tag}) repoRow(String repo) {
      final ns = d.nodes.where((n) => n.repo == repo);
      final m = mrAt(repo);
      final review = ns.where((n) => deliveryStepKey(n.key) == 'main_mr_review').firstOrNull;
      final rejected = m?.state == MergeRequestViewState.rejected;
      final Tagged tag;
      if (ns.every(over)) {
        tag = Tagged(TagTone.green, l.relTrunkPillMerged);
      } else if (ns.any((n) => n.status == DeliveryNodeViewStatus.failed)) {
        tag = Tagged(TagTone.red, l.bundleTagFailed);
      } else if (rejected) {
        tag = Tagged(TagTone.red, l.relPillRejected);
      } else if (ns.any((n) => n.status == DeliveryNodeViewStatus.cancelled)) {
        tag = Tagged(TagTone.gray, l.bundleTagCancelled);
      } else if (review?.status == DeliveryNodeViewStatus.waitingHuman) {
        tag = Tagged(TagTone.orange, d.can.reviewMr ? l.relReviewYou : l.relReviewWait);
      } else if (ns.any((n) => n.status == DeliveryNodeViewStatus.running || over(n))) {
        tag = Tagged(TagTone.blue, l.bundleTagRunning);
      } else {
        tag = Tagged(TagTone.gray, l.bundleTagPending);
      }
      return (
        name: repo.split('/').last,
        sub: m?.reviewerId == null
            ? l.relTrunkRepoReviewers(policyText(review?.approvers, people, l))
            : rejected
            ? l.relSubMrRejected(plain(m!.reviewerId))
            : l.relTrunkStepReviewOk(plain(m!.reviewerId)),
        tag: tag,
      );
    }

    trunk = TrunkVM(
      title: effectiveTitle,
      subtitle: l.relTrunkSubtitle,
      branch: trunkBranch,
      steps: trunkSteps,
      merged: merged,
      canComplete: canComplete,
      completed: completed,
      repos: repos.length > 1 ? [for (final x in repos) repoRow(x)] : const [],
      start: d.flow == null && d.can.startTest ? (label: l.relTrunkStartBtn, note: l.relTrunkBeforeFoot) : null,
      mrBranch: mrBranch,
    );
  } else if (waitBanner != null && waitBanner.noRunner && failedStep == null && !cancelled) {
    effectivePill = Tagged(TagTone.orange, l.releaseWaitNoReleaseRunnerPill);
  }

  return ReleaseVM(
    stage: st,
    round: round,
    title: effectiveTitle,
    meta: meta,
    history: d.releaseTasks.map((x) => x.id).toSet().length,
    pill: effectivePill,
    envs: envs,
    steps: steps,
    rollback: rollback,
    pkg: pkg,
    side: side,
    approval: approval,
    retest: pending == null
        ? null
        : (taskId: pending.releaseTaskId, version: pending.version ?? '', sha: sha7(pendingTask?.buildCommit)),
    passed: passedRec == null
        ? null
        : (who: plain(passedRec.testerId).ifEmpty(l.relSomeone), at: when(passedRec.at, l, at)),
    gates: gates,
    mainRequest: d.can.requestMain
        ? (
            label: trunkOnly ? l.relTrunkStartBtn : l.relMainRequest,
            note: trunkOnly ? l.relTrunkBeforeFoot : l.relMainRequestNote(policyText(cfg?.mainReviewers, people, l)),
          )
        : null,
    prod: (
      enabled: hasProd && d.can.releaseProd,
      merges: once && !mainStarted,
      who: hasProd ? l.relProdWho(policyText(cfg?.prodDeployers, people, l).ifEmpty(l.relEnvTagNotSet)) : '',
    ),
    bundle: _bundleVM(
      d,
      l: l,
      stage: st,
      env: env,
      envName: envName,
      branch: test ? testBranch : mainBranch,
      tasks: flowTasks,
      ticketNo: ticket.no,
      round: round,
      who: name,
      tester: plain(d.testerId),
      failedLines: failed == null ? const [] : [for (final x in (pkg as PkgFailure).lines) x.text],
    ),
    retryKey: failed != null ? d.can.retry : null,
    reviewHead: d.can.reviewMr ? mr?.headSha : null,
    hasTest: hasTest,
    hasProd: hasProd,
    waitBanner: waitBanner,
    trunk: trunk,
  );
}

String _bundleLine(L l, String key, StepTone tone, {String branch = '', String version = ''}) => switch ((key, tone)) {
  ('merge', StepTone.ok) => l.bundleLineMergeOk(branch),
  ('merge', StepTone.run) => l.bundleLineMergeRun(branch),
  ('merge', StepTone.err) => l.bundleLineMergeErr(branch),
  ('merge', _) => l.bundleLineMergeOff(branch),
  ('build', StepTone.ok) => l.bundleLineBuildOk(version),
  ('build', StepTone.run) => l.bundleLineBuildRun,
  ('build', StepTone.err) => l.bundleLineBuildErr,
  ('build', _) => l.bundleLineBuildOff,
  ('release', StepTone.ok) => l.bundleLineReleaseOk,
  ('release', StepTone.run) => l.bundleLineReleaseRun,
  ('release', StepTone.err) => l.bundleLineReleaseErr,
  ('release', _) => l.bundleLineReleaseOff,
  ('pkg', StepTone.ok) => l.bundleLinePkgOk(version),
  ('pkg', StepTone.run) => l.bundleLinePkgRun,
  ('pkg', StepTone.err) => l.bundleLinePkgErr,
  ('pkg', _) => l.bundleLinePkgOff,
  ('upgrade', StepTone.ok) => l.bundleLineUpgradeOk,
  ('upgrade', StepTone.run) => l.bundleLineUpgradeRun,
  ('upgrade', StepTone.err) => l.bundleLineUpgradeErr,
  _ => l.bundleLineUpgradeOff,
};

String _bundleStep(L l, String step) => switch (step) {
  'open' => l.bundleStepOpen,
  'review' => l.bundleStepReview,
  'merge' => l.bundleStepMerge,
  'build' => l.bundleStepBuild,
  'publish' => l.bundleStepPublish,
  'release' => l.bundleStepRelease,
  'verify' => l.bundleStepVerify,
  'notify' => l.bundleStepNotify,
  'pkg_publish' => l.bundleStepPkgPublish,
  'dep_upgrade' => l.bundleStepDepUpgrade,
  'relay' => l.bundleStepRelay,
  'upgrade_review' => l.bundleStepUpgradeReview,
  _ => step,
};

/// The bundle of the shown environment (06 §7.4 item 3); null when this delivery is a single repo.
BundleVM? _bundleVM(
  DeliveryView d, {
  required L l,
  required ReleaseStage stage,
  required Environments? env,
  required String envName,
  required String branch,
  required List<ReleaseTaskView> tasks,
  required String ticketNo,
  required int round,
  required String Function(String?) who,
  required String tester,
  required List<String> failedLines,
}) {
  final b = d.bundles.reversed.where((x) => x.environmentId == env?.id).firstOrNull;
  if (b == null) return null;
  final test = stage == ReleaseStage.test;
  final mrp = test ? 'test' : 'main';
  final p = test ? 'test' : 'prod';
  String short(String repo) => repo.split('/').last;
  List<DeliveryNodeView> unitNodes(String id, List<String> steps) => [
    for (final s in steps) ...d.nodes.where((n) => n.key == '$s@$id'),
  ];
  StepTone lineTone(List<DeliveryNodeView> ns) => switch (_groupTone(ns)) {
    StepTone.ok => StepTone.ok,
    StepTone.err => StepTone.err,
    StepTone.run || StepTone.you => StepTone.run,
    _ => StepTone.wait,
  };
  Tagged tagOfRun(BundleUnitView u) => switch (u.status) {
    BundleUnitViewStatus.done => Tagged(TagTone.green, l.bundleTagDone),
    BundleUnitViewStatus.failed => Tagged(TagTone.red, l.bundleTagFailed),
    BundleUnitViewStatus.waitingHuman => Tagged(TagTone.orange, l.bundleTagWaitingHuman),
    BundleUnitViewStatus.running => Tagged(TagTone.blue, l.bundleTagRunning),
    BundleUnitViewStatus.cancelled => Tagged(TagTone.gray, l.bundleTagCancelled),
    _ when u.waitingFor != null => Tagged(TagTone.gray, l.bundleTagWaitingFor(short(u.waitingFor!))),
    _ => Tagged(TagTone.gray, l.bundleTagPending),
  };
  Tagged tagOf(BundleUnitView u) => u.needsRelay
      ? Tagged(TagTone.orange, l.bundleTagRelay)
      : u.liveStale && u.status != BundleUnitViewStatus.done && u.status != BundleUnitViewStatus.failed
      ? Tagged(TagTone.orange, l.bundleTagStale)
      : tagOfRun(u);
  String verOf(BundleUnitView u) => switch (u.role) {
    BundleUnitViewRole.valueLibrary => l.bundleVerMergeTo(branch),
    BundleUnitViewRole.package => '${u.published?.from ?? '—'} → ${u.published?.to ?? l.relEnvAfterBuild}',
    _ => [
      if (u.upgrades.isNotEmpty) u.upgrades.map((x) => '${short(x.repo)} ${x.to}').join(l.bundleSep),
      '${u.liveVersion ?? l.relEnvNone} → ${u.version ?? l.relEnvAfterBuild}',
    ].join(' · '),
  };
  String kindOf(BundleUnitViewRole r) => switch (r) {
    BundleUnitViewRole.valueLibrary => l.bundleRoleLibrary,
    BundleUnitViewRole.rebuild => l.bundleRoleRebuild,
    BundleUnitViewRole.package => l.bundleRolePackage,
    BundleUnitViewRole.upgrade => l.bundleRoleUpgrade,
    _ => l.bundleRoleChanged,
  };

  final units = [
    for (final u in b.units)
      () {
        final lines = <({StepTone tone, String text})>[];
        if (u.role == BundleUnitViewRole.upgrade || u.upgrades.isNotEmpty) {
          final t = lineTone(unitNodes(u.repoId, ['${mrp}_dep_upgrade', 'gate_${mrp}_upgrade']));
          lines.add((tone: t, text: _bundleLine(l, 'upgrade', t)));
        }
        if (u.role == BundleUnitViewRole.package) {
          // a package merges only to main; in the test stage it is published from its fix/ head
          if (!test) {
            final t = lineTone(unitNodes(u.repoId, ['main_mr_open', 'main_mr_review', 'main_mr_merge']));
            lines.add((tone: t, text: _bundleLine(l, 'merge', t, branch: branch)));
          }
          final t = lineTone(unitNodes(u.repoId, ['${mrp}_pkg_publish']));
          lines.add((tone: t, text: _bundleLine(l, 'pkg', t, version: u.published?.to ?? '')));
          final users = b.units
              .where((x) => x.upgrades.any((y) => y.repo == u.repo) || x.role == BundleUnitViewRole.upgrade)
              .map((x) => short(x.repo))
              .toList();
          if (users.isNotEmpty) {
            lines.add((
              tone: u.published != null ? StepTone.ok : StepTone.wait,
              text: l.bundleLineReach(users.join(l.bundleSep)),
            ));
          }
        } else if (u.role != BundleUnitViewRole.rebuild) {
          final t = lineTone(unitNodes(u.repoId, ['${mrp}_mr_open', '${mrp}_mr_review', '${mrp}_mr_merge']));
          lines.add((tone: t, text: _bundleLine(l, 'merge', t, branch: branch)));
        }
        if (u.role == BundleUnitViewRole.valueLibrary) {
          final users = b.units.where((x) => x.after.contains(u.repoId)).map((x) => short(x.repo));
          lines.add((
            tone: u.status == BundleUnitViewStatus.done ? StepTone.ok : StepTone.wait,
            text: l.bundleLineInto(users.join(l.bundleSep)),
          ));
        } else {
          final bt = lineTone(unitNodes(u.repoId, ['${p}_build', '${p}_publish']));
          lines.add((tone: bt, text: _bundleLine(l, 'build', bt, version: u.version ?? '')));
          final rt = lineTone(unitNodes(u.repoId, ['${p}_release', '${p}_verify']));
          lines.add((tone: rt, text: _bundleLine(l, 'release', rt)));
        }
        return BundleUnitVM(
          id: u.repoId,
          name: short(u.repo),
          kind: kindOf(u.role),
          ver: verOf(u),
          tag: tagOf(u),
          tone: switch (u.status) {
            BundleUnitViewStatus.done => StepTone.ok,
            BundleUnitViewStatus.failed => StepTone.err,
            BundleUnitViewStatus.pending || BundleUnitViewStatus.cancelled => StepTone.wait,
            _ => StepTone.run,
          },
          lines: lines,
        );
      }(),
  ];

  final bad = b.units.where((u) => u.status == BundleUnitViewStatus.failed).firstOrNull;
  final failedNode = bad == null
      ? null
      : d.nodes.where((n) => n.status == DeliveryNodeViewStatus.failed && n.key.endsWith('@${bad.repoId}')).firstOrNull;
  final stepName = failedNode == null ? '' : _bundleStep(l, failedNode.step);
  final held = b.units.where((u) => u.needsRelay).firstOrNull;
  final pill = bad != null
      ? Tagged(
          TagTone.red,
          b.units.any((u) => u.status == BundleUnitViewStatus.done)
              ? l.bundlePillPartial(short(bad.repo), stepName)
              : l.bundlePillFailed(short(bad.repo), stepName),
        )
      : b.notifySentAt != null
      ? Tagged(TagTone.green, l.bundlePillDone)
      : Tagged(
          TagTone.teal,
          l.bundlePillRunning(b.units.where((u) => u.status == BundleUnitViewStatus.done).length, b.units.length),
        );
  final versions = b.units
      .where((u) => u.role != BundleUnitViewRole.valueLibrary)
      .map((u) => '${short(u.repo)} ${u.version ?? '—'}')
      .join(' · ');
  final first = tasks.where((x) => b.units.any((u) => u.releaseTaskId == x.id)).firstOrNull;
  return BundleVM(
    no: b.no,
    meta: [envName, if (first != null) when(first.createdAt, l)].join(' · '),
    pill: pill,
    units: units,
    failed: bad == null
        ? null
        : (
            unit: bad.repoId,
            title: l.bundleFailed(short(bad.repo), stepName),
            retry: l.bundleRetry(short(bad.repo), stepName),
            note: l.bundleRetryNote(short(bad.repo)),
          ),
    relay: held == null ? null : l.bundleRelayTitle(short(held.repo)),
    notify: b.notifySentAt != null
        ? (
            sent: true,
            text: test
                ? l.bundleNotifySentTester(when(b.notifySentAt, l), tester)
                : l.bundleNotifySent(when(b.notifySentAt, l)),
            versions: l.bundleNotifyVersionsSent(versions),
          )
        : (sent: false, text: l.bundleNotifyWait, versions: l.bundleNotifyVersions(versions)),
    failedLines: failedLines,
  );
}

// —— the Dock list ——

class ReleaseRowVM {
  const ReleaseRowVM({
    required this.row,
    required this.title,
    required this.person,
    required this.tone,
    required this.note,
    this.noteTone,
    this.time,
    this.progress,
  });
  final ReleaseRow row;
  final String title;
  final String person;
  final TagTone tone;
  final String note;
  final TagTone? noteTone;
  final String? time;

  /// 0–1 while it runs
  final double? progress;
}

String _elapsed(String iso, L l, DateTime now) {
  final m = now.difference(DateTime.parse(iso)).inMinutes;
  final n = m < 1 ? 1 : m;
  return n < 60 ? l.relListMinutes(n) : l.relListHours(n ~/ 60);
}

/// One row of the Dock list: what it is, where it stands, and whether that is the caller's to do.
ReleaseRowVM releaseRowVM(ReleaseRow x, Map<String, String> people, L l, DateTime now) {
  String who(String? id) => (id == null ? '' : (people[id] ?? '')).ifEmpty(l.relSomeone);
  // the flow ends at the merge into main: the row counts the four parts of that merge
  final trunk = !x.stages.test && !x.stages.production;
  final env = trunk
      ? l.relTrunkTarget
      : x.environmentName ?? (x.stage == ReleaseStage.test ? l.relEnvTest : l.relEnvProd);
  String step(int? i) => trunk
      ? switch (i ?? 0) {
          0 => l.relTrunkStepTrial,
          1 => l.relTrunkStepOpen,
          2 => l.relTrunkStepReview,
          _ => l.relStepMergeMain,
        }
      : _stepName(l, x.stage, i ?? 0);
  final mineNow = x.group == ReleaseRowGroup.waiting;
  ReleaseRowVM out(TagTone tone, String note, {TagTone? noteTone, String? time, double? progress}) => ReleaseRowVM(
    row: x,
    title: x.bundleNo != null ? l.bundleListTitle(x.ticketTitle) : l.relListRow(env, x.ticketNo),
    person: who(x.personId ?? x.assigneeId),
    tone: tone,
    note: note,
    noteTone: noteTone ?? (mineNow ? TagTone.orange : null),
    time: time,
    progress: progress,
  );
  return switch (x.state) {
    ReleaseRowState.before => out(TagTone.orange, x.stages.test ? l.relListBefore : l.relListBeforeMain),
    ReleaseRowState.mergeReview => out(
      TagTone.orange,
      x.conflict
          ? (mineNow ? l.relListConflictYou : l.relListConflictWait(policyText(x.reviewers, people, l)))
          : mineNow
          ? l.relListReviewYou(_stepName(l, x.stage, 0))
          : l.relListReviewWait(policyText(x.reviewers, people, l)),
    ),
    ReleaseRowState.releasing => out(
      TagTone.teal,
      [
        l.relListDoing(step(x.step)),
        [x.repo?.split('/').last ?? '', x.version ?? ''].where((s) => s.isNotEmpty).join(' '),
      ].where((s) => s.isNotEmpty).join(' · '),
      time: _elapsed(x.at, l, now),
      progress: x.stepsDone / (trunk ? 4 : deliverySteps[x.stage]!.length),
    ),
    ReleaseRowState.failed => out(TagTone.red, l.relPillFailed(step(x.step)), noteTone: TagTone.red),
    ReleaseRowState.pendingRetest => out(
      TagTone.orange,
      mineNow ? l.relListRetestYou : l.relListRetestWait(who(x.testerId)),
    ),
    ReleaseRowState.approval => () {
      final note = mineNow ? l.relPillApprovalYou : l.relPillApprovalWait;
      return out(
        TagTone.orange,
        x.stage == ReleaseStage.production && x.testerId != null ? l.relListRetested(note) : note,
        time: shortTime(x.at, l, now),
      );
    }(),
    ReleaseRowState.stale => out(TagTone.orange, l.relListStale),
    ReleaseRowState.mainRequest => out(TagTone.orange, l.relListMainRequest),
    ReleaseRowState.releaseReady => out(
      TagTone.orange,
      x.testerId != null
          ? l.relListRetested(mineNow ? l.relPillReleaseYou : l.relPillReleaseWait)
          : (mineNow ? l.relListReleaseYou : l.relListReleaseWait),
    ),
    ReleaseRowState.retestPassed => out(TagTone.green, l.relListRetestPassed(who(x.testerId))),
    // an emergency rollback took it off production since (PC-发布-正式已回滚)
    ReleaseRowState.effective when x.rolledBack != null => out(
      TagTone.red,
      l.relListRolledBack(
        shortTime(x.rolledBack!.at, l, now),
        x.rolledBack!.version ?? '',
        who(x.rolledBack!.operatorId),
      ),
      noteTone: TagTone.red,
    ),
    ReleaseRowState.effective when trunk => out(TagTone.green, l.relListMerged(shortTime(x.at, l, now))),
    ReleaseRowState.effective => out(TagTone.green, l.relListEffective(shortTime(x.at, l, now), x.version ?? '')),
    ReleaseRowState.retestRejected => out(TagTone.red, l.relListRetestRejected(who(x.testerId))),
    ReleaseRowState.reviewRejected => out(TagTone.red, l.relListReviewRejected),
    ReleaseRowState.mainConflict => out(TagTone.red, l.relListMainConflict(x.roundNo + 1)),
    _ => out(TagTone.gray, l.relPillCancelled),
  };
}

String releaseGroupTitle(L l, ReleaseRowGroup g) => switch (g) {
  ReleaseRowGroup.running => l.relGroupRunning,
  ReleaseRowGroup.waiting => l.relGroupWaiting,
  _ => l.relGroupDone,
};

/// The Dock list's groups: in progress, waiting for you, finished; [mine] keeps the caller's own.
List<(ReleaseRowGroup, List<ReleaseRowVM>)> groupReleases(ReleaseList list, L l, DateTime now, {bool mine = false}) => [
  for (final g in [ReleaseRowGroup.running, ReleaseRowGroup.waiting, ReleaseRowGroup.done])
    if (list.items.where((x) => x.group == g && (!mine || x.mine)).toList() case final rows when rows.isNotEmpty)
      (g, [for (final x in rows) releaseRowVM(x, list.people, l, now)]),
];

extension on String {
  String ifEmpty(String other) => isEmpty ? other : this;
}

// —— providers ——

/// How often a release under way is read again (the computer follows the change stream; the phone reads).
const releasePoll = Duration(seconds: 3);

/// One ticket's delivery; the actions on it read it again afterwards.
final deliveryProvider = AsyncNotifierProvider.autoDispose.family<DeliveryNotifier, DeliveryView, String>(
  DeliveryNotifier.new,
);

class DeliveryNotifier extends AsyncNotifier<DeliveryView> {
  DeliveryNotifier(this.id);
  final String id;
  Timer? _poll;

  String get _ws => ref.read(authProvider).workspaceId!;

  @override
  Future<DeliveryView> build() async {
    final ws = ref.watch(authProvider.select((a) => a.workspaceId));
    ref.onDispose(() => _poll?.cancel());
    if (ws == null) throw ApiFailure('auth.signed_out', '');
    try {
      return _wait(await ref.read(apiProvider).tickets.getWorkspacesTicketsByIdDelivery(ws: ws, id: id));
    } on Object catch (e) {
      throw ApiFailure.from(e);
    }
  }

  /// Keeps reading while a step runs (关掉 App 不影响: the server goes on either way).
  DeliveryView _wait(DeliveryView d) {
    _poll?.cancel();
    final running = d.flow?.status == 'running' && d.nodes.any((n) => n.status == DeliveryNodeViewStatus.running);
    if (running) _poll = Timer(releasePoll, () => unawaited(reload().catchError((Object _) {})));
    return d;
  }

  Future<void> reload() async {
    try {
      state = AsyncData(_wait(await ref.read(apiProvider).tickets.getWorkspacesTicketsByIdDelivery(ws: _ws, id: id)));
    } on Object catch (e) {
      throw ApiFailure.from(e);
    }
  }

  Future<void> _did(Future<Object?> Function(CcApi api) call) async {
    try {
      await call(ref.read(apiProvider));
    } on Object catch (e) {
      throw ApiFailure.from(e);
    } finally {
      // what changed shows in the delivery, the ticket and the Dock list
      await reload().catchError((Object _) {});
      ref.invalidate(ticketProvider(id));
      ref.invalidate(releasesProvider);
    }
  }

  /// the start that got no answer: tapped again it is the same one, not a second release (10 §13.2)
  ({int round, String key})? _start;

  /// 发布到测试 for the round, to the default tester.
  Future<void> startTest(int roundNo) async {
    final last = _start;
    final key = last != null && last.round == roundNo ? last.key : newUuid();
    _start = (round: roundNo, key: key);
    try {
      await _did(
        (api) => api.tickets.postWorkspacesTicketsByIdDeliveryTest(
          ws: _ws,
          id: id,
          idempotencyKey: key,
          body: StartTestReleaseRequest(roundNo: roundNo),
        ),
      );
      _start = null;
    } on ApiFailure catch (f) {
      if (!f.offline) _start = null;
      rethrow;
    }
  }

  /// 复测通过 / 打回 of the test release the caller tests.
  Future<void> retest(String taskId, {required bool pass, String? comment}) => _did(
    (api) => api.tickets.postWorkspacesTicketsByIdDeliveryRetest(
      ws: _ws,
      id: id,
      body: RetestRequest(
        decision: pass ? RetestRequestDecision.pass : RetestRequestDecision.reject,
        releaseTaskId: taskId,
        comment: comment,
      ),
    ),
  );

  /// The MR's review: 通过并合入 / 打回, as of the head the caller looked at.
  Future<void> mergeReview(String head, {required bool approve, String? comment}) => _did(
    (api) => api.tickets.postWorkspacesTicketsByIdDeliveryMergeReview(
      ws: _ws,
      id: id,
      body: MergeReviewRequest(
        decision: approve ? MergeReviewRequestDecision.approve : MergeReviewRequestDecision.reject,
        expectedHeadSha: head,
        comment: comment,
      ),
    ),
  );

  /// 通过 / 打回 of the approval step that waits.
  Future<void> approval({required bool approve, String? comment}) => _did(
    (api) => api.tickets.postWorkspacesTicketsByIdDeliveryApproval(
      ws: _ws,
      id: id,
      body: ApprovalRequest(
        decision: approve ? ApprovalRequestDecision.approve : ApprovalRequestDecision.reject,
        comment: comment,
      ),
    ),
  );

  /// 合回主分支: opens the MR to the main branch.
  Future<void> requestMain() => _did((api) => api.tickets.postWorkspacesTicketsByIdDeliveryMain(ws: _ws, id: id));

  /// 发布到正式环境
  Future<void> releaseProd() => _did((api) => api.tickets.postWorkspacesTicketsByIdDeliveryProduction(ws: _ws, id: id));

  /// 从…重试: the failed node, or a bundle unit's.
  /// [done]: the caller looked and the plugin did it, the step is not run again
  Future<void> retry(String nodeKey, {bool done = false}) => _did(
    (api) => api.tickets.postWorkspacesTicketsByIdDeliveryRetry(
      ws: _ws,
      id: id,
      body: RetryDeliveryRequest(nodeKey: nodeKey, alreadyDone: done ? true : null),
    ),
  );
}

/// 还没有发布时: the first project ready for fixing whose release settings are not all filled in, by name
/// (apps/desktop/src/renderer/app.tsx `releaseTodo`).
final releaseTodoProvider = FutureProvider.autoDispose<String?>((ref) async {
  final ws = ref.watch(authProvider.select((a) => a.workspaceId));
  if (ws == null) return null;
  final api = ref.read(apiProvider);
  try {
    final (p, r) = await (api.projects.getWorkspacesProjects(ws: ws), api.repos.getWorkspacesRepos(ws: ws)).wait;
    for (final x in writableProjects(p.items, r.items)) {
      final v = await api.projects.getWorkspacesProjectsByIdReleaseConfig(ws: ws, id: x.id);
      if (v.items.any((i) => i.releaseMissing)) return x.name;
    }
    return null;
  } on Object catch (e) {
    throw ApiFailure.from(e);
  }
});

/// The Dock「发布」list.
final releasesProvider = AsyncNotifierProvider<ReleasesNotifier, ReleaseList>(ReleasesNotifier.new);

class ReleasesNotifier extends AsyncNotifier<ReleaseList> {
  @override
  Future<ReleaseList> build() async {
    final ws = ref.watch(authProvider.select((a) => a.workspaceId));
    if (ws == null) throw ApiFailure('auth.signed_out', '');
    try {
      return await ref.read(apiProvider).releases.getWorkspacesReleases(ws: ws);
    } on Object catch (e) {
      throw ApiFailure.from(e);
    }
  }

  Future<void> reload() async {
    ref.invalidateSelf();
    await future.catchError((Object _) => const ReleaseList(items: [], nextCursor: null, hasMore: false, people: {}));
  }
}

/// The release row of an approved ticket whose next step (retest, merge, approval, release) waits on the caller:
/// it opens on 发布, and its header says so.
final waitingReleaseProvider = Provider.family<ReleaseRow?, String>((ref, id) {
  final approved = (ref.watch(ticketsProvider).value ?? const []).any(
    (x) => x.id == id && x.status == TicketSummaryStatus.approved,
  );
  if (!approved) return null;
  return (ref.watch(releasesProvider).value?.items ?? const <ReleaseRow>[])
      .where((x) => x.ticketId == id && x.group == ReleaseRowGroup.waiting)
      .firstOrNull;
});

/// Releases waiting on the caller: the tab bar's badge on 发布.
final releaseWaitingProvider = Provider<int>(
  (ref) => ref.watch(releasesProvider).value?.items.where((x) => x.group == ReleaseRowGroup.waiting).length ?? 0,
);
