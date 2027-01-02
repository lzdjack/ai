// 任务页「打开」里每一项的「名片」（docs/10 §8.2、§17.16 第 33 条，电脑端是 packages/workbench-ui/src/tabs/card.ts）：
// 照事项的页面配置一个个找名片再显示，没有名片的不显示。
import 'package:cupertino_ui/cupertino_ui.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../api/export.dart';
import '../core/item_page.dart';
import '../core/plugins.dart';
import '../l10n/app_localizations.dart';
import 'code/cards.dart';
import 'common/cards.dart';
import 'common/team_tabs.dart';

/// 标签的内容能用到的
typedef TabPlace = ({String id, VoidCallback onUnbuilt, void Function([String? file]) onChange});

class TabCard {
  const TabCard({
    required this.id,
    required this.label,
    this.icon = CupertinoIcons.square_grid_2x2,
    this.from,
    this.has,
    this.view,
    this.open,
    this.round,
    this.due,
    this.refresh,
    this.fills = false,
  });

  /// 页面配置里写的编号
  final String id;

  /// 默认名字
  final String Function(L l) label;
  final IconData icon;

  /// 哪个插件带来的
  final String? from;

  /// 有没有内容：没有的不列在「打开」里；空着就是一直有
  final bool Function(TicketDetail d)? has;

  /// 点开才建的内容；对话就是任务页自己
  final Widget Function(TabPlace at)? view;

  /// 不用通用的那一页，点了另外打开
  final void Function(TabPlace at)? open;

  /// 下拉时重读哪一轮
  final TicketRound? Function(TicketDetail d)? round;

  /// 人要在这里接着做：团队去掉了也显示
  final bool Function(TicketDetail d)? due;

  /// 下拉时另外重读什么
  final void Function(WidgetRef ref, String id)? refresh;

  /// 占满标题下面的地方，自己滚动（插件的网页）
  final bool fills;

  /// 团队改过名字的用改过的
  String text(L l, PlacedEntry e) => e.name ?? label(l);
}

final _own = {
  for (final x in [...commonTabs, ...codeTabs]) x.id: x,
};

bool isOwnTab(String id) => _own.containsKey(id);

/// 「打开」里列哪些，按配置的先后。[open] 是正开着的：自带的标签团队去掉了，从对话里的「看日志」这类地方照样点得进去，
/// 开着的时候排在最后；人要在里面接着做的（due）也一样（docs/10 §8.3）。
List<(PlacedEntry, TabCard)> tabBar(
  ItemPage page, [
  List<PluginPage> plugins = const [],
  String? open,
  TicketDetail? d,
]) {
  final theirs = {for (final p in plugins) p.placeId: pluginTab(p)};
  final placed = placedEntries(page.tabs, kept: keptTabs, plugins: [...theirs.keys]);
  return [
    for (final e in [
      ...placed,
      for (final x in _own.values)
        if ((x.id == open || (d != null && (x.due?.call(d) ?? false))) && !placed.any((e) => e.id == x.id))
          (id: x.id, name: page.tabs.where((e) => e.id == x.id).firstOrNull?.name, loose: false),
    ])
      if (isMyTab(e.id) ? builtTab(e) : _own[e.id] ?? theirs[e.id] case final card?) (e, card),
  ];
}
