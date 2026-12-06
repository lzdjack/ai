// 设置 (定稿图 `移动端-Skills与设置` screen 3, opened from the avatar): who is signed in, then 「AI 与插件」 and
// 「我自己」. Built so far: 插件市场 (07 M3f, the part M2v-8 needed); the other rows say the phone does not have
// them yet. The 「收单」 group waits for its own task (M3f) with the connectors' state.
import 'package:cupertino_ui/cupertino_ui.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../core/market.dart';
import '../core/session.dart';
import '../core/theme.dart';
import '../gen/tokens.dart';
import '../l10n/app_localizations.dart';
import '../ui/page_parts.dart';
import '../ui/widgets.dart';
import 'market_page.dart';

class SettingsPage extends ConsumerWidget {
  const SettingsPage({super.key, required this.onUnbuilt});

  /// a page the phone does not have yet
  final VoidCallback onUnbuilt;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final l = L.of(context);
    final c = context.cc;
    final me = ref.watch(authProvider).me!;
    final installed = ref.watch(marketProvider).value?.where(isInstalled).length;
    return CcPushedPage(
      child: Column(
        children: [
          CcNavBar(back: l.wbListTitle, title: l.setTitle),
          Expanded(
            child: ListView(
              padding: const EdgeInsets.fromLTRB(16, 4, 16, 40),
              children: [
                GestureDetector(
                  behavior: HitTestBehavior.opaque,
                  onTap: onUnbuilt,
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
                CcSection(l.mSetAiPlugins),
                _Group(
                  rows: [
                    _Row(icon: CupertinoIcons.sparkles, color: c.purple, label: l.setNavAi, onTap: onUnbuilt),
                    _Row(
                      icon: CupertinoIcons.square_grid_2x2_fill,
                      color: c.teal,
                      label: l.mkTitle,
                      value: installed == null ? null : l.mSetMarketCount(installed),
                      onTap: () =>
                          Navigator.of(context).push(CupertinoPageRoute<void>(builder: (_) => const MarketPage())),
                    ),
                    _Row(icon: CupertinoIcons.link, color: c.blue, label: l.setNavConnectors, onTap: onUnbuilt),
                    _Row(
                      icon: CupertinoIcons.square_stack_3d_up_fill,
                      color: c.indigo,
                      label: l.setNavProjects,
                      onTap: onUnbuilt,
                    ),
                    _Row(icon: CupertinoIcons.person_2_fill, color: c.green, label: l.mSetOrg, onTap: onUnbuilt),
                  ],
                ),
                CcSection(l.mSetSelf),
                _Group(
                  rows: [
                    _Row(icon: CupertinoIcons.person_fill, color: c.orange, label: l.mSetAccount, onTap: onUnbuilt),
                    _Row(icon: CupertinoIcons.bell_fill, color: c.red, label: l.setNavNotify, onTap: onUnbuilt),
                    _Row(icon: CupertinoIcons.desktopcomputer, color: c.text3, label: l.mSetRunner, onTap: onUnbuilt),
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

class _Group extends StatelessWidget {
  const _Group({required this.rows});
  final List<Widget> rows;

  @override
  Widget build(BuildContext context) {
    final c = context.cc;
    return CcGlass(
      raised: true,
      padding: const EdgeInsets.all(4),
      child: Column(
        children: [
          for (final (i, r) in rows.indexed) ...[
            if (i > 0) Container(height: 1, margin: const EdgeInsets.only(left: 52, right: 8), color: c.hair),
            r,
          ],
        ],
      ),
    );
  }
}

/// `.cc-m-row`: a colored icon, the name, what it holds now, and the chevron.
class _Row extends StatelessWidget {
  const _Row({required this.icon, required this.color, required this.label, required this.onTap, this.value});
  final IconData icon;
  final Color color;
  final String label;
  final String? value;
  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) {
    final c = context.cc;
    return GestureDetector(
      behavior: HitTestBehavior.opaque,
      onTap: onTap,
      child: ConstrainedBox(
        constraints: const BoxConstraints(minHeight: 56),
        child: Padding(
          padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 8),
          child: Row(
            children: [
              Container(
                width: 30,
                height: 30,
                decoration: BoxDecoration(color: color, borderRadius: BorderRadius.circular(CcSize.rSm)),
                child: Icon(icon, size: 17, color: const Color(0xFFFFFFFF)),
              ),
              const SizedBox(width: 12),
              Expanded(
                child: Text(label, style: TextStyle(fontSize: 16, color: c.text)),
              ),
              if (value != null) ...[
                Text(value!, style: TextStyle(fontSize: 14, color: c.text2)),
                const SizedBox(width: 6),
              ],
              Icon(CupertinoIcons.chevron_right, size: 15, color: c.text3),
            ],
          ),
        ),
      ),
    );
  }
}
