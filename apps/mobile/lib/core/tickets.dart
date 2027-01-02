// The caller's tickets as a plain list: what the release, routine and triage pages look a ticket up in, and what was done
// last night. The task list itself (groups, second lines) is the server's (core/work.dart).
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../api/export.dart';
import '../l10n/app_localizations.dart';
import 'local_store.dart';
import 'session.dart';

enum RowTone { red, orange, blue, teal, gray, green }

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

/// Keeps the list, and drops the kept details of tickets no longer in it (closed for good, moved out of the
/// caller's projects, or no longer theirs to see).
Future<void> keepTickets(LocalStore kept, String ws, List<TicketSummary> items) async {
  await kept.write(ws, 'tickets', items);
  final ids = {for (final x in items) 'ticket/${x.id}'};
  for (final k in await kept.keys(ws, 'ticket/')) {
    if (!ids.contains(k)) await kept.remove(ws, k);
  }
}
