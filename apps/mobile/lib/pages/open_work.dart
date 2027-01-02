// 点开一件任务（docs/10 §17.16 第 29、39 条）：跳到它的项目再打开它。从全局 AI 点过去的，返回先到那个项目的对话，再返回到
// 全局 AI；已经在那个项目里的，直接开在上面，返回到来的地方。
import 'dart:async';

import 'package:cupertino_ui/cupertino_ui.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../api/export.dart';
import '../core/ai_colleague.dart' show aiSessionsProvider;
import '../core/release.dart' show waitingReleaseProvider;
import '../core/session.dart';
import '../core/work.dart';
import '../l10n/app_localizations.dart';
import '../ui/tab_bar.dart';
import 'ai_colleague_page.dart' show openAiSession;
import 'place_sheet.dart';
import 'request_page.dart';
import 'review_dock.dart' show showFailure, showNote;
import 'shell_page.dart' show shellTabProvider;
import 'ticket_page.dart';
import 'work_parts.dart';

/// 打开一个项目的对话，停在说 [at] 的地方。[nav]：回到底部那几页，开在上面的都收起来
void goProject(ProviderContainer app, NavigatorState nav, String id, {WorkAt? at}) {
  final here = app.read(shellTabProvider);
  final open = app.read(openProjectProvider);
  nav.popUntil((r) => r.isFirst);
  // 已经在这个项目里的，返回去哪不变
  final home = here == CcTab.project && open.id == id ? open.fromHome : here == CcTab.ai;
  app.read(openProjectProvider.notifier).open(id, fromHome: home, at: at);
  app.read(shellTabProvider.notifier).select(CcTab.project);
}

/// 列表里的一行
Future<void> openWorkRow(BuildContext context, WorkRow row, {required VoidCallback onUnbuilt}) {
  // 还不知道放哪的，就在这里选
  if (row.ref.type == WorkRefType.request && (row.places?.isNotEmpty ?? false)) return showPlace(context, row);
  return openWork(context, row.ref, project: row.project?.id, onUnbuilt: onUnbuilt);
}

/// [project]、[session]（那件事的对话）知道就给，不知道的问一次服务端
Future<void> openWork(
  BuildContext context,
  WorkRef at, {
  String? project,
  String? session,
  String? tab,
  required VoidCallback onUnbuilt,
}) async {
  final app = ProviderScope.containerOf(context, listen: false);
  final nav = Navigator.of(context);
  if (at.type == WorkRefType.request) {
    await pushPage<void>(context, RequestPage(id: at.id, onUnbuilt: onUnbuilt));
    return;
  }
  // 从发布、插件这些页点开的，就开在上面，返回还是那里
  final here = app.read(shellTabProvider);
  final jumps = here == CcTab.ai || here == CcTab.project;
  var pid = project;
  var sid = at.type == WorkRefType.talk ? at.id : session;
  if (at.type == WorkRefType.task) {
    sid ??= app.read(aiSessionsProvider).value?.where((s) => s.task?.id == at.id).firstOrNull?.id;
  }
  if ((pid == null && jumps) || (at.type == WorkRefType.task && sid == null)) {
    try {
      final d = await readWork(app, at);
      pid ??= d.row.project?.id;
      sid ??= d.sessionId;
    } on ApiFailure catch (e) {
      if (!context.mounted) return;
      // 没联网：看过的单子手机上留着一份，照样打开
      if (!(e.offline && at.type == WorkRefType.ticket)) {
        return e.code == 'work.not_found' ? showNote(context, L.of(context).workGone) : showFailure(context, e);
      }
    }
  }
  if (!nav.mounted) return;
  final inIt = here == CcTab.project && app.read(openProjectProvider).id == pid;
  final where = at.type == WorkRefType.ticket ? (ticketId: at.id, sessionId: null) : (ticketId: null, sessionId: sid);
  if (pid != null && ((jumps && !inIt) || at.type == WorkRefType.talk)) {
    goProject(app, nav, pid, at: at.type == WorkRefType.talk ? null : where);
  }
  switch (at.type) {
    case WorkRefType.ticket:
      // 审完以后轮到他的（复测、合入、发布）在「发布」标签里做
      final on = tab ?? (app.read(waitingReleaseProvider(at.id)) == null ? 'chat' : 'release');
      unawaited(
        nav.push(
          CupertinoPageRoute<void>(
            builder: (_) => TicketPage(id: at.id, onUnbuilt: onUnbuilt, tab: on),
          ),
        ),
      );
    case WorkRefType.task when sid != null:
      openAiSession(nav, sid, kind: AiSessionSummaryKind.task, onUnbuilt: onUnbuilt);
    default:
  }
}

/// 一段任务对话：手里只有对话的编号时，先看它是哪件、哪个项目的
Future<void> openTaskSession(
  BuildContext context,
  String session, {
  String? ticket,
  String? project,
  required VoidCallback onUnbuilt,
}) {
  final app = ProviderScope.containerOf(context, listen: false);
  final s = app.read(aiSessionsProvider).value?.where((x) => x.id == session).firstOrNull;
  final task = s?.task;
  final of = ticket ?? task?.workItemId ?? s?.workItemId;
  final at = task != null
      ? WorkRef(type: WorkRefType.task, id: task.id)
      : of != null
      ? WorkRef(type: WorkRefType.ticket, id: of)
      : null;
  if (at == null) {
    openAiSession(Navigator.of(context), session, kind: AiSessionSummaryKind.task, onUnbuilt: onUnbuilt);
    return Future.value();
  }
  return openWork(context, at, project: project ?? s?.project?.id, session: session, onUnbuilt: onUnbuilt);
}
