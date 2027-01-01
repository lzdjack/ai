// The home list: 「我的」 tickets grouped by what waits on whom — the same rules as the PC list
// (packages/workbench-ui/src/ticket-map.ts `groupTickets`, 01 §3.3), each ticket in exactly one group.
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../api/export.dart';
import '../l10n/app_localizations.dart';
import 'local_store.dart';
import 'request.dart' show progressText;
import 'session.dart';

enum TicketGroup { needAction, waitingYou, botAsking, botFixing, queued, releasing, platformConfirm, done }

/// 页面配置里的编号；`waiting_others` 只在电脑的「全部」里有
const _groupOf = {
  'need_action': TicketGroup.needAction,
  'waiting_you': TicketGroup.waitingYou,
  'bot_asking': TicketGroup.botAsking,
  'bot_fixing': TicketGroup.botFixing,
  'queued': TicketGroup.queued,
  'releasing': TicketGroup.releasing,
  'platform_confirm': TicketGroup.platformConfirm,
  'done': TicketGroup.done,
};

enum RowTone { red, orange, blue, teal, gray, green }

typedef RowField = ItemFields3;

class TicketRow {
  const TicketRow({
    required this.id,
    required this.title,
    this.request = false,
    required this.reporter,
    required this.tone,
    required this.note,
    this.noteTone,
    required this.time,
    this.no = '',
    this.kind,
    this.fields = const [],
  });

  /// 单号；[note] 里已经有
  final String no;

  /// 哪一种；还没变成工单的是空的
  final String? kind;

  /// 这一种的页面放着的那几个字段，没填的不在里面
  final List<RowField> fields;
  final String id;
  final String title;

  /// a report without a ticket yet: it opens its own page
  final bool request;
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
    TicketSummaryStatus.inReview => x.isAssignee ? l.wbStatusInReview : l.wbStatusInReviewOther,
    TicketSummaryStatus.fixing => l.wbStatusFixing(r),
    TicketSummaryStatus.pending => l.wbStatusPending,
    TicketSummaryStatus.rework => l.wbStatusRework(r),
    TicketSummaryStatus.approved => l.wbStatusApproved(r),
    _ => l.wbStatusDone,
  };
}

/// 停下了 (ticket-map.ts groupTickets `halted`).
bool haltedRow(TicketSummary x) =>
    ((x.questionOpen || x.noCredit) && x.status == TicketSummaryStatus.fixing) ||
    (x.missing != null && x.status == TicketSummaryStatus.needsHelp);

typedef LastNight = ({List<TicketSummary> fixed, List<TicketSummary> stopped, DateTime at});

/// What was done since last evening and still waits for the caller (01 §10.22 手机): fixed between 18:00 the day
/// before and 8:00 today and not only begun this morning (after 6:00), or stopped since; null: nothing.
LastNight? lastNight(List<TicketSummary> items, DateTime now) {
  final day = DateTime(now.year, now.month, now.day);
  final (from, to) = (day.subtract(const Duration(hours: 6)), day.add(const Duration(hours: 8)));
  bool within(DateTime at) => !at.isBefore(from) && at.isBefore(to);
  final mine = items.where((x) => x.isAssignee);
  final fixed = [
    for (final x in mine)
      if (x.finished != null &&
          within(x.finished!.at.toLocal()) &&
          x.finished!.startedAt.toLocal().isBefore(day.add(const Duration(hours: 6))))
        x,
  ];
  final stopped = [
    for (final x in mine)
      if (haltedRow(x) && within(DateTime.parse(x.updatedAt).toLocal())) x,
  ];
  if (fixed.isEmpty && stopped.isEmpty) return null;
  final times = [
    for (final x in fixed) x.finished!.at.toLocal(),
    for (final x in stopped) DateTime.parse(x.updatedAt).toLocal(),
  ];
  return (fixed: fixed, stopped: stopped, at: times.reduce((a, b) => a.isAfter(b) ? a : b));
}

/// Reports without a ticket yet, for [me], with the names of who wrote them.
typedef OpenReports = ({List<RequestView> items, String me, Map<String, String> names});

/// nothing for the caller to do: it is looked for, or someone else looks into it
bool _going(RequestView x) => x.status == RequestViewStatus.finding || x.progress != null;

String _reportNote(L l, RequestView x, OpenReports r) {
  if (x.progress != null) return progressText(l, x);
  if (x.status == RequestViewStatus.finding) {
    return x.looking?.forValue == RequestLookingFor.same ? l.sameFinding : l.requestRowFinding;
  }
  if (x.reason == RequestViewReason.handedOver && x.createdBy != null) {
    return l.requestRowAsked(r.names[x.createdBy] ?? '');
  }
  if (x.can.attach) return l.requestRowAttach;
  if (x.attach?.state == RequestAttachState.noBuild) return l.requestRowNoBuild;
  return const {RequestViewReason.quota, RequestViewReason.usedUp, RequestViewReason.noModel}.contains(x.reason)
      ? l.requestRowPick
      : l.requestRowWaiting;
}

/// its fix is on its way: 「先按考勤修了」 is worth saying
const _guessed = {TicketSummaryStatus.pending, TicketSummaryStatus.fixing};

/// what its release waits on the caller for, as the computer's list says it (`wb.waiting.*`)
String _waiting(L l, TicketSummaryWaitingOnMe x) => switch (x) {
  TicketSummaryWaitingOnMe.testRequest => l.wbWaitingTestRequest,
  TicketSummaryWaitingOnMe.mergeReview => l.wbWaitingMergeReview,
  TicketSummaryWaitingOnMe.retest => l.wbWaitingRetest,
  TicketSummaryWaitingOnMe.mainRequest => l.wbWaitingMainRequest,
  TicketSummaryWaitingOnMe.approval => l.wbWaitingApproval,
  TicketSummaryWaitingOnMe.prodRequest => l.wbWaitingProdRequest,
  TicketSummaryWaitingOnMe.$unknown => l.wbGroupWaitingYou,
};

Map<TicketGroup, List<TicketRow>> groupTickets(
  List<TicketSummary> items,
  L l,
  DateTime now, {
  OpenReports reports = (items: const [], me: '', names: const {}),

  /// 分的组的先后，照页面配置
  List<ItemPageListGroups> order = const [],
}) {
  final by = <TicketGroup, List<TicketRow>>{};
  // 「我的」: assigned to me, a delivery step waits on me, waiting on me to supply info, or nobody fixes yet
  for (final x in items.where(
    (x) =>
        // said by them too, whoever's ticket it is
        (x.isAssignee || x.waitingOnMe != null || x.missingFixer || x.waitingReporterMe == true || x.saidByMe) &&
        x.phase != TicketSummaryPhase.done,
  )) {
    final nofixer = x.missingFixer;
    final waitReporterMe = x.waitingReporterMe == true;
    final waitReporter = x.waitingReporter == true;
    // it really stopped: only a person has what is missing (06 §16.20.1 U10)
    final asking = haltedRow(x);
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
    final guessed = !human && !asking && _guessed.contains(x.status) ? x.guessedPlace : null;
    final note = nofixer
        ? (suggested != null && suggested.isNotEmpty
              ? '$no · ${l.wbListWaitingOwnerSuggested(suggested)}'
              : l.wbListNofixer)
        : waitReporterMe
        ? '$no · ${l.wbListWaitingReporterMe}'
        : waiting
        ? '$no · ${_waiting(l, x.waitingOnMe!)}'
        : asking
        ? (x.missing == null
              ? '$no · ${x.noCredit ? l.wbListNoCredit : l.wbListTaskAsking}'
              : l.wbListMissing(x.missing!))
        : waitReporter
        ? '$no · ${l.wbListWaitingReporter}'
        : guessed != null
        ? '$no · ${l.requestRowGuessed(guessed)}'
        : x.prodRolledBack
        ? '$no · ${l.wbListProdRolledBack(_status(l, x))}'
        : '$no · ${_status(l, x, human: human)}';
    by
        .putIfAbsent(key, () => [])
        .add(
          TicketRow(
            id: x.id,
            title: x.title,
            reporter: reporter,
            tone: nofixer
                ? RowTone.red
                : waiting || asking || waitReporterMe
                ? RowTone.orange
                : human
                ? RowTone.blue
                : guessed != null
                ? RowTone.teal
                : (_tone[x.status] ?? RowTone.gray),
            note: x.people > 1 ? '$note · ${l.sameRowPeople(x.people)}' : note,
            noteTone: asking || waitReporterMe || waitReporter
                ? RowTone.orange
                : (x.status == TicketSummaryStatus.needsHelp || nofixer ? RowTone.red : null),
            time: shortTime(x.updatedAt, l, now),
            no: x.no,
            kind: x.kind,
            fields: x.itemFields,
          ),
        );
  }
  // one that was collected has nobody else to wait on, like a ticket with no fixer
  final asked = reports.items.where(
    (x) => x.createdBy == null || x.createdBy == reports.me || x.handedTo?.userId == reports.me,
  );
  for (final key in [TicketGroup.waitingYou, TicketGroup.botFixing]) {
    final rows = [
      for (final x in asked)
        if (_going(x) == (key == TicketGroup.botFixing))
          TicketRow(
            id: x.id,
            title: x.title,
            request: true,
            reporter: reports.names[x.createdBy] ?? x.title,
            tone: _going(x) ? RowTone.teal : RowTone.orange,
            note: _reportNote(l, x, reports),
            noteTone: _going(x) ? null : RowTone.orange,
            time: shortTime(x.createdAt, l, now),
          ),
    ];
    if (rows.isNotEmpty) by[key] = [...rows, ...?by[key]];
  }
  return {
    // 配置里写的在前，漏写的跟在后面：不会有事项看不到
    for (final g in {for (final x in order) ?_groupOf[x.json], ...TicketGroup.values})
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
