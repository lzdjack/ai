// The home list: 「我的」 tickets grouped by what waits on whom — the same rules as the PC list
// (packages/workbench-ui/src/ticket-map.ts `groupTickets`, 01 §3.3), each ticket in exactly one group.
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../api/export.dart';
import '../l10n/app_localizations.dart';
import 'local_store.dart';
import 'session.dart';

enum TicketGroup { needAction, waitingYou, botAsking, botFixing, queued, releasing, platformConfirm, done }

enum RowTone { red, orange, blue, teal, gray, green }

class TicketRow {
  const TicketRow({
    required this.ticket,
    required this.reporter,
    required this.tone,
    required this.note,
    this.noteTone,
    required this.time,
  });
  final TicketSummary ticket;
  final String reporter;
  final RowTone tone;
  final String note;
  final RowTone? noteTone;
  final String time;
}

const _byStatus = {
  TicketSummaryStatus.needsHelp: TicketGroup.needAction,
  TicketSummaryStatus.inReview: TicketGroup.waitingYou,
  TicketSummaryStatus.fixing: TicketGroup.botFixing,
  TicketSummaryStatus.pending: TicketGroup.queued,
  TicketSummaryStatus.rework: TicketGroup.queued,
  TicketSummaryStatus.approved: TicketGroup.releasing,
  TicketSummaryStatus.done: TicketGroup.done,
};

const _tone = {
  TicketSummaryStatus.needsHelp: RowTone.red,
  TicketSummaryStatus.inReview: RowTone.blue,
  TicketSummaryStatus.fixing: RowTone.teal,
  TicketSummaryStatus.pending: RowTone.gray,
  TicketSummaryStatus.rework: RowTone.gray,
  TicketSummaryStatus.approved: RowTone.green,
  TicketSummaryStatus.done: RowTone.green,
};

String groupTitle(L l, TicketGroup g) => switch (g) {
  TicketGroup.needAction => l.wbGroupNeedAction,
  TicketGroup.waitingYou => l.wbGroupWaitingYou,
  TicketGroup.botAsking => l.wbGroupBotAsking,
  TicketGroup.botFixing => l.wbGroupBotFixing,
  TicketGroup.queued => l.wbGroupQueued,
  TicketGroup.releasing => l.wbGroupReleasing,
  TicketGroup.platformConfirm => l.wbGroupPlatformConfirm,
  TicketGroup.done => l.wbGroupDone,
};

/// 14:05 today, 昨天 14:05, or 11-26
String shortTime(String iso, L l, DateTime now) {
  final d = DateTime.parse(iso).toLocal();
  String two(int n) => n.toString().padLeft(2, '0');
  final hm = '${two(d.hour)}:${two(d.minute)}';
  final days = DateTime(now.year, now.month, now.day).difference(DateTime(d.year, d.month, d.day)).inDays;
  if (days == 0) return hm;
  if (days == 1) return l.wbTimeYesterday(hm);
  return '${two(d.month)}-${two(d.day)}';
}

String _status(L l, TicketSummary x, {bool human = false}) {
  final r = x.currentRound;
  if (human) return l.wbStatusHuman(r);
  return switch (x.status) {
    TicketSummaryStatus.needsHelp => l.wbStatusNeedsHelp(r),
    TicketSummaryStatus.inReview => l.wbStatusInReview(r),
    TicketSummaryStatus.fixing => l.wbStatusFixing(r),
    TicketSummaryStatus.pending => l.wbStatusPending,
    TicketSummaryStatus.rework => l.wbStatusRework(r),
    TicketSummaryStatus.approved => l.wbStatusApproved(r),
    _ => l.wbStatusDone,
  };
}

Map<TicketGroup, List<TicketRow>> groupTickets(List<TicketSummary> items, L l, DateTime now) {
  final by = <TicketGroup, List<TicketRow>>{};
  // 「我的」: assigned to me, a delivery step waits on me, waiting on me to supply info, or nobody fixes yet
  for (final x in items.where(
    (x) =>
        (x.isAssignee || x.waitingOnMe != null || x.missingFixer || x.waitingReporterMe == true) &&
        x.status != TicketSummaryStatus.done,
  )) {
    final nofixer = x.missingFixer;
    final waitReporterMe = x.waitingReporterMe == true;
    final waitReporter = x.waitingReporter == true;
    // the task doing the AI step asks its owner while the round runs on
    final asking = x.questionOpen && x.status == TicketSummaryStatus.fixing;
    final confirm = x.status == TicketSummaryStatus.approved && x.platformPending;
    final human = x.status == TicketSummaryStatus.fixing && x.executor == RoundExecutor.human;
    final waiting = x.waitingOnMe != null;
    final key = nofixer
        ? TicketGroup.needAction
        : waiting || human || waitReporterMe
        ? TicketGroup.waitingYou
        : asking
        ? TicketGroup.botAsking
        : confirm
        ? TicketGroup.platformConfirm
        : (_byStatus[x.status] ?? TicketGroup.queued);
    final no = x.source?.externalKey ?? x.no;
    final reporter = x.reporterName ?? no;
    final suggested = x.triageSuggestedAssignee?.trim();
    final note = nofixer
        ? (suggested != null && suggested.isNotEmpty
              ? '$no · ${l.wbListWaitingOwnerSuggested(suggested)}'
              : l.wbListNofixer)
        : waitReporterMe
        ? '$no · ${l.wbListWaitingReporterMe}'
        : waiting
        ? '$no · ${x.waitingOnMe == TicketSummaryWaitingOnMe.retest ? l.wbWaitingRetest : l.wbWaitingMergeReview}'
        : asking
        ? '$no · ${l.wbListTaskAsking}'
        : waitReporter
        ? '$no · ${l.wbListWaitingReporter}'
        : x.prodRolledBack
        ? '$no · ${l.wbListProdRolledBack(_status(l, x))}'
        : '$no · ${_status(l, x, human: human)}';
    by
        .putIfAbsent(key, () => [])
        .add(
          TicketRow(
            ticket: x,
            reporter: reporter,
            tone: nofixer
                ? RowTone.red
                : waiting || asking || waitReporterMe
                ? RowTone.orange
                : human
                ? RowTone.blue
                : (_tone[x.status] ?? RowTone.gray),
            note: note,
            noteTone: asking || waitReporterMe || waitReporter
                ? RowTone.orange
                : (x.status == TicketSummaryStatus.needsHelp || nofixer ? RowTone.red : null),
            time: shortTime(x.updatedAt, l, now),
          ),
        );
  }
  return {
    for (final g in TicketGroup.values)
      if (by.containsKey(g)) g: by[g]!,
  };
}

/// The current workspace's tickets; read again when the workspace changes, on pull-down, and when the change
/// stream says a ticket changed (core/live.dart). Without network, the list the phone last read (07 M3h).
final ticketsProvider = AsyncNotifierProvider<TicketsNotifier, List<TicketSummary>>(TicketsNotifier.new);

/// When the list on screen was read from the server (from the phone's copy, when it was kept): what 没联网 says
/// (没联网 · 显示的是 10:32 同步的工单).
final ticketsReadAtProvider = NotifierProvider<ReadAtNotifier, DateTime?>(ReadAtNotifier.new);

class ReadAtNotifier extends Notifier<DateTime?> {
  @override
  DateTime? build() => null;
  void set(DateTime? at) => state = at;
}

class TicketsNotifier extends AsyncNotifier<List<TicketSummary>> {
  @override
  Future<List<TicketSummary>> build() async {
    final ws = ref.watch(authProvider.select((a) => a.workspaceId));
    if (ws == null) return const [];
    final api = ref.read(apiProvider);
    final kept = ref.read(localStoreProvider);
    final at = ref.read(ticketsReadAtProvider.notifier);
    try {
      final items = (await api.tickets.getWorkspacesTickets(ws: ws)).items;
      at.set(DateTime.now());
      await keepTickets(kept, ws, items);
      return items;
    } on Object catch (e) {
      final f = ApiFailure.from(e);
      final k = f.offline ? await kept.read(ws, 'tickets') : null;
      if (k == null) throw f;
      at.set(k.at);
      return [for (final x in k.body! as List) TicketSummary.fromJson(x as Map<String, Object?>)];
    }
  }

  /// Pull-down: the list stays on screen while it is read again.
  Future<void> reload() async {
    ref.invalidateSelf(asReload: true);
    try {
      await future;
    } on ApiFailure {
      // shown from the provider's error
    }
  }
}

/// Tickets whose next step waits on me: the 工单 tab's badge, as on PC's Dock.
final waitingCountProvider = Provider<int>(
  (ref) => (ref.watch(ticketsProvider).value ?? const <TicketSummary>[])
      .where(
        (x) =>
            (x.isAssignee && (x.status == TicketSummaryStatus.inReview || x.status == TicketSummaryStatus.needsHelp)) ||
            x.waitingOnMe != null,
      )
      .length,
);

/// Keeps the list, and drops the kept details of tickets no longer in it (closed for good, moved out of the
/// caller's projects, or no longer theirs to see).
Future<void> keepTickets(LocalStore kept, String ws, List<TicketSummary> items) async {
  await kept.write(ws, 'tickets', items);
  final ids = {for (final x in items) 'ticket/${x.id}'};
  for (final k in await kept.keys(ws, 'ticket/')) {
    if (!ids.contains(k)) await kept.remove(ws, k);
  }
}
