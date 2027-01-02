// 一段对话自己的页面：全局 AI 和项目的对话在底部那两页里（global_page.dart、project_page.dart），任务的在 ai_task_page.dart，
// 剩下的（别的程序里说的、Skill 和开工向导里的）在这里看。
import 'dart:async';

import 'package:cupertino_ui/cupertino_ui.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../api/export.dart';
import '../core/ai_colleague.dart';
import '../core/theme.dart';
import '../core/tickets.dart' show ticketsProvider;
import '../gen/tokens.dart';
import '../l10n/app_localizations.dart';
import '../ui/page_parts.dart';
import 'ai_colleague_parts.dart';
import 'ai_task_page.dart';
import 'did_list.dart' show showDidSheet;
import 'ticket_page.dart';
import 'work_parts.dart' show backLabel;

/// A ticket's name: the number on the platform it was collected from, if any (ai-colleague-map.ts ticketNo).
String _ticketNo(TicketSummary x) => x.source?.externalKey ?? x.no;

/// 一段对话自己的页面：任务的是任务页（AC6-7d），别的程序里说的、Skill 里的是 [AiTopicPage]。任务里点开另一件任务还走这里。
void openAiSession(
  NavigatorState nav,
  String id, {
  required AiSessionSummaryKind? kind,
  required VoidCallback onUnbuilt,
}) {
  void open(String next) => openAiSession(nav, next, kind: AiSessionSummaryKind.task, onUnbuilt: onUnbuilt);
  unawaited(
    nav.push(
      CupertinoPageRoute<void>(
        builder: (_) => kind == AiSessionSummaryKind.task
            ? AiTaskPage(id: id, onUnbuilt: onUnbuilt, onOpen: open)
            : AiTopicPage(id: id, onUnbuilt: onUnbuilt),
      ),
    ),
  );
}

/// One topic: its name, what it is about, the conversation.
class AiTopicPage extends ConsumerWidget {
  const AiTopicPage({super.key, required this.id, required this.onUnbuilt});
  final String id;
  final VoidCallback onUnbuilt;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final l = L.of(context);
    final c = context.cc;
    final s =
        ref.watch(aiSessionProvider(id).select((v) => v.detail?.session)) ??
        ref.watch(aiSessionsProvider).value?.where((x) => x.id == id).firstOrNull;
    final ticket = s?.workItemId == null
        ? null
        : ref.watch(ticketsProvider).value?.where((x) => x.id == s!.workItemId).firstOrNull;
    return CcPushedPage(
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          CcNavBar(
            back: backLabel(context),
            title: s?.kind == AiSessionSummaryKind.outside ? l.mGlOutside : l.aicGroupTopics,
            trailing: Row(
              mainAxisSize: MainAxisSize.min,
              children: [
                Semantics(
                  label: l.didTitle,
                  child: CcNavButton(
                    icon: CupertinoIcons.arrow_counterclockwise,
                    onTap: () => unawaited(showDidSheet(context, id)),
                  ),
                ),
                if (ticket != null) ...[
                  const SizedBox(width: 8),
                  Semantics(
                    label: l.aicTopicOpenTicket,
                    child: CcNavButton(
                      icon: CupertinoIcons.doc_text,
                      onTap: () => Navigator.of(context).push(
                        CupertinoPageRoute<void>(
                          builder: (_) => TicketPage(id: ticket.id, onUnbuilt: onUnbuilt),
                        ),
                      ),
                    ),
                  ),
                ],
              ],
            ),
          ),
          Padding(
            padding: const EdgeInsets.fromLTRB(18, 2, 18, 0),
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Text(
                  s?.title ?? l.aicTopicUntitled,
                  maxLines: 1,
                  overflow: TextOverflow.ellipsis,
                  style: TextStyle(fontSize: 18, fontWeight: FontWeight.w700, color: c.text),
                ),
                const SizedBox(height: 4),
                Row(
                  children: [
                    Icon(CupertinoIcons.chat_bubble, size: 13, color: c.text3),
                    const SizedBox(width: 6),
                    Expanded(
                      child: Text(
                        ticket != null
                            ? l.mAicWorkSub(_ticketNo(ticket))
                            : (s?.byKey ?? false ? l.aicTopicKeySub : l.aicTopicSub),
                        maxLines: 1,
                        overflow: TextOverflow.ellipsis,
                        style: TextStyle(fontSize: 12, color: c.text3),
                      ),
                    ),
                  ],
                ),
              ],
            ),
          ),
          Expanded(
            child: Stack(
              children: [
                Positioned.fill(
                  child: AicFeed(
                    sessionId: id,
                    bottom: 12 + MediaQuery.paddingOf(context).bottom + CcSize.mInputH + 14,
                  ),
                ),
                Positioned(
                  left: 14,
                  right: 14,
                  bottom: 12 + MediaQuery.paddingOf(context).bottom,
                  child: AicComposer(sessionId: id, placeholder: l.mAicPh),
                ),
              ],
            ),
          ),
        ],
      ),
    );
  }
}
