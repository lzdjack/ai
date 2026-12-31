// AI 同事的确认卡 on the phone (07 AC4c, 移动端-AI同事-确认卡), against a stand-in server. One the phone may only
// view: 在电脑上提醒我 sends it to the computer. One that can't be undone: approved after the face check, the answer
// says so, and it folds into 已在手机上确认. One that can be remembered: 取消 / 以后都允许 / 只这次; answered after
// the person spoke elsewhere, 这张卡已作废 says why and that nothing was done.
import 'dart:convert';

import 'package:cloudcraft/app.dart';
import 'package:cloudcraft/core/presence.dart';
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
final _later = DateTime.now().toUtc().add(const Duration(minutes: 20)).toIso8601String();

Map<String, Object?> _card(
  String id,
  String what, {
  String tier = 'workspace',
  bool mobile = true,
  bool strong = false,
  bool remember = false,
  List<String> taint = const [],
}) => {
  'id': id,
  'description': what,
  'tool_name': 'x',
  'tier': tier,
  'fields': [
    {'label': '内容', 'value': '复现步骤已补充'},
  ],
  'rationale': null,
  'created_at': _now,
  'risk_level': 'L1',
  'expires_at': _later,
  'mobile_allowed': mobile,
  'strong_auth': strong,
  'taint_sources': taint,
  'can_remember': remember,
  'review_failed': false,
  'unexamined': false,
  'items': <Object>[],
  'total': null,
};

class CardServer implements HttpClientAdapter {
  final calls = <(String, Map<Object?, Object?>)>[];
  final cards = [
    _card('c1', '改团队规则：周末不跑自动修复', mobile: false),
    _card('c2', '删掉测试环境的旧数据', tier: 'irreversible', strong: true),
    _card('c3', '在 Jira 给 TK-20790 发评论', tier: 'external_write', remember: true, taint: ['ticket']),
  ];
  final settled = <Object>[];

  List<String> get routes => [for (final (r, _) in calls) r];

  @override
  Future<ResponseBody> fetch(RequestOptions o, Stream<Uint8List>? requestStream, Future<void>? cancelFuture) async {
    final route = '${o.method} ${o.path}';
    final body = o.data is Map ? jsonDecode(jsonEncode(o.data)) as Map : const {};
    calls.add((route, body));
    if (o.method == 'PUT' && o.path.startsWith('/v1/me/devices/')) return _json(200, {'ok': true});
    const b = '/v1/workspaces/ws1/ai';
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
      case 'GET /v1/workspaces/ws1/tickets':
        return _list(const []);
      case 'GET $b/sessions':
        return _list([_session]);
      case 'GET $b/sessions/s1':
        return _json(200, {
          'session': _session,
          'turn': null,
          'last_end': null,
          'queued': <Object>[],
          'approvals': cards,
          'items': [
            {'id': 1, 'seq': 1, 'kind': 'user', 'text': '把这几件事办了', 'at': _now},
          ],
          'has_more': false,
          'head_seq': 1,
        });
      case 'GET $b/sessions/s1/guard':
        return _json(200, {
          'today': {'direct': 0, 'auto_review': 0, 'people': 0, 'blocked': 0},
          'settled': settled,
        });
      case 'POST $b/approvals/c1/send-to-pc':
        return _json(200, {'ok': true});
      case 'POST $b/approvals/c2/decision':
        // the server takes it from the phone only after the face check
        if (body['strong_auth'] != true) return _json(200, _out('not_allowed'));
        cards.removeWhere((c) => c['id'] == 'c2');
        settled.add({
          'id': 'c2',
          'description': '删掉测试环境的旧数据',
          'tool_name': 'x',
          'tier': 'irreversible',
          'status': 'approved',
          'decided_via': 'mobile',
          'decided_by_name': '小刘',
          'at': DateTime.now().toUtc().toIso8601String(),
          'void_reason': null,
          'outcome': 'succeeded',
        });
        return _json(200, _out('done'));
      case 'POST $b/approvals/c9/decision':
        return _json(200, _out('done'));
      case 'POST $b/approvals/c3/decision':
        return _json(200, _out('voided', why: 'interjected'));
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
    'pending_cards': 3,
    'created_at': _now,
    'updated_at': _now,
  };

  static Map<String, Object?> _out(String status, {String? why}) => {
    'status': status,
    'decided_by_name': null,
    'void_reason': why,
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

/// Face ID set up; [asked] counts the checks.
class FacePresence implements UserPresence {
  var asked = 0;

  @override
  Future<PresenceKind?> kind() async => PresenceKind.face;

  @override
  Future<bool> verify(String reason) async {
    asked++;
    return true;
  }
}

Future<void> _settle(WidgetTester tester) async {
  for (var i = 0; i < 20; i++) {
    await tester.pump(const Duration(milliseconds: 50));
  }
}

Finder _text(String s) => find.text(s, skipOffstage: false);

/// Signed in, on the main conversation.
Future<L> _open(WidgetTester tester, CardServer server, FacePresence face) async {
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
        userPresenceProvider.overrideWithValue(face),
      ],
      child: const CcApp(),
    ),
  );
  await tester.pump();
  await tester.pump();
  final l = lookupL(const Locale('zh'));
  final fields = find.byType(EditableText);
  await tester.enterText(fields.at(0), 'me@demo.test');
  await tester.enterText(fields.at(1), 'right');
  await tester.pump();
  await tester.tap(find.widgetWithText(CcPrimaryButton, l.authLogin));
  await _settle(tester);
  return l;
}

void main() {
  testWidgets('确认卡: 在电脑上提醒我, the face check, 以后都允许 and a card voided by then', (tester) async {
    final server = CardServer();
    final face = FacePresence();
    final l = await _open(tester, server, face);

    // the main conversation, its three cards under one line
    expect(_text(l.aicCardLines(3)), findsOneWidget);
    expect(_text('改团队规则：周末不跑自动修复'), findsOneWidget);

    // viewed only on the phone: no approve, 在电脑上提醒我 sends it to the computer
    expect(_text(l.mAicCardPc), findsOneWidget);
    await tester.tap(_text(l.mAicCardRemindPc));
    await _settle(tester);
    expect(server.routes, contains('POST /v1/workspaces/ws1/ai/approvals/c1/send-to-pc'));
    expect(_text(l.mAicCardRemindDone), findsOneWidget);

    // can't be undone: the red button says how the phone checks; approved after the check
    expect(_text(l.mAicCardStrong), findsOneWidget);
    await tester.tap(_text(l.mAicCardFace));
    await _settle(tester);
    expect(face.asked, 1);
    final (_, sent) = server.calls.lastWhere((c) => c.$1.endsWith('/c2/decision'));
    expect(sent, {'decision': 'approved', 'strong_auth': true});
    expect(_text(l.mAicCardFace), findsNothing);
    // folded into one line of the conversation
    expect(_text(l.aicSettledMobile), findsOneWidget);
    expect(_text('删掉测试环境的旧数据'), findsOneWidget);

    // can be remembered: three buttons and the note; answered too late, the card was voided
    expect(_text(l.aicCardTaint), findsOneWidget);
    expect(_text(l.aicCardRemember), findsOneWidget);
    expect(_text(l.aicCardRememberNote), findsOneWidget);
    await tester.tap(_text(l.aicCardApproveOnce));
    await _settle(tester);
    expect(find.text(l.mAicVoidTitle), findsOneWidget);
    expect(find.text(l.mAicVoidBody(l.aicVoidInterjected)), findsOneWidget);
    await tester.tap(find.text(l.mAicVoidOk));
    await _settle(tester);
    expect(find.text(l.mAicVoidTitle), findsNothing);
    expect(_text('在 Jira 给 TK-20790 发评论'), findsNothing);
  });

  testWidgets('好几件事一张卡：去掉要验证本人的那一件，不用验证，只做剩下的', (tester) async {
    final server = CardServer();
    final face = FacePresence();
    Map<String, Object?> item(String id, String what, {bool strong = false}) => {
      'id': id,
      'description': what,
      'tier': strong ? 'irreversible' : 'workspace',
      'fields': <Object>[],
      'strong_auth': strong,
    };
    server.cards
      ..clear()
      ..add({
        ..._card('c9', '发一条评论等 7 件', tier: 'irreversible', strong: true),
        'fields': <Object>[],
        'total': 12,
        'items': [
          item('c9', '在 Jira 给 TK-207 发一条评论'),
          item('i2', '删除 M-9', strong: true),
          for (var n = 3; n <= 7; n++) item('i$n', 'M-1$n 的负责人换成小林'),
        ],
      });
    final l = await _open(tester, server, face);
    expect(_text(l.aicCardTitleN(7)), findsOneWidget);
    expect(_text(l.aicCardTotal(12)), findsOneWidget);
    expect(_text(l.mAicCardFace), findsOneWidget);
    expect(_text('M-17 的负责人换成小林'), findsNothing);
    await tester.tap(_text(l.aicCardMoreItems(2)));
    await _settle(tester);
    expect(_text('M-17 的负责人换成小林'), findsOneWidget);
    await tester.tap(_text('删除 M-9'));
    await _settle(tester);
    expect(_text(l.mAicCardFace), findsNothing);
    await tester.tap(_text(l.aicCardApproveN(6)));
    await _settle(tester);
    expect(face.asked, 0);
    final (_, sent) = server.calls.lastWhere((c) => c.$1.endsWith('/c9/decision'));
    expect(sent, {
      'decision': 'approved',
      'skip': ['i2'],
    });
  });
}
