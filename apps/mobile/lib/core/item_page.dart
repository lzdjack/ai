// 一种事项的页面长什么样（docs/10 §8.1～§8.3）：标签、按钮、列表和「任务信息」放哪几样、怎么排。和电脑读同一份配置：
// 团队改过的从服务端读，没读到时用默认的那份（`pnpm mobile:gen` 从 packages/core-protocol/src/item-page.ts 生成），
// 怎么读也照抄那里。手机上不能拖着搭，说一句话就能改。
import 'dart:convert';

import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../api/export.dart';
import '../gen/item_page.dart';
import 'local_store.dart';
import 'session.dart';

/// 真正显示的一样东西；团队没改名字时 [name] 为空，[loose] 是没有单独排过、放在「插件」那个位置里的
typedef PlacedEntry = ({String id, String? name, bool loose});

/// 生成的是写死的常量，类型松，过一遍 JSON 再读
final defaultPage = ItemPage.fromJson((jsonDecode(jsonEncode(defaultItemPage)) as Map).cast());

/// 名单里的这一项是一个位置：没有单独排过的插件内容都放在这里
const pluginsHere = 'plugins';

/// 团队自己搭的标签
bool isMyTab(String id) => id.startsWith('my.');

/// 「对话」去不掉：没有它就找不到 AI（docs/10 §8.3）
const keptTabs = ['chat'];

/// 「任务信息」里去不掉的：等人做的事一直看得到（item-page.ts KEPT_SIDE）
const keptSide = ['result', 'complete', 'progress', 'next', 'reopen'];

/// 按空间读：换了空间不会先显示上一个空间的样子
final itemPageViewProvider = FutureProvider.family<ItemPageView?, String?>((ref, ws) async {
  if (ws == null) return null;
  final kept = ref.read(localStoreProvider);
  try {
    final v = await ref.read(apiProvider).itemPage.getWorkspacesItemPage(ws: ws);
    await kept.write(ws, 'item_page', jsonDecode(jsonEncode(v)));
    return v;
  } on Object catch (e) {
    final f = ApiFailure.from(e);
    final k = f.offline ? await kept.read(ws, 'item_page') : null;
    if (k == null) throw f;
    return ItemPageView.fromJson((k.body! as Map).cast());
  }
});

final _here = Provider<ItemPageView?>(
  (ref) => ref.watch(itemPageViewProvider(ref.watch(authProvider.select((a) => a.workspaceId)))).value,
);

/// 现在用的那一份
final itemPageProvider = Provider<ItemPage>((ref) => ref.watch(_here)?.page ?? defaultPage);

/// 第几版；没改过的是空的
final itemPageNoProvider = Provider<int?>((ref) => ref.watch(_here)?.layout?.versionNo);

/// 这个人能不能改页面
final canEditItemPageProvider = Provider<bool>((ref) => ref.watch(_here)?.canEdit ?? false);

/// 名单里真正要显示的，按先后：同一样只留第一个；去掉的不显示；去不掉的漏写了就补在最前面；「插件」那个位置换成没有
/// 单独排过的。没登记过的编号由显示的地方跳过。
List<PlacedEntry> placedEntries(
  List<PageEntry> entries, {
  List<String> kept = const [],
  List<String> plugins = const [],
}) {
  final own = {for (final e in entries.reversed) e.id: e};
  final ids = {for (final e in entries) e.id};
  return [
    for (final id in kept)
      if (!ids.contains(id)) (id: id, name: null, loose: false),
    for (final id in ids)
      if (id == pluginsHere) ...[
        for (final p in plugins)
          if (!ids.contains(p)) (id: p, name: null, loose: true),
      ] else if (own[id]!.off != true || kept.contains(id))
        (id: id, name: own[id]!.name, loose: false),
  ];
}
