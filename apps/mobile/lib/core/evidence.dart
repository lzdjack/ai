// A round's evidence and log on the phone (定稿图 `移动端-证据报错发布` screens 1–2, `移动端-完整文件与证据预览`):
// the screenshots and what the verification ran, each step's attempts and the part of its log that says what
// went wrong, the full file's sections. Ported from the computer: packages/workbench-ui/src/round-map.ts (the
// verification table, the log's steps and key lines), diff-map.ts (fileSymbols), core-protocol round-reason.ts
// (reasonText); where they differ, the computer is right.
import 'dart:math' as math;
import 'dart:typed_data';

import 'package:dio/dio.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../api/export.dart';
import '../l10n/app_localizations.dart';
import 'change.dart';
import 'session.dart';
import 'ticket.dart';

/// A screenshot of a round, by its evidence id; it never changes.
final evidenceBytesProvider = FutureProvider.autoDispose.family<Uint8List, String>((ref, id) async {
  final ws = ref.watch(authProvider.select((a) => a.workspaceId));
  if (ws == null) throw ApiFailure('auth.signed_out', '');
  try {
    final res = await ref
        .read(rawDioProvider)
        .get<List<int>>('/v1/workspaces/$ws/evidence/$id', options: Options(responseType: ResponseType.bytes));
    return Uint8List.fromList(res.data!);
  } on Object catch (e) {
    throw ApiFailure.from(e);
  }
});

/// An attempt's log as the executor sent it when the step ended (an evidence file of JSON).
final stepLogProvider = FutureProvider.autoDispose.family<StepLog, String>((ref, id) async {
  final ws = ref.watch(authProvider.select((a) => a.workspaceId));
  if (ws == null) throw ApiFailure('auth.signed_out', '');
  try {
    final res = await ref.read(rawDioProvider).get<Map<String, dynamic>>('/v1/workspaces/$ws/evidence/$id');
    return StepLog.fromJson(res.data!);
  } on Object catch (e) {
    throw ApiFailure.from(e);
  }
});

/// The round the evidence tab and the preview show: the one in review, otherwise the last one delivered.
TicketRound? evidenceRound(TicketDetail d) => reviewable(d) ?? d.rounds.where((r) => r.delivery != null).lastOrNull;

/// The Bot may be sent back to the round that stopped with a note (06 §3.1 重试), as the computer allows it.
bool canRetry(TicketDetail d) {
  final r = d.rounds.lastOrNull;
  return d.isAssignee &&
      d.status == TicketDetailStatus.needsHelp &&
      r != null &&
      r.status == TicketRoundStatus.needsHelp &&
      r.flowId != null &&
      r.executor == RoundExecutor.bot;
}

/// base-group-list → group-list; where the replay stopped is 「最后画面」.
String imageLabel(String name, L l) {
  final n = name.replaceFirst(RegExp(r'^(?:base|head)-'), '');
  return n == 'failed' || n == 'final' ? l.rvShotEnd : n;
}

String _locator(BrowserLocator x, L l) =>
    l.rvStepTarget(x.name ?? x.text ?? x.label ?? x.css ?? x.role ?? '') + (x.nth != null ? ' #${x.nth! + 1}' : '');

/// A browser repro step in words.
String stepText(BrowserStepSealed s, L l) => switch (s) {
  BrowserStepSealedBrowserStepGoto() => l.rvStepGoto(s.goto),
  BrowserStepSealedBrowserStepClick() => l.rvStepClick(_locator(s.click, l)),
  BrowserStepSealedBrowserStepFill() => l.rvStepFill(_locator(s.fill, l), s.value),
  BrowserStepSealedBrowserStepSelect() => l.rvStepSelect(_locator(s.select, l), s.value),
  BrowserStepSealedBrowserStepScreenshot() => l.rvStepScreenshot(s.screenshot),
  BrowserStepSealedBrowserStepExpectText() => switch (s.mode) {
    BrowserStepExpectTextMode.notContains => l.rvStepExpectNotContains,
    BrowserStepExpectTextMode.equals => l.rvStepExpectEquals,
    _ => l.rvStepExpectContains,
  }(s.inValue != null ? _locator(s.inValue!, l) : l.rvStepPage, s.expectText),
};

/// unproven: the page repro ran or tried to, and says nothing about the fix (06 §16.21); later: done after the
/// review, in the test environment; waiting: sent there, not retested yet
enum Verdict { pass, fail, untested, unproven, later, waiting }

/// Sending the round back can bring a page repro: the rest is the machine's or the environment's.
bool canAskPage(NoPage? x) =>
    const {NoPageCode.aiSkipped, NoPageCode.notBefore, NoPageCode.beforeBroke, NoPageCode.afterBroke}.contains(x?.code);

/// The page showed the bug before the fix, and what became of it after.
bool shownOnPage(RoundRecord r) => r.browser != null && r.noPage == null;

/// Repro tests or the ticket's acceptance check ran against the fix.
bool provenByTests(RoundRecord r) => r.tests.isNotEmpty || r.checks.any((c) => c.key.startsWith('acceptance_'));

/// What a side's recording shows until it plays: the last screenshot of that side.
String? posterOf(List<RoundImage> images, RoundVideoSide side) =>
    images.where((x) => x.side.json == side.json && x.evidenceId != null && !x.purged).lastOrNull?.evidenceId;

sealed class RowEvidence {
  const RowEvidence();
}

class ImageEvidence extends RowEvidence {
  const ImageEvidence(this.name, this.label);
  final String name;
  final String label;
}

class VideoEvidence extends RowEvidence {
  const VideoEvidence(this.side, this.from, this.to);
  final RoundVideoSide side;
  final num from;
  final num to;
}

class LogEvidence extends RowEvidence {
  const LogEvidence();
}

/// the round's release, where the retest in the test environment is recorded
class ReleaseEvidence extends RowEvidence {
  const ReleaseEvidence();
}

class VerifyRow {
  const VerifyRow({required this.key, required this.plan, required this.actual, required this.verdict, this.evidence});
  final String key;
  final String plan;
  final String actual;
  final Verdict verdict;

  /// what to look at: a screenshot of the round, a stretch of a recording, or the log
  final RowEvidence? evidence;
}

/// The evidence name of a side's recording, as marks know it.
String videoName(RoundVideoSide side) => '${side == RoundVideoSide.before ? 'base' : 'head'}-replay.mp4';

/// 18 400 ms → 0:18 (a recording's clock)
String clock(num ms) {
  final s = ms < 0 ? 0 : ms ~/ 1000;
  return '${s ~/ 60}:${(s % 60).toString().padLeft(2, '0')}';
}

/// The checks that the test and browser rows already tell one by one.
final _covered = RegExp(r'^(?:repro|browser)_');

/// The code a check ran on: most run on the fixed code, some before the fix or with it taken out.
String _ranOn(String key, L l) => key.endsWith('_fails_before')
    ? l.rvEvCheckRanBefore
    : key.endsWith('_fails_reversed')
    ? l.rvEvCheckRanReversed
    : key == 'replacement_invariants'
    ? l.rvEvCheckRanBoth
    : key == 'diagnosis_tests'
    ? l.rvEvCheckRanCurrent
    : l.rvEvCheckRan;

/// The verification table: each step of the browser repro, each repro test, the other checks, then the retest in
/// the test environment. [latest]: the round is the ticket's last one, so a round not shown on a page still has
/// that retest ahead of it, when its workflow has one.
List<VerifyRow> verifyRows(RoundRecord r, L l, {bool latest = false}) {
  final rows = <VerifyRow>[];
  String side(RoundStepRun? x, bool assert_) {
    if (x == null) return l.rvEvNotRun;
    if (x.ok) return assert_ ? l.rvEvHolds : l.rvEvOk;
    if (x.actual != null) return l.rvEvActual(x.actual!.length > 80 ? x.actual!.substring(0, 80) : x.actual!);
    final first = (x.error ?? l.rvEvFailed).split('\n').first;
    return first.length > 120 ? first.substring(0, 120) : first;
  }

  final recorded = {
    for (final v in r.videos)
      if (v.videoId != null && !v.purged) v.side,
  };
  // where the step shows on a recording: after the fix when it ran there, else before it
  RowEvidence? stretch(RoundBrowserStep s) {
    for (final (side, x) in [(RoundVideoSide.after, s.after), (RoundVideoSide.before, s.before)]) {
      if (x != null && x.startMs != null && x.endMs != null && recorded.contains(side)) {
        return VideoEvidence(side, x.startMs!, x.endMs!);
      }
    }
    return null;
  }

  // a browser that never opened has nothing to say step by step: the row under them says why
  final noPage = r.noPage;
  final steps = r.browser?.steps ?? const <RoundBrowserStep>[];
  final opened = noPage == null || steps.any((s) => s.before != null || s.after != null);
  for (final (i, s) in (opened ? steps : const <RoundBrowserStep>[]).indexed) {
    final plan = s.plan;
    final shot = plan is BrowserStepSealedBrowserStepScreenshot ? plan.screenshot : null;
    final expect = plan is BrowserStepSealedBrowserStepExpectText;
    rows.add(
      VerifyRow(
        key: 'step-$i',
        plan: stepText(plan, l),
        // the words take their values in name order: after, before
        actual: l.rvEvBoth(side(s.after, expect), side(s.before, expect)),
        verdict: s.after == null
            ? Verdict.untested
            : s.after!.ok
            ? Verdict.pass
            : Verdict.fail,
        evidence: shot != null ? ImageEvidence('head-$shot', shot) : stretch(s),
      ),
    );
  }
  if (noPage != null && noPage.code != NoPageCode.aiSkipped) {
    rows.add(VerifyRow(key: 'page', plan: l.wbNoPagePlan, actual: noPageText(l, noPage), verdict: Verdict.unproven));
  }
  // the tests of a conclusion without a change run once, on the current code: the check row says it
  final concluded = r.checks.any((c) => c.key == 'diagnosis_tests');
  for (final x in concluded ? const <RoundTestRun>[] : r.tests) {
    rows.add(
      VerifyRow(
        key: 'test-${x.path}',
        plan: x.path,
        actual: l.rvEvBoth(
          x.after == null ? l.rvEvNotRun : l.rvEvExit(x.after!),
          x.before == null ? l.rvEvNotRun : l.rvEvExit(x.before!),
        ),
        // a repro that passes before the fix proves nothing
        verdict: x.before == null || x.after == null
            ? Verdict.untested
            : x.before != 0 && x.after == 0
            ? Verdict.pass
            : Verdict.fail,
        evidence: const LogEvidence(),
      ),
    );
  }
  for (final c in r.checks.where((x) => !_covered.hasMatch(x.key))) {
    rows.add(
      VerifyRow(
        key: 'check-${c.key}',
        plan: checkLabel(l, c.key),
        actual: _ranOn(c.key, l),
        verdict: c.ok ? Verdict.pass : Verdict.fail,
        evidence: const LogEvidence(),
      ),
    );
  }
  final x = r.retest;
  if (x != null) {
    rows.add(
      VerifyRow(
        key: 'retest',
        plan: l.rvEvRetestPlan,
        actual: switch (x.outcome) {
          Outcome.pending when x.version != null =>
            x.mine ? l.rvEvRetestSentMine(x.version!) : l.rvEvRetestSent(x.version!, x.tester),
          Outcome.pending => x.mine ? l.rvEvRetestWaitMine : l.rvEvRetestWait(x.tester),
          Outcome.passed => x.comment ?? l.rvEvRetestPassedBy(x.tester),
          _ => l.rvEvRetestRejected(x.comment ?? ''),
        },
        verdict: switch (x.outcome) {
          Outcome.pending => Verdict.waiting,
          Outcome.passed => Verdict.pass,
          _ => Verdict.fail,
        },
        evidence: const ReleaseEvidence(),
      ),
    );
  } else if (latest && r.retestPlanned && !shownOnPage(r) && r.repos.isNotEmpty) {
    rows.add(VerifyRow(key: 'retest', plan: l.rvEvRetestPlan, actual: l.rvEvRetestLater, verdict: Verdict.later));
  }
  return rows;
}

class ImagePair {
  ImagePair(this.label);
  final String label;
  RoundImage? before;
  RoundImage? after;
}

/// The same shot before and after the fix, next to each other.
List<ImagePair> imagePairs(List<RoundImage> images, L l) {
  final out = <ImagePair>[];
  for (final x in images) {
    final label = imageLabel(x.name, l);
    final after = x.side == RoundImageSide.after;
    var pair = out.where((p) => p.label == label && (after ? p.after : p.before) == null).firstOrNull;
    if (pair == null) out.add(pair = ImagePair(label));
    if (after) {
      pair.after = x;
    } else {
      pair.before = x;
    }
  }
  return out;
}

enum LogTone { ok, err, run, wait }

LogTone logTone(String status) => switch (status) {
  'done' || 'skipped' || 'skipped_inherited' => LogTone.ok,
  'failed' => LogTone.err,
  'running' => LogTone.run,
  _ => LogTone.wait,
};

/// Which step the log tab opens on: what failed, else what runs, else the last one that ended.
String? openingStep(List<RoundLogStep> steps) {
  List<RoundLogStep> by(LogTone t) => steps.where((s) => logTone(s.status) == t).toList();
  return (by(LogTone.err).firstOrNull ?? by(LogTone.run).firstOrNull ?? by(LogTone.ok).lastOrNull ?? steps.firstOrNull)
      ?.key;
}

/// The round whose result an attempt kept instead of running again.
int? inheritedRound(RoundLogAttempt a) {
  final m = RegExp(r'^round:(\d+)$').firstMatch(a.skipReason ?? '');
  return m == null ? null : int.parse(m[1]!);
}

class LogRow {
  const LogRow(this.no, this.section, this.line, {required this.first});
  final int no;
  final String section;
  final StepLogLine line;

  /// first line of its section
  final bool first;
}

List<LogRow> logRows(List<StepLogSection> sections) {
  var no = 0;
  return [
    for (final s in sections)
      for (final (i, line) in s.lines.indexed) LogRow(++no, s.kind, line, first: i == 0),
  ];
}

/// A long log's part that says what went wrong, as many lines as the dark block shows.
List<({StepLogSection section, List<StepLogLine> lines, int hidden})> keyLines(
  List<StepLogSection> sections, {
  int max = 40,
}) {
  final bad = sections.where((s) => s.ok == false).toList();
  // nothing judged wrong: the end of the last section that says anything
  final withLines = sections.where((s) => s.lines.isNotEmpty).toList();
  final shown = bad.isNotEmpty ? bad : (withLines.isEmpty ? <StepLogSection>[] : [withLines.last]);
  final each = math.max(8, max ~/ math.max(1, shown.length));
  return [
    for (final section in shown)
      () {
        final n = section.lines.length;
        final firstBad = section.lines.indexWhere((x) => x.level == StepLogLineLevel.error);
        final tail = math.max(0, n - each);
        // around the first error when there is one, else the end
        final from = firstBad >= 0 ? math.max(0, math.min(firstBad - 3, tail)) : tail;
        return (section: section, lines: section.lines.sublist(from, math.min(n, from + each)), hidden: tail);
      }(),
  ];
}

/// What a log section is, in words.
String sectionName(String kind, L l) => switch (kind) {
  'prepare' => l.rvLogSectionPrepare,
  'agent' => l.rvLogSectionAgent,
  'model' => l.rvLogSectionModel,
  'base-build' => l.rvLogSectionBaseBuild,
  'base-repro' => l.rvLogSectionBaseRepro,
  'head-repro' => l.rvLogSectionHeadRepro,
  'reverse-repro' => l.rvLogSectionReverseRepro,
  'base-accept' => l.rvLogSectionBaseAccept,
  'head-accept' => l.rvLogSectionHeadAccept,
  'reverse-accept' => l.rvLogSectionReverseAccept,
  'accept-guard' => l.rvLogSectionAcceptGuard,
  'head-build' => l.rvLogSectionHeadBuild,
  'head-typecheck' => l.rvLogSectionHeadTypecheck,
  'head-tests' => l.rvLogSectionHeadTests,
  'head-ratchet' => l.rvLogSectionHeadRatchet,
  'test-guard' => l.rvLogSectionTestGuard,
  'diagnosis-file' => l.rvLogSectionDiagnosisFile,
  'diagnosis-tests' => l.rvLogSectionDiagnosisTests,
  'browser-base' => l.rvLogSectionBrowserBase,
  'browser-head' => l.rvLogSectionBrowserHead,
  'container' => l.rvLogSectionContainer,
  _ => kind,
};

/// A step of the round, by its title or its key.
String stepTitle(L l, String key, String? title) =>
    title ??
    switch (key) {
      'prepare' => l.wbStepPrepare,
      'fix' => l.wbStepFix,
      'verify' => l.wbStepVerify,
      _ => key,
    };

/// An attempt's state, for the attempts before the one shown.
String attemptStatus(L l, RoundLogAttempt a) => switch (a.status) {
  'pending' => l.rvLogStatusPending,
  'running' => l.rvLogStatusRunning,
  'waiting_human' => l.rvLogStatusWaitingHuman,
  'done' => l.rvLogStatusDone,
  'failed' => l.rvLogStatusFailed,
  'skipped' => l.rvLogStatusSkipped,
  'skipped_inherited' => l.rvLogStatusSkippedInherited,
  'cancelled' => l.rvLogStatusCancelled,
  _ => a.status,
};

const _stops = {
  'no_delivery',
  'model_unreachable',
  'timeout',
  'max_requests',
  'engine_crashed',
  'same_call_failed',
  'too_many_blocks',
  'no_model',
  'aborted',
};

String? _known(String e, L l) {
  if (e == 'facts.no_changes' || e.startsWith('delivered without changing any file')) return l.wbReasonNoChanges;
  final head = RegExp(r'^facts\.head_mismatch:(.+)$').firstMatch(e);
  if (head != null) return l.wbReasonHeadMismatch(head[1]!);
  if (e == 'human.no_changes') return l.wbReasonHumanNoChanges;
  final moved = RegExp(r'^human\.head_moved:(.+)$').firstMatch(e);
  if (moved != null) return l.wbReasonHumanHeadMoved(moved[1]!);
  if (e == 'gate.touched_existing_tests') return l.wbReasonTouchedTests;
  final weak = RegExp(r'^gate\.weakened_tests: (.+)$').firstMatch(e);
  if (weak != null) {
    return l.wbReasonWeakenedTests(
      weak[1]!
          .split(', ')
          .map((x) {
            final m = RegExp(r'^([a-z]+) (.+)$').firstMatch(x);
            if (m == null) return x;
            final by = switch (m[1]) {
              'deleted' => l.wbWeakenedDeleted,
              'skipped' => l.wbWeakenedSkipped,
              'cases' => l.wbWeakenedCases,
              'assertions' => l.wbWeakenedAssertions,
              'looser' => l.wbWeakenedLooser,
              _ => m[1]!,
            };
            return '${m[2]} $by';
          })
          .join(l.rvLogSep),
    );
  }
  if (e == 'round.stopped') return l.wbReasonRoundStopped;
  if (e == 'executor_lost') return l.wbReasonExecutorLost;
  // the plugin's own reason is a code the phone has no words for: the log has the rest
  if (RegExp(r'^plugin_refused:[a-z_.]+$').hasMatch(e)) return l.wbReasonOther;
  final plugin = RegExp(r'^plugin_(off|busy|silent|unsure|args):(.+)$').firstMatch(e);
  if (plugin != null) {
    final name = plugin[2]!;
    return switch (plugin[1]) {
      'off' => l.wbReasonPluginOff(name),
      'busy' => l.wbReasonPluginBusy(name),
      'silent' => l.wbReasonPluginSilent(name),
      'args' => l.wbReasonPluginArgs(name),
      _ => l.wbReasonPluginUnsure(name),
    };
  }
  if (e.startsWith('workspace_lost')) return l.wbReasonWorkspaceLost;
  if (e.startsWith('replay failed: container error')) return l.wbReasonContainer;
  if (e == 'interrupted') return l.wbReasonInterrupted;
  final missing = e.startsWith('stopped: missing ') ? missingOf(e) : null;
  if (missing != null) return l.wbReasonStopMissing(missing);
  final stop = RegExp(r'^stopped: ([a-z_]+)').firstMatch(e);
  if (stop != null && _stops.contains(stop[1])) {
    return switch (stop[1]) {
      'no_delivery' => l.wbReasonStopNoDelivery,
      'model_unreachable' => l.wbReasonStopModelUnreachable,
      'timeout' => l.wbReasonStopTimeout,
      'max_requests' => l.wbReasonStopMaxRequests,
      'engine_crashed' => l.wbReasonStopEngineCrashed,
      'same_call_failed' => l.wbReasonStopSameCallFailed,
      'too_many_blocks' => l.wbReasonStopTooManyBlocks,
      'no_model' => l.wbReasonStopNoModel,
      _ => l.wbReasonStopAborted,
    };
  }
  if (e.startsWith('model proxy not reachable')) return l.wbReasonNoModel;
  if (e.startsWith('diagnosis contradicted')) return l.wbReasonDiagnosisContradicted;
  if (e.startsWith('diagnosis with code changes')) return l.wbReasonDiagnosisWithChanges;
  final build = RegExp(r'^build failed: ([^\n]+)').firstMatch(e);
  if (build != null) return l.wbReasonBuildFailed(build[1]!);
  return null;
}

final _phase = RegExp(r'^((?:base|head)-(?:build|repro|typecheck|tests|ratchet))-(.+)$');

/// What a failed step reports, in words: the replay lists the checks that did not hold.
String reasonText(String error, L l) {
  final known = _known(error, l);
  if (known != null) return known;
  final files = RegExp(r'^stopped for people: (\d+) files changed, at most (\d+)').firstMatch(error);
  if (files != null) return l.rvLogTooManyFiles(files[2]!, files[1]!) /* max, n */;
  final people = RegExp(r'^stopped for people: ([\s\S]+)').firstMatch(error);
  if (people != null) return l.rvLogAskedPeople(people[1]!);
  final m = RegExp(r'^replay failed: ([^\n]+)').firstMatch(error);
  if (m == null) return error;
  final names = m[1]!.split(', ').map((k) {
    final p = _phase.firstMatch(k);
    if (p != null) return '${sectionName(p[1]!, l)} · ${p[2]}';
    return k == 'container error' ? l.rvLogSectionContainer : checkLabel(l, k);
  });
  return l.rvLogNotPassed(names.join(l.rvLogSep));
}

/// A part of the fixed file: its top (no name), then each declaration (diff-map.ts fileSymbols).
class FileSymbol {
  const FileSymbol(this.name, this.from, this.to, this.added);
  final String? name;
  final int from;
  final int to;
  final int added;
}

final _decl = RegExp(
  r'^(?:export\s+)?(?:default\s+)?(?:declare\s+)?(?:abstract\s+)?(?:async\s+)?(function\*?|class|interface|type|enum|const|let|var|def|func)\s+([\w$]+)',
);

/// Top-level declarations of the fixed file, by line; one-line constants are not worth an entry.
List<FileSymbol> fileSymbols(List<DiffLine> lines) {
  final now = lines.where((x) => x.newNo != null).toList();
  final last = now.lastOrNull?.newNo ?? 0;
  final starts = <(String, int, bool)>[];
  for (final x in now) {
    final m = _decl.firstMatch(x.text);
    if (m != null) starts.add((m[2]!, x.newNo!, RegExp(r'^(const|let|var|type)$').hasMatch(m[1]!)));
  }
  final spans = [
    for (final (i, s) in starts.indexed)
      (name: s.$1, at: s.$2, variable: s.$3, to: (i + 1 < starts.length ? starts[i + 1].$2 : last + 1) - 1),
  ].where((s) => !s.variable || s.to - s.at >= 2).toList();
  int added(int from, int to) => now.where((x) => x.kind == LineKind.add && x.newNo! >= from && x.newNo! <= to).length;
  final head = (spans.firstOrNull?.at ?? last + 1) - 1;
  return [
    if (head > 0) FileSymbol(null, 1, head, added(1, head)),
    for (final s in spans) FileSymbol(s.name, s.at, s.to, added(s.at, s.to)),
  ];
}

/// Nobody knows whether the plugin did it (round-reason.ts pluginUnsure).
bool pluginUnsure(String? e) => RegExp(r'(^|: )plugin_unsure:').hasMatch(e ?? '');
