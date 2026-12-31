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
import 'shell_page.dart';
import 'ticket_page.dart';

/// Null when the phone has no such page.
VoidCallback? openAt(BuildContext context, WidgetRef ref, AiOpen at, {required VoidCallback onUnbuilt}) {
  void push(Widget page) => unawaited(Navigator.of(context).push(CupertinoPageRoute<void>(builder: (_) => page)));
  VoidCallback tab(CcTab t) => () {
    Navigator.of(context).popUntil((r) => r.isFirst);
    ref.read(shellTabProvider.notifier).select(t);
  };
  if (at.ticketId case final String id) {
    return () => push(
      TicketPage(
        id: id,
        onUnbuilt: onUnbuilt,
        tab: switch (at.tab) {
          // 手机上代码改动是单子里再点开的一页
          AiOpenTab.evidence => 2,
          AiOpenTab.log => 3,
          AiOpenTab.release => 4,
          _ => 0,
        },
      ),
    );
  }
  return switch (at.page) {
    AiOpenPage.tickets => () {
      if (at.filter case final ItemFilterAt f) {
        ref
            .read(ticketFilterProvider.notifier)
            .set(
              TicketFilter(
                kind: switch (f.kind) {
                  ItemFilterAtKind.bug => Kind2.bug,
                  ItemFilterAtKind.requirement => Kind2.requirement,
                  _ => null,
                },
                label: f.label,
                fields: [
                  for (final x in f.fields)
                    FieldChoice(
                      connectorId: x.connectorId,
                      key: x.key,
                      name: x.name,
                      values: {for (final v in x.values) v.id: v.text},
                    ),
                ],
              ),
            );
      }
      tab(CcTab.chat)();
    },
    AiOpenPage.releases => tab(CcTab.release),
    AiOpenPage.skills => tab(CcTab.skills),
    AiOpenPage.colleague => tab(CcTab.ai),
    AiOpenPage.plugins => () => push(const MarketPage()),
    AiOpenPage.projects => () => push(const ProjectsPage()),
    AiOpenPage.ai => () => push(const AiSettingsPage()),
    AiOpenPage.connectors => () => push(const ConnectorsPage()),
    AiOpenPage.members => () => push(const OrgPage()),
    AiOpenPage.account => () => push(const AccountPage()),
    AiOpenPage.notify => () => push(const NotifyPage()),
    _ => null,
  };
}
