// 一种事项的页面长什么样（docs/10 §8.1～§8.3）：标签、按钮、列表和「工单信息」放哪几样、怎么排。和电脑读同一份配置：
// 默认的那份由 `pnpm mobile:gen` 从 packages/core-protocol/src/item-page.ts 生成，怎么读也照抄那里。
import '../api/export.dart';
import '../gen/item_page.dart';

/// 放在页面上的一样东西；团队没改名字时 [name] 为空。
typedef PageEntry = ({String id, String? name});

class ItemPage {
  ItemPage.fromJson(Map<String, Object?> json)
    : tabs = _entries(json['tabs']),
      actions = _entries(json['actions']),
      side = _entries(json['side']),
      fields = _entries((json['list']! as Map)['fields']),
      groups = ((json['list']! as Map)['groups'] as List).cast(),
      filter = ItemFilterAt.fromJson(((json['list']! as Map)['filter'] as Map).cast());

  final List<PageEntry> tabs;
  final List<PageEntry> actions;

  /// 电脑的右栏，手机的「工单信息」
  final List<PageEntry> side;

  /// 列表每行第二排
  final List<PageEntry> fields;
  final List<String> groups;
  final ItemFilterAt filter;
}

List<PageEntry> _entries(Object? json) => [
  for (final x in (json! as List).cast<Map<String, Object?>>()) (id: x['id']! as String, name: x['name'] as String?),
];

final itemPage = ItemPage.fromJson(defaultItemPage);

/// 名单里真正要显示的，按先后：同一样只留第一个；去不掉的漏写了就补在最前面。没登记过的编号由显示的地方跳过。
List<PageEntry> placedEntries(List<PageEntry> entries, [List<String> kept = const []]) {
  final own = {for (final e in entries.reversed) e.id: e};
  final ids = {for (final e in entries) e.id};
  return [
    for (final id in kept)
      if (!ids.contains(id)) (id: id, name: null),
    for (final id in ids) own[id]!,
  ];
}
