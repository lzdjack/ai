// 插件市场 (定稿图 `移动端-插件市场-按来源` screen 1; 06 §12.6 第 2 条): 全部 / 已安装 / 我发布的, then the plugins
// grouped by where they come from — 官方认证, 本空间, 分享给我, 社区, each external market. A group's 「全部 ›」 page
// is not built (nor on the computer). The list is read a page at a time with 加载更多 at its end (定稿图
// `移动端-插件市场-分页加载`); search and segments are the server's, over every plugin.
import 'dart:async';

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

class MarketPage extends ConsumerStatefulWidget {
  const MarketPage({super.key});

  @override
  ConsumerState<MarketPage> createState() => _MarketPageState();
}

class _MarketPageState extends ConsumerState<MarketPage> {
  var _filter = Filter2.all;
  var _word = '';
  Timer? _typing;
  Counts3? _counts;
  final _search = TextEditingController();
  final _scroll = ScrollController();
  var _searching = false;

  @override
  void initState() {
    super.initState();
    _search.addListener(() {
      _typing?.cancel();
      _typing = Timer(const Duration(milliseconds: 250), () => setState(() => _word = _search.text.trim()));
    });
  }

  @override
  void dispose() {
    _typing?.cancel();
    _search.dispose();
    _scroll.dispose();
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
    final query = (filter: _filter, q: _word);
    final market = ref.watch(marketProvider(query));
    final list = market.value;
    // the segments' counts are the same whatever is searched: they stay while another list is read
    final counts = _counts = list?.last.counts ?? _counts;
    final groups = list == null
        ? const <MarketGroup>[]
        : groupMarket(list, l, byExecutor: _filter == Filter2.installed);
    final onExec = groups.any((g) => g.key == 'executor');
    return CcPushedPage(
      child: Column(
        children: [
          CcNavBar(
            back: l.setTitle,
            title: l.mkTitle,
            trailing: CcNavButton(
              icon: CupertinoIcons.search,
              onTap: () {
                setState(() => _searching = !_searching);
                if (!_searching) _search.clear();
                // the box is at the top of the list, out of sight from further down
                if (_searching && _scroll.hasClients) _scroll.jumpTo(0);
              },
            ),
          ),
          Expanded(
            child: CustomScrollView(
              controller: _scroll,
              physics: const BouncingScrollPhysics(parent: AlwaysScrollableScrollPhysics()),
              slivers: [
                CupertinoSliverRefreshControl(onRefresh: ref.read(marketProvider(query).notifier).reload),
                SliverPadding(
                  padding: const EdgeInsets.fromLTRB(16, 4, 16, 40),
                  sliver: SliverList.list(
                    children: [
                      if (_searching) ...[
                        CcInput(controller: _search, icon: CupertinoIcons.search, placeholder: l.mkSearch),
                        const SizedBox(height: 10),
                      ],
                      CcSegmented<Filter2>(
                        value: _filter,
                        onChanged: (f) => setState(() => _filter = f),
                        items: [
                          (Filter2.all, Text(l.wbListAll)),
                          (Filter2.installed, Text(l.mkFilterInstalled(counts?.installed ?? 0))),
                          (Filter2.mine, Text(l.mkFilterMine(counts?.mine ?? 0))),
                        ],
                      ),
                      if (!market.hasValue && !market.hasError)
                        const Padding(padding: EdgeInsets.only(top: 40), child: CupertinoActivityIndicator())
                      else if (market.hasError && !market.hasValue)
                        Padding(
                          padding: const EdgeInsets.only(top: 40),
                          child: Column(
                            children: [
                              Text(l.mkPageFailedAll, style: TextStyle(color: c.inkRed, fontSize: 15)),
                              CupertinoButton(
                                onPressed: () => ref.invalidate(marketProvider(query)),
                                child: Text(l.mkPageRetry, style: TextStyle(color: c.inkBlue)),
                              ),
                            ],
                          ),
                        )
                      else if (groups.isEmpty)
                        Padding(
                          padding: const EdgeInsets.only(top: 40),
                          child: Text(
                            _word.isNotEmpty
                                ? l.mkNoneSearch
                                : _filter == Filter2.mine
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
                              CcCount(g.count),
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
                      if (list != null && list.last.hasMore)
                        _More(list: list, onMore: ref.read(marketProvider(query).notifier).more),
                      // the phone shows these states; acting on them is the computer's (02 手机端和 PC 端的一致口径)
                      if (_filter == Filter2.installed && groups.isNotEmpty)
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

/// The end of the rows read so far: how many of how many, and 加载更多 / 正在加载 / 重试.
class _More extends StatelessWidget {
  const _More({required this.list, required this.onMore});
  final MarketList list;
  final VoidCallback onMore;

  @override
  Widget build(BuildContext context) {
    final l = L.of(context);
    final c = context.cc;
    final failed = list.more == MarketMore.failed;
    final busy = list.more == MarketMore.busy;
    return Padding(
      padding: const EdgeInsets.only(top: 14),
      child: Column(
        children: [
          Text(
            failed ? l.mkPageFailed : l.mkPageShown(list.rows.length, list.last.total),
            textAlign: TextAlign.center,
            style: TextStyle(fontSize: 12, color: failed ? c.inkRed : c.text3),
          ),
          const SizedBox(height: 8),
          CcPrimaryButton(
            secondary: true,
            leading: busy ? const CupertinoActivityIndicator(radius: 8) : null,
            label: busy
                ? l.mkPageLoading
                : failed
                ? l.mkPageRetry
                : l.mkPageMore,
            onPressed: onMore,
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
