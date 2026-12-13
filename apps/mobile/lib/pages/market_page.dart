// 插件市场 (定稿图 `移动端-插件市场-按来源` screen 1; 06 §12.6 第 2 条): 全部 / 已安装 / 我发布的, then the plugins
// grouped by where they come from — 官方认证, 本空间, 分享给我, 社区, each external market. A group's 「全部 ›」 page
// is not built (nor on the computer); every plugin of a group is listed in it.
import 'package:cupertino_ui/cupertino_ui.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../api/export.dart';
import '../core/market.dart';
import '../core/theme.dart';
import '../l10n/app_localizations.dart';
import '../ui/page_parts.dart';
import '../ui/tab_bar.dart';
import '../ui/widgets.dart';
import 'market_detail_page.dart';

enum _Filter { all, installed, mine }

class MarketPage extends ConsumerStatefulWidget {
  const MarketPage({super.key});

  @override
  ConsumerState<MarketPage> createState() => _MarketPageState();
}

class _MarketPageState extends ConsumerState<MarketPage> {
  var _filter = _Filter.all;
  final _search = TextEditingController();
  var _searching = false;

  @override
  void initState() {
    super.initState();
    _search.addListener(() => setState(() {}));
  }

  @override
  void dispose() {
    _search.dispose();
    super.dispose();
  }

  void _open(ModuleRow m, {bool install = false}) => Navigator.of(context).push(
    CupertinoPageRoute<void>(
      builder: (_) => MarketDetailPage(id: m.id, installNow: install),
    ),
  );

  @override
  Widget build(BuildContext context) {
    final l = L.of(context);
    final c = context.cc;
    final market = ref.watch(marketProvider);
    final all = market.value ?? const <ModuleRow>[];
    final word = _search.text.trim().toLowerCase();
    final shown = [
      for (final m in all)
        if ((_filter == _Filter.all || (_filter == _Filter.installed ? isInstalled(m) : (m.package?.byMe ?? false))) &&
            (word.isEmpty || '${m.name} ${m.id} ${kindsOf(m, l)}'.toLowerCase().contains(word)))
          m,
    ];
    final groups = groupMarket(shown, l, byExecutor: _filter == _Filter.installed);
    final onExec = groups.any((g) => g.key == 'executor');
    return CcPushedPage(
      child: Column(
        children: [
          CcNavBar(
            back: l.setTitle,
            title: l.mkTitle,
            trailing: CcNavButton(
              icon: CupertinoIcons.search,
              onTap: () => setState(() {
                _searching = !_searching;
                if (!_searching) _search.clear();
              }),
            ),
          ),
          Expanded(
            child: CustomScrollView(
              physics: const BouncingScrollPhysics(parent: AlwaysScrollableScrollPhysics()),
              slivers: [
                CupertinoSliverRefreshControl(onRefresh: ref.read(marketProvider.notifier).reload),
                SliverPadding(
                  padding: const EdgeInsets.fromLTRB(16, 4, 16, 40),
                  sliver: SliverList.list(
                    children: [
                      if (_searching) ...[
                        CcInput(controller: _search, icon: CupertinoIcons.search, placeholder: l.mkSearch),
                        const SizedBox(height: 10),
                      ],
                      CcSegmented<_Filter>(
                        value: _filter,
                        onChanged: (f) => setState(() => _filter = f),
                        items: [
                          (_Filter.all, Text(l.wbListAll)),
                          (_Filter.installed, Text(l.mkFilterInstalled(all.where(isInstalled).length))),
                          (_Filter.mine, Text(l.mkFilterMine(all.where((m) => m.package?.byMe ?? false).length))),
                        ],
                      ),
                      if (!market.hasValue && !market.hasError)
                        const Padding(padding: EdgeInsets.only(top: 40), child: CupertinoActivityIndicator())
                      else if (market.hasError && !market.hasValue)
                        Padding(
                          padding: const EdgeInsets.only(top: 40),
                          child: Column(
                            children: [
                              Text(failText(market.error!, l), style: TextStyle(color: c.text2, fontSize: 15)),
                              CupertinoButton(
                                onPressed: ref.read(marketProvider.notifier).reload,
                                child: Text(l.mHomeRetry, style: TextStyle(color: c.inkBlue)),
                              ),
                            ],
                          ),
                        )
                      else if (groups.isEmpty)
                        Padding(
                          padding: const EdgeInsets.only(top: 40),
                          child: Text(
                            word.isNotEmpty
                                ? l.mkNoneSearch
                                : _filter == _Filter.mine
                                ? l.mkNoneMine
                                : l.mkNoneAll,
                            textAlign: TextAlign.center,
                            style: TextStyle(color: c.text3),
                          ),
                        ),
                      for (final g in groups) ...[
                        Padding(
                          padding: const EdgeInsets.fromLTRB(6, 12, 6, 6),
                          child: Row(
                            children: [
                              Text(
                                g.label,
                                style: TextStyle(fontSize: 12.5, fontWeight: FontWeight.w600, color: c.text3),
                              ),
                              const SizedBox(width: 6),
                              CcCount(g.items.length),
                            ],
                          ),
                        ),
                        CcGlass(
                          raised: true,
                          padding: const EdgeInsets.all(4),
                          child: Column(
                            children: [
                              for (final (i, m) in g.items.indexed) ...[
                                if (i > 0) Container(height: 1, margin: const EdgeInsets.only(left: 59), color: c.hair),
                                _MarketRow(
                                  m: m,
                                  onExec: g.key == 'executor',
                                  onTap: () => _open(m),
                                  onInstall: () => _open(m, install: true),
                                ),
                              ],
                            ],
                          ),
                        ),
                      ],
                      // the phone shows these states; acting on them is the computer's (02 手机端和 PC 端的一致口径)
                      if (_filter == _Filter.installed && groups.isNotEmpty)
                        Padding(
                          padding: const EdgeInsets.fromLTRB(6, 12, 6, 0),
                          child: Text(
                            onExec ? l.mMkOnPcExec : l.mMkOnPc,
                            style: TextStyle(fontSize: 12, color: c.text3, height: 1.55),
                          ),
                        ),
                    ],
                  ),
                ),
              ],
            ),
          ),
        ],
      ),
    );
  }
}

/// `.mrow`: the mark, the name with 官方认证 or 社区, what it adds; at the right 已停用, 待批准 or 可升级 (in the
/// computer's order, 定稿图 `移动端-插件状态与部署说明` screen 1), else ✓ 已装, 安装, or a chevron for a community
/// plugin (it is looked at before it is installed: its data goes to the author's servers).
class _MarketRow extends StatelessWidget {
  const _MarketRow({required this.m, required this.onTap, required this.onInstall, this.onExec = false});
  final ModuleRow m;

  /// in 跑在我们的执行器上: the executor stands where the source tag would (定稿图 screen 2)
  final bool onExec;
  final VoidCallback onTap;
  final VoidCallback onInstall;

  @override
  Widget build(BuildContext context) {
    final l = L.of(context);
    final c = context.cc;
    final wait = waitingOf(m);
    final exec = executorOf(m);
    final Widget right = m.state == ModuleRowState.disabled
        ? CcTag(l.mkBadgeDisabled)
        : exec != null && exec.state != ModuleServiceExecutorState.running
        ? execTag(exec, l)
        : wait.scopes + wait.keys > 0
        ? CcTag(l.mkBadgeWaiting, tone: CcTagTone.orange)
        : m.review?.isNotEmpty ?? false
        ? CcTag(l.mkBadgeReview, tone: CcTagTone.blue)
        : isInstalled(m) && m.upgradable
        ? CcTag(l.mkBadgeUpgrade, tone: CcTagTone.orange)
        : m.undeclared
        ? CcTag(l.mkBadgeUndeclared, tone: CcTagTone.orange)
        : exec != null
        ? execTag(exec, l)
        : isInstalled(m)
        ? Row(
            mainAxisSize: MainAxisSize.min,
            children: [
              Icon(CupertinoIcons.checkmark_alt, size: 14, color: c.text3),
              const SizedBox(width: 3),
              Text(
                l.mMkInstalled,
                style: TextStyle(fontSize: 12.5, fontWeight: FontWeight.w600, color: c.text3),
              ),
            ],
          )
        : m.origin != ModuleRowOrigin.community && m.manage.allowed
        ? GestureDetector(
            behavior: HitTestBehavior.opaque,
            onTap: onInstall,
            child: SizedBox(
              height: 44,
              child: Center(
                child: Container(
                  height: 30,
                  padding: const EdgeInsets.symmetric(horizontal: 13),
                  alignment: Alignment.center,
                  decoration: BoxDecoration(color: tint(c.blue, .13), borderRadius: BorderRadius.circular(15)),
                  child: Text(
                    m.state == ModuleRowState.uninstalled ? l.mkReinstall : l.mkInstall,
                    style: TextStyle(fontSize: 13, fontWeight: FontWeight.w700, color: c.inkBlue),
                  ),
                ),
              ),
            ),
          )
        : Icon(CupertinoIcons.chevron_right, size: 15, color: c.text3);
    return GestureDetector(
      behavior: HitTestBehavior.opaque,
      onTap: onTap,
      child: ConstrainedBox(
        constraints: const BoxConstraints(minHeight: 60),
        child: Padding(
          padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 8),
          child: Row(
            children: [
              CcPluginMark(moduleId: m.id, name: m.name, svg: m.icon, size: 36),
              const SizedBox(width: 11),
              Expanded(
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Row(
                      children: [
                        Flexible(
                          child: Text(
                            m.name,
                            maxLines: 1,
                            overflow: TextOverflow.ellipsis,
                            style: TextStyle(fontSize: 14, fontWeight: FontWeight.w700, color: c.text),
                          ),
                        ),
                        const SizedBox(width: 6),
                        if (!onExec) ?sourceTag(m, l),
                      ],
                    ),
                    const SizedBox(height: 2),
                    Text(
                      exec?.name ?? kindsOf(m, l),
                      maxLines: 1,
                      overflow: TextOverflow.ellipsis,
                      style: TextStyle(fontSize: 12, color: c.text3),
                    ),
                  ],
                ),
              ),
              const SizedBox(width: 8),
              right,
            ],
          ),
        ),
      ),
    );
  }
}

/// How the service on an executor is doing (定稿图 `移动端-插件跑在执行器上` screen 2): 运行中, 启动中, 启动失败 or
/// 执行器离线.
CcTag execTag(ModuleServiceExecutor x, L l) => switch (x.state) {
  ModuleServiceExecutorState.failed => CcTag(l.mkBadgeExecFailed, tone: CcTagTone.red),
  ModuleServiceExecutorState.offline => CcTag(l.mkBadgeExecOffline),
  ModuleServiceExecutorState.starting => CcTag(l.mkBadgeExecStarting, tone: CcTagTone.blue),
  _ => CcTag(l.mkSrcStateRunning, tone: CcTagTone.green),
};

/// 「官方认证」 (blue, with the shield) or 「社区」 (gray) after a plugin's name.
Widget? sourceTag(ModuleRow m, L l) => m.official
    ? CcTag(l.mkGroupOfficial, tone: CcTagTone.blue, icon: CupertinoIcons.shield)
    : m.origin == ModuleRowOrigin.community
    ? CcTag(l.mkBadgeCommunity)
    : null;
