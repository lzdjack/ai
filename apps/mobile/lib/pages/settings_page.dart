// 设置 (定稿图 `移动端-Skills与设置` screen 3, opened from the avatar): who is signed in, 「收单」 (each ticket
// platform's collection), 「AI 与插件」 and 「我自己」 (07 M3f). 全局 AI, 连接器, 项目, 来源采集 (`移动端-设置-*`) and AI 同事出网 are
// shown read only: they are set on the PC.
import 'package:cupertino_ui/cupertino_ui.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../api/export.dart';
import '../core/market.dart';
import '../core/org.dart';
import '../core/push.dart';
import '../core/session.dart';
import '../core/settings.dart';
import '../core/theme.dart';
import '../l10n/app_localizations.dart';
import '../ui/page_parts.dart';
import '../ui/widgets.dart';
import 'account_page.dart';
import 'ai_settings_page.dart';
import 'connectors_page.dart';
import 'egress_page.dart';
import 'market_page.dart';
import 'notify_page.dart';
import 'org_page.dart';
import 'projects_page.dart';
import 'team_agent_page.dart';
import 'work_parts.dart' show backLabel;

class SettingsPage extends ConsumerWidget {
  const SettingsPage({super.key});

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final l = L.of(context);
    final c = context.cc;
    final me = ref.watch(authProvider).me;
    // signing out: this page is still under the one that did it
    if (me == null) return const CcPushedPage(child: SizedBox.shrink());
    final installed = ref.watch(marketProvider(wholeMarket)).value?.last.counts.installed;
    final sources = ref.watch(intakeSourcesProvider).value ?? const <CollectStatus>[];
    final connectors = ref.watch(connectorsProvider).value;
    final expired = connectors?.where((x) => x.authFailed == true).length ?? 0;
    final issues = ref.watch(orgProvider).value?.issues.length;
    final notify = ref.watch(notifySettingsProvider).value;
    final runners = ref.watch(runnersProvider).value;
    final online = runners?.where((r) => r.online).length;
    void go(Widget page) => Navigator.of(context).push(CupertinoPageRoute<void>(builder: (_) => page));
    // this page stays under it and keeps what it read: read again on the way in
    void live(Widget page) {
      ref.invalidate(intakeSourcesProvider);
      ref.invalidate(connectorsProvider);
      go(page);
    }

    return CcPushedPage(
      child: Column(
        children: [
          CcNavBar(back: backLabel(context), title: l.setTitle),
          Expanded(
            child: ListView(
              padding: const EdgeInsets.fromLTRB(16, 4, 16, 40),
              children: [
                GestureDetector(
                  behavior: HitTestBehavior.opaque,
                  onTap: () => go(const AccountPage()),
                  child: CcGlass(
                    raised: true,
                    padding: const EdgeInsets.all(14),
                    child: Row(
                      children: [
                        CcAvatar(name: me.displayName, size: 44),
                        const SizedBox(width: 12),
                        Expanded(
                          child: Column(
                            crossAxisAlignment: CrossAxisAlignment.start,
                            children: [
                              Text(
                                me.displayName,
                                style: TextStyle(fontSize: 16, fontWeight: FontWeight.w700, color: c.text),
                              ),
                              const SizedBox(height: 2),
                              Text(
                                me.email,
                                maxLines: 1,
                                overflow: TextOverflow.ellipsis,
                                style: TextStyle(fontSize: 13, color: c.text2),
                              ),
                            ],
                          ),
                        ),
                        Icon(CupertinoIcons.chevron_right, size: 15, color: c.text3),
                      ],
                    ),
                  ),
                ),
                if (sources.isNotEmpty) ...[
                  CcSection(l.mSetIntake),
                  CcGroup(
                    rows: [
                      for (final x in sources)
                        _SourceRow(x, onTap: () => live(SourcePage(x.connectorId, back: l.setTitle))),
                    ],
                  ),
                ],
                CcSection(l.mSetAiPlugins),
                CcGroup(
                  rows: [
                    CcIconRow(
                      icon: CupertinoIcons.sparkles,
                      color: c.purple,
                      label: l.setNavAi,
                      onTap: () => go(const AiSettingsPage()),
                    ),
                    CcIconRow(
                      icon: CupertinoIcons.person_2_fill,
                      color: c.teal,
                      label: l.teamAgentDefaultName,
                      onTap: () => go(const TeamAgentPage()),
                    ),
                    CcIconRow(
                      icon: CupertinoIcons.globe,
                      color: c.blue,
                      label: l.aegTitle,
                      onTap: () => go(EgressPage(back: l.setTitle)),
                    ),
                    CcIconRow(
                      icon: CupertinoIcons.square_grid_2x2_fill,
                      color: c.teal,
                      label: l.mkTitle,
                      value: installed == null ? null : l.mSetMarketCount(installed),
                      onTap: () =>
                          Navigator.of(context).push(CupertinoPageRoute<void>(builder: (_) => const MarketPage())),
                    ),
                    CcIconRow(
                      icon: CupertinoIcons.link,
                      color: c.blue,
                      label: l.setNavConnectors,
                      value: connectors == null
                          ? null
                          : expired > 0
                          ? l.mSetConnectorsExpired(expired, connectors.length)
                          : l.mSetConnectorsN(connectors.length),
                      onTap: () => live(const ConnectorsPage()),
                    ),
                    CcIconRow(
                      icon: CupertinoIcons.square_stack_3d_up_fill,
                      color: c.indigo,
                      label: l.setNavProjects,
                      onTap: () => go(const ProjectsPage()),
                    ),
                    CcIconRow(
                      icon: CupertinoIcons.person_2_fill,
                      color: c.green,
                      label: l.mSetOrg,
                      badge: issues,
                      onTap: () => go(const OrgPage()),
                    ),
                  ],
                ),
                CcSection(l.mSetSelf),
                CcGroup(
                  rows: [
                    CcIconRow(
                      icon: CupertinoIcons.person_fill,
                      color: c.orange,
                      label: l.mSetAccount,
                      onTap: () => go(const AccountPage()),
                    ),
                    CcIconRow(
                      icon: CupertinoIcons.bell_fill,
                      color: c.red,
                      label: l.setNavNotify,
                      value: notify == null ? null : (notify.dndEnabled ? l.mSetDnd(notify.dndStart) : null),
                      onTap: () => go(const NotifyPage()),
                    ),
                    CcIconRow(
                      icon: CupertinoIcons.desktopcomputer,
                      color: c.text3,
                      label: l.mSetRunner,
                      trailing: online == null
                          ? const SizedBox.shrink()
                          : Text(
                              online > 0 ? l.mSetRunnerOn(online) : l.mSetRunnerOff,
                              style: TextStyle(
                                fontSize: 14,
                                fontWeight: FontWeight.w600,
                                color: online > 0 ? c.inkGreen : c.inkOrange,
                              ),
                            ),
                    ),
                  ],
                ),
              ],
            ),
          ),
        ],
      ),
    );
  }
}

/// A ticket platform's collection: whether reports came in lately (PC 来源采集, read only here).
class _SourceRow extends StatelessWidget {
  const _SourceRow(this.s, {required this.onTap});
  final CollectStatus s;
  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) {
    final l = L.of(context);
    final c = context.cc;
    final (text, color) = switch (sourceState(s)) {
      SourceState.failed => (s.nextRunAt == null ? l.ikSrcFailed : l.mSetSrcRetrying, c.inkRed),
      SourceState.stale => (l.ikSrcStale, c.inkOrange),
      SourceState.never => (l.ikSrcNever, c.text3),
      SourceState.ok => (s.lastOkAt == null ? l.ikSrcOk : ago(l, s.lastOkAt!), c.inkGreen),
    };
    return CcIconRow(
      icon: CupertinoIcons.tray_arrow_down_fill,
      color: c.indigo,
      label: s.name,
      onTap: onTap,
      trailing: Text(
        text,
        style: TextStyle(fontSize: 14, fontWeight: FontWeight.w600, color: color),
      ),
    );
  }
}
