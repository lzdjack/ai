// AI 同事 on the phone (06 §16.9, 定稿图 `移动端` screen 1 and `移动端-AI同事-话题与任务`): the same sessions as the
// computer. Ported from packages/workbench-ui/src/ai-data.ts; where the two differ, the computer is right.
//   - A session is read once, then watched on the change stream's socket (core/live.dart): its items, the turn as
//     it stands and the cards waiting come as session events; the part being written comes as deltas.
//   - The server replaces what a connection watches on every `ai.watch`, so `AiWire` always says every session open
//     on the phone (the main conversation, a topic, a ticket's work-item topic) in one message.
//   - Every command carries the phone's own id; a receipt that did not take it says why ([AiRefused]).
import 'dart:async';
import 'dart:convert';
import 'dart:math' as math;

import 'package:flutter/foundation.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../api/export.dart';
import '../l10n/app_localizations.dart';
import 'logs.dart' show lookupHidden;
import 'push.dart' show newUuid;
import 'secret_mask.dart';
import 'session.dart';
import 'tickets.dart' show shortTime;

/// A command the server did not take: the receipt's reason (`turn_changed`, `already_read`, …) or `rejected`.
class AiRefused implements Exception {
  AiRefused(this.reason);
  final String reason;
}

/// One session open on the phone, as the wire sees it.
abstract interface class AiWatcher {
  String get sessionId;

  /// where to go on from (null until it was read)
  Map<String, Object?>? get position;

  /// the socket is (again) open: read again, then say where to go on from
  void reconnected();

  /// an `ai.ev`, `ai.delta`, `ai.snapshot` or `ai.resync` of this session
  void on(String op, Map<String, Object?> d);
}

/// The sessions watched on the change stream's socket (core/live.dart calls [hello], [message], [lost]).
final aiWireProvider = Provider<AiWire>(AiWire.new);

class AiWire {
  AiWire(this._ref);
  final Ref _ref;
  void Function(Object? m)? _send;
  final _watchers = <AiWatcher>{};

  /// Told to the server once it has been read (it has no place to go on from before): see [AiSessionNotifier._load].
  void add(AiWatcher w) => _watchers.add(w);

  /// Called as a session closes: the others are told after that, outside its disposal (they are providers too).
  void remove(AiWatcher w) {
    if (_watchers.remove(w)) scheduleMicrotask(push);
  }

  /// Says every session open on the phone; dropped while offline, the next [hello] says it again.
  void push() {
    _send?.call({
      'op': 'ai.watch',
      'sessions': [for (final w in _watchers) ?w.position],
    });
  }

  void hello(void Function(Object? m) send) {
    _send = send;
    // the list may have changed meanwhile
    _ref.invalidate(aiSessionsProvider);
    _ref.invalidate(aiFeedProvider);
    for (final w in [..._watchers]) {
      w.reconnected();
    }
    push();
  }

  void lost() => _send = null;

  void message(String op, Map<String, Object?> d) {
    // the caller's sessions or feed changed: made, removed, started or finished answering
    if (op == 'ai.user') {
      _ref.invalidate(aiSessionsProvider);
      _ref.invalidate(aiFeedProvider);
      return;
    }
    final id = d['session_id'];
    for (final w in [..._watchers]) {
      if (w.sessionId == id) w.on(op, d);
    }
  }
}

/// The part being written; not [live] when it may have been cut off and is being tried again.
@immutable
class AiStreaming {
  const AiStreaming({
    required this.turn,
    required this.attempt,
    required this.epoch,
    required this.text,
    required this.live,
  });
  final int turn;
  final int attempt;
  final int epoch;
  final String text;
  final bool live;
}

/// Words just sent that are not in the session yet.
@immutable
class AiSent {
  const AiSent(this.clientMsgId, this.text, this.users);
  final String clientMsgId;
  final String text;

  /// how many of the user's words the session held when they were sent: one more means they arrived
  final int users;
}

const _keep = Object();

@immutable
class AiSessionView {
  const AiSessionView({this.detail, this.failed = false, this.streaming, this.sent = const [], this.line, this.late});
  final AiSessionDetail? detail;

  /// the session could not be read
  final bool failed;
  final AiStreaming? streaming;
  final List<AiSent> sent;

  /// not its turn yet: how many are ahead and about how many seconds (docs/10 §12.8)
  final Line? line;

  /// 点晚了的卡：别人先点了，是谁。卡收成一行以后还说着，AI 又开始做事时去掉
  final String? late;

  AiSessionView copy({
    Object? detail = _keep,
    bool? failed,
    Object? streaming = _keep,
    List<AiSent>? sent,
    Object? line = _keep,
    Object? late = _keep,
  }) => AiSessionView(
    detail: identical(detail, _keep) ? this.detail : detail as AiSessionDetail?,
    failed: failed ?? this.failed,
    streaming: identical(streaming, _keep) ? this.streaming : streaming as AiStreaming?,
    sent: sent ?? this.sent,
    line: identical(line, _keep) ? this.line : line as Line?,
    late: identical(late, _keep) ? this.late : late as String?,
  );

  /// words wait to be read, or a task goes on: ask how many are ahead
  bool get mayWait {
    final d = detail;
    if (d == null || streaming != null) return false;
    final task = d.session.task?.state;
    return d.queued.isNotEmpty || task == AiTaskStateT.queued || task == AiTaskStateT.running;
  }

  /// waiting only for a card to be answered: the input stays as it is, not counted as answering (PC-AI同事)
  bool get waiting => turnWaiting && detail!.approvals.isNotEmpty;

  /// the turn stopped for a card (06 §16.10)
  bool get turnWaiting => detail?.turn?.state == AiOpenTurnState.waiting;
  bool get running => detail?.turn != null && !waiting;
}

int _users(AiSessionDetail? d) => d?.items.where((x) => x.kind == AiItemKind.user).length ?? 0;

/// New items: the same id replaces, the rest go after; one answered again takes the place of its cut-off half.
List<AiItem> _merged(List<AiItem> items, List<AiItem> more) {
  if (more.isEmpty) return items;
  final at = {for (var i = 0; i < items.length; i++) items[i].id: i};
  final out = [...items];
  for (final x in more) {
    final i = at[x.id];
    if (i != null) {
      out[i] = x;
    } else if (items.isEmpty || x.id > items.first.id) {
      // earlier than what was read: read when paging back
      out.add(x);
    }
  }
  final gone = {for (final x in more) ...?x.replaces};
  return out.where((x) => !gone.contains(x.id)).toList();
}

List<T> _list<T>(Object? v, T Function(Map<String, Object?>) of) => [
  for (final x in (v as List?) ?? const []) of((x as Map).cast<String, Object?>()),
];

T? _one<T>(Object? v, T Function(Map<String, Object?>) of) => v is Map ? of(v.cast<String, Object?>()) : null;

AiSessionDetail _withEvent(AiSessionDetail d, Map<String, Object?> e) {
  final turn = _one(e['turn'], Turn.fromJson);
  final approvals = _list(e['approvals'], AiApprovalCard.fromJson);
  final s = d.session;
  final head = (e['head_seq'] as num?)?.toInt() ?? d.headSeq;
  return AiSessionDetail(
    session: AiSessionSummary(
      id: s.id,
      kind: s.kind,
      title: s.title,
      parentSessionId: s.parentSessionId,
      workItemId: s.workItemId,
      about: s.about,
      byKey: s.byKey,
      turnState: turn == null ? AiTurnState.idle : AiTurnState.fromJson(turn.state.json!),
      pendingCards: approvals.length,
      task: s.task,
      createdAt: s.createdAt,
      updatedAt: s.updatedAt,
    ),
    turn: turn,
    lastEnd: _one(e['last_end'], LastEnd.fromJson),
    queued: _list(e['queued'], AiQueued.fromJson),
    approvals: approvals,
    items: _merged(d.items, _list(e['items'], AiItem.fromJson)),
    hasMore: d.hasMore,
    headSeq: head > d.headSeq ? head : d.headSeq,
  );
}

AiStreaming? _withDelta(AiStreaming? s, Map<String, Object?> d) {
  final turn = (d['turn_id'] as num).toInt();
  final attempt = (d['attempt'] as num).toInt();
  final epoch = (d['run_epoch'] as num).toInt();
  final offset = (d['offset'] as num).toInt();
  final same = s != null && s.turn == turn && s.attempt == attempt && s.epoch == epoch;
  final base = same ? s.text : '';
  // a part is missing in between: the session event brings the whole text
  if (offset > base.length) return s;
  return AiStreaming(
    turn: turn,
    attempt: attempt,
    epoch: epoch,
    text: base.substring(0, offset) + (d['text'] as String? ?? ''),
    live: true,
  );
}

/// One session: read, watched, and spoken to.
final aiSessionProvider = NotifierProvider.autoDispose.family<AiSessionNotifier, AiSessionView, String>(
  AiSessionNotifier.new,
);

class AiSessionNotifier extends Notifier<AiSessionView> implements AiWatcher {
  AiSessionNotifier(this.sessionId);
  @override
  final String sessionId;

  String get _ws => ref.read(authProvider).workspaceId!;
  AiClient get _ai => ref.read(apiProvider).ai;

  @override
  AiSessionView build() {
    ref.watch(authProvider.select((a) => a.workspaceId));
    final wire = ref.read(aiWireProvider);
    wire.add(this);
    final timer = Timer.periodic(_lineEvery, (_) => unawaited(_askLine()));
    ref.onDispose(() {
      timer.cancel();
      wire.remove(this);
    });
    unawaited(_load());
    return const AiSessionView();
  }

  @override
  Map<String, Object?>? get position {
    if (!ref.mounted) return null;
    final d = state.detail;
    final s = state.streaming;
    if (d == null) return null;
    return {
      'session_id': d.session.id,
      'last_seq': d.headSeq,
      if (s != null) ...{'turn_id': s.turn, 'attempt': s.attempt, 'run_epoch': s.epoch, 'offset': s.text.length},
    };
  }

  Future<void> _load({bool watch = true}) async {
    try {
      final d = await _ai.getWorkspacesAiSessionsById(ws: _ws, id: sessionId);
      if (!ref.mounted) return;
      _set(state.copy(detail: d, failed: false, streaming: d.turn == null ? null : _keep));
      if (watch) ref.read(aiWireProvider).push();
    } on Object {
      if (ref.mounted) state = state.copy(failed: true);
    }
  }

  static const _lineEvery = Duration(seconds: 5);

  Future<void> _askLine() async {
    if (!ref.mounted) return;
    Line? line;
    if (state.mayWait) {
      try {
        line = (await _ai.getWorkspacesAiSessionsByIdLine(ws: _ws, id: sessionId)).line;
      } on Object {
        line = null;
      }
      if (!ref.mounted) return;
    }
    if (line != null || state.line != null) state = state.copy(line: state.mayWait ? line : null);
  }

  /// Words sent leave the list once they are in the queue or in the session.
  void _set(AiSessionView v) {
    final d = v.detail;
    if (d != null && v.sent.isNotEmpty) {
      final queued = {for (final q in d.queued) q.clientMsgId};
      final left = [
        for (final x in v.sent)
          if (!queued.contains(x.clientMsgId) && _users(d) <= x.users) x,
      ];
      if (left.length != v.sent.length) v = v.copy(sent: left);
    }
    if (v.line != null && !v.mayWait) v = v.copy(line: null);
    if (v.late != null && d?.turn != null && d!.turn!.id != _lateTurn) v = v.copy(late: null);
    state = v;
  }

  int? _lateTurn;

  @override
  void reconnected() => unawaited(_load(watch: false));

  @override
  void on(String op, Map<String, Object?> d) {
    if (!ref.mounted) return;
    switch (op) {
      case 'ai.ev':
        final x = state.detail;
        if (x == null) return;
        // the part answered is in the items now
        final done =
            d['turn'] == null || ((d['items'] as List?) ?? const []).any((i) => (i as Map)['kind'] == 'assistant');
        _set(state.copy(detail: _withEvent(x, d), streaming: done ? null : _keep));
      case 'ai.delta':
        state = state.copy(streaming: _withDelta(state.streaming, d));
      case 'ai.snapshot':
        state = state.copy(
          streaming: AiStreaming(
            turn: (d['turn_id'] as num).toInt(),
            attempt: (d['attempt'] as num).toInt(),
            epoch: (d['run_epoch'] as num).toInt(),
            text: d['text'] as String? ?? '',
            live: d['authoritative'] == true,
          ),
        );
      case 'ai.resync':
        state = state.copy(streaming: null);
        unawaited(_load());
    }
  }

  Future<AiReceipt> _command(Map<String, Object?> c) async {
    final AiReceipt r;
    try {
      r = await _ai.postWorkspacesAiCommands(ws: _ws, body: AiCommand.fromJson({...c, 'session_id': sessionId}));
    } on Object catch (e) {
      throw ApiFailure.from(e);
    }
    if (r.status == AiReceiptStatus.rejected) throw AiRefused(r.reason?.json ?? 'rejected');
    return r;
  }

  Future<void> _say(String text, Map<String, Object?> Function(String cid) how, {String? as}) async {
    final cid = as ?? newUuid();
    // what is kept has its passwords masked: shown like that from the start
    state = state.copy(sent: [...state.sent, AiSent(cid, maskSecrets(text).text, _users(state.detail))]);
    try {
      await _command(how(cid));
    } on Object {
      if (ref.mounted) {
        state = state.copy(
          sent: [
            for (final x in state.sent)
              if (x.clientMsgId != cid) x,
          ],
        );
      }
      rethrow;
    }
  }

  /// Reads one page further back.
  Future<void> older() async {
    final d = state.detail;
    final first = d?.items.firstOrNull;
    if (d == null || first == null || !d.hasMore) return;
    final more = await _ai.getWorkspacesAiSessionsById(ws: _ws, id: sessionId, before: first.id);
    final x = state.detail;
    if (!ref.mounted || x == null) return;
    final have = {for (final i in x.items) i.id};
    state = state.copy(
      detail: AiSessionDetail(
        session: x.session,
        turn: x.turn,
        lastEnd: x.lastEnd,
        queued: x.queued,
        approvals: x.approvals,
        items: [...more.items.where((i) => !have.contains(i.id)), ...x.items],
        hasMore: more.hasMore,
        headSeq: x.headSeq,
      ),
    );
  }

  /// Reads one entry again: what a card says changed under it (a sentence taught, the ticket moved).
  Future<void> refresh(int entryId) async {
    final d = await _ai.getWorkspacesAiSessionsById(ws: _ws, id: sessionId, before: entryId + 1, limit: 1);
    final x = state.detail;
    if (!ref.mounted || x == null) return;
    final now = {for (final i in d.items) i.id: i};
    state = state.copy(
      detail: AiSessionDetail(
        session: x.session,
        turn: x.turn,
        lastEnd: x.lastEnd,
        queued: x.queued,
        approvals: x.approvals,
        items: [for (final i in x.items) now[i.id] ?? i],
        hasMore: x.hasMore,
        headSeq: x.headSeq,
      ),
    );
  }

  /// [refs]: what the words are about (06 §16.1): the AI reads them itself. [as]: the number the message goes under;
  /// sent again under the same one it is taken once
  Future<void> send(String text, {List<AiRef> refs = const [], String? as}) => _say(
    text,
    as: as,
    (cid) => {
      'type': 'send',
      'client_msg_id': cid,
      'mode': 'auto',
      'text': text,
      if (refs.isNotEmpty) 'refs': _wire(refs),
    },
  );

  Future<void> stop() async {
    final turn = state.detail?.turn;
    if (turn != null) await _command({'type': 'stop', 'client_msg_id': newUuid(), 'turn_id': turn.id});
  }

  Future<void> stopAndSend(String text) async {
    final turn = state.detail?.turn;
    if (turn == null) return send(text);
    await _say(text, (cid) => {'type': 'stop_and_send', 'client_msg_id': cid, 'turn_id': turn.id, 'text': text});
  }

  Future<void> withdraw(String target) =>
      _command({'type': 'withdraw', 'client_msg_id': newUuid(), 'target_client_msg_id': target});

  Future<void> regenerate(int entryId) =>
      _command({'type': 'regenerate', 'client_msg_id': newUuid(), 'entry_id': entryId});

  Future<void> selectAttempt(int entryId, int attempt) =>
      _command({'type': 'select_attempt', 'client_msg_id': newUuid(), 'entry_id': entryId, 'attempt': attempt});

  /// The new topic's id.
  Future<String> fork(int entryId) async {
    final next = newUuid();
    await _command({'type': 'fork', 'client_msg_id': newUuid(), 'entry_id': entryId, 'new_session_id': next});
    ref.invalidate(aiSessionsProvider);
    return next;
  }

  /// Only the first answer to a card counts, from the phone or the computer (06 §16.10). [remember]: 以后都允许;
  /// [strong]: the person was checked on this phone (face or fingerprint) for a card that can't be undone.
  /// [skip]: the items of the card the person left out.
  Future<AiApprovalOutcome> decide(
    String cardId,
    bool approve, {
    bool remember = false,
    bool strong = false,
    List<String> skip = const [],
  }) async {
    final AiApprovalOutcome out;
    try {
      out = await _ai.postWorkspacesAiApprovalsByIdDecision(
        ws: _ws,
        id: cardId,
        body: AiApprovalDecision(
          decision: approve ? AiApprovalDecisionDecision.approved : AiApprovalDecisionDecision.denied,
          remember: remember ? true : null,
          strongAuth: strong ? true : null,
          skip: skip.isEmpty ? null : skip,
        ),
      );
    } on Object catch (e) {
      throw ApiFailure.from(e);
    }
    // counted, or already settled: either way the card is not answered again
    final d = state.detail;
    if (ref.mounted && d != null && out.status != AiApprovalOutcomeStatus.notAllowed) {
      _lateTurn = d.turn?.id;
      state = state.copy(
        late: out.status == AiApprovalOutcomeStatus.done ? null : out.decidedByName,
        detail: AiSessionDetail(
          session: d.session,
          turn: d.turn,
          lastEnd: d.lastEnd,
          queued: d.queued,
          approvals: [
            for (final c in d.approvals)
              if (c.id != cardId) c,
          ],
          items: d.items,
          hasMore: d.hasMore,
          headSeq: d.headSeq,
        ),
      );
    }
    // the list counts sessions with cards (「等你决定」): read it again, as the computer does after an answer
    if (ref.mounted) ref.invalidate(aiSessionsProvider);
    return out;
  }

  /// 「在电脑上提醒我」: a card the phone may only view, sent to the caller's computer as a notice that opens this
  /// topic there.
  Future<void> sendToPc(String cardId) async {
    try {
      await _ai.postWorkspacesAiApprovalsByIdSendToPc(ws: _ws, id: cardId);
    } on Object catch (e) {
      throw ApiFailure.from(e);
    }
  }
}

/// The cards of a topic answered, expired or voided since midnight, each folded into one line of the conversation
/// (PC ai-colleague.tsx guard); read again when the cards, the turn or the items change.
final aiSessionGuardProvider = FutureProvider.autoDispose.family<AiSessionGuard, String>((ref, id) async {
  ref.watch(
    aiSessionProvider(id).select(
      (v) => '${v.detail?.approvals.map((c) => c.id).join()}:${v.detail?.turn?.state}:${v.detail?.items.length}',
    ),
  );
  final ws = ref.watch(authProvider.select((a) => a.workspaceId));
  if (ws == null) throw ApiFailure('auth.signed_out', '');
  final now = DateTime.now();
  try {
    return await ref
        .read(apiProvider)
        .ai
        .getWorkspacesAiSessionsByIdGuard(ws: ws, id: id, since: DateTime(now.year, now.month, now.day).toUtc());
  } on Object catch (e) {
    throw ApiFailure.from(e);
  }
});

/// The caller's sessions, the main conversation first; all pages at once (at most 10): topics are few and the
/// list is searched.
final aiSessionsProvider = FutureProvider.autoDispose<List<AiSessionSummary>>((ref) async {
  final ws = ref.watch(authProvider.select((a) => a.workspaceId));
  if (ws == null) throw ApiFailure('auth.signed_out', '');
  final ai = ref.read(apiProvider).ai;
  final all = <AiSessionSummary>[];
  String? cursor;
  try {
    for (var i = 0; i < 10; i++) {
      final page = await ai.getWorkspacesAiSessions(ws: ws, cursor: cursor);
      all.addAll(page.items);
      if (!page.hasMore || page.nextCursor == null) break;
      cursor = page.nextCursor;
    }
  } on Object catch (e) {
    throw ApiFailure.from(e);
  }
  return all;
});

/// What a topic is about: a ticket (06 §16.9 工作项话题), a Skill, or the setup wizard (06 §16.1). One topic per
/// person and thing (ai-data.ts useAboutTopic).
@immutable
class AiAbout {
  const AiAbout.workItem(String id) : workItemId = id, skillId = null;
  const AiAbout.skill(String id) : skillId = id, workItemId = null;
  final String? workItemId;
  final String? skillId;

  bool matches(AiSessionSummary s) =>
      s.parentSessionId == null &&
      (workItemId != null ? s.workItemId == workItemId : s.about?.kind.json == 'skill' && s.about?.skillId == skillId);

  CreateAiTopicRequest get request => CreateAiTopicRequest(workItemId: workItemId, skillId: skillId);

  @override
  bool operator ==(Object other) => other is AiAbout && other.workItemId == workItemId && other.skillId == skillId;
  @override
  int get hashCode => Object.hash(workItemId, skillId);
}

/// The caller's topic of a thing. Opening the thing finds the one there is and makes none; the first question makes
/// it and sends itself into it.
final aboutTopicProvider = NotifierProvider.autoDispose.family<AboutTopicNotifier, String?, AiAbout>(
  AboutTopicNotifier.new,
);

/// A ticket's topic (06 §16.9).
NotifierProvider<AboutTopicNotifier, String?> workItemTopicProvider(String workItemId) =>
    aboutTopicProvider(AiAbout.workItem(workItemId));

class AboutTopicNotifier extends Notifier<String?> {
  AboutTopicNotifier(this.about);
  final AiAbout about;

  @override
  String? build() {
    final all = ref.watch(aiSessionsProvider).value;
    return all?.where(about.matches).firstOrNull?.id ?? stateOrNull;
  }

  Future<void> ask(String text, {List<AiRef> refs = const [], String? as}) async {
    final id = state;
    if (id != null) return ref.read(aiSessionProvider(id).notifier).send(text, refs: refs, as: as);
    final made = await askAboutTopic(ref, about, text, refs: refs, as: as);
    if (ref.mounted) state = made;
  }
}

/// Asks in the caller's topic of a thing, making it first if there is none yet (the server hands back the one there
/// is); also what was written without network, once there is some (core/outbox.dart). [as]: the number it goes under;
/// sent again under the same one it is taken once. The topic's id.
Future<String> askAboutTopic(Ref ref, AiAbout about, String text, {List<AiRef> refs = const [], String? as}) async {
  final ws = ref.read(authProvider).workspaceId!;
  final ai = ref.read(apiProvider).ai;
  final String made;
  try {
    made = (await ai.postWorkspacesAiSessions(ws: ws, body: about.request)).id;
  } on Object catch (e) {
    throw ApiFailure.from(e);
  }
  await tellSession(ref, made, text, refs: refs, as: as);
  return made;
}

/// Says [text] in the session [id].
Future<void> tellSession(Ref ref, String id, String text, {List<AiRef> refs = const [], String? as}) async {
  final AiReceipt r;
  try {
    r = await ref
        .read(apiProvider)
        .ai
        .postWorkspacesAiCommands(
          ws: ref.read(authProvider).workspaceId!,
          body: AiCommand.fromJson({
            'type': 'send',
            'client_msg_id': as ?? newUuid(),
            'session_id': id,
            'mode': 'auto',
            'text': text,
            if (refs.isNotEmpty) 'refs': _wire(refs),
          }),
        );
  } on Object catch (e) {
    throw ApiFailure.from(e);
  }
  ref.invalidate(aiSessionsProvider);
  if (r.status == AiReceiptStatus.rejected) throw AiRefused(r.reason?.json ?? 'rejected');
}

/// References as they go over the wire: the generated toJson leaves enums and nested objects as they are.
List<Object?> _wire(List<AiRef> refs) => jsonDecode(jsonEncode(refs)) as List<Object?>;

/// A question asked with references and what came back (ai-refs.tsx AiAsked).
class AiAsked {
  AiAsked(this.q);
  final AiItem q;

  /// the answer's text; while it is on its way, the part being written
  String answer = '';
  String? at;
  bool pending = false;
  End? failed;

  /// the last suggestion a tool handed back, with its item's id
  ({int id, AiSuggestion card})? suggestion;
  AiExplanation? explanation;
}

/// What a session asked with a reference [match] takes, oldest first (ai-refs.tsx askedAbout).
List<AiAsked> askedAbout(AiSessionView v, bool Function(AiRef r) match) {
  final d = v.detail;
  if (d == null) return const [];
  final out = <AiAsked>[];
  AiAsked? cur;
  for (final x in d.items) {
    if (x.kind == AiItemKind.user) {
      cur = (x.refs ?? const []).any(match) ? AiAsked(x) : null;
      if (cur != null) out.add(cur);
    } else if (cur == null) {
      continue;
    } else if (x.kind == AiItemKind.assistant && x.text.isNotEmpty) {
      cur.answer = cur.answer.isEmpty ? x.text : '${cur.answer}\n\n${x.text}';
      cur.at = x.at;
    } else if (x.kind == AiItemKind.tool) {
      if (x.suggestion != null) cur.suggestion = (id: x.id, card: x.suggestion!);
      if (x.explanation != null) cur.explanation = x.explanation;
    } else if (x.kind == AiItemKind.turnEnd && x.end != null) {
      cur.failed = x.end;
    }
  }
  // the last question, its turn still going: being answered
  final last = d.items.where((x) => x.kind == AiItemKind.user).lastOrNull;
  if (cur != null && d.turn != null && last?.id == cur.q.id) {
    cur.pending = true;
    final s = v.streaming?.text ?? '';
    if (s.isNotEmpty) cur.answer = cur.answer.isEmpty ? s : '${cur.answer}\n\n$s';
  }
  return out;
}

/// Words put into a session's input from elsewhere (an example that needs finishing, 第一次打开). Kept until
/// the input takes them: it may not be on screen yet.
final aiDraftProvider = NotifierProvider.family<AiDraftNotifier, String?, String>(AiDraftNotifier.new);

class AiDraftNotifier extends Notifier<String?> {
  AiDraftNotifier(this.sessionId);
  final String sessionId;

  @override
  String? build() => null;

  void put(String text) => state = text;

  /// the input took them
  void taken() => state = null;
}

/// 「前面还有 3 个，大约 1 分钟」; without the time when it cannot be told, null when nobody is ahead.
String? aicLineText(L l, Line? x) {
  if (x == null || x.ahead == 0) return null;
  final s = x.seconds;
  return s == null ? l.aicLine(x.ahead) : l.aicLineAbout(math.max(1, (s / 60).round()), x.ahead);
}

/// Why a turn ended before it answered, in the reader's words.
String aicEndReason(L l, End e) => switch (e.reason) {
  AiTurnEndReason.stopped => l.aicEndStopped,
  AiTurnEndReason.timeLimit => l.aicEndTimeLimit,
  AiTurnEndReason.stepLimit => l.aicEndStepLimit,
  AiTurnEndReason.sameCallFailed => l.aicEndSameCallFailed,
  AiTurnEndReason.tooManyBlocks => l.aicEndTooManyBlocks,
  AiTurnEndReason.tooManyChanges => l.aicEndTooManyChanges(
    e.calls.where((k) => k.outcome == AiCallOutcome.done).length,
  ),
  AiTurnEndReason.readOnly => l.aicEndReadOnly,
  AiTurnEndReason.modelError => l.aicEndModelError,
  AiTurnEndReason.noModel => l.aicEndNoModel,
  AiTurnEndReason.monthUsedUp => l.aicEndMonthUsedUp(_whoAdds(l, e)),
  AiTurnEndReason.dayUsedUp => l.aicEndDayUsedUp(_whoAdds(l, e)),
  _ => l.aicEndInterrupted,
};

String _whoAdds(L l, End e) => (e.admins ?? const []).isEmpty ? l.aicEndAnAdmin : e.admins!.join(l.aicRegSep);

/// One entry of the caller's work-item topic at the end of the ticket's conversation.
sealed class TopicEntry {
  const TopicEntry();
}

/// What the caller asked: [note] under it; [withdraw] while it waits unread; [dim] until it is in.
final class TopicAsked extends TopicEntry {
  const TopicAsked(this.text, this.note, {this.withdraw, this.dim = false});
  final String text;
  final String note;
  final String? withdraw;
  final bool dim;
}

enum TopicAnswerState { committed, failed, pending }

final class TopicAnswer extends TopicEntry {
  TopicAnswer(this.state, this.text, this.at);
  final TopicAnswerState state;
  String text;
  String at;
}

final class TopicCard extends TopicEntry {
  const TopicCard(this.card);
  final AiApprovalCard card;
}

/// A server's log it looked at; [hidden]: the last in a row, and the reader may not see what one of them found.
final class TopicLookup extends TopicEntry {
  TopicLookup(this.x, {required this.hidden});
  final LogLookup x;
  bool hidden;
}

/// The caller's work-item topic as the end of the ticket's conversation (ticket-map.ts topicFlow): what was asked,
/// one answer per question (of its steps only the logs it looked at, the others are the AI 同事 page's to show), the answer on its way, cards and what waits
/// to be read.
List<TopicEntry> topicFlow(AiSessionView v, L l) {
  final d = v.detail;
  if (d == null) return const [];
  final now = DateTime.now();
  final out = <TopicEntry>[];
  TopicAnswer? answer;
  void say(String text, String? at, TopicAnswerState state) {
    final when = at == null ? '' : shortTime(at, l, now);
    final a = answer;
    if (a != null && a.state == state) {
      a.text = '${a.text}\n\n$text';
      if (when.isNotEmpty) a.at = when;
      return;
    }
    out.add(answer = TopicAnswer(state, text, when));
  }

  for (final x in d.items) {
    switch (x.kind) {
      case AiItemKind.user:
        answer = null;
        out.add(TopicAsked(x.text, l.wbAiAskedNote(x.at == null ? '' : shortTime(x.at!, l, now))));
      case AiItemKind.assistant when x.text.isNotEmpty:
        say(x.text, x.at, TopicAnswerState.committed);
      case AiItemKind.tool when x.logLookup != null:
        final look = x.logLookup!;
        final before = out.lastOrNull;
        answer = null;
        out.add(TopicLookup(look, hidden: lookupHidden(look) || (before is TopicLookup && before.hidden)));
        if (before is TopicLookup) before.hidden = false;
      case AiItemKind.turnEnd when x.end != null:
        say(aicEndReason(l, x.end!), x.at, TopicAnswerState.failed);
      case AiItemKind.segment || AiItemKind.compaction:
        answer = null;
      default:
    }
  }
  if (d.turn != null) out.add(TopicAnswer(TopicAnswerState.pending, v.streaming?.text ?? '', ''));
  for (final c in d.approvals) {
    out.add(TopicCard(c));
  }
  for (final q in d.queued) {
    out.add(
      TopicAsked(
        q.text,
        q.clientMsgId != null ? aicLineText(l, v.line) ?? l.aicQueued : l.aicQueuedRead,
        withdraw: q.clientMsgId,
        dim: true,
      ),
    );
  }
  for (final s in v.sent) {
    if (!d.queued.any((x) => x.clientMsgId == s.clientMsgId)) out.add(TopicAsked(s.text, l.aicSending, dim: true));
  }
  return out;
}

/// The caller's routines (AC7a, ai-routine.tsx useAiRoutines).
final aiRoutinesProvider = FutureProvider.autoDispose<List<AiRoutine>>((ref) async {
  final ws = ref.watch(authProvider.select((a) => a.workspaceId));
  if (ws == null) throw ApiFailure('auth.signed_out', '');
  try {
    return (await ref.read(apiProvider).ai.getWorkspacesAiRoutines(ws: ws)).items;
  } on Object catch (e) {
    throw ApiFailure.from(e);
  }
});

/// One routine's runs, newest last; what each run said is in its session.
final aiRoutineProvider = FutureProvider.autoDispose.family<AiRoutineDetail, String>((ref, id) async {
  final ws = ref.watch(authProvider.select((a) => a.workspaceId));
  if (ws == null) throw ApiFailure('auth.signed_out', '');
  try {
    return await ref.read(apiProvider).ai.getWorkspacesAiRoutinesById(ws: ws, id: id);
  } on Object catch (e) {
    throw ApiFailure.from(e);
  }
});

/// The routines' results in the main conversation (AC7b, ai-routine.tsx useAiRoutineResults), the last 7 days:
/// read again when the routines are.
final aiRoutineResultsProvider = FutureProvider.autoDispose<List<AiRoutineResultItem>>((ref) async {
  final ws = ref.watch(authProvider.select((a) => a.workspaceId));
  if (ws == null) throw ApiFailure('auth.signed_out', '');
  ref.watch(aiRoutinesProvider);
  try {
    return (await ref.read(apiProvider).ai.getWorkspacesAiRoutineResults(ws: ws)).items;
  } on Object catch (e) {
    throw ApiFailure.from(e);
  }
});

/// What a conversation is waiting for (docs/10 §17.13, ai-waits.tsx): one is made and one ends within a turn, so it is
/// read again as a turn starts and ends.
final aiWaitsProvider = FutureProvider.autoDispose.family<List<AiWait>, String>((ref, id) async {
  final ws = ref.watch(authProvider.select((a) => a.workspaceId));
  if (ws == null) throw ApiFailure('auth.signed_out', '');
  ref.watch(aiSessionProvider(id).select((v) => v.detail?.turn?.id));
  try {
    return (await ref.read(apiProvider).ai.getWorkspacesAiSessionsByIdWaits(ws: ws, id: id)).items;
  } on Object catch (e) {
    throw ApiFailure.from(e);
  }
});

/// 主对话里 AI 主动问的一句（SE9b，ai-offers.tsx useAiOffers）：告诉全队、整理成 Skill、两个仓库放在一起；会话列表重读时
/// 跟着重读
final aiOffersProvider = FutureProvider.autoDispose<List<AiOffer>>((ref) async {
  final ws = ref.watch(authProvider.select((a) => a.workspaceId));
  if (ws == null) throw ApiFailure('auth.signed_out', '');
  ref.watch(aiSessionsProvider);
  try {
    return (await ref.read(apiProvider).ai.getWorkspacesAiOffers(ws: ws)).items;
  } on Object catch (e) {
    throw ApiFailure.from(e);
  }
});

({String id, DateTime at}) offerOf(AiOffer o) => switch (o) {
  AiOfferAiOfferShare(:final id, :final at) => (id: id, at: at),
  AiOfferAiOfferSkill(:final id, :final at) => (id: id, at: at),
  AiOfferAiOfferTogether(:final id, :final at) => (id: id, at: at),
};

/// 同一件事过一阵再问，是新的一次
bool sameOffer(AiOffer a, AiOffer b) => offerOf(a) == offerOf(b);

/// 答了「好」的几句，留在原地说结果
final answeredOffersProvider = NotifierProvider.autoDispose<AnsweredOffers, List<AiOffer>>(AnsweredOffers.new);

class AnsweredOffers extends Notifier<List<AiOffer>> {
  @override
  List<AiOffer> build() {
    ref.watch(authProvider.select((a) => a.workspaceId));
    return const [];
  }

  void add(AiOffer o) => state = [...state, o];
}

/// 主对话里要显示的几句：答过的，加上还没答的
final mainOffersProvider = Provider.autoDispose<List<AiOffer>>((ref) {
  final done = ref.watch(answeredOffersProvider);
  final asked = ref.watch(aiOffersProvider).value ?? const <AiOffer>[];
  return [...done, ...asked.where((o) => !done.any((x) => sameOffer(x, o)))];
});

/// AI 记住的（SE5a，ai-memory.tsx useRemembered）：一个列表，等我点头的在前；「话题和任务」最下面那一行的数字也用它。
final rememberedProvider = AsyncNotifierProvider.autoDispose<RememberedNotifier, RememberedList>(
  RememberedNotifier.new,
);

/// 「AI 记住的」里正在搜的字；条数一直是全部的
final rememberedQueryProvider = NotifierProvider.autoDispose<RememberedQueryNotifier, String>(
  RememberedQueryNotifier.new,
);

class RememberedQueryNotifier extends Notifier<String> {
  @override
  String build() => '';

  /// 离开那一页时也会来清，那时可能已经没人看了
  void set(String q) {
    if (ref.mounted) state = q;
  }
}

class RememberedNotifier extends AsyncNotifier<RememberedList> {
  @override
  Future<RememberedList> build() async {
    final ws = ref.watch(authProvider.select((a) => a.workspaceId));
    if (ws == null) throw ApiFailure('auth.signed_out', '');
    // 刚教的、在电脑上教的：会话列表重读时跟着重读，已经翻到第几条就还是几条
    ref.watch(aiSessionsProvider);
    final q = ref.watch(rememberedQueryProvider);
    final shown = state.value?.items.length ?? 0;
    var all = await _page(ws, null, q);
    while (all.nextCursor != null && all.items.length < shown) {
      all = _joined(all, await _page(ws, all.nextCursor, q));
    }
    return all;
  }

  RememberedList _joined(RememberedList now, RememberedList next) => RememberedList(
    items: [...now.items, ...next.items],
    nextCursor: next.nextCursor,
    hasMore: next.hasMore,
    total: next.total,
    toDecide: next.toDecide,
    taught: next.taught,
  );

  Future<RememberedList> _page(String ws, String? cursor, String q) async {
    try {
      return await ref
          .read(apiProvider)
          .remembered
          .getWorkspacesRemembered(ws: ws, q: q.isEmpty ? null : q, cursor: cursor);
    } on Object catch (e) {
      throw ApiFailure.from(e);
    }
  }

  /// 再往下看一页
  Future<void> more() async {
    final now = state.value;
    final cursor = now?.nextCursor;
    if (now == null || cursor == null) return;
    final next = await _page(ref.read(authProvider).workspaceId!, cursor, ref.read(rememberedQueryProvider));
    if (!ref.mounted || !identical(state.value, now)) return;
    state = AsyncData(_joined(now, next));
  }
}

/// 等谁点头：最多写三个人，没有人能点就写管理员
String decidersText(List<String> names, L l) =>
    names.isEmpty ? l.rememberedAdmin : names.take(3).join(l.rememberedNamesSep);

/// 一个任务的详情（AC6-7d，ai-task.tsx useAiTask）：页头、任务信息、结果卡都读它。状态和步骤是服务端按记录推算的；
/// 每回一条、回合起停都重读一次，和电脑上一样。
final aiTaskProvider = AsyncNotifierProvider.autoDispose.family<AiTaskNotifier, AiTaskDetail, String>(
  AiTaskNotifier.new,
);

class AiTaskNotifier extends AsyncNotifier<AiTaskDetail> {
  AiTaskNotifier(this.sessionId);
  final String sessionId;

  @override
  Future<AiTaskDetail> build() async {
    final ws = ref.watch(authProvider.select((a) => a.workspaceId));
    if (ws == null) throw ApiFailure('auth.signed_out', '');
    ref.watch(aiSessionProvider(sessionId).select((v) => (v.detail?.items.length, v.detail?.turn?.state)));
    try {
      return await ref.read(apiProvider).ai.getWorkspacesAiSessionsByIdTask(ws: ws, id: sessionId);
    } on Object catch (e) {
      throw ApiFailure.from(e);
    }
  }

  /// 同意计划的这一版（10 §17.15 第 16 条）
  Future<void> agree(int version) async {
    try {
      await ref
          .read(apiProvider)
          .ai
          .postWorkspacesAiSessionsByIdPlanAgree(
            ws: ref.read(authProvider).workspaceId!,
            id: sessionId,
            body: V1WorkspacesWsAiSessionsIdPlanAgreeRequestBody(version: version),
          );
    } on Object catch (e) {
      throw ApiFailure.from(e);
    }
  }
}

/// 「动态」收件箱（AC7d，06 §16.2 D13）：按筛选条件读最近 30 天的主动检查发现与定时结果
final aiFeedProvider = FutureProvider.autoDispose.family<AiFeedList, Filter>((ref, filter) async {
  final ws = ref.watch(authProvider.select((a) => a.workspaceId));
  if (ws == null) throw StateError('no workspace');
  try {
    return await ref.read(apiProvider).ai.getWorkspacesAiFeed(ws: ws, filter: filter);
  } on Object catch (e) {
    throw ApiFailure.from(e);
  }
});
