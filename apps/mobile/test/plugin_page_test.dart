// The plugin page in the tab bar's extension slot (M3s) as one flow against a stand-in server: the Dock pages
// with an interface fill the slot, the page says which plugin it comes from, a page made for computers only
// says to open it there, the title lists every page with where it comes from, and a tool call the plugin
// refuses comes back in the plugin's own words. The interface itself runs in a WebView, which widget tests
// cannot host; it was walked through in the iOS simulator.
import 'dart:convert';
import 'dart:typed_data';

import 'package:cloudcraft/app.dart';
import 'package:cloudcraft/core/plugins.dart';
import 'package:cloudcraft/core/session.dart';
import 'package:cloudcraft/l10n/app_localizations.dart';
import 'package:cloudcraft/main.dart' show noRetry;
import 'package:cloudcraft/ui/tab_bar.dart';
import 'package:cloudcraft/ui/widgets.dart';
import 'package:cupertino_ui/cupertino_ui.dart';
import 'package:dio/dio.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';

import 'app_test.dart' show FakeServer;

Map<String, Object?> _view(
  String module,
  String name,
  String title, {
  required bool mobile,
  String slot = 'dock.items',
}) => {
  'module_id': module,
  'module_name': name,
  'module_version': '1.0.0',
  'icon': null,
  'view_id': 'main',
  'slot': slot,
  'title': title,
  'has_settings': false,
  'glyph': null,
  'ui': 'ui://$module/main',
  'app_url': null,
  'mobile': mobile,
  'host_scopes': const <String>[],
};

Map<String, Object?> moduleJson(String id, String name, {bool official = false, bool custom = false}) => {
  'id': id,
  'name': name,
  'icon': null,
  'version': '1.0.0',
  'installed_version': '1.0.0',
  'state': 'enabled',
  'official': official,
  'origin': custom ? 'here' : 'official',
  'market': null,
  'contributes': const <String, Object?>{},
  'permissions': const <Object>[],
  'host_scopes': const <String>[],
  'snapshot_expires_at': null,
  'upgradable': false,
  'manage': {'visible': true, 'allowed': true, 'reason_code': null},
  'install_policy': null,
  'for_me': null,
  'custom': custom ? {'kind': 'mcp', 'place': 'both'} : null,
  'package': null,
  'service': null,
  'call_limits': null,
  'review': null,
  'undeclared': false,
  'approved_secrets': null,
  'rev': 1,
};

/// The server, as far as plugin pages go; sign-in and the home list as in app_test.dart.
class PluginServer extends FakeServer {
  Map<String, Object?>? called;

  /// the plugin service is stopped
  bool down = false;

  @override
  Future<ResponseBody> fetch(RequestOptions o, Stream<Uint8List>? requestStream, Future<void>? cancelFuture) async {
    switch ('${o.method} ${o.path}') {
      case 'GET /v1/workspaces/ws1/views':
        return _json(200, {
          'items': [
            _view('quality-report', '质量周报服务', '质量周报', mobile: false),
            _view('token-cost', 'Token 费用', 'Token 费用', mobile: true),
            _view('board', '研发看板服务', '看板', mobile: true),
            // not a Dock page, and a Dock page without an interface: neither goes in the slot
            _view('board', '研发看板服务', '看板设置', mobile: true, slot: 'settings.items'),
            {..._view('bell', '铃铛', '铃铛', mobile: true), 'ui': null},
          ],
          'themes': const <Object>[],
          'app_sandbox_url': 'http://apps.cc.test/',
        });
      case 'GET /v1/workspaces/ws1/modules':
        return _json(200, {
          'items': [
            moduleJson('quality-report', '质量周报服务', custom: true),
            moduleJson('token-cost', 'Token 费用', official: true),
            moduleJson('board', '研发看板服务', custom: true),
          ],
          'next_cursor': null,
          'has_more': false,
          'total': 3,
          'groups': const <Object>[],
          'counts': {'all': 3, 'installed': 3, 'mine': 0},
          'manage': {'visible': true, 'allowed': true, 'reason_code': null},
        });
      case 'GET /v1/workspaces/ws1/modules/token-cost/views/main/app':
        return down
            ? _json(502, {
                'code': 'view.failed',
                'message': '插件出错了：连不上这个服务',
                'data': {'error': '连不上这个服务', 'detail': 'fetch failed'},
              })
            : _json(200, {'uri': 'ui://token-cost/cost', 'html': '<p>ok</p>', 'prefers_border': false});
      case 'GET /v1/workspaces/ws1/projects':
        return _json(200, {'items': const <Object>[], 'next_cursor': null, 'has_more': false});
      case 'POST /v1/workspaces/ws1/modules/board/tools/move-item/call':
        called = o.data as Map<String, Object?>;
        return _json(422, {
          'code': 'module.tool_failed',
          'message': '插件没办成',
          'data': {'error': 'board.locked: 这一列已经锁了'},
        });
    }
    return super.fetch(o, requestStream, cancelFuture);
  }

  ResponseBody _json(int status, Object body) => ResponseBody.fromString(
    jsonEncode(body),
    status,
    headers: {
      Headers.contentTypeHeader: [Headers.jsonContentType],
    },
  );
}

Future<void> pumpAWhile(WidgetTester tester) async {
  for (var i = 0; i < 20; i++) {
    await tester.pump(const Duration(milliseconds: 50));
  }
}

Future<(ProviderContainer, L)> signedIn(WidgetTester tester, PluginServer server) async {
  tester.view.physicalSize = const Size(390 * 3, 844 * 3);
  tester.view.devicePixelRatio = 3;
  tester.platformDispatcher.localesTestValue = const [Locale('zh', 'CN')];
  addTearDown(tester.view.reset);
  addTearDown(tester.platformDispatcher.clearLocalesTestValue);
  await tester.pumpWidget(
    ProviderScope(
      retry: noRetry,
      overrides: [
        sessionConfigProvider.overrideWithValue(
          SessionConfig(baseUrl: 'http://cc.test', keychain: MemoryTokenStore(), adapter: server),
        ),
      ],
      child: const CcApp(),
    ),
  );
  await tester.pump();
  await tester.pump();
  final fields = find.byType(EditableText);
  await tester.enterText(fields.at(0), 'me@demo.test');
  await tester.enterText(fields.at(1), 'right');
  await tester.pump();
  await tester.tap(find.widgetWithText(CcPrimaryButton, lookupL(const Locale('zh')).authLogin));
  await pumpAWhile(tester);
  return (ProviderScope.containerOf(tester.element(find.byType(CcApp))), lookupL(const Locale('zh')));
}

void main() {
  testWidgets('the slot shows a plugin page, says where it comes from and lists the others', (tester) async {
    final (app, l) = await signedIn(tester, PluginServer());

    final pages = app.read(pluginPagesProvider).value!;
    expect(pages.map((p) => p.view.title), ['质量周报', 'Token 费用', '看板']);
    expect(pages.map((p) => p.source), [PluginSource.custom, PluginSource.official, PluginSource.custom]);
    expect(pages.first.sandboxUrl, 'http://apps.cc.test/');

    // the first page is in the slot; it was made for computers only, so no interface is opened
    await tester.tap(find.byType(CcPluginMark));
    await pumpAWhile(tester);
    expect(find.text(l.mPluginFrom('质量周报服务', l.mPluginSourceCustom)), findsOneWidget);
    expect(find.text(l.mPluginDesktopTitle), findsOneWidget);
    expect(find.text(l.mPluginDesktopBody('质量周报')), findsOneWidget);

    // the title lists every page, with the plugin's name where the page is called otherwise
    await tester.tap(find.text('质量周报').first);
    await pumpAWhile(tester);
    expect(find.text(l.mPluginPages(3)), findsOneWidget);
    expect(find.text(l.mPluginSourceOfficial), findsOneWidget);
    expect(find.text('${l.mPluginSourceCustom} · 质量周报服务'), findsOneWidget);
    expect(find.text('${l.mPluginSourceCustom} · 研发看板服务'), findsOneWidget);
    expect(find.text(l.mPluginDesktopTag), findsOneWidget);
  });

  testWidgets('its service stopped: the server\'s words are shown; back again, 重试 opens it', (tester) async {
    final server = PluginServer()..down = true;
    final (app, _) = await signedIn(tester, server);
    final page = app.read(pluginPagesProvider).value!.firstWhere((p) => p.view.moduleId == 'token-cost');
    final opening = app.listen(pluginOpeningProvider(page), (_, _) {});
    addTearDown(opening.close);

    await pumpAWhile(tester);
    expect((opening.read().error! as ApiFailure).message, '插件出错了：连不上这个服务');

    server.down = false;
    app.invalidate(pluginOpeningProvider(page));
    await pumpAWhile(tester);
    expect(opening.read().value?.html, '<p>ok</p>');
  });

  testWidgets('a refused tool call comes back in the plugin\'s own words', (tester) async {
    final server = PluginServer();
    final (app, _) = await signedIn(tester, server);

    final refusal = await tester.runAsync(
      () => app
          .read(pluginCallsProvider)
          .call('board', 'move-item', {'id': 'b1', 'to': 'done'}, 'p1')
          .then<PluginRefusal?>((_) => null, onError: (Object e) => e as PluginRefusal),
    );

    expect(refusal?.code, 'board.locked');
    expect(refusal?.text, '这一列已经锁了');
    // as the viewer, about the project it was given, marked as the interface's own call
    expect(server.called, {
      'project_id': 'p1',
      'arguments': {'id': 'b1', 'to': 'done'},
      'from_app': true,
    });
  });
}
