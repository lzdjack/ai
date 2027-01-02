// AI 说的「看：…」在手机上打开哪里 (docs/10 §3.6)：手机不自己跳，点「打开」才去；手机上没有的页面不出按钮。
import 'dart:async';

import 'package:cupertino_ui/cupertino_ui.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../api/export.dart';
import '../core/ticket_filter.dart';
import '../ui/tab_bar.dart';
import 'account_page.dart';
import 'ai_settings_page.dart';
import 'connectors_page.dart';
import 'market_page.dart';
import 'notify_page.dart';
import 'org_page.dart';
import 'projects_page.dart';
import 'request_page.dart';
import 'shell_page.dart';
import 'ticket_page.dart';

/// Null when the phone has no such page.
VoidCallback? openAt(BuildContext context, WidgetRef ref, AiOpen at, {required VoidCallback onUnbuilt}) {
  void push(Widget page) => unawaited(Navigator.of(context).push(CupertinoPageRoute<void>(builder: (_) => page)));
  VoidCallback tab(CcTab t) => () {
    Navigator.of(context).popUntil((r) => r.isFirst);
    ref.read(shellTabProvider.notifier).select(t);
  };
  if (at.work case final work?) {
    return switch (work.type) {
      WorkRefType.ticket => () => push(
        TicketPage(
          id: work.id,
          onUnbuilt: onUnbuilt,
          // 手机上代码改动是单子里再点开的一页
          tab: at.tab == AiOpenTab.code ? 'chat' : at.tab?.json ?? 'chat',
        ),
      ),
      WorkRefType.request => () => push(RequestPage(id: work.id, onUnbuilt: onUnbuilt)),
      _ => null,
    };
  }
  return switch (at.page) {
    AiOpenPage.work => () {
      if (at.filter case final ItemFilterAt f) {
        ref.read(ticketFilterProvider.notifier).set(TicketFilter.at(f));
      }
      tab(CcTab.chat)();
    },
    AiOpenPage.releases => tab(CcTab.release),
    AiOpenPage.skills => tab(CcTab.skills),
    // 项目自己的页面在 PJ2e；现在先到全局 AI
    AiOpenPage.home || AiOpenPage.project => tab(CcTab.ai),
    AiOpenPage.plugins => () => push(const MarketPage()),
    AiOpenPage.projectSettings => () => push(const ProjectsPage()),
    AiOpenPage.ai => () => push(const AiSettingsPage()),
    AiOpenPage.connectors => () => push(const ConnectorsPage()),
    AiOpenPage.members => () => push(const OrgPage()),
    AiOpenPage.account => () => push(const AccountPage()),
    AiOpenPage.notify => () => push(const NotifyPage()),
    _ => null,
  };
}
