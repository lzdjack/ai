// 事项的页面照配置显示（docs/10 §8.1～§8.3）：和电脑同一份默认配置，电脑那边的测试是 workbench-ui 的 tabs.test.ts。
import 'dart:convert';

import 'package:cloudcraft/api/export.dart';
import 'package:cloudcraft/core/item_page.dart';
import 'package:cloudcraft/core/market.dart' show seenAt;
import 'package:cloudcraft/core/plugins.dart';
import 'package:cloudcraft/gen/item_page.dart';
import 'package:cloudcraft/l10n/app_localizations.dart';
import 'package:cloudcraft/tabs/tab_card.dart';
import 'package:flutter/widgets.dart' show Locale;
import 'package:flutter_test/flutter_test.dart';

ItemPage _page(Map<String, Object?> j) => ItemPage.fromJson((jsonDecode(jsonEncode(j)) as Map).cast());

void main() {
  final l = lookupL(const Locale('zh'));
  List<String> labels(ItemPage page) => [for (final (e, x) in tabBar(page)) x.text(l, e, null)];

  test('the default page: the five tabs in the order they have always had', () {
    expect(labels(defaultPage), [l.wbTabChat, l.mTkTabCode(0), l.mTkTabEvidence(0), l.mTkTabLog, l.wbTabRelease]);
    // 菜单里没有「对话」和「改动」
    expect(
      [for (final (_, x) in tabBar(defaultPage)) ?x.menu?.call(l)],
      [l.mTkMenuEvidence, l.mTkMenuLog, l.mTkMenuRelease],
    );
  });

  test('what the team put there: its order and names; the conversation stays, what has no card is passed over', () {
    final page = _page({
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

  test('off is not shown, except the conversation; a tab they built and a plugin’s stand where they were put', () {
    PluginPage plugin(String module) => PluginPage(
      source: PluginSource.custom,
      sandboxUrl: '',
      view: PluginViewItem.fromJson({
        'module_id': module,
        'module_name': module,
        'module_version': '1.0.0',
        'icon': null,
        'view_id': 'tab',
        'slot': 'ticket.tabs',
        'title': '$module 的标签',
        'has_settings': false,
        'glyph': null,
        'ui': null,
        'app_url': null,
        'mobile': false,
        'host_scopes': <String>[],
      }),
    );
    final page = _page({
      ...defaultItemPage,
      'tabs': [
        {'id': 'my.a', 'name': '客户信息'},
        {'id': 'chat', 'off': true},
        {'id': 'log', 'off': true},
        {'id': 'plugins'},
        {'id': 'evidence'},
        {'id': 'one.tab', 'name': '费用'},
      ],
    });
    expect(
      [
        for (final (e, x) in tabBar(page, [plugin('one'), plugin('two')])) x.text(l, e, null),
      ],
      ['客户信息', l.wbTabChat, 'two 的标签', l.mTkTabEvidence(0), '费用'],
    );
    // 插件停用了：位置还在配置里，先不显示
    expect(labels(page), ['客户信息', l.wbTabChat, l.mTkTabEvidence(0)]);
  });

  test('a date a month back or more reads month first', () {
    final at = DateTime(2026, 3, 9, 8, 5);
    expect(seenAt(at, l), contains('3月9日'));
  });
}
