// The signed-in app: one root page per tab under the floating tab bar (01 §16.4 item 2: a root page always has
// the bar, exactly one tab chosen). Built so far: 工单, the plugin page in the extension slot (M3s), and from the
// avatar 设置 → 插件市场 (M2v-8); the other tabs and the pages a ticket or the bell open say so and point to the
// computer.
import 'package:cupertino_ui/cupertino_ui.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../core/plugins.dart';
import '../core/tickets.dart';
import '../core/theme.dart';
import '../l10n/app_localizations.dart';
import '../ui/tab_bar.dart';
import '../gen/tokens.dart';
import '../ui/widgets.dart';
import 'home_page.dart';
import 'plugin_page.dart';
import 'settings_page.dart';
import 'ticket_page.dart';

class ShellPage extends ConsumerStatefulWidget {
  const ShellPage({super.key});

  @override
  ConsumerState<ShellPage> createState() => _ShellPageState();
}

class _ShellPageState extends ConsumerState<ShellPage> {
  var _tab = CcTab.chat;

  void _soon() => showCupertinoDialog<void>(
    context: context,
    barrierDismissible: true,
    builder: (context) => CupertinoAlertDialog(
      content: Text(L.of(context).mTabSoon),
      actions: [
        CupertinoDialogAction(
          isDefaultAction: true,
          onPressed: () => Navigator.of(context).pop(),
          child: Text(L.of(context).plActionOk),
        ),
      ],
    ),
  );

  @override
  Widget build(BuildContext context) {
    final l = L.of(context);
    final c = context.cc;
    final plugin = ref.watch(currentPluginPageProvider);
    final tab = _tab == CcTab.plugin && plugin == null ? CcTab.chat : _tab;
    return CupertinoPageScaffold(
      backgroundColor: const Color(0x00000000),
      child: CcWallpaper(
        child: CcPhoneWidth(
          child: Stack(
            children: [
              Positioned.fill(
                child: SafeArea(
                  bottom: false,
                  child: tab == CcTab.chat
                      ? HomePage(
                          onOpen: _soon,
                          onTicket: (id) => Navigator.of(context).push(
                            CupertinoPageRoute<void>(
                              builder: (_) => TicketPage(id: id, onUnbuilt: _soon),
                            ),
                          ),
                          onAvatar: () =>
                              Navigator.of(context)
                                  .push(CupertinoPageRoute<void>(builder: (_) => SettingsPage(onUnbuilt: _soon))),
                        )
                      : tab == CcTab.plugin
                      // the interface ends above the tab bar, so nothing of it is covered
                      ? Padding(
                          padding: const EdgeInsets.only(bottom: 24 + CcSize.mTabbarH + 10),
                          child: PluginPageView(page: plugin!, onUnbuilt: _soon),
                        )
                      : Center(
                          child: Padding(
                            padding: const EdgeInsets.all(32),
                            child: Text(
                              l.mTabSoon,
                              textAlign: TextAlign.center,
                              style: TextStyle(fontSize: 15, color: c.text2),
                            ),
                          ),
                        ),
                ),
              ),
              Positioned(
                left: 14,
                right: 14,
                bottom: 24,
                child: CcFloatingTabBar(
                  active: tab,
                  onSelect: (t) => setState(() => _tab = t),
                  labels: {
                    CcTab.ai: l.shellDockAi,
                    CcTab.chat: l.shellDockChat,
                    CcTab.release: l.shellDockRelease,
                    if (plugin != null) CcTab.plugin: plugin.view.title,
                    CcTab.skills: l.shellDockSkills,
                  },
                  badges: {CcTab.chat: ref.watch(waitingCountProvider)},
                  plugin: plugin == null ? null : pluginMark(plugin),
                ),
              ),
            ],
          ),
        ),
      ),
    );
  }
}
