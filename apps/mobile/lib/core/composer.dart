// The input at the bottom of a ticket on the phone (定稿图 `移动端-代码与审核`, `移动端-审核与排队`): words put into it
// from elsewhere on the page, and what it says before anything is typed. What is asked goes to the caller's topic
// of the ticket (core/ai_colleague.dart).
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../api/export.dart';
import '../l10n/app_localizations.dart';
import 'ticket.dart';

/// Words put into the input at the bottom from elsewhere on the page (「发给 Bot」): the input takes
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

/// What the next question points at (docs/10 §4.2 「指着这一页问 AI」): shown over the input, sent along with it.
final composerRefProvider = NotifierProvider.autoDispose.family<ComposerRefNotifier, AiRef?, String>(
  ComposerRefNotifier.new,
);

class ComposerRefNotifier extends Notifier<AiRef?> {
  ComposerRefNotifier(this.id);
  final String id;

  @override
  AiRef? build() => null;

  void put(AiRef? at) => state = at;
}

/// How many times the AI colleague changed this ticket while its page is open: the input says so while something is
/// being written in it (docs/10 §13.4).
final aiEditsProvider = NotifierProvider.autoDispose.family<AiEditsNotifier, int, String>(AiEditsNotifier.new);

class AiEditsNotifier extends Notifier<int> {
  AiEditsNotifier(this.id);
  final String id;

  @override
  int build() => 0;

  void one() => state++;
}

/// What the input at the bottom says before anything is typed: it asks the ticket's AI.
String composerPlaceholder(TicketDetail d, L l) {
  final fixing = d.status == TicketDetailStatus.fixing || queued(d);
  return fixing ? l.mTkAiPlaceholderMore : l.mTkAiPlaceholder;
}
