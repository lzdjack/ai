// What was written without network, sent once there is one (定稿图 `移动端-离线` screens 2–3, 07 M3h): an answer to
// the Bot's question and a question to 本单 AI. Only words wait: a review, a send-back or anything else that acts
// on the ticket needs the network when it is pressed, because by the time it would be sent the ticket may have
// moved on. Kept in the phone's copy (core/local_store.dart) so it outlives the app being closed; sent in the order
// written. What the server turns down (the question was answered meanwhile) stays where it was, with the server's
// words, to be sent again or deleted.
import 'dart:async';

import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../api/export.dart';
import 'ai_colleague.dart';
import 'local_store.dart';
import 'session.dart';
import 'ticket.dart';

enum QueuedState { waiting, sending, failed }

class Queued {
  const Queued({
    required this.id,
    required this.ticket,
    required this.text,
    this.question,
    this.saveRule = false,
    required this.at,
    this.state = QueuedState.waiting,
    this.error,
  });

  final String id;
  final String ticket;
  final String text;

  /// the Bot's question it answers; null asks 本单 AI
  final String? question;
  final bool saveRule;
  final DateTime at;
  final QueuedState state;

  /// the server's words when it turned it down
  final String? error;

  Queued _as(QueuedState state, [String? error]) => Queued(
    id: id,
    ticket: ticket,
    text: text,
    question: question,
    saveRule: saveRule,
    at: at,
    state: state,
    error: error,
  );

  Map<String, Object?> toJson() => {
    'id': id,
    'ticket': ticket,
    'text': text,
    'question': question,
    'save_rule': saveRule,
    'at': at.toIso8601String(),
    // one being sent when the app closed is sent again
    'state': state == QueuedState.failed ? 'failed' : 'waiting',
    'error': error,
  };

  static Queued fromJson(Map<String, Object?> j) => Queued(
    id: j['id']! as String,
    ticket: j['ticket']! as String,
    text: j['text']! as String,
    question: j['question'] as String?,
    saveRule: j['save_rule'] == true,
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

  LocalStore get _kept => ref.read(localStoreProvider);

  @override
  List<Queued> build() {
    final ws = ref.watch(authProvider.select((a) => a.status == AuthStatus.signedIn ? a.workspaceId : null));
    _ws = ws;
    // the network is back: what waits goes out
    ref.listen(onlineProvider, (was, now) {
      if (now && was == false) unawaited(flush());
    });
    if (ws != null) unawaited(_load(ws));
    return const [];
  }

  Future<void> _load(String ws) async {
    final k = await _kept.read(ws, 'outbox');
    if (_ws != ws || k == null) return;
    state = [for (final x in k.body! as List) Queued.fromJson(x as Map<String, Object?>)];
    if (ref.read(onlineProvider)) await flush();
  }

  Future<void> _set(List<Queued> next) async {
    state = next;
    final ws = _ws;
    if (ws != null) await _kept.write(ws, 'outbox', next);
  }

  /// Keeps [text] to send once there is network.
  Future<void> put(String ticket, String text, {String? question, bool saveRule = false}) => _set([
    ...state,
    Queued(
      id: '${DateTime.now().microsecondsSinceEpoch}-${_n++}',
      ticket: ticket,
      text: text,
      question: question,
      saveRule: saveRule,
      at: DateTime.now(),
    ),
  ]);

  /// 撤回 or 删除: it is not sent.
  Future<void> remove(String id) => _set([
    for (final x in state)
      if (x.id != id) x,
  ]);

  /// 重发: back in line, and out now if there is network.
  Future<void> retry(String id) async {
    await _set([for (final x in state) x.id == id ? x._as(QueuedState.waiting) : x]);
    await flush();
  }

  /// Sends what waits, in order, until the network is gone again.
  Future<void> flush() async {
    if (_flushing || _ws == null) return;
    _flushing = true;
    try {
      while (true) {
        final x = state.where((x) => x.state == QueuedState.waiting).firstOrNull;
        if (x == null) return;
        await _set([for (final y in state) y.id == x.id ? x._as(QueuedState.sending) : y]);
        try {
          await _send(x);
          await remove(x.id);
          ref.invalidate(ticketProvider(x.ticket));
          if (x.question == null) ref.invalidate(workItemTopicProvider(x.ticket));
        } on Object catch (e) {
          final f = ApiFailure.from(e);
          await _set([
            for (final y in state)
              y.id == x.id ? (f.offline ? x._as(QueuedState.waiting) : x._as(QueuedState.failed, f.message)) : y,
          ]);
          if (f.offline) return;
        }
      }
    } finally {
      _flushing = false;
    }
  }

  Future<void> _send(Queued x) async {
    final q = x.question;
    if (q == null) {
      // a question to the AI goes to the caller's work-item topic (06 §16.9); the AI refusing it is no network error
      try {
        await askAboutTopic(ref, AiAbout.workItem(x.ticket), x.text);
      } on AiRefused {
        throw ApiFailure('ai.refused', '');
      }
      return;
    }
    await ref
        .read(apiProvider)
        .tickets
        .postWorkspacesTicketsByIdQuestionsByQidAnswer(
          ws: _ws!,
          id: x.ticket,
          qid: q,
          body: AnswerQuestionRequest(answer: x.text, saveRule: x.saveRule),
        );
  }
}
