// The signed-in app: one root page per tab under the floating tab bar (01 §16.4 item 2: a root page always has
// the bar, exactly one tab chosen). Built so far: 工单, 发布 (M3d-2), the plugin page in the extension slot (M3s;
// the rollback page there while a rollback plugin is on, M3d-4), and from the avatar 设置 → 插件市场 (M2v-8); the
// pages not built yet say so and point to the computer.
import 'dart:async';

import 'package:cupertino_ui/cupertino_ui.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../core/plugins.dart';
import '../core/invite.dart';
import '../core/live.dart';
import '../core/notices.dart';
import '../core/outbox.dart';
import '../core/onboarding.dart';
import '../core/push.dart';
import '../core/session.dart';
import '../core/release.dart';
import '../core/tickets.dart';
import '../core/theme.dart';
import '../l10n/app_localizations.dart';
import '../ui/tab_bar.dart';
import '../gen/tokens.dart';
import '../ui/widgets.dart';
import 'home_page.dart';
import 'plugin_page.dart';
import 'release_page.dart';
import 'request_page.dart';
import 'ai_colleague_page.dart';
import 'settings_page.dart';
import 'skills_page.dart';
import 'invite_sheet.dart';
import 'notices_sheet.dart';
import 'onboarding_page.dart';
import 'open_about.dart';
import 'ticket_page.dart';

/// The chosen tab; a page deeper in may switch it (「看回滚详情」 opens the rollback page in the extension slot).
final shellTabProvider = NotifierProvider<ShellTabNotifier, CcTab>(ShellTabNotifier.new);

class ShellTabNotifier extends Notifier<CcTab> {
  @override
  // 默认首屏是 AI 同事主对话 (01 §5, 2026-12-13)
  CcTab build() => CcTab.ai;

  void select(CcTab t) => state = t;
}

class ShellPage extends ConsumerStatefulWidget {
  const ShellPage({super.key});

  @override
  ConsumerState<ShellPage> createState() => _ShellPageState();
}

class _ShellPageState extends ConsumerState<ShellPage> {
  late final AppLifecycleListener _life;

  @override
  void initState() {
    super.initState();
    // a copied invitation is looked for on start and each time the app comes back (定稿图 `移动端-剪贴板识别邀请`)
    _life = AppLifecycleListener(onResume: _lookForInvite);
    WidgetsBinding.instance.addPostFrameCallback((_) async {
      // a push opened the app, or was opened while signed out or in another workspace
      _opened(ref.read(pushProvider).tap);
      await _lookForInvite();
      // 首次使用步骤器: someone who may add connectors, in a workspace with no code connector yet
      if (!mounted || ref.read(inviteProvider) != null) return;
      // listened to while asked: unwatched, the provider would be dropped before the keychain answers
      final keep = ref.listenManual(onboardingNeededProvider, (_, _) {});
      final bool needed;
      try {
        needed = await ref.read(onboardingNeededProvider.future);
      } finally {
        keep.close();
      }
      if (needed && mounted) {
        await Navigator.of(context).push(CupertinoPageRoute<void>(builder: (_) => const OnboardingPage()));
      }
    });
  }

  @override
  void dispose() {
    _life.dispose();
    super.dispose();
  }

  Future<void> _lookForInvite() async {
    await ref.read(inviteProvider.notifier).check();
    if (mounted && ref.read(inviteProvider) != null && ModalRoute.of(context)?.isCurrent == true) {
      await showInvite(context);
    }
  }

  /// A push was opened: what it is about (定稿图 `移动端-通知`「点开通知去哪」).
  void _opened(PushTap? t) {
    if (t == null || !mounted) return;
    final auth = ref.read(authProvider);
    if (t.workspaceId != auth.workspaceId && auth.me?.workspaces.any((w) => w.id == t.workspaceId) == true) {
      // the shell of that workspace opens it
      ref.read(authProvider.notifier).switchWorkspace(t.workspaceId);
      return;
    }
    ref.read(pushProvider.notifier).tapShown();
    unawaited(openAbout(context, ref, t.target, onUnbuilt: _soon));
  }

  Future<void> _bell() async {
    final n = await showNotices(context);
    if (n != null && mounted) await openAbout(context, ref, n.target, onUnbuilt: _soon);
  }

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
    ref.listen(pushProvider.select((p) => p.tap), (_, t) => _opened(t));
    // the change stream, open while this screen is (core/live.dart)
    ref.watch(liveProvider);
    // words written without network go out once there is one, whichever page is open (core/outbox.dart)
    ref.listen(outboxProvider, (_, _) {});
    final plugin = ref.watch(currentPluginPageProvider);
    final chosen = ref.watch(shellTabProvider);
    final tab = chosen == CcTab.plugin && plugin == null ? CcTab.chat : chosen;
    void openTicket(String id, {String tab = 'chat'}) => Navigator.of(context).push(
      CupertinoPageRoute<void>(
        builder: (_) => TicketPage(id: id, onUnbuilt: _soon, tab: tab),
      ),
    );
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
                          onBell: _bell,
                          // what waits for the caller after the review is answered on 发布
                          onTicket: (id) =>
                              openTicket(id, tab: ref.read(waitingReleaseProvider(id)) == null ? 'chat' : 'release'),
                          onRequest: (id) => Navigator.of(context).push(
                            CupertinoPageRoute<void>(
                              builder: (_) => RequestPage(id: id, onUnbuilt: _soon),
                            ),
                          ),
                          onAvatar: () =>
                              Navigator.of(context)
                                  .push(CupertinoPageRoute<void>(builder: (_) => const SettingsPage())),
                        )
                      : tab == CcTab.ai
                      ? AiColleagueTab(onUnbuilt: _soon)
                      : tab == CcTab.release
                      ? ReleasesPage(onTicket: openTicket, onUnbuilt: _soon)
                      : tab == CcTab.skills
                      ? const SkillsPage()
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
                  onSelect: ref.read(shellTabProvider.notifier).select,
                  labels: {
                    CcTab.ai: l.shellDockAi,
                    CcTab.chat: l.shellDockChat,
                    CcTab.release: l.shellDockRelease,
                    if (plugin != null) CcTab.plugin: plugin.view.title,
                    CcTab.skills: l.shellDockSkills,
                  },
                  badges: {
                    CcTab.chat: ref.watch(waitingCountProvider),
                    CcTab.release: ref.watch(releaseWaitingProvider),
                  },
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
