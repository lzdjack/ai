// The page in the tab bar's extension slot (定稿图 `移动端-插件自带界面`, M3s): above the title, which plugin it
// comes from and whether that is official, the company's own or installed with the deployment (06 §12.2
// 「防冒充」); tapping the title lists every plugin page to put in the slot; a page the plugin made for computers
// only says to open it there. The interface itself is ui/plugin_web_view.dart.
import 'package:cupertino_ui/cupertino_ui.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../core/plugins.dart';
import '../core/session.dart';
import '../core/theme.dart';
import '../l10n/app_localizations.dart';
import '../ui/plugin_web_view.dart';
import '../ui/tab_bar.dart';
import '../ui/widgets.dart';

String sourceText(L l, PluginSource s) => switch (s) {
  PluginSource.official => l.mPluginSourceOfficial,
  PluginSource.custom => l.mPluginSourceCustom,
  PluginSource.bundled => l.mPluginSourceBundled,
};

CcPluginMark pluginMark(PluginPage p, {double size = 42}) =>
    CcPluginMark(moduleId: p.view.moduleId, name: p.view.moduleName, svg: p.view.icon, size: size);

class PluginPageView extends ConsumerWidget {
  const PluginPageView({super.key, required this.page, required this.onUnbuilt});
  final PluginPage page;
  final VoidCallback onUnbuilt;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    // a rollback from the release page opens the page anew on it
    final focus = ref.watch(pluginFocusProvider);
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        _Head(page: page, onAvatar: onUnbuilt),
        const SizedBox(height: 10),
        Expanded(
          child: page.onPhone
              ? switch (ref.watch(pluginOpeningProvider(page))) {
                  AsyncData(:final value) => PluginWebView(
                    key: ValueKey('${page.key}|$focus'),
                    page: page,
                    opening: value,
                    focus: focus,
                    onUnbuilt: onUnbuilt,
                  ),
                  AsyncError(:final error) => PluginFailed(
                    text: error is ApiFailure ? error.message : '$error',
                    onRetry: () => ref.invalidate(pluginOpeningProvider(page)),
                  ),
                  _ => const Center(child: CupertinoActivityIndicator()),
                }
              : Column(
                  crossAxisAlignment: CrossAxisAlignment.stretch,
                  children: [PluginDesktopOnly(page: page)],
                ),
        ),
      ],
    );
  }
}

class _Head extends ConsumerWidget {
  const _Head({required this.page, required this.onAvatar});
  final PluginPage page;
  final VoidCallback onAvatar;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final c = context.cc;
    final l = L.of(context);
    final me = ref.watch(authProvider.select((a) => a.me));
    final many = (ref.watch(pluginPagesProvider).value?.length ?? 0) > 1;
    return Padding(
      padding: const EdgeInsets.fromLTRB(18, 18, 18, 0),
      child: Row(
        children: [
          Expanded(
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Text(
                  l.mPluginFrom(page.view.moduleName, sourceText(l, page.source)),
                  maxLines: 1,
                  overflow: TextOverflow.ellipsis,
                  style: TextStyle(fontSize: 12.5, fontWeight: FontWeight.w600, color: c.text3),
                ),
                const SizedBox(height: 2),
                GestureDetector(
                  behavior: HitTestBehavior.opaque,
                  onTap: many ? () => _choose(context) : null,
                  child: Row(
                    children: [
                      Flexible(
                        child: Text(
                          page.view.title,
                          maxLines: 1,
                          overflow: TextOverflow.ellipsis,
                          style: TextStyle(
                            fontSize: 32,
                            fontWeight: FontWeight.w800,
                            letterSpacing: .3,
                            height: 1.15,
                            color: c.text,
                          ),
                        ),
                      ),
                      if (many) ...[
                        const SizedBox(width: 4),
                        Icon(CupertinoIcons.chevron_down, size: 18, color: c.text3),
                      ],
                    ],
                  ),
                ),
              ],
            ),
          ),
          if (me != null)
            GestureDetector(
              onTap: onAvatar,
              child: CcAvatar(name: me.displayName, size: 38),
            ),
        ],
      ),
    );
  }

  void _choose(BuildContext context) {
    final box = context.findRenderObject()! as RenderBox;
    final top = box.localToGlobal(Offset(0, box.size.height + 8)).dy;
    showGeneralDialog<void>(
      context: context,
      barrierDismissible: true,
      barrierLabel: '',
      barrierColor: context.cc.scrimLight,
      transitionDuration: const Duration(milliseconds: 160),
      pageBuilder: (_, _, _) => _PageList(top: top),
      transitionBuilder: (_, a, _, child) => FadeTransition(opacity: a, child: child),
    );
  }
}

/// 插件页面 · N: every Dock page with an interface, the chosen one ticked; the computer-only ones say so.
class _PageList extends ConsumerWidget {
  const _PageList({required this.top});
  final double top;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final c = context.cc;
    final l = L.of(context);
    final pages = ref.watch(pluginPagesProvider).value ?? const <PluginPage>[];
    final on = ref.watch(currentPluginPageProvider);
    return Stack(
      children: [
        Positioned(
          left: 12,
          right: 56,
          top: top,
          child: CcGlass(
            radius: 20,
            // the plugin's page below is a web view the glass can't blur
            overlay: true,
            shadow: true,
            padding: const EdgeInsets.symmetric(vertical: 6, horizontal: 2),
            child: Column(
              mainAxisSize: MainAxisSize.min,
              crossAxisAlignment: CrossAxisAlignment.stretch,
              children: [
                Padding(
                  padding: const EdgeInsets.fromLTRB(14, 4, 14, 6),
                  child: Text(
                    l.mPluginPages(pages.length),
                    style: TextStyle(fontSize: 12, fontWeight: FontWeight.w600, color: c.text3),
                  ),
                ),
                for (final (i, p) in pages.indexed) ...[
                  if (i > 0) Container(height: .5, margin: const EdgeInsets.only(left: 51), color: c.hair),
                  GestureDetector(
                    behavior: HitTestBehavior.opaque,
                    onTap: () {
                      ref.read(pluginTabProvider.notifier).choose(p.key);
                      Navigator.of(context).pop();
                    },
                    child: ConstrainedBox(
                      constraints: const BoxConstraints(minHeight: 52),
                      child: Padding(
                        padding: const EdgeInsets.symmetric(horizontal: 12),
                        child: Row(
                          children: [
                            SizedBox(
                              width: 16,
                              child: p.key == on?.key
                                  ? Icon(CupertinoIcons.checkmark_alt, size: 16, color: c.inkBlue)
                                  : null,
                            ),
                            const SizedBox(width: 11),
                            pluginMark(p, size: 28),
                            const SizedBox(width: 11),
                            Expanded(
                              child: Column(
                                crossAxisAlignment: CrossAxisAlignment.start,
                                children: [
                                  Text(
                                    p.view.title,
                                    maxLines: 1,
                                    overflow: TextOverflow.ellipsis,
                                    style: TextStyle(fontSize: 14, fontWeight: FontWeight.w600, color: c.text),
                                  ),
                                  const SizedBox(height: 1),
                                  Text(
                                    // the plugin's name too when the page is called otherwise (看板 · 研发看板服务)
                                    p.view.moduleName == p.view.title
                                        ? sourceText(l, p.source)
                                        : '${sourceText(l, p.source)} · ${p.view.moduleName}',
                                    maxLines: 1,
                                    overflow: TextOverflow.ellipsis,
                                    style: TextStyle(fontSize: 11, color: c.text3),
                                  ),
                                ],
                              ),
                            ),
                            if (!p.onPhone)
                              Container(
                                height: 20,
                                padding: const EdgeInsets.symmetric(horizontal: 7),
                                alignment: Alignment.center,
                                decoration: BoxDecoration(color: c.fill, borderRadius: BorderRadius.circular(6)),
                                child: Text(
                                  l.mPluginDesktopTag,
                                  style: TextStyle(fontSize: 11, fontWeight: FontWeight.w600, color: c.text2),
                                ),
                              ),
                          ],
                        ),
                      ),
                    ),
                  ),
                ],
                Container(
                  margin: const EdgeInsets.only(top: 4),
                  padding: const EdgeInsets.fromLTRB(14, 8, 14, 4),
                  decoration: BoxDecoration(
                    border: Border(top: BorderSide(color: c.hair)),
                  ),
                  child: Text(l.mPluginPagesHint, style: TextStyle(fontSize: 11, height: 1.5, color: c.text3)),
                ),
              ],
            ),
          ),
        ),
      ],
    );
  }
}

/// `mobile: false`: the plugin made this page for computers only.
class PluginDesktopOnly extends StatelessWidget {
  const PluginDesktopOnly({super.key, required this.page});
  final PluginPage page;

  @override
  Widget build(BuildContext context) {
    final c = context.cc;
    final l = L.of(context);
    return Padding(
      padding: const EdgeInsets.fromLTRB(18, 4, 18, 0),
      child: CcGlass(
        radius: 18,
        padding: const EdgeInsets.symmetric(vertical: 22, horizontal: 16),
        child: Column(
          mainAxisSize: MainAxisSize.min,
          children: [
            Container(
              width: 54,
              height: 54,
              decoration: BoxDecoration(
                borderRadius: BorderRadius.circular(16),
                gradient: const LinearGradient(
                  begin: Alignment(-.4, -1),
                  end: Alignment(.4, 1),
                  colors: [Color(0xFF34D399), Color(0xFF0284C7)],
                ),
                boxShadow: const [
                  BoxShadow(color: Color(0x800284C7), offset: Offset(0, 12), blurRadius: 24, spreadRadius: -8),
                ],
              ),
              child: const Icon(CupertinoIcons.desktopcomputer, size: 26, color: Color(0xFFFFFFFF)),
            ),
            const SizedBox(height: 12),
            Text(
              l.mPluginDesktopTitle,
              style: TextStyle(fontSize: 16, fontWeight: FontWeight.w700, color: c.text),
            ),
            const SizedBox(height: 6),
            Text(
              l.mPluginDesktopBody(page.view.title),
              textAlign: TextAlign.center,
              style: TextStyle(fontSize: 12, height: 1.55, color: c.text2),
            ),
          ],
        ),
      ),
    );
  }
}
