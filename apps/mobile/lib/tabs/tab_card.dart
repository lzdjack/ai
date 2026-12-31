// 标签的「名片」（docs/10 §8.2，电脑端是 packages/workbench-ui/src/tabs/card.ts）：标签条和「…」菜单照事项的页面配置
// 一个个找名片再显示，没有名片的不显示。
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
    this.count,
    this.menu,
    this.view,
    this.open,
    this.round,
    this.due,
    this.refresh,
    this.fills = false,
  });

  /// 页面配置里写的编号
  final String id;

  /// 默认名字，已经带上 [count] 的数
  final String Function(L l, int n) label;

  /// 名字后面的数
  final int Function(DeliveryCard? card)? count;

  /// 一次看完结果时没有标签条，「…」菜单里怎么说；空着就不进菜单
  final String Function(L l)? menu;

  /// 点开才建的内容；对话由工单页自己画
  final Widget Function(TabPlace at)? view;

  /// 不在标签里显示，点了另外打开
  final void Function(BuildContext context, TabPlace at, DeliveryCard? card)? open;

  /// 下拉时重读哪一轮
  final TicketRound? Function(TicketDetail d)? round;

  /// 人要在这里接着做：团队去掉了也显示
  final bool Function(TicketDetail d)? due;

  /// 下拉时另外重读什么
  final void Function(WidgetRef ref, String id)? refresh;

  /// 占满标签条下面的地方，自己滚动（插件的网页）
  final bool fills;

  String text(L l, PlacedEntry e, DeliveryCard? card) {
    final n = count?.call(card) ?? 0;
    return switch (e.name) {
      null => label(l, n),
      final name => count == null ? name : '$name $n',
    };
  }
}

final _own = {
  for (final x in [...commonTabs, ...codeTabs]) x.id: x,
};

bool isOwnTab(String id) => _own.containsKey(id);

/// 这一页显示哪些标签，按配置的先后。[open] 是正开着的：自带的标签团队去掉了，从对话里的「看日志」这类地方照样点得进去，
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
