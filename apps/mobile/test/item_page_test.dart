// 事项的页面照配置显示（docs/10 §8.1～§8.3）：和电脑同一份默认配置，电脑那边的测试是 workbench-ui 的 tabs.test.ts。
import 'package:cloudcraft/core/item_page.dart';
import 'package:cloudcraft/gen/item_page.dart';
import 'package:cloudcraft/l10n/app_localizations.dart';
import 'package:cloudcraft/tabs/tab_card.dart';
import 'package:flutter/widgets.dart' show Locale;
import 'package:flutter_test/flutter_test.dart';

void main() {
  final l = lookupL(const Locale('zh'));
  List<String> labels(ItemPage page) => [for (final (e, x) in tabBar(page)) x.text(l, e, null)];

  test('the default page: the five tabs in the order they have always had, plugins’ not on the phone yet', () {
    expect(labels(itemPage), [l.wbTabChat, l.mTkTabCode(0), l.mTkTabEvidence(0), l.mTkTabLog, l.wbTabRelease]);
    // 菜单里没有「对话」和「改动」
    expect(
      [for (final (_, x) in tabBar(itemPage)) ?x.menu?.call(l)],
      [l.mTkMenuEvidence, l.mTkMenuLog, l.mTkMenuRelease],
    );
  });

  test('what the team put there: its order and names; the conversation stays, what has no card is passed over', () {
    final page = ItemPage.fromJson({
      ...defaultItemPage,
      'tabs': [
        {'id': 'evidence', 'name': '截图'},
        {'id': 'cost.tab'},
        {'id': 'log', 'name': '过程'},
        {'id': 'evidence'},
      ],
    });
    expect(labels(page), [l.wbTabChat, '截图 0', '过程']);
  });
}
