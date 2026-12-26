// 点开通知去哪 (定稿图 `移动端-通知`, `移动端-通知列表`): the one place that opens what a notice is about, for a
// push opened from the lock screen and for a row of the bell's list.
import 'dart:async';

import 'package:cupertino_ui/cupertino_ui.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../api/export.dart';
import '../core/ai_colleague.dart';
import '../core/notices.dart';
import '../core/plugins.dart';
import '../l10n/app_localizations.dart';
import '../ui/tab_bar.dart';
import 'ai_colleague_page.dart';
import 'ai_feed_page.dart';
import 'ai_routine_page.dart';
import 'ai_teach.dart';
import 'request_page.dart';
import 'settings_page.dart';
import 'shell_page.dart';
import 'team_agent_page.dart';
import 'ticket_page.dart';

/// Opens [a] over the root pages; what the phone has no page for says so ([onUnbuilt]).
Future<void> openAbout(BuildContext context, WidgetRef ref, NoticeTarget a, {required VoidCallback onUnbuilt}) async {
  final nav = Navigator.of(context)..popUntil((r) => r.isFirst);
  void push(Widget page) => unawaited(nav.push(CupertinoPageRoute<void>(builder: (_) => page)));
  switch ((a.refType, a.refId)) {
    case ('ticket', final String id):
      push(TicketPage(id: id, onUnbuilt: onUnbuilt, tab: a.release ? 4 : 0));
    case ('request', final String id):
      push(RequestPage(id: id, onUnbuilt: onUnbuilt));
    case ('ai_session', final String id):
      final kind = await _kindOf(ref, id);
      if (!context.mounted) return;
      if (kind == AiSessionSummaryKind.main) {
        ref.read(shellTabProvider.notifier).select(CcTab.ai);
      } else {
        openAiSession(context, id, kind: kind, onUnbuilt: onUnbuilt);
      }
    case ('ai_routine', final String id):
      push(AiRoutinePage(id: id, onUnbuilt: onUnbuilt));
    case ('ai_feed', _):
      push(AiFeedPage(onUnbuilt: onUnbuilt));
    // 有人教了 AI 一句等你点头、你教的那句被换掉了：都在「AI 记住的」里
    case ('shared_lesson', _):
      ref.read(shellTabProvider.notifier).select(CcTab.ai);
      openRemembered(context, L.of(context).aicTitle);
    // 分诊连续失败：在设置里，退回来也是设置
    case ('team_agent', _):
      push(SettingsPage(onUnbuilt: onUnbuilt));
      push(const TeamAgentPage());
    default:
      final by = a.plugin;
      final page = by == null
          ? null
          : (ref.read(pluginPagesProvider).value ?? const <PluginPage>[])
                .where((p) => p.view.moduleId == by)
                .firstOrNull;
      if (page != null) {
        ref.read(pluginTabProvider.notifier).choose(page.key, focus: a.refId);
        ref.read(shellTabProvider.notifier).select(CcTab.plugin);
      } else if (a.refType != null) {
        onUnbuilt();
      }
  }
}

/// Which conversation it is; read again once when the list kept is older than it. Null when the list does not
/// say: it opens as a topic, which tells what is wrong itself.
Future<AiSessionSummaryKind?> _kindOf(WidgetRef ref, String id) async {
  final keep = ref.listenManual(aiSessionsProvider, (_, _) {});
  AiSessionSummaryKind? of(List<AiSessionSummary> all) => all.where((s) => s.id == id).firstOrNull?.kind;
  try {
    return of(await ref.read(aiSessionsProvider.future)) ?? of(await ref.refresh(aiSessionsProvider.future));
  } on Object {
    return null;
  } finally {
    keep.close();
  }
}
