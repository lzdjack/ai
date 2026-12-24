// The plugin market on the phone a page at a time (M2v-8) against a stand-in server: 加载更多 goes on to the last
// plugin, a page that fails keeps what was read and 重试 goes on from there, and search and segments are asked of
// the server, not looked up in the rows read so far.
import 'dart:convert';
import 'dart:typed_data';

import 'package:cloudcraft/pages/market_page.dart';
import 'package:cloudcraft/ui/widgets.dart';
import 'package:cupertino_ui/cupertino_ui.dart';
import 'package:dio/dio.dart';
import 'package:flutter_test/flutter_test.dart';

import 'plugin_page_test.dart' show PluginServer, moduleJson, pumpAWhile, signedIn;

class MarketServer extends PluginServer {
  static const total = 120;
  bool offline = false;
  final asked = <Map<String, dynamic>>[];

  @override
  Future<ResponseBody> fetch(RequestOptions o, Stream<Uint8List>? requestStream, Future<void>? cancelFuture) async {
    if ('${o.method} ${o.path}' != 'GET /v1/workspaces/ws1/modules') {
      return super.fetch(o, requestStream, cancelFuture);
    }
    final q = o.queryParameters;
    asked.add(q);
    if (offline) return _json(500, {'code': 'x', 'message': 'x'});
    final word = q['q'] as String? ?? '';
    final all = [
      for (var i = 0; i < total; i++)
        if ('插件 $i'.contains(word) && (q['filter'] != 'installed' || i % 60 == 0)) i,
    ];
    final from = int.parse(q['cursor'] as String? ?? '0');
    final to = (from + 50).clamp(0, all.length);
    return _json(200, {
      'items': [for (final i in all.sublist(from, to)) moduleJson('p$i', '插件 $i')],
      'next_cursor': to < all.length ? '$to' : null,
      'has_more': to < all.length,
      'total': all.length,
      'groups': [
        if (all.isNotEmpty) {'key': 'official', 'market': null, 'count': all.length},
      ],
      'counts': {'all': total, 'installed': 2, 'mine': 0},
      'manage': {'visible': true, 'allowed': true, 'reason_code': null},
    });
  }

  ResponseBody _json(int status, Object body) => ResponseBody.fromString(
    jsonEncode(body),
    status,
    headers: {
      Headers.contentTypeHeader: [Headers.jsonContentType],
    },
  );
}

void main() {
  testWidgets('加载更多 reaches the last plugin, a failure keeps the rows, search asks the server', (tester) async {
    final server = MarketServer();
    final (_, l) = await signedIn(tester, server);
    // tall enough to draw every row
    tester.view.physicalSize = const Size(390 * 3, 12000 * 3);
    tester
        .state<NavigatorState>(find.byType(Navigator).first)
        .push(CupertinoPageRoute<void>(builder: (_) => const MarketPage()));
    await pumpAWhile(tester);
    expect(find.text(l.mkPageShown(50, 120)), findsOneWidget);
    expect(find.text('120'), findsOneWidget); // the group's count is all of it
    expect(find.text('插件 49'), findsOneWidget);
    expect(find.text('插件 50'), findsNothing);

    server.offline = true;
    await tester.tap(find.widgetWithText(CcPrimaryButton, l.mkPageMore));
    await pumpAWhile(tester);
    expect(find.text(l.mkPageFailed), findsOneWidget);
    expect(find.text('插件 49'), findsOneWidget);

    server.offline = false;
    await tester.tap(find.widgetWithText(CcPrimaryButton, l.mkPageRetry));
    await pumpAWhile(tester);
    expect(find.text(l.mkPageShown(100, 120)), findsOneWidget);
    await tester.tap(find.widgetWithText(CcPrimaryButton, l.mkPageMore));
    await pumpAWhile(tester);
    for (final i in [0, 49, 50, 99, 100, 119]) {
      expect(find.text('插件 $i'), findsOneWidget);
    }
    expect(find.byType(CcPrimaryButton), findsNothing);

    // a plugin on the last page, found from the first
    await tester.tap(find.byIcon(CupertinoIcons.search));
    await pumpAWhile(tester);
    await tester.enterText(find.byType(EditableText), '119');
    await pumpAWhile(tester);
    expect(server.asked.last['q'], '119');
    expect(find.text('插件 119'), findsOneWidget);
    expect(find.text('插件 0'), findsNothing);

    await tester.enterText(find.byType(EditableText), '');
    await tester.tap(find.text(l.mkFilterInstalled(2)));
    await pumpAWhile(tester);
    expect(server.asked.last['filter'], 'installed');
    expect(find.text('插件 60'), findsOneWidget);
    expect(find.text('插件 1'), findsNothing);
  });
}
