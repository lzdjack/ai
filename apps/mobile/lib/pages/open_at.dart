// AI 说的「看：…」在手机上打开哪里 (docs/10 §3.6)：手机不自己跳，点「打开」才去；手机上没有的页面不出按钮。
import 'dart:async';

import 'package:cupertino_ui/cupertino_ui.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../api/export.dart';
import '../core/ticket_filter.dart';
import '../core/work.dart';
import '../l10n/app_localizations.dart';
import '../ui/tab_bar.dart';
import 'account_page.dart';
import 'ai_settings_page.dart';
import 'all_work_page.dart';
import 'connectors_page.dart';
import 'market_page.dart';
import 'notify_page.dart';
import 'open_work.dart';
import 'org_page.dart';
import 'projects_page.dart';
import 'shell_page.dart';
import 'work_parts.dart';

/// Null when the phone has no such page.
VoidCallback? openAt(BuildContext context, WidgetRef ref, AiOpen at, {required VoidCallback onUnbuilt}) {
  void push(Widget page) => unawaited(Navigator.of(context).push(CupertinoPageRoute<void>(builder: (_) => page)));
  VoidCallback tab(CcTab t) => () {
    Navigator.of(context).popUntil((r) => r.isFirst);
    ref.read(shellTabProvider.notifier).select(t);
  };
  if (at.work case final work?) {
    return () => unawaited(
      openWork(
        context,
        work,
        project: at.projectId,
        // 手机上代码改动是单子里再点开的一页
        tab: at.tab == AiOpenTab.code ? 'chat' : at.tab?.json,
        onUnbuilt: onUnbuilt,
      ),
    );
  }
  return switch (at.page) {
    AiOpenPage.work => () {
      if (at.filter case final ItemFilterAt f) {
        ref.read(ticketFilterProvider.notifier).set(TicketFilter.at(f));
      }
      unawaited(
        pushPage<void>(
          context,
          AllWorkPage(project: at.projectId, onUnbuilt: onUnbuilt),
          title: L.of(context).mWorkAll,
        ),
      );
    },
    AiOpenPage.releases => tab(CcTab.release),
    AiOpenPage.skills => tab(CcTab.skills),
    AiOpenPage.home => tab(CcTab.ai),
    AiOpenPage.project => () {
      final id = at.projectId;
      if (id == null) {
        ref.read(openProjectProvider.notifier).close();
        return tab(CcTab.project)();
      }
      goProject(ProviderScope.containerOf(context, listen: false), Navigator.of(context), id);
    },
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
