// What was written without network, sent once there is one (定稿图 `移动端-离线` screens 2–3, 07 M3h): a question
// to 本单 AI. Only words wait: a review, a send-back or anything else that acts
// on the ticket needs the network when it is pressed, because by the time it would be sent the ticket may have
// moved on. Kept in the phone's copy (core/local_store.dart) so it outlives the app being closed; sent in the order
// written. What the server turns down stays where it was, with the server's
// words, to be sent again or deleted.
import 'dart:async';

import 'package:flutter_riverpod/flutter_riverpod.dart';

import 'ai_colleague.dart';
import 'local_store.dart';
import 'session.dart';

enum QueuedState { waiting, sending, failed }

class Queued {
  const Queued({
    required this.id,
    required this.ticket,
    required this.text,
    required this.at,
    this.state = QueuedState.waiting,
    this.error,
  });

  final String id;
  final String ticket;
  final String text;
  final DateTime at;
  final QueuedState state;

  /// the server's words when it turned it down
  final String? error;

  Queued _as(QueuedState state, [String? error]) =>
      Queued(id: id, ticket: ticket, text: text, at: at, state: state, error: error);

  Map<String, Object?> toJson() => {
    'id': id,
    'ticket': ticket,
    'text': text,
    'at': at.toIso8601String(),
    // one being sent when the app closed is sent again
    'state': state == QueuedState.failed ? 'failed' : 'waiting',
    'error': error,
  };

  static Queued fromJson(Map<String, Object?> j) => Queued(
    id: j['id']! as String,
    ticket: j['ticket']! as String,
    text: j['text']! as String,
    at: DateTime.parse(j['at']! as String),
    state: j['state'] == 'failed' ? QueuedState.failed : QueuedState.waiting,
    error: j['error'] as String?,
  );
}

/// The current workspace's waiting words, oldest first.
final outboxProvider = NotifierProvider<OutboxNotifier, List<Queued>>(OutboxNotifier.new);

class OutboxNotifier extends Notifier<List<Queued>> {
  String? _ws;
  var _flushing = false;
  var _n = 0;

  /// The readings of the phone's copy, one after another. Until the last one asked for is done ([_ready]) the list is
  /// not known, and nothing is written from it: that would write over what was kept.
  Future<void> _reading = Future.value();
  var _reads = 0;
  var _ready = true;

  /// written before their workspace's kept ones were read, by workspace
  final _early = <String, List<Queued>>{};

  LocalStore get _kept => ref.read(localStoreProvider);

  @override
  List<Queued> build() {
    final ws = ref.watch(authProvider.select((a) => a.status == AuthStatus.signedIn ? a.workspaceId : null));
    _ws = ws;
    // the network is back: what waits goes out
    ref.listen(onlineProvider, (was, now) {
      if (now && was == false) unawaited(flush());
    });
    final read = ++_reads;
    _ready = ws == null;
    if (ws == null) {
      // signed out: nothing of this person's stays on the phone
      _early.clear();
    } else {
      // one that failed to write does not hold up the next
      _reading = _reading.then((_) => _read(ws, read), onError: (_) => _read(ws, read));
      unawaited(_reading.then((_) => _readyToSend(read)));
    }
    return const [];
  }

  /// What the phone kept of [ws], followed by what was written meanwhile.
  Future<void> _read(String ws, int read) async {
    var all = const <Queued>[];
    try {
      final k = await _kept.read(ws, 'outbox');
      if (k != null) all = [for (final x in k.body! as List) Queued.fromJson(x as Map<String, Object?>)];
    } on Object {
      // a copy that cannot be read counts as none
    }
    if (!ref.mounted || ref.read(authProvider).status != AuthStatus.signedIn) return;
    final early = _early.remove(ws);
    if (early != null) all = [...all, ...early];
    if (read == _reads) {
      _ready = true;
      state = all;
    }
    // also when another workspace was opened meanwhile: they belong to this one
    if (early != null) await _kept.write(ws, 'outbox', all);
  }

  Future<void> _readyToSend(int read) async {
    if (ref.mounted && read == _reads && ref.read(onlineProvider)) await flush();
  }

  /// Changes the list and what the phone keeps of it, once that was read.
  Future<void> _change(List<Queued> Function(List<Queued> now) next) async {
    while (!_ready) {
      final read = _reads;
      await _reading;
      // signed out or closed meanwhile: there is no list to change
      if (!ref.mounted || (!_ready && read == _reads)) return;
    }
    state = next(state);
    final ws = _ws;
    if (ws != null) await _kept.write(ws, 'outbox', state);
  }

  /// Keeps [text] to send once there is network.
  Future<void> put(String ticket, String text) async {
    final now = DateTime.now();
    final x = Queued(id: '${now.microsecondsSinceEpoch}-${_n++}', ticket: ticket, text: text, at: now);
    final ws = _ws;
    if (_ready || ws == null) return _change((all) => [...all, x]);
    (_early[ws] ??= []).add(x);
    await _reading;
  }

  /// 撤回 or 删除: it is not sent.
  Future<void> remove(String id) => _change(
    (all) => [
      for (final x in all)
        if (x.id != id) x,
    ],
  );

  /// 重发: back in line, and out now if there is network.
  Future<void> retry(String id) async {
    await _change((all) => [for (final x in all) x.id == id ? x._as(QueuedState.waiting) : x]);
    await flush();
  }

  /// Sends what waits, in order, until the network is gone again.
  Future<void> flush() async {
    // before the kept ones are read there is nothing to go by; the reading sends when it is done
    if (_flushing || _ws == null || !_ready) return;
    _flushing = true;
    try {
      while (true) {
        final x = state.where((x) => x.state == QueuedState.waiting).firstOrNull;
        if (x == null) return;
        await _change((all) => [for (final y in all) y.id == x.id ? x._as(QueuedState.sending) : y]);
        try {
          await _send(x);
          await remove(x.id);
          ref.invalidate(workItemTopicProvider(x.ticket));
        } on Object catch (e) {
          final f = ApiFailure.from(e);
          final back = f.offline ? x._as(QueuedState.waiting) : x._as(QueuedState.failed, f.message);
          await _change((all) => [for (final y in all) y.id == x.id ? back : y]);
          if (f.offline) return;
        }
      }
    } finally {
      _flushing = false;
    }
  }

  /// A question to the AI goes to the caller's work-item topic (06 §16.9); the AI refusing it is no network error.
  Future<void> _send(Queued x) async {
    try {
      await askAboutTopic(ref, AiAbout.workItem(x.ticket), x.text);
    } on AiRefused {
      throw ApiFailure('ai.refused', '');
    }
  }
}
