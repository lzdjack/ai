// The input at the bottom of a ticket on the phone (定稿图 `移动端-代码与审核`, `移动端-审核与排队`): words put into it
// from elsewhere on the page, 「同时保存为项目规则」 and whether it answers the Bot or asks the ticket's AI. What is
// asked goes to the caller's topic of the ticket (core/ai_colleague.dart).
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../api/export.dart';
import '../l10n/app_localizations.dart';
import 'ticket.dart';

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

/// What the input at the bottom does now: answer the Bot's open question (its assignee), or ask the AI.
({String? answering, String placeholder}) composerOf(TicketDetail d, L l) {
  final q = openQuestion(d);
  if (q != null && d.isAssignee) return (answering: q.id, placeholder: l.wbAiPlaceholderAnswer);
  final fixing = d.status == TicketDetailStatus.fixing || queued(d);
  return (answering: null, placeholder: fixing ? l.mTkAiPlaceholderMore : l.mTkAiPlaceholder);
}
