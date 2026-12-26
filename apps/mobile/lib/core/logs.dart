// What the AI searched for in the servers' logs (06 §16.23, 01 §10.25, 定稿图 `移动端-工单-查了服务器日志`): the lookups of a
// ticket, where each belongs in its rounds, and how one is said. The words are the computer's (`logs.look.*`).
import 'dart:async';

import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../api/export.dart';
import '../l10n/app_localizations.dart';
import 'market.dart' show seenAt;
import 'session.dart';
import 'ticket.dart';

/// A lookup changes nothing of its ticket, so nothing says there is a new one: asked again while the AI is at it.
const _lookingPoll = Duration(seconds: 30);

/// Every lookup of a ticket, the first one first.
final ticketLookupsProvider = AsyncNotifierProvider.autoDispose.family<TicketLookups, List<LogLookup>, String>(
  TicketLookups.new,
);

class TicketLookups extends AsyncNotifier<List<LogLookup>> {
  TicketLookups(this.id);
  final String id;

  @override
  Future<List<LogLookup>> build() async {
    final ws = ref.watch(authProvider.select((a) => a.workspaceId));
    if (ws == null) return const [];
    Timer? again;
    ref.onDispose(() => again?.cancel());
    // a step done, a delivery, a new round
    ref.listen(ticketProvider(id).select((v) => v.value), (was, now) {
      if (was != null && now != null) ref.invalidateSelf(asReload: true);
    });
    final api = ref.read(apiProvider).tickets;
    final all = <LogLookup>[];
    try {
      String? cursor;
      do {
        final page = await api.getWorkspacesTicketsByTidLogLookups(ws: ws, tid: id, limit: 100, cursor: cursor);
        all.addAll(page.items);
        cursor = page.nextCursor;
      } while (cursor != null);
    } on Object catch (e) {
      throw ApiFailure.from(e);
    } finally {
      if (ref.mounted && ref.read(ticketProvider(id)).value?.status == TicketDetailStatus.fixing) {
        again = Timer(_lookingPoll, () => ref.invalidateSelf(asReload: true));
      }
    }
    return all.reversed.toList();
  }
}

/// 看原文: what the AI was given that time, the earliest first.
final lookupEntriesProvider = FutureProvider.autoDispose.family<List<LogEntry>, String>((ref, id) async {
  final ws = ref.watch(authProvider.select((a) => a.workspaceId));
  if (ws == null) throw ApiFailure('auth.signed_out', '');
  try {
    final r = await ref.read(apiProvider).logLookups.getWorkspacesLogLookupsByIdEntries(ws: ws, id: id);
    return r.items.reversed.toList();
  } on Object catch (e) {
    throw ApiFailure.from(e);
  }
});

/// Whether only the managers of the ticket's project may read what was found.
final onlyManagersReadProvider = FutureProvider.autoDispose.family<bool, String>((ref, ticket) async {
  final ws = ref.watch(authProvider.select((a) => a.workspaceId));
  final project = await ref.watch(ticketProvider(ticket).selectAsync((d) => d.projectId));
  if (ws == null) return false;
  final r = await ref.read(apiProvider).projects.getWorkspacesProjectsByIdLogSources(ws: ws, id: project);
  return r.settings.rawViewers == LogSettingsRawViewers.managers;
});

/// It got to read the log, whatever it found there.
bool lookupRead(LogLookup x) => x.outcome == LogLookupOutcome.found || x.outcome == LogLookupOutcome.none;

/// Something was found, and the caller may not see it.
bool lookupHidden(LogLookup x) => x.outcome == LogLookupOutcome.found && !x.canSeeRaw;

/// Why it could not be read.
String lookupWhy(L l, LogLookup x) {
  final place = x.placeName ?? x.sourceName;
  return switch (x.outcome) {
    LogLookupOutcome.offline => l.logsLookWhyOffline(place),
    LogLookupOutcome.timeout => l.logsLookWhyTimeout(place),
    LogLookupOutcome.notAllowed => l.logsLookWhyNotAllowed(place),
    _ => l.logsLookWhyFailed(place),
  };
}

/// What came of it, in a few words.
String lookupResult(L l, LogLookup x) => switch (x.outcome) {
  LogLookupOutcome.found => x.truncated ? l.logsLookRecent(x.found) : l.logsLookFound(x.found),
  // the time or the size ran out before the end: not the same as 没找到
  LogLookupOutcome.none => x.truncated ? l.logsLookNonePartial : l.logsLookNone,
  _ => l.logsLookFailed(lookupWhy(l, x)),
};

String _two(int n) => n.toString().padLeft(2, '0');

/// 「考勤接口 · 测试环境 · 今天 13:50～14:10」
String lookupWhere(L l, LogLookup x) {
  final from = x.timeFrom == null ? null : DateTime.parse(x.timeFrom!).toLocal();
  final to = x.timeTo == null ? null : DateTime.parse(x.timeTo!).toLocal();
  final sameDay = from != null && to != null && from.year == to.year && from.month == to.month && from.day == to.day;
  final span = [
    if (from != null) seenAt(from, l),
    if (to != null) sameDay ? '${_two(to.hour)}:${_two(to.minute)}' : seenAt(to, l),
  ];
  return [
    x.sourceName,
    x.environmentName,
    if (span.isNotEmpty) '${from == null ? '～' : ''}${span.join('～')}${to == null ? '～' : ''}',
  ].join(' · ');
}

/// The round it was made in: the last one that had started by then.
int lookupRound(TicketDetail d, LogLookup x) {
  final at = DateTime.parse(x.at);
  final i = d.rounds.lastIndexWhere((r) => !DateTime.parse(r.startedAt).isAfter(at));
  return i < 0 ? 0 : i;
}

/// The last lookup of a round that never got to read a log; null: it did once, or never tried.
LogLookup? lookupNotSeen(TicketDetail d, TicketRound r, List<LogLookup> all) {
  final i = d.rounds.indexOf(r);
  final its = all.where((x) => lookupRound(d, x) == i).toList();
  return its.any(lookupRead) ? null : its.lastOrNull;
}

final _stamp = RegExp(
  r'^\[?(?:\d{4}-\d{2}-\d{2}[T ])?\d{2}:\d{2}:\d{2}(?:[.,]\d+)?(?: ?(?:Z|[+-]\d{2}:?\d{2}))?\]?\s+',
);
final _level = RegExp(r'\b(?:ERROR|FATAL|SEVERE|CRITICAL|WARN|WARNING)\b');

/// One record as the sheet shows it: when, then its words with the level apart (empty when it names none).
({String at, String before, String level, bool bad, String after}) entryParts(LogEntry e, LogLookup x) {
  var text = e.text;
  var at = '';
  if (e.at != null) {
    // its own time is said once, in the reader's time zone
    text = text.replaceFirst(_stamp, '');
    final t = DateTime.parse(e.at!).toLocal();
    final day = DateTime.parse(x.timeFrom ?? x.at).toLocal();
    at = '${_two(t.hour)}:${_two(t.minute)}:${_two(t.second)}';
    if (t.day != day.day || t.month != day.month || t.year != day.year) at = '${_two(t.month)}-${_two(t.day)} $at';
  }
  // the lines of a stack: no room for their indent
  text = text.replaceAll(RegExp(r'^\s+(?=at )', multiLine: true), '').trim();
  final m = _level.firstMatch(text.split('\n').first);
  if (m == null) return (at: at, before: text, level: '', bad: false, after: '');
  return (
    at: at,
    before: text.substring(0, m.start),
    level: m[0]!,
    bad: !m[0]!.startsWith('WARN'),
    after: text.substring(m.end),
  );
}
