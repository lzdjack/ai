// 本单 AI on the phone (定稿图 `移动端-代码与审核` screens 1 and 3, `移动端-审核与排队` screen 2): the caller's own
// conversation with the ticket's AI, the words waiting in the input at the bottom, and which picked line asked
// which question. Ported from the computer: the thread and its polling from apps/desktop/src/renderer/app.tsx
// (loadThread, ask, resolve), the conversation items from packages/workbench-ui/src/ticket-map.ts (aiFlow), the
// card's wording from assistant-card.tsx; where they differ, the computer is right.
import 'dart:async';

import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../api/export.dart';
import '../l10n/app_localizations.dart';
import 'session.dart';
import 'ticket.dart';

/// How long to wait before reading the thread again while an answer is on its way (the computer's 1.5 s).
const aiPoll = Duration(milliseconds: 1500);

/// The caller's conversation with one ticket's AI. It is private, so it is not on the change stream: it is read
/// again while an answer is on its way.
final ticketAiProvider = AsyncNotifierProvider.autoDispose.family<TicketAiNotifier, TicketAiThread, String>(
  TicketAiNotifier.new,
);

class TicketAiNotifier extends AsyncNotifier<TicketAiThread> {
  TicketAiNotifier(this.id);
  final String id;
  Timer? _poll;

  String get _ws => ref.read(authProvider).workspaceId!;

  @override
  Future<TicketAiThread> build() async {
    final ws = ref.watch(authProvider.select((a) => a.workspaceId));
    ref.onDispose(() => _poll?.cancel());
    if (ws == null) throw ApiFailure('auth.signed_out', '');
    try {
      return _wait(await ref.read(apiProvider).tickets.getWorkspacesTicketsByIdAi(ws: ws, id: id));
    } on Object catch (e) {
      throw ApiFailure.from(e);
    }
  }

  /// Keeps reading while [t] is busy.
  TicketAiThread _wait(TicketAiThread t) {
    _poll?.cancel();
    if (t.busy) _poll = Timer(aiPoll, _read);
    return t;
  }

  Future<void> _read() async {
    try {
      state = AsyncData(_wait(await ref.read(apiProvider).tickets.getWorkspacesTicketsByIdAi(ws: _ws, id: id)));
    } on Object {
      // shown as it was; the next question reads it again
    }
  }

  /// Asks the ticket's AI; the thread comes back with the question and an answer on its way. Returns the
  /// question's id.
  Future<String?> ask(String text, {List<String> attachmentIds = const []}) async {
    try {
      final t = await ref
          .read(apiProvider)
          .tickets
          .postWorkspacesTicketsByIdAi(
            ws: _ws,
            id: id,
            body: AskTicketAiRequest(text: text, attachmentIds: attachmentIds.isEmpty ? null : attachmentIds),
          );
      state = AsyncData(_wait(t));
      return t.items.lastWhere((m) => m.role == AssistantMessageRole.user).id;
    } on Object catch (e) {
      // the answer before it is still on its way: show where it stands
      unawaited(_read());
      throw ApiFailure.from(e);
    }
  }

  /// Confirms or cancels a card that would tell the Bot something; what it changed shows in the ticket.
  Future<void> resolve(AssistantActionView a, ResolveAssistantActionRequestDecision decision) async {
    try {
      await ref
          .read(apiProvider)
          .assistant
          .postWorkspacesAssistantActionsByIdResolve(
            ws: _ws,
            id: a.id,
            body: ResolveAssistantActionRequest(decision: decision, token: a.token!),
          );
    } on Object catch (e) {
      throw ApiFailure.from(e);
    } finally {
      await _read();
      await ref.read(ticketProvider(id).notifier).reload();
    }
  }

  /// Reads it again (a card's time ran out while it was on screen).
  Future<void> reload() => _read();
}

/// Words put into the input at the bottom from elsewhere on the page (「我来人工复现」, 「发给 Bot」): the input takes
/// them, puts the cursor after them and clears this.
final composerDraftProvider = NotifierProvider.autoDispose.family<ComposerDraftNotifier, String?, String>(
  ComposerDraftNotifier.new,
);

class ComposerDraftNotifier extends Notifier<String?> {
  ComposerDraftNotifier(this.id);
  final String id;

  @override
  String? build() => null;

  void put(String text) => state = text;
  void taken() => state = null;
}

/// 「同时保存为项目规则」 under the Bot's open question: for an answer picked on the card or typed at the bottom.
final saveRuleProvider = NotifierProvider.autoDispose.family<SaveRuleNotifier, bool, String>(SaveRuleNotifier.new);

class SaveRuleNotifier extends Notifier<bool> {
  SaveRuleNotifier(this.id);
  final String id;

  @override
  bool build() => false;

  void set(bool v) => state = v;
}

/// A question asked from picked lines: the thread's message and what the caller typed.
typedef LineQuestion = ({String id, String text});

/// What each place of the change asked, while the ticket is open (ticket-code.tsx LineAi.asked):
/// `<round>:<file key>:<first line>~<last line>` → its questions, oldest first.
final lineAskedProvider = NotifierProvider.autoDispose
    .family<LineAskedNotifier, Map<String, List<LineQuestion>>, String>(LineAskedNotifier.new);

class LineAskedNotifier extends Notifier<Map<String, List<LineQuestion>>> {
  LineAskedNotifier(this.id);
  final String id;

  @override
  Map<String, List<LineQuestion>> build() => const {};

  void put(String place, List<LineQuestion> questions) => state = {...state, place: questions};
}

/// The answer to a question of the thread: the message after it.
AssistantMessage? answerTo(TicketAiThread t, String question) {
  final i = t.items.indexWhere((m) => m.id == question);
  return i < 0 || i + 1 >= t.items.length ? null : t.items[i + 1];
}

/// What the input at the bottom does now: answer the Bot's open question (its assignee), or ask the AI.
({String? answering, String placeholder}) composerOf(TicketDetail d, TicketAiThread? t, L l) {
  final q = openQuestion(d);
  if (q != null && d.isAssignee) return (answering: q.id, placeholder: l.wbAiPlaceholderAnswer);
  if (t?.busy ?? false) return (answering: null, placeholder: l.wbAiPlaceholderBusy);
  final fixing = d.status == TicketDetailStatus.fixing || queued(d);
  return (answering: null, placeholder: fixing ? l.mTkAiPlaceholderMore : l.mTkAiPlaceholder);
}

/// The pictures a question took along (its attachments block).
List<TicketAttachment> messagePictures(AssistantMessage m) => [
  for (final b in m.blocks)
    if (b is MessageBlockMessageBlockAttachments) ...b.items,
];

String messageText(AssistantMessage m) => [
  for (final b in m.blocks)
    if (b is MessageBlockMessageBlockText) b.text,
].join('\n');

List<Citation> citationsOf(AssistantMessage m) => [
  for (final b in m.blocks)
    if (b is MessageBlockMessageBlockCitations) ...b.items,
];

AssistantActionView? cardOf(AssistantMessage m) => [
  for (final b in m.blocks)
    if (b is MessageBlockMessageBlockConfirmCard && b.action != null) b.action!,
].firstOrNull;

/// Why an answer did not come, in the reader's words (ticket-map.ts AI_ERRORS).
String aiError(L l, String? code) => switch (code?.replaceFirst('ticket_ai.', '')) {
  'no_model' => l.wbAiErrorNoModel,
  'proxy_offline' => l.wbAiErrorProxyOffline,
  'model_failed' => l.wbAiErrorModelFailed,
  'lost' => l.wbAiErrorLost,
  'too_long' => l.wbAiErrorTooLong,
  _ => l.wbAiErrorFailed,
};

/// Why an item of a card was not run (assistant-card.tsx itemError).
String cardItemError(L l, String? code) => switch (code) {
  null => '',
  'bot_instruct.not_assignee' => l.errorBotInstructNotAssignee,
  'bot_instruct.not_running' => l.errorBotInstructNotRunning,
  'bot_instruct.too_many' => l.errorBotInstructTooMany,
  'bot_instruct.not_now' => l.errorBotInstructNotNow,
  'bot_instruct.taken_over' => l.errorBotInstructTakenOver,
  'bot_instruct.question_open' => l.errorBotInstructQuestionOpen,
  'assistant_action.changed' => l.errorAssistantActionChanged,
  _ => l.errorAssistantActionItemFailed,
};
