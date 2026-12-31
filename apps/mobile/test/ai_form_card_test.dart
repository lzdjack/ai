// 「差一步，你来填」的卡 on the phone (docs/10 §6.6), against a stand-in server: 账号的表单在手机上填，AI 说好的先填上，
// 存的时候带着卡的编号，重读以后显示「已保存」；手机没有的表单写明到电脑上填。
import 'dart:convert';

import 'package:cloudcraft/app.dart';
import 'package:cloudcraft/core/session.dart';
import 'package:cloudcraft/l10n/app_localizations.dart';
import 'package:cloudcraft/main.dart' show noRetry;
import 'package:cloudcraft/ui/widgets.dart';
import 'package:cupertino_ui/cupertino_ui.dart';
import 'package:dio/dio.dart';
import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';

final _now = DateTime.now().toUtc().toIso8601String();
const _ws = '/v1/workspaces/ws1';

Map<String, Object?> _item(int id, String action, String text, Map<String, Object?> values, {bool done = false}) => {
  'id': id,
  'seq': id,
  'kind': 'tool',
  'text': '',
  'at': _now,
  'form': {
    'id': 'card$id',
    'action': action,
    'text': text,
    'fields': [
      {'label': '角色', 'value': '买家'},
    ],
    'left': '填密码',
    'values': values,
    'done': done,
  },
};

class FormServer implements HttpClientAdapter {
  final posts = <RequestOptions>[];

  Map<String, Object?> get _account => _item(1, 'settings.add_account', '给商城加一个测试账号', {
    'project_id': 'p1',
    'environment_id': 'e1',
    'role_name': '买家',
    'account_name': 'buyer02',
    'credential_type': 'password',
    'data_permission': 'read_only',
  }, done: posts.isNotEmpty);

  @override
  Future<ResponseBody> fetch(RequestOptions o, Stream<Uint8List>? requestStream, Future<void>? cancelFuture) async {
    final route = '${o.method} ${o.path}';
    if (o.method == 'PUT' && o.path.startsWith('/v1/me/devices/')) return _json(200, {'ok': true});
    switch (route) {
      case 'POST /v1/auth/login':
        return _json(200, {'access_token': 'a1', 'expires_in': 900, 'refresh_token': 'r1'});
      case 'GET /v1/bootstrap':
        return _json(200, {'deploy_mode': 'saas', 'register_mode': 'open', 'smtp_enabled': true});
      case 'GET /v1/me':
        return _json(200, {
          'id': 'u1',
          'email': 'me@demo.test',
          'display_name': '小刘',
          'locale': 'zh-CN',
          'theme_id': null,
          'workspaces': [
            {'id': 'ws1', 'kind': 'organization', 'name': '演示团队', 'slug': 'ws1', 'unread_notifications': 0},
          ],
        });
      case 'GET $_ws/ai/sessions':
        return _list([_session]);
      case 'GET $_ws/ai/sessions/s1':
        return _json(200, {
          'session': _session,
          'turn': null,
          'last_end': null,
          'queued': <Object>[],
          'approvals': <Object>[],
          'items': [
            _account,
            if (o.queryParameters['before'] == null)
              _item(2, 'settings.connect', '连接 Demo tickets', {'platform': 'demo', 'config': <String, Object?>{}}),
          ],
          'has_more': false,
          'head_seq': 2,
        });
      case 'GET $_ws/tickets' || 'GET $_ws/projects/p1/env-accounts':
        return _list(const []);
      case 'GET $_ws/encryption/key':
        return _json(200, {'mode': 'platform', 'key': null});
      case 'GET $_ws/projects/p1/environments':
        return _list([
          {
            'id': 'e1',
            'env_code': 'test',
            'name': '测试环境',
            'env_tier': 'test_gate',
            'entry_url': 'http://test.shop.test',
            'proxy_mode': null,
            'verify_strategy': null,
            'rev': 1,
          },
        ]);
      case 'POST $_ws/projects/p1/environments/e1/accounts':
        posts.add(o);
        return _json(201, {
          'account': {
            'id': 'a1',
            'environment_id': 'e1',
            'role_name': '买家',
            'credential_type': 'password',
            'account_name': 'buyer02',
            'data_permission': 'read_only',
            'hint': '',
            'login': {'state': 'unchecked', 'at': null, 'error': null, 'identity': null, 'expires_at': null},
          },
          'flow_id': null,
        });
    }
    return _json(404, {'code': 'http.not_found', 'message': route});
  }

  static final _session = {
    'id': 's1',
    'kind': 'main',
    'title': null,
    'parent_session_id': null,
    'work_item_id': null,
    'about': null,
    'turn_state': 'idle',
    'pending_cards': 0,
    'created_at': _now,
    'updated_at': _now,
  };

  ResponseBody _list(List<Object?> items) => _json(200, {'items': items, 'next_cursor': null, 'has_more': false});

  ResponseBody _json(int status, Object body) => ResponseBody.fromString(
    jsonEncode(body),
    status,
    headers: {
      Headers.contentTypeHeader: [Headers.jsonContentType],
    },
  );

  @override
  void close({bool force = false}) {}
}

Future<void> _settle(WidgetTester tester) async {
  for (var i = 0; i < 20; i++) {
    await tester.pump(const Duration(milliseconds: 50));
  }
}

void main() {
  testWidgets('表单卡: 账号在手机上填好就算做完，别的写明到电脑上填', (tester) async {
    final server = FormServer();
    const keychain = MethodChannel('plugins.it_nomads.com/flutter_secure_storage');
    tester.binding.defaultBinaryMessenger.setMockMethodCallHandler(keychain, (_) async => null);
    addTearDown(() => tester.binding.defaultBinaryMessenger.setMockMethodCallHandler(keychain, null));
    tester.view.physicalSize = const Size(402 * 3, 1800 * 3);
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
    final l = lookupL(const Locale('zh'));
    final login = find.byType(EditableText);
    await tester.enterText(login.at(0), 'me@demo.test');
    await tester.enterText(login.at(1), 'right');
    await tester.pump();
    await tester.tap(find.widgetWithText(CcPrimaryButton, l.authLogin));
    await _settle(tester);

    expect(find.text('给商城加一个测试账号'), findsOneWidget);
    expect(find.text(l.mAicFormPc), findsOneWidget);

    await tester.tap(find.text(l.aicFormOpen));
    await _settle(tester);
    expect(find.text('buyer02'), findsOneWidget);
    await tester.enterText(find.byKey(const ValueKey('password')), 'secret');
    await tester.pump();
    await tester.tap(find.widgetWithText(CcPrimaryButton, l.mObAccSave));
    await _settle(tester);

    final sent = server.posts.single;
    expect(sent.headers['idempotency-key'], 'card1');
    expect((jsonDecode(jsonEncode(sent.data)) as Map)['data_permission'], 'read_only');
    expect(find.text(l.aicFormDone), findsOneWidget);
    expect(find.text(l.aicFormOpen), findsNothing);
  });
}
