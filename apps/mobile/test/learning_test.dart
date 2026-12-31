// 从打回里学、教一次、AI 记住的（07 SE8，移动端-AI同事-教它一次、移动端-AI同事-AI记住的）：纠正一句以后的结果卡能撤销、能改字；
// 「AI 记住的」能搜、点头、改、删了撤回、教一句；个性化和「从打回里自己学」。
import 'dart:convert';

import 'package:cloudcraft/app.dart';
import 'package:cloudcraft/core/session.dart';
import 'package:cloudcraft/l10n/app_localizations.dart';
import 'package:cloudcraft/main.dart' show noRetry;
import 'package:cloudcraft/pages/ai_colleague_parts.dart' show AicSendButton;
import 'package:cloudcraft/pages/notify_page.dart' show CcSwitch;
import 'package:cloudcraft/pages/persona_page.dart';
import 'package:cloudcraft/pages/team_agent_page.dart';
import 'package:cloudcraft/ui/widgets.dart';
import 'package:cupertino_ui/cupertino_ui.dart';
import 'package:dio/dio.dart';
import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';

final _now = DateTime.now().toUtc().toIso8601String();

typedef Json = Map<String, Object?>;

class LearnServer implements HttpClientAdapter {
  final calls = <(String, Map<Object?, Object?>)>[];
  final searched = <Object?>[];
  final items = <Json>[];

  /// 主对话里 AI 主动问的
  final offers = <Json>[];

  /// 没有定时、没说过话：主对话是「第一次打开」那一页，AI 要问的照样看得见
  bool firstOpen = false;
  var shared = <Json>[];
  final rows = <Json>[
    _row('l1', '新代码用 /v2/flow', pending: true, decide: true, by: '李娜'),
    _row('l2', '撤回后要清掉草稿缓存', by: '周宁', used: 7, refs: ['TK-20846']),
    _row('l3', '导出的文件名不能带斜杠', kind: 'feedback', refs: ['TK-1', 'TK-2']),
  ];
  var instructions = '';
  var learn = true;

  /// 下一次改字：别人刚改过
  var clash = false;

  Iterable<Map<Object?, Object?>> bodies(String route) => calls.where((c) => c.$1 == route).map((c) => c.$2);

  Json get _me => {
    'id': 'u1',
    'email': 'me@demo.test',
    'display_name': '小刘',
    'locale': 'zh-CN',
    'theme_id': null,
    'ai_instructions': instructions.isEmpty ? null : instructions,
    'workspaces': [
      {'id': 'ws1', 'kind': 'organization', 'name': '演示团队', 'slug': 'ws1', 'unread_notifications': 0},
    ],
  };

  Json get _ai => {
    'rev': learn ? 1 : 2,
    'can_edit': true,
    'proxy_online': true,
    'gateway': {'source': 'none', 'api': null, 'model': null, 'base_url': null, 'key_hint': null},
    'server_default': false,
    'last_try': null,
    'vision_models': <Object?>[],
    'prompt': '',
    'browser_repro': false,
    'learn_from_feedback': learn,
    'join_same': true,
    'limits': {'timeout_minutes': 60, 'max_requests': 200, 'auto_retry': 1},
    'stats': {'runners_online': 1, 'requests': 0, 'failed': 0, 'avg_ms': null},
    'changes': <Object?>[],
  };

  Json get _taught => (items.firstWhere((x) => x['taught'] != null)['taught']! as Map).cast();

  @override
  Future<ResponseBody> fetch(RequestOptions o, Stream<Uint8List>? requestStream, Future<void>? cancelFuture) async {
    final route = '${o.method} ${o.path}';
    // as it goes over the wire
    final body = o.data is Map ? jsonDecode(jsonEncode(o.data)) as Map : const <Object?, Object?>{};
    calls.add((route, body));
    const b = '/v1/workspaces/ws1';
    switch (route) {
      case 'POST /v1/auth/login':
        return _json(200, {'access_token': 'a1', 'expires_in': 900, 'refresh_token': 'r1'});
      case 'GET /v1/bootstrap':
        return _json(200, {'deploy_mode': 'saas', 'register_mode': 'open', 'smtp_enabled': true});
      case 'GET /v1/me':
        return _json(200, _me);
      case 'PATCH /v1/me/preferences':
        instructions = body['ai_instructions'] as String;
        return _json(200, _me);
      case 'GET $b/ai/sessions':
        return _list([_session]);
      case 'GET $b/ai/sessions/s1':
        final before = o.queryParameters['before'];
        return _json(200, {
          'session': _session,
          'turn': null,
          'last_end': null,
          'queued': <Object?>[],
          'approvals': <Object?>[],
          'items': before == null ? items : [items.lastWhere((x) => (x['id']! as int) < int.parse('$before'))],
          'has_more': false,
          'head_seq': 1,
        });
      case 'POST $b/ai/commands':
        return _json(200, {'client_msg_id': body['client_msg_id'], 'status': 'accepted', 'reason': null});
      case 'GET $b/remembered':
        final q = o.queryParameters['q'];
        searched.add(q);
        return _json(200, {
          'items': [
            for (final r in rows)
              if (q == null || '${r['text']}'.contains('$q')) r,
          ],
          'next_cursor': null,
          'has_more': false,
          'total': rows.length,
          'to_decide': rows.where((r) => (r['can']! as Map)['decide'] == true).length,
          'taught': 23,
        });
      case 'GET $b/ai/routines' when firstOpen:
        return _list(const []);
      case 'GET $b/ai/offers':
        return _list(offers);
      case 'POST $b/ai/offers/answer':
        offers.removeWhere((x) => x['id'] == body['id']);
        return _json(200, {'skill_id': body['yes'] == true ? 'k9' : null, 'session_id': null});
      case 'POST $b/lessons/from-memories':
        offers.clear();
        return _json(200, {'items': shared});
      case 'POST $b/lessons/l1/approve':
        rows[0] = _row('l1', '新代码用 /v2/flow', by: '李娜');
        return _json(200, _lesson('l1', '新代码用 /v2/flow'));
      case 'POST $b/lessons/l4/approve':
        rows[rows.length - 1] = _row('l4', body['text'] as String, kind: 'feedback', refs: ['TK-7', 'TK-8']);
        return _json(200, _lesson('l4', body['text'] as String));
      case 'PATCH $b/lessons/l2':
        if (clash) {
          clash = false;
          rows[1] = _row('l2', '撤回后先清草稿', by: '周宁', rev: 2);
          return _json(409, {
            'code': 'common.rev_conflict',
            'message': '刚被改过',
            'data': {'by': '王敏'},
          });
        }
        rows[1] = _row('l2', '${body['text']}', by: '周宁', rev: 3);
        return _json(200, _lesson('l2', '${body['text']}'));
      case 'DELETE $b/lessons/l2':
        rows.removeWhere((r) => (r['ref']! as Map)['id'] == 'l2');
        return _json(200, {'ok': true});
      case 'POST $b/lessons':
        final both = body.containsKey('replaces_id');
        return _json(200, {
          ..._lesson('l9', '${body['text']}'),
          'replaces': both ? null : {'id': 'l0', 'text': '接口返回分'},
        });
      case 'POST $b/tickets/t1/project':
        (_taught['ticket']! as Map)
          ..['state'] = 'undone'
          ..['can_undo'] = false;
        return _json(200, <String, Object?>{});
      case 'PATCH $b/lessons/k1':
        final x = _taught['lesson']! as Map;
        x['match'] = body['match'];
        x['text'] = '提到「${body['match']}」的单，代码在考勤。';
        x['rev'] = 2;
        return _json(200, _lesson('k1', '${x['text']}'));
      case 'GET $b/team-agent':
        return _json(200, {
          'id': 'ta',
          'rev': 1,
          'can_manage': true,
          'can_triage': true,
          'updated_at': _now,
          'settings': {
            'enabled': true,
            'name': null,
            'avatar': null,
            'apply': {
              for (final k in ['labels', 'kind', 'severity', 'project', 'assignee']) k: 'auto',
            },
            'wait_before_fix_min': 5,
            'hourly_limit': 20,
            'model': null,
            'labels': <Object?>[],
            'ask': {
              'mode': 'auto',
              'max_per_ticket': 2,
              'keys': {
                for (final k in [
                  'repro_steps',
                  'account',
                  'environment',
                  'expected',
                  'frequency',
                  'screenshot',
                  'error_text',
                ])
                  k: {'on': true, 'wording': null},
              },
            },
          },
        });
      case 'GET $b/ai-settings':
        return _json(200, _ai);
      case 'PATCH $b/ai-settings':
        learn = body['learn_from_feedback'] as bool;
        return _json(200, _ai);
      default:
        return _json(404, {'code': 'not_found', 'message': route});
    }
  }

  @override
  void close({bool force = false}) {}
}

Json _row(
  String id,
  String text, {
  bool pending = false,
  bool decide = false,
  String? by,
  String kind = 'manual',
  int used = 0,
  int rev = 1,
  List<String> refs = const [],
}) => {
  'ref': {'kind': 'shared', 'id': id},
  'text': text,
  'scope_text': decide ? '以后修审批都这样？' : '修审批时用',
  'by': by == null ? null : {'user_id': 'u-$by', 'name': by, 'left': false},
  'from': {
    'kind': kind,
    'ticket_refs': refs,
    'said': [
      if (pending)
        for (final x in refs)
          {
            'ticket_id': 'id-$x',
            'ticket_ref': x,
            'text': '又自己写了一个弹窗',
            'by': {'user_id': 'u2', 'name': '李娜'},
            'at': _now,
          },
    ],
  },
  'status': pending ? 'pending' : 'active',
  'used_60d': pending ? null : used,
  'expires_at': null,
  'can': {'edit': true, 'delete': true, 'decide': decide},
  'deciders': <Object?>[],
  'rev': rev,
  'updated_at': _now,
};

Json _lesson(String id, String text) => {
  'id': id,
  'text': text,
  'status': 'active',
  'used_for': 'fix',
  'project_id': null,
  'replaces': null,
  'rev': 1,
  'similar': <Object?>[],
  'deciders': <Object?>[],
};

final _session = <String, Object?>{
  'id': 's1',
  'kind': 'main',
  'title': null,
  'parent_session_id': null,
  'work_item_id': null,
  'about': null,
  'turn_state': 'idle',
  'pending_cards': 0,
  'task': null,
  'created_at': _now,
  'updated_at': _now,
};

Json _item(int id, String kind, String text, {Json? taught}) => {
  'id': id,
  'seq': id,
  'kind': kind,
  'text': text,
  'at': _now,
  if (taught != null) ...{
    'tool': {'name': 'teach', 'outcome': 'done'},
    'taught': taught,
  },
};

Json _ticket({required bool only}) => {
  'no': only ? 'TK-20920' : 'TK-20915',
  'ticket_id': 't1',
  'state': 'moved',
  'to': {'id': 'p2', 'name': '考勤'},
  'from': {'id': 'p1', 'name': '审批'},
  'refused': null,
  'can_undo': true,
};

Json _offer(String kind, Json more) => {'kind': kind, 'id': kind, 'at': _now, ...more};

Json _shared(String id, String state, {List<String> deciders = const [], Json? refused}) => {
  'memory_id': id,
  'state': state,
  'deciders': deciders,
  'refused': refused,
};

ResponseBody _list(List<Object?> items) => _json(200, {'items': items, 'next_cursor': null, 'has_more': false});
ResponseBody _json(int code, Object body) => ResponseBody.fromString(
  jsonEncode(body),
  code,
  headers: {
    Headers.contentTypeHeader: ['application/json'],
  },
);

Future<void> _settle(WidgetTester t) async {
  for (var i = 0; i < 16; i++) {
    await t.pump(const Duration(milliseconds: 50));
  }
}

Future<void> _tap(WidgetTester t, Finder f) async {
  await t.tap(f);
  await _settle(t);
}

Future<L> _start(WidgetTester t, LearnServer srv) async {
  const keychain = MethodChannel('plugins.it_nomads.com/flutter_secure_storage');
  t.binding.defaultBinaryMessenger.setMockMethodCallHandler(keychain, (_) async => null);
  addTearDown(() => t.binding.defaultBinaryMessenger.setMockMethodCallHandler(keychain, null));
  t.view.physicalSize = const Size(402 * 3, 874 * 3);
  t.view.devicePixelRatio = 3;
  t.platformDispatcher.localesTestValue = const [Locale('zh', 'CN')];
  addTearDown(t.view.reset);
  addTearDown(t.platformDispatcher.clearLocalesTestValue);
  await t.pumpWidget(
    ProviderScope(
      retry: noRetry,
      overrides: [
        sessionConfigProvider.overrideWithValue(
          SessionConfig(baseUrl: 'http://cc.test', keychain: MemoryTokenStore(), adapter: srv),
        ),
      ],
      child: const CcApp(),
    ),
  );
  await t.pump();
  await t.pump();
  final l = lookupL(const Locale('zh'));
  final fields = find.byType(EditableText);
  await t.enterText(fields.at(0), 'me@demo.test');
  await t.enterText(fields.at(1), 'right');
  await t.pump();
  await _tap(t, find.widgetWithText(CcPrimaryButton, l.authLogin));
  return l;
}

void main() {
  testWidgets('纠正一句：单子和记住的各一张卡，能撤销、能改那一小段', (t) async {
    final srv = LearnServer()
      ..items.addAll([
        _item(1, 'user', 'TK-20915 不对，应该是考勤的。补卡失败的都是考勤。'),
        _item(
          2,
          'tool',
          '',
          taught: {
            'ticket': _ticket(only: false),
            'lesson': {
              'id': 'k1',
              'state': 'active',
              'text': '提到「补卡失败」的单，代码在考勤。',
              'match': '补卡失败',
              'place': '考勤',
              'refused': null,
              'outside': false,
              'known': false,
              'replaced': null,
              'deciders': <Object?>[],
              'can_edit': true,
              'can_undo': true,
              'rev': 1,
            },
          },
        ),
      ]);
    final l = await _start(t, srv);
    expect(find.text(l.teachTicketMoved('TK-20915', '考勤')), findsOneWidget);
    expect(find.text(l.teachTicketFrom('审批')), findsOneWidget);
    expect(find.text(l.teachLessonActive), findsOneWidget);
    expect(find.text(l.teachAlways), findsNothing);

    await _tap(t, find.text(l.rememberedEdit));
    expect(find.text(l.teachEditMatch('考勤')), findsOneWidget);
    await t.enterText(find.byType(CupertinoTextField).last, '补卡、补班次');
    await t.pump();
    await _tap(t, find.text(l.rememberedSave));
    expect(srv.bodies('PATCH /v1/workspaces/ws1/lessons/k1').single, {'rev': 1, 'match': '补卡、补班次'});
    expect(find.text('提到「补卡、补班次」的单，代码在考勤。'), findsOneWidget);

    await _tap(t, find.text(l.rememberedUndo).first);
    expect(srv.bodies('POST /v1/workspaces/ws1/tickets/t1/project').single, {'project_id': 'p1'});
    expect(find.text(l.teachTicketUndone('TK-20915', '审批')), findsOneWidget);
  });

  testWidgets('没说以后：只改这一张，「以后都这样」「就这一张」替人说一句', (t) async {
    final srv = LearnServer()
      ..items.addAll([
        _item(1, 'user', 'TK-20920 也改到考勤'),
        _item(2, 'tool', '', taught: {'ticket': _ticket(only: true), 'lesson': null}),
        _item(3, 'assistant', '顺便问一句，这张为什么是考勤的？不答也行，我先照做了。'),
      ]);
    final l = await _start(t, srv);
    expect(find.text(l.teachOnlyThis), findsOneWidget);
    expect(find.text(l.teachJustThis), findsOneWidget);
    await _tap(t, find.text(l.teachAlways));
    expect(srv.bodies('POST /v1/workspaces/ws1/ai/commands').last, containsPair('text', l.teachAlways));
  });

  testWidgets('AI 记住的：第一屏进来，点头、搜、改字撞上别人、删了撤回、教一句', (t) async {
    final srv = LearnServer();
    final l = await _start(t, srv);
    expect(find.text(l.mAicHello), findsOneWidget);
    await _tap(t, find.text(l.teachFirst(23)));
    expect(find.text('以后修审批都这样？ · 李娜教的'), findsOneWidget);
    // AI 自己学来的：几次打回
    expect(find.text('修审批时用 · ${l.rememberedLearned(2)}'), findsOneWidget);
    await _tap(t, find.text(l.rememberedYes));
    expect(srv.bodies('POST /v1/workspaces/ws1/lessons/l1/approve').single, containsPair('rev', 1));
    expect(find.text(l.rememberedYes), findsNothing);

    final search = find.byType(CupertinoTextField).first;
    await t.enterText(search, '没有的');
    await _settle(t);
    expect(srv.searched.last, '没有的');
    expect(find.text(l.rememberedNone('没有的')), findsOneWidget);
    await t.enterText(search, '');
    await _settle(t);

    // 点开写清从哪来；别人刚改过：先看现在的，再用我写的盖掉
    srv.clash = true;
    await _tap(t, find.text('撤回后要清掉草稿缓存'));
    expect(find.textContaining('从 TK-20846 教的'), findsOneWidget);
    await _tap(t, find.text(l.mRememberedEdit));
    await t.enterText(find.byType(CupertinoTextField).last, '撤回后清掉草稿');
    await t.pump();
    await _tap(t, find.text(l.rememberedSave));
    expect(find.text(l.rememberedChanged('王敏')), findsOneWidget);
    expect(find.text(l.mRememberedNow('撤回后先清草稿')), findsOneWidget);
    await _tap(t, find.text(l.rememberedOverwrite));
    expect(srv.bodies('PATCH /v1/workspaces/ws1/lessons/l2').last, {'rev': 2, 'text': '撤回后清掉草稿'});
    expect(find.text('撤回后清掉草稿'), findsOneWidget);

    // 删了能撤回；过几秒才真的删
    const gone = 'DELETE /v1/workspaces/ws1/lessons/l2';
    await _tap(t, find.text('撤回后清掉草稿'));
    await _tap(t, find.text(l.mRememberedForget));
    await _tap(t, find.text(l.rememberedUndo));
    await t.pump(const Duration(seconds: 7));
    expect(srv.bodies(gone), isEmpty);
    await _tap(t, find.text('撤回后清掉草稿'));
    await _tap(t, find.text(l.mRememberedForget));
    expect(find.text(l.rememberedForgot('撤回后清掉草稿')), findsOneWidget);
    await t.pump(const Duration(seconds: 6));
    await _settle(t);
    expect(srv.bodies(gone), hasLength(1));
    expect(find.textContaining('撤回后清掉草稿'), findsNothing);

    // 教一句：换掉了旧的，也能两条都留
    await t.enterText(find.byType(CupertinoTextField).last, '接口返回元');
    await t.pump();
    await _tap(t, find.byType(AicSendButton).last);
    expect(find.text(l.rememberedReplaced('接口返回分')), findsOneWidget);
    await _tap(t, find.text(l.rememberedKeepBoth));
    expect(srv.bodies('POST /v1/workspaces/ws1/lessons').last, {'text': '接口返回分', 'replaces_id': null});
    expect(find.text(l.rememberedSaved), findsOneWidget);

    // AI 自己学来、等我点头的：点开看得到那几次打回的原话
    srv.rows.add(_row('l4', '弹窗用组件库的', kind: 'feedback', pending: true, decide: true, refs: ['TK-7', 'TK-8']));
    await t.enterText(search, '弹窗');
    await _settle(t);
    await _tap(t, find.text('弹窗用组件库的'));
    expect(find.textContaining('TK-7「又自己写了一个弹窗」· 李娜'), findsOneWidget);
    expect(find.textContaining('TK-8「又自己写了一个弹窗」· 李娜'), findsOneWidget);
    expect(find.textContaining(l.rememberedWait(l.rememberedAdmin)), findsNothing);
    // 能点头的人改字：保存就算点头
    await _tap(t, find.text(l.mRememberedEdit));
    expect(find.text(l.rememberedEditHintYes), findsOneWidget);
    await t.enterText(find.byType(CupertinoTextField).last, '弹窗都用组件库的');
    await t.pump();
    await _tap(t, find.text(l.rememberedSave));
    expect(srv.bodies('POST /v1/workspaces/ws1/lessons/l4/approve').single, {'rev': 1, 'text': '弹窗都用组件库的'});

    // 删了就走：离开这一页时真的删
    srv.rows.add(_row('l2', '走之前删的', by: '周宁'));
    await t.enterText(search, '走之前');
    await _settle(t);
    await _tap(t, find.text('走之前删的'));
    await _tap(t, find.text(l.mRememberedForget));
    await _tap(t, find.byIcon(CupertinoIcons.chevron_left).last);
    expect(srv.bodies(gone), hasLength(2));
    expect(srv.searched.last, isNull);
  });

  testWidgets('个性化存在账号上；「从打回里自己学」能关', (t) async {
    final srv = LearnServer();
    final l = await _start(t, srv);
    final nav = t.state<NavigatorState>(find.byType(Navigator).first);
    nav.push(CupertinoPageRoute<void>(builder: (_) => const PersonaPage()));
    await _settle(t);
    await t.enterText(find.byType(CupertinoTextField).last, '先说结论');
    await t.pump();
    expect(find.text('4 / 1500'), findsOneWidget);
    await _tap(t, find.text(l.acPersonaSave));
    expect(srv.instructions, '先说结论');
    expect(find.text(l.acPersonaSaved), findsOneWidget);

    nav.push(CupertinoPageRoute<void>(builder: (_) => const TeamAgentPage()));
    await _settle(t);
    await _tap(
      t,
      find.descendant(
        of: find.ancestor(of: find.text(l.taLearnOn), matching: find.byType(Row)).first,
        matching: find.byType(CcSwitch),
      ),
    );
    expect(srv.bodies('PATCH /v1/workspaces/ws1/ai-settings').single, {'rev': 1, 'learn_from_feedback': false});
    expect(srv.learn, isFalse);
  });

  testWidgets('告诉全队：默认都勾，能改字、能去掉，答完说几件能用、等谁点头、哪件没成', (t) async {
    final srv = LearnServer()
      ..firstOpen = true
      ..offers.add(
        _offer('share', {
          'items': [
            for (final (i, x) in ['补卡失败先查班次缓存', '撤回后要清掉草稿缓存', '老弹窗的层级要手动加 10', '收银的单先看支付渠道'].indexed)
              {'memory_id': 'm$i', 'rev': 1, 'text': x, 'place': i == 0 ? '考勤' : null},
          ],
        }),
      )
      ..shared = [
        _shared('m0', 'active'),
        _shared('m1', 'pending', deciders: ['王敏']),
        _shared('m3', 'refused', refused: {'code': 'lesson.active_limit', 'message': '已经记满了'}),
      ];
    final l = await _start(t, srv);
    expect(find.text(l.offerShareTitle(4)), findsOneWidget);
    expect(find.text(l.offerShareGo(4)), findsOneWidget);

    await _tap(t, find.text('老弹窗的层级要手动加 10'));
    expect(find.text(l.offerShareGo(3)), findsOneWidget);
    await _tap(t, find.bySemanticsLabel(l.rememberedEdit).at(1));
    await t.enterText(find.byType(CupertinoTextField).last, '撤回后先清草稿');
    await t.pump();
    await _tap(t, find.text(l.rememberedSave));
    expect(find.text('撤回后先清草稿'), findsOneWidget);

    await _tap(t, find.text(l.offerShareGo(3)));
    expect(srv.bodies('POST /v1/workspaces/ws1/lessons/from-memories').single, {
      'items': [
        {'memory_id': 'm0', 'rev': 1},
        {'memory_id': 'm1', 'rev': 1, 'text': '撤回后先清草稿'},
        {'memory_id': 'm3', 'rev': 1},
      ],
      'declined': ['m2'],
    });
    expect(find.text(l.offerShareDone(1)), findsOneWidget);
    expect(find.text('1 件等王敏点头后全队生效'), findsOneWidget);
    expect(find.text(l.offerShareRefused('收银的单先看支付渠道')), findsOneWidget);
    expect(find.text('已经记满了'), findsOneWidget);
  });

  testWidgets('整理成 Skill、两个仓库放在一起：说一句、点一下，「不用」就不在了', (t) async {
    final srv = LearnServer()
      ..firstOpen = true
      ..offers.addAll([
        _offer('skill', {
          'project': {'id': 'p1', 'name': '审批'},
          'count': 30,
        }),
        _offer('together', {
          'repo': {'id': 'r2', 'name': '审批组件'},
          'other': {'id': 'r1', 'name': '审批前端'},
          'project': {'id': 'p1', 'name': '审批'},
          'tickets': 3,
        }),
      ]);
    final l = await _start(t, srv);
    expect(find.text('审批记了 30 件事，要不要我整理成一份 Skill？'), findsOneWidget);
    expect(find.text('审批前端 和 审批组件 总是一起改，要放在一起吗？'), findsOneWidget);
    expect(find.text(l.offerTogetherSub(3)), findsOneWidget);

    // 两个按钮并排
    expect(t.getCenter(find.text(l.offerTogetherYes)).dy, t.getCenter(find.text(l.offerTogetherNo)).dy);
    await _tap(t, find.text(l.offerTogetherNo));
    expect(find.text(l.offerTogetherSay('审批前端', '审批组件')), findsNothing);
    await _tap(t, find.text(l.offerSkillYes));
    expect(srv.bodies('POST /v1/workspaces/ws1/ai/offers/answer'), [
      {'id': 'together', 'yes': false},
      {'id': 'skill', 'yes': true},
    ]);
    expect(find.text(l.offerSkillDone), findsOneWidget);
    expect(find.text(l.offerSkillOpen), findsOneWidget);
  });
}
