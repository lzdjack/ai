// 任务页（docs/10 §17.16 第 23～25、33～35、37、40 条，07 PJ2f）：每种状态、每个主按钮交给服务端的是什么、那句话去了哪、
// 几件同时做的怎么点开和回答；任务信息里该有的块都在，原来单子页的每个操作都点得到：块和操作照服务端登记的逐个对，少一个就报错。
import 'dart:convert';
import 'dart:io';
import 'dart:typed_data';

import 'package:cloudcraft/core/session.dart';
import 'package:cloudcraft/core/theme.dart';
import 'package:cloudcraft/gen/item_page.dart';
import 'package:cloudcraft/l10n/app_localizations.dart';
import 'package:cloudcraft/main.dart' show noRetry;
import 'package:cloudcraft/pages/acceptance_card.dart';
import 'package:cloudcraft/pages/ai_task_page.dart';
import 'package:cloudcraft/pages/layout_page.dart' show TeamLayout;
import 'package:cloudcraft/pages/same_parts.dart' show SameSection;
import 'package:cloudcraft/pages/task_info_page.dart';
import 'package:cloudcraft/pages/task_parts.dart';
import 'package:cloudcraft/pages/ticket_page.dart';
import 'package:cloudcraft/pages/work_parts.dart';
import 'package:cloudcraft/ui/page_parts.dart';
import 'package:cloudcraft/ui/widgets.dart';
import 'package:cupertino_ui/cupertino_ui.dart';
import 'package:dio/dio.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';

import 'phase.dart';
import 'work_fake.dart';

final _now = DateTime.now().toUtc().toIso8601String();
final _l = lookupL(const Locale('zh'));
const _ws = '/v1/workspaces/ws1';

Map<String, Object?> _delivery({String risk = 'L1'}) => {
  'round_no': 1,
  'delivered_at': _now,
  'root_cause': '旧请求晚返回，覆盖了新数据',
  'summary': '切换时先取消旧请求',
  'verification': '',
  'repos': <Object>[],
  'checks': [
    {'key': 'tests', 'ok': true},
  ],
  'repro': {'tests': <Object>[], 'browser': false},
  'screenshots': <Object>[],
  'videos': <Object>[],
  'touched_tests': <Object>[],
  'risk_level': risk,
  'risk_reasons': <Object>[],
  'delivery_digest': 'digest-1',
  'model': null,
  'claims': <Object>[],
  'executor': 'bot',
  'by': null,
  'skills': null,
  'diagnosis': null,
  'decisions': <Object>[],
  'not_done': <Object>[],
};

Map<String, Object?> _round(String status, [Map<String, Object?> more = const {}]) => {
  'round_no': 1,
  'started_at': _now,
  'lessons': <Object?>[],
  'cause': 'initial',
  'repro_env': {'name': '测试环境', 'url': null, 'tier': 'test_gate', 'missing': null},
  'status': status,
  'reason': null,
  'executor': 'bot',
  'takeover': null,
  'supplements': <Object>[],
  'skills': <Object>[],
  'flow_id': null,
  'steps': <Object>[],
  'auto_retries': <Object>[],
  'review_rev': 3,
  'delivery': null,
  'second_review': null,
  'later': <Object>[],
  'stops': null,
  'resumed': 0,
  'review': null,
  ...more,
};

/// 一张单；[can] 是能对它做的
Map<String, Object?> _ticket(
  String status, {
  List<String> can = const [],
  Map<String, Object?> round = const {},
  Map<String, Object?> more = const {},
}) => {
  'id': '1',
  'no': 'M-1',
  'title': '切换分组后列表卡住',
  'body': '',
  'priority': 'P2',
  'kind': 'bug',
  'labels': <Object>[],
  'status': status,
  'phase': phaseOf(status),
  'close_reason': null,
  'project_id': 'p1',
  'current_round': 1,
  'rev': 7,
  'is_assignee': true,
  'mobile_l2_approve': false,
  'actions': [
    for (final x in can) {'id': x, 'can': true, 'why': null},
  ],
  'source': null,
  'missing_fixer': false,
  'attachments': <Object>[],
  'created_by_name': '王敏',
  'assignees': <Object>[],
  'restart': null,
  'completion': null,
  'platform_confirms': <Object>[],
  'maybe_same': <Object>[],
  'late_reports': <Object>[],
  'cancelled': null,
  'can': {'merge': true},
  'source_recall': null,
  'no_credit': false,
  'round_task': null,
  'plugin_cards': <Object>[],
  'plugin_badges': <Object>[],
  'plugin_data': <Object>[],
  'owner_likely': false,
  'stages': null,
  ...more,
  'rounds': [
    _round(
      switch (status) {
        'fixing' => 'fixing',
        'needs_help' => 'needs_help',
        _ => 'delivered',
      },
      {if (status != 'fixing' && status != 'needs_help') 'delivery': _delivery(), ...round},
    ),
  ],
};

Map<String, Object?> _triage({String status = 'done', List<Map<String, Object?>> asks = const []}) => {
  'latest': {
    'id': 'tr1',
    'ticket_id': '1',
    'run_no': 1,
    'trigger': 'created',
    'status': status,
    'requested_by': null,
    'requested_by_name': null,
    'note': null,
    'card': status != 'done'
        ? null
        : {
            'root': 'c',
            'elements': {
              'c': {
                'type': 'card',
                'props': <String, Object?>{},
                'children': ['f'],
              },
              'f': {
                'type': 'field',
                'props': {
                  'key': 'severity',
                  'label': '严重程度',
                  'current': 'P2',
                  'value': 'P1',
                  'reason': '影响所有人',
                  'confidence': 'high',
                },
              },
            },
          },
    'suggestions': [
      if (status == 'done')
        {
          'key': 'severity',
          'value': 'P1',
          'display_value': 'P1',
          'current_value': 'P2',
          'current_display': 'P2',
          'reason': '影响所有人',
          'quote': null,
          'confidence': 'high',
          'rule_id': null,
          'rule_text': null,
          'same_as_current': false,
          'decision': null,
        },
    ],
    'missing_keys': <Object>[],
    'info_requests': <Object>[],
    'skill': null,
    'model': null,
    'error_code': status == 'failed' ? 'timeout' : null,
    'queued_at': _now,
    'started_at': _now,
    'finished_at': _now,
  },
  'history': <Object>[],
  'info_requests': asks,
  'queue': null,
  'assignee_candidates': [
    {'user_id': 'u2', 'name': '张伟', 'reason_code': 'similar_ticket', 'open_tickets': 2},
  ],
  'labels_catalog': <Object>[],
  'can_assign': true,
  'can_triage': true,
  'can_change_project': true,
  'always_deciders': <Object>[],
  'team_agent': {
    'name': '团队同事',
    'avatar': null,
    'enabled': true,
    'wait_before_fix_min': 2,
    'hourly_limit': 60,
    'hourly_remaining': 58,
  },
};

Map<String, Object?> _ask(String status, {String channel = 'source_comment'}) => {
  'id': 'q1',
  'triage_result_id': 'old',
  'keys': ['environment'],
  'channel': channel,
  'status': status,
  'body': '在哪个环境？',
  'external_comment_id': null,
  'error_code': status == 'failed' ? 'send_failed' : null,
  'confirmed_by': null,
  'confirmed_by_name': null,
  'sent_at': _now,
  'answered_at': null,
  'answer': null,
  'reply_author': null,
  'form': channel != 'in_app'
      ? null
      : {
          'root': 'f',
          'elements': {
            'f': {
              'type': 'form',
              'props': <String, Object?>{},
              'children': ['e'],
            },
            'e': {
              'type': 'input',
              'props': {'name': 'environment', 'label': '在哪个环境'},
            },
          },
        },
  'can_answer': true,
  'created_at': _now,
};

Map<String, Object?> _task(String id, {String state = 'running', Map<String, Object?> more = const {}}) => {
  'id': 't-$id',
  'state': state,
  'steps': [
    {'title': '看代码', 'state': 'done', 'ms': 60000},
    {'title': '改导出', 'state': 'doing', 'ms': null},
  ],
  'plan': null,
  'owner_name': '小刘',
  'work_item_id': null,
  'parent_task_id': null,
  'children': 0,
  'started_at': _now,
  'last_activity_at': _now,
  'stopped_at': null,
  'merged': null,
  'merge_left': null,
  ...more,
};

/// 修这一轮的那段对话；[plan] 是「计划写好了在等点头」
Map<String, Object?> _doing({String? plan}) => {
  'round_task': {'session_id': 'fix', 'state': 'running', 'steps': <Object>[], 'plan': plan, 'asked': null},
};

class _Server implements HttpClientAdapter {
  Map<String, Object?>? ticket;
  Map<String, Object?>? triage;

  Map<String, Object?>? itemPage;
  var lookups = <Map<String, Object?>>[];

  /// 有没有环境
  bool env = false;

  /// 下一次读单子失败
  int fail = 0;
  final tasks = <String, Map<String, Object?>>{};
  final said = <String, List<Map<String, Object?>>>{};

  /// 改东西的请求：方法、路径、内容
  final sent = <(String, Map<Object?, Object?>)>[];

  @override
  Future<ResponseBody> fetch(RequestOptions o, Stream<Uint8List>? requestStream, Future<void>? cancelFuture) async {
    final route = '${o.method} ${o.path.replaceFirst(_ws, '')}';
    final body = o.data is Map ? jsonDecode(jsonEncode(o.data)) as Map : const {};
    if (o.method != 'GET' && !o.path.startsWith('/v1/auth')) sent.add((route, body));
    final session = RegExp(r'^GET /ai/sessions/([\w-]+)(/task)?$').firstMatch(route);
    if (session != null) {
      final id = session[1]!;
      if (session[2] != null) {
        return tasks[id] == null
            ? _json(404, {'code': 'ai.session_not_found', 'message': '不在了'})
            : _json(200, {
                'task': tasks[id],
                'brief': null,
                'plan': null,
                'changes': <Object>[],
                'checks_run': false,
                'result': null,
                'computer': null,
                'subtasks': <Object>[],
              });
      }
      return _json(200, {
        'session': _session(id),
        'turn': null,
        'last_end': null,
        'queued': <Object>[],
        'approvals': <Object>[],
        'items': said[id] ?? const <Object>[],
        'has_more': false,
        'head_seq': said[id]?.length ?? 0,
      });
    }
    return switch (route) {
      'POST /v1/auth/refresh' => _json(200, {'access_token': 'a1', 'expires_in': 900, 'refresh_token': 'r1'}),
      'GET /v1/me' => _json(200, {
        'id': 'u1',
        'email': 'me@demo.test',
        'display_name': '小刘',
        'locale': 'zh-CN',
        'theme_id': null,
        'workspaces': [
          {'id': 'ws1', 'kind': 'personal', 'name': '我的空间', 'slug': 'me', 'unread_notifications': 0},
        ],
      }),
      'GET /tickets/1' when fail > 0 => () {
        fail--;
        return _json(500, {'code': 'app.internal', 'message': '服务器出错了'});
      }(),
      'GET /tickets/1' =>
        ticket == null ? _json(404, {'code': 'ticket.not_found', 'message': '没有这张单'}) : _json(200, ticket!),
      'GET /tickets/1/triage' when triage != null => _json(200, triage!),
      'GET /tickets/1/log-lookups' => _list(lookups),
      'GET /tickets/1/delivery' when env => _json(200, _deliveryView),
      'GET /projects/p1/readiness' || 'GET /projects/p2/readiness' => _json(200, {
        'items': [
          {'key': 'code', 'ok': true, 'required': true, 'hint_code': ''},
        ],
        'ready': true,
        'sees_pictures': true,
      }),
      'GET /projects/p1/environments' || 'GET /projects/p2/environments' => _list(const []),
      'GET /item-page' when itemPage != null => _json(200, {'layout': null, 'can_edit': true, 'page': itemPage}),
      'GET /projects' => _list([
        for (final (id, name) in [('p1', '审批'), ('p2', '考勤')])
          {
            'id': id,
            'name': name,
            'slug': id,
            'rev': 1,
            'needs_you': 0,
            'people': {'names': <String>[], 'total': 0},
            'last_at': _now,
          },
      ]),
      'GET /ai/sessions' => _list([for (final id in tasks.keys) _session(id)]),
      'POST /ai/projects/p1/session' => _json(200, {'id': 'talk'}),
      'POST /ai/commands' => _json(200, {'client_msg_id': body['client_msg_id'], 'status': 'accepted', 'reason': null}),
      'POST /tickets/1/send-to-pc' => _json(200, {'ok': true}),
      _ when o.method != 'GET' && RegExp(r' /tickets/1/info-requests/|/triage').hasMatch(route) => _json(
        200,
        _triage(),
      ),
      _ when o.method != 'GET' && route.contains(' /tickets/1/') => _json(200, ticket!),
      _ => _json(404, {'code': 'http.not_found', 'message': route}),
    };
  }

  Map<String, Object?> _session(String id) => {
    'id': id,
    'kind': 'task',
    'title': '导出报表慢',
    'parent_session_id': null,
    'work_item_id': null,
    'task': ?tasks[id],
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

/// 打开一页；[details] 是服务端说的这件任务现在怎样，没写的照单子回
Future<ProviderContainer> _show(
  WidgetTester tester,
  _Server server,
  Widget page, {
  Map<String, Map<String, Object?>> details = const {},
  double height = 874,
}) async {
  tester.view.physicalSize = Size(402 * 3, height * 3);
  tester.view.devicePixelRatio = 3;
  addTearDown(tester.view.reset);
  final keychain = MemoryTokenStore();
  await keychain.write('r0');
  final app = ProviderContainer(
    retry: noRetry,
    overrides: [
      sessionConfigProvider.overrideWithValue(
        SessionConfig(
          baseUrl: 'http://cc.test',
          keychain: keychain,
          adapter: WithWork(server, details: details),
        ),
      ),
    ],
  );
  addTearDown(app.dispose);
  app.listen(authProvider, (_, _) {});
  for (var i = 0; i < 40 && app.read(authProvider).status != AuthStatus.signedIn; i++) {
    await tester.pump(const Duration(milliseconds: 20));
  }
  expect(app.read(authProvider).status, AuthStatus.signedIn);
  await tester.pumpWidget(
    UncontrolledProviderScope(
      key: UniqueKey(),
      container: app,
      child: CupertinoApp(
        locale: const Locale('zh'),
        localizationsDelegates: L.localizationsDelegates,
        supportedLocales: L.supportedLocales,
        builder: (_, child) => CcTheme(dark: false, child: child!),
        home: page,
      ),
    ),
  );
  await _settle(tester);
  return app;
}

Widget _page() => TicketPage(id: '1', onUnbuilt: () {});
Widget _info() => TaskInfoPage(id: '1', onUnbuilt: () {});

Future<void> _tap(WidgetTester tester, Finder f) async {
  await tester.ensureVisible(f.last);
  await tester.pump();
  await tester.tap(f.last);
  await _settle(tester);
}

Future<void> _word(WidgetTester tester, String s) => _tap(tester, find.text(s));

Map<String, Object?> _detailOf(Foot? foot, {Map<String, Object?>? say, String hint = 'work.say.more'}) => workDetail(
  workRow(id: '1', no: 'M-1', title: '切换分组后列表卡住'),
  foot: foot,
  say: say ?? const {'kind': 'project', 'id': 'p1'},
  hint: hint,
);

typedef _Op = ({
  Widget page,
  Map<String, Object?> ticket,
  Map<String, Object?>? triage,
  Foot? foot,
  Future<void> Function(WidgetTester t) go,
  String sends,
  Map<String, Object?> body,
});

_Op _op(
  Widget page,
  Map<String, Object?> ticket,
  Future<void> Function(WidgetTester t) go,
  String sends, {
  Map<String, Object?> body = const {},
  Map<String, Object?>? triage,
  Foot? foot,
}) => (page: page, ticket: ticket, triage: triage, foot: foot, go: go, sends: sends, body: body);

Map<String, Object?> _doubts(String status) => {
  'second_review': {
    'status': status,
    'model': 'x',
    'findings': [
      if (status == 'done') {'id': 'd1', 'doubt': '空列表时会不会报错', 'basis': '', 'location': null, 'mark': null},
    ],
    'error': status == 'failed' ? 'timeout' : null,
    'at': _now,
  },
};

const _recall = {
  'kind': 'recalled',
  'at': '2027-01-01T08:00:00.000Z',
  'kept_by_name': null,
  'kept_at': null,
  'platform': 'Jira',
};

/// 服务端登记的每个操作在手机上从哪里点、点了交给服务端的是什么
final _ops = <String, _Op>{
  'item.approve': _op(
    _page(),
    _ticket('in_review', can: ['item.send_back', 'item.approve']),
    (t) => _word(t, _l.workDoItemApprove),
    'POST /tickets/1/review',
    body: {'decision': 'approve', 'review_rev': 3, 'delivery_digest': 'digest-1'},
  ),
  'item.send_back': _op(
    _info(),
    _ticket('in_review', can: ['item.send_back']),
    (t) async {
      await _word(t, _l.mTkReject);
      await t.enterText(find.byType(CupertinoTextField).last, '还是卡');
      await t.pump();
      await _word(t, _l.wbRejectSubmit);
    },
    'POST /tickets/1/review',
    body: {'decision': 'reject', 'comment': '还是卡'},
  ),
  'item.retry': _op(
    _info(),
    _ticket('needs_help', can: ['item.retry'], round: {'reason': 'repro_failed', 'flow_id': 'f1'}),
    (t) async {
      await _word(t, _l.mLogRetry);
      await t.enterText(find.byType(CupertinoTextField).last, '用管理员账号');
      await t.pump();
      await _word(t, _l.rvLogRetry);
    },
    'POST /tickets/1/retry',
    body: {'note': '用管理员账号'},
  ),
  'item.answer': _op(
    _page(),
    _ticket('needs_help', can: ['item.answer'], round: {'reason': 'need_info'}),
    (t) async {
      await t.enterText(find.byType(CupertinoTextField).last, '用测试环境');
      await t.pump();
      await t.testTextInput.receiveAction(TextInputAction.send);
      await _settle(t);
    },
    'POST /ai/commands',
    body: {'session_id': 'talk', 'text': '用测试环境'},
  ),
  'item.restart': _op(
    _info(),
    _ticket('needs_help', can: ['item.restart'], round: {'reason': 'stopped'}),
    (t) => _word(t, _l.mTkRestart),
    'POST /tickets/1/restart',
  ),
  'item.stop': _op(_info(), _ticket('fixing', can: ['item.stop']), (t) async {
    await _word(t, _l.workDoItemStop);
    await _word(t, _l.workDoItemStop);
  }, 'POST /tickets/1/stop'),
  'item.take_over': _op(_info(), _ticket('fixing', can: ['item.take_over']), (t) async {
    await _word(t, _l.wbTakeoverBtn);
    await _word(t, _l.wbTakeoverBtn);
  }, 'POST /tickets/1/takeover'),
  'item.give_back': _op(_info(), _ticket('fixing', can: ['item.give_back']), (t) async {
    await _word(t, _l.mTkGiveBack);
    await _word(t, _l.mTkGiveBack);
  }, 'POST /tickets/1/takeover/cancel'),
  'item.hand_in': _op(
    _page(),
    _ticket('fixing', can: ['item.hand_in']),
    (t) async {
      await _word(t, _l.workDoItemHandIn);
      final fields = find.descendant(of: find.byType(CcSheet), matching: find.byType(CupertinoTextField));
      for (var i = 0; i < fields.evaluate().length; i++) {
        await t.enterText(fields.at(i), '写清楚了');
      }
      await t.pump();
      await _tap(t, find.descendant(of: find.byType(CcSheet), matching: find.byType(CcPrimaryButton)));
    },
    'POST /tickets/1/self-delivery',
    foot: workFoot(action: 'item.hand_in'),
  ),
  'item.move_project': _op(
    _info(),
    _ticket('fixing', can: ['item.move_project']),
    (t) async {
      await _word(t, _l.mTkMove);
      await _word(t, '考勤');
    },
    'POST /tickets/1/project',
    body: {'project_id': 'p2'},
  ),
  'item.complete': _op(
    _info(),
    _ticket(
      'approved',
      can: ['item.complete'],
      more: {
        'completion': {
          'prod_live': true,
          'delivered': true,
          'stages': {'test': true, 'production': true},
          'releasing': false,
          'platform_confirmed': null,
          'can': true,
        },
      },
    ),
    (t) async {
      await _word(t, _l.mTkComplete);
      await _word(t, _l.mTkComplete);
    },
    'POST /tickets/1/complete',
  ),
  'item.reopen': _op(
    _info(),
    _ticket(
      'approved',
      can: ['item.reopen'],
      more: {
        'reopen': {
          'outdated': false,
          'restart': {'nodes': <Object>[], 'default': null},
          'keep': {'from': 'x', 'title': '检查'},
          'keep_blocked': null,
        },
      },
    ),
    (t) async {
      await _word(t, _l.wbReopenBtn);
      await _tap(t, find.byType(CcPrimaryButton));
    },
    'POST /tickets/1/reopen',
    body: {'round_no': 1, 'mode': 'keep'},
  ),
  'item.recall_decide': _op(
    _info(),
    _ticket('fixing', can: ['item.recall_decide'], more: {'source_recall': _recall}),
    (t) async {
      await _word(t, _l.mTkCancel);
      await _word(t, _l.wbRecallCancelSure);
    },
    'POST /tickets/1/source-recall',
    body: {'decision': 'cancel'},
  ),
  'item.platform_done': _op(
    _info(),
    _ticket(
      'done',
      can: ['item.platform_done'],
      more: {
        'platform_confirms': [
          {
            'connector_id': 'c1',
            'external_id': 'x1',
            'key': 'SHOP-1',
            'url': null,
            'handler_name': null,
            'recalled': false,
            'can': true,
            'status': 'pending',
            'confirmed_by_name': null,
            'confirmed_at': null,
            'platform': 'Jira',
          },
        ],
      },
    ),
    (t) => _word(t, _l.workDoItemPlatformDone),
    'POST /tickets/1/platform-confirm',
    body: {'external_id': 'x1'},
  ),
  'item.merge': _op(
    _info(),
    _ticket('fixing', more: {'maybe_same': _same}),
    (t) => _word(t, _l.sameMerge),
    'POST /tickets/1/merge',
  ),
  'item.not_same': _op(
    _info(),
    _ticket('fixing', more: {'maybe_same': _same}),
    (t) => _word(t, _l.sameMaybeNo),
    'POST /tickets/1/not-same',
    body: {'ticket_id': '2'},
  ),
  'item.send_to_pc': _op(
    _info(),
    _ticket('in_review', can: ['item.send_to_pc']),
    (t) => _word(t, _l.mTkSendToPc),
    'POST /tickets/1/send-to-pc',
  ),
  'item.mark_doubt': _op(
    _page(),
    _ticket('in_review', can: ['item.mark_doubt'], round: _doubts('done')),
    (t) => _word(t, _l.wbSecondAttach),
    'PUT /tickets/1/rounds/1/second-review/findings/d1',
    body: {'mark': 'attached'},
  ),
  'item.recheck': _op(
    _page(),
    _ticket('in_review', can: ['item.recheck'], round: _doubts('failed')),
    (t) => _word(t, _l.wbSecondRetry),
    'POST /tickets/1/rounds/1/second-review/retry',
  ),
  'item.change': _op(
    _info(),
    _ticket('fixing', can: ['item.change']),
    triage: _triage(),
    (t) async {
      await _word(t, _l.wbRailFixer);
      await _word(t, '张伟');
      await _tap(t, find.descendant(of: find.byType(CcSheet), matching: find.byType(CcPrimaryButton)));
    },
    'POST /tickets/1/triage/tr1/fields/assignee/change',
    body: {'value': 'u2'},
  ),
  'item.adopt': _op(
    _page(),
    _ticket('fixing'),
    triage: _triage(),
    (t) => _word(t, _l.triageActionAdopt),
    'POST /tickets/1/triage/tr1/fields/severity/adopt',
  ),
  'item.retriage': _op(_page(), _ticket('fixing'), triage: _triage(status: 'failed'), (t) async {
    await _word(t, _l.triageActionRetriage);
    await _tap(t, find.descendant(of: find.byType(CcSheet), matching: find.byType(CcPrimaryButton)));
  }, 'POST /tickets/1/triage/retriage'),
  'item.send_question': _op(
    _page(),
    _ticket('fixing'),
    triage: _triage(asks: [_ask('pending_confirm')]),
    (t) => _word(t, _l.triageInfoSendNow),
    'POST /tickets/1/info-requests/q1/confirm',
  ),
  'item.resend_question': _op(
    _page(),
    _ticket('fixing'),
    triage: _triage(asks: [_ask('failed')]),
    (t) => _word(t, _l.triageInfoResend),
    'POST /tickets/1/info-requests/q1/resend',
  ),
  'item.skip_question': _op(
    _page(),
    _ticket('fixing'),
    triage: _triage(asks: [_ask('sent', channel: 'in_app')]),
    (t) => _word(t, _l.mTriageSkipShort),
    'POST /tickets/1/info-requests/q1/skip',
  ),
};

/// 不在这里点的：看过哪个文件、哪张图，在「代码改动」「证据」里点（ticket_page_test.dart）；加图片只在对话里说，电脑上也没有按钮
const _elsewhere = {'item.mark_seen', 'item.add_attachment'};

/// 合起来让每一块都露过面的几张单
final _shapes = [
  (
    _ticket(
      'in_review',
      can: ['item.send_back', 'item.mark_doubt'],
      round: {..._doubts('done'), 'acceptance': _acceptance},
      more: {
        'maybe_same': _same,
        'missing_fixer': true,
        'source': {'connector_id': 'c1', 'external_key': 'SHOP-1', 'url': null},
        'source_recall': _recall,
        'source_fields': {
          'updated_at': _now,
          'items': [
            {'key': 'a', 'name': '模块', 'values': <Object>[]},
          ],
        },
        'plugin_data': [
          {
            'module_id': 'm',
            'module_name': '费用',
            'key': 'fee',
            'title': '花了多少',
            'type': 'string',
            'value': '3 元',
            'by': null,
            'updated_at': _now,
            'live': true,
          },
        ],
      },
    ),
    _triage(),
  ),
  (_ops['item.complete']!.ticket, null),
  (_ops['item.reopen']!.ticket, null),
  (_ops['item.platform_done']!.ticket, null),
];

const _acceptance = {
  'id': 'acc1',
  'kind': 'acceptance',
  'author_kind': 'blind_session',
  'expected': '切换分组后只显示新分组的人',
  'tests': ['test/group.test.ts'],
  'checks': {'before': 'failed', 'after': 'passed', 'reversed': 'failed'},
  'confirmed_by': null,
  'confirmed_at': null,
  'need_confirm': true,
  'version': 2,
};

final _deliveryView = {
  'ticket_id': '1',
  'flow': {'id': 'f1', 'round_no': 1, 'status': 'running'},
  'stages': {'test': true, 'production': true},
  'nodes': <Object>[],
  'merge_requests': <Object>[],
  'release_tasks': <Object>[],
  'test_records': <Object>[],
  'prod_gates': {'code_review': true, 'retest': false, 'main_merged': false},
  'can': {
    'start_test': false,
    'review_mr': false,
    'retest': false,
    'request_main': false,
    'release_prod': false,
    'approve': false,
    'retry': null,
  },
  'restart': null,
  'setup_gaps': <Object>[],
  'missing_accounts': <Object>[],
  'approval_records': <Object>[],
  'environments': [
    {
      'id': 'e1',
      'env_code': 'e1',
      'name': '测试环境',
      'tier': 'test_gate',
      'entry_url': 'http://test.demo.local',
      'live_version': 'v1.4.3',
      'previous_version': null,
      'rolled_back': null,
    },
  ],
  'config': null,
  'tester_id': 'u1',
  'bundles': <Object>[],
  'people': {'u1': '小刘'},
};

final _lookup = {
  'id': 'a',
  'at': _now,
  'ticket_id': '1',
  'ticket_no': 'M-1',
  'source_name': '考勤接口',
  'environment_name': '测试环境',
  'env_tier': 'test_gate',
  'place_name': null,
  'query': '补卡失败',
  'time_from': _now,
  'time_to': null,
  'first_at': null,
  'found': 2,
  'truncated': false,
  'outcome': 'found',
  'can_see_raw': false,
};

const _same = [
  {'ticket_id': '2', 'no': 'M-2', 'title': '列表一直转圈', 'why': '都在切换分组'},
];

void main() {
  test('English plurals say the number, not #', () {
    final en = lookupL(const Locale('en'));
    expect(en.mTkFilesSee(2), '2 files, see the code ›');
    expect(en.mTkStepsAt(3, 'x'), contains('First 3 steps'));
  });

  test('every operation the server has on a ticket is in the list below', () {
    final made = <String>{
      for (final f in Directory('../server/src/actions/item').listSync(recursive: true).whereType<File>())
        if (f.path.endsWith('.ts'))
          for (final m in RegExp(r"\bid: '(item\.[a-z_]+)'").allMatches(f.readAsStringSync())) m[1]!,
    };
    expect(made.length, greaterThan(20));
    expect({..._ops.keys, ..._elsewhere}, made);
  });

  for (final MapEntry(key: id, value: x) in _ops.entries) {
    testWidgets('reached on the phone: $id', (tester) async {
      final server = _Server()
        ..ticket = x.ticket
        ..triage = x.triage;
      // 高一点，一页里的都搭出来
      await _show(tester, server, x.page, details: {if (x.foot != null) 'ticket/1': _detailOf(x.foot)}, height: 2400);
      await x.go(tester);
      final hit = server.sent.where((s) => s.$1 == x.sends).toList();
      expect(hit, hasLength(1), reason: '$id: ${server.sent}');
      for (final MapEntry(:key, :value) in x.body.entries) {
        expect(hit.single.$2, containsPair(key, value));
      }
      expect(tester.takeException(), isNull);
    });
  }

  testWidgets('任务信息 has every block of the old page, in the team\'s order', (tester) async {
    final source = File('../../packages/core-protocol/src/item-page.ts').readAsStringSync();
    final body = RegExp(r'SIDE_BLOCKS = \[(.*?)\] as const', dotAll: true).firstMatch(source)![1]!;
    final blocks = {for (final m in RegExp(r"^\s*'(\w+)',", multiLine: true).allMatches(body)) m[1]!};
    expect(blocks, contains('came_from'));
    // 每一块都叫自己的编号，倒过来排
    final order = blocks.toList().reversed.toList();
    final page = {
      ...defaultItemPage,
      'side': [
        for (final b in order) {'id': b, 'name': '块 $b'},
      ],
    };
    // 各种样子的单子都打开一次：有的块只有修着的时候有，有的只有原单撤回了才有
    final seen = <String>{};
    for (final (ticket, triage) in _shapes) {
      final server = _Server()
        ..ticket = ticket
        ..triage = triage
        ..itemPage = page
        ..lookups = [_lookup]
        ..env = true;
      await _show(tester, server, _info(), height: 4000);
      expect(tester.takeException(), isNull);
      final at = <String, double>{};
      for (final b in blocks) {
        final f = switch (b) {
          'same' => find.byType(SameSection),
          'acceptance' => find.byType(AcceptanceCheckCard),
          'team' => find.byType(TeamLayout),
          _ => find.text('块 $b'),
        };
        if (f.evaluate().isNotEmpty) at[b] = tester.getTopLeft(f).dy;
      }
      seen.addAll(at.keys);
      expect([for (final b in order) ?at[b]], [...at.values]..sort());
    }
    expect(blocks.difference(seen), isEmpty);
  });

  // 服务端给什么主按钮，按下去就做哪一件（第 24 条）；两端不各算一份
  final feet = <(String, Map<String, Object?>, String, String, Map<String, Object?>)>[
    ('task.agree_plan', {'task': 'k1', 'version': 2}, _l.workDoTaskAgreePlan, 'POST /ai/sessions/fix/plan/agree', {}),
    (
      'item.change',
      {'item': 'M-1', 'field': 'assignee', 'value': 'u1'},
      _l.workDoItemChange,
      'POST /tickets/1/triage/tr1/fields/assignee/change',
      {'value': 'u1'},
    ),
    (
      'release.to_test',
      {'item': 'M-1', 'round': 1},
      _l.workDoReleaseToTest,
      'POST /tickets/1/delivery/test',
      {'round_no': 1},
    ),
    (
      'release.approve_merge',
      {'item': 'M-1', 'head': 'abc'},
      _l.workDoReleaseApproveMerge,
      'POST /tickets/1/delivery/merge-review',
      {},
    ),
    (
      'release.retest',
      {'item': 'M-1', 'release_task_id': 'r1'},
      _l.workDoReleaseRetest,
      'POST /tickets/1/delivery/retest',
      {'release_task_id': 'r1'},
    ),
    ('release.approve', {'item': 'M-1'}, _l.workDoReleaseApprove, 'POST /tickets/1/delivery/approval', {}),
    ('release.merge_main', {'item': 'M-1'}, _l.workDoReleaseMergeMain, 'POST /tickets/1/delivery/main', {}),
    (
      'release.retry',
      {'item': 'M-1', 'node_key': 'test_build'},
      _l.workDoReleaseRetry,
      'POST /tickets/1/delivery/retry',
      {'node_key': 'test_build'},
    ),
    (
      'item.platform_done',
      {'item': 'M-1', 'report': 'x1'},
      _l.workDoItemPlatformDone,
      'POST /tickets/1/platform-confirm',
      {'external_id': 'x1'},
    ),
  ];
  for (final (action, args, label, sends, body) in feet) {
    testWidgets('the button at the bottom: $action', (tester) async {
      final server = _Server()
        ..ticket = _ticket('approved', more: _doing())
        ..triage = _triage()
        ..env = true;
      await _show(
        tester,
        server,
        _page(),
        details: {
          'ticket/1': {..._detailOf(workFoot(action: action, args: args)), 'session_id': 'fix'},
        },
      );
      expect(find.byType(CcPrimaryButton), findsOneWidget);
      await tester.tap(find.widgetWithText(CcPrimaryButton, label));
      await _settle(tester);
      final hit = server.sent.where((s) => s.$1.startsWith(sends)).toList();
      expect(hit, hasLength(1), reason: '${server.sent}');
      for (final MapEntry(:key, :value) in body.entries) {
        expect(hit.single.$2, containsPair(key, value));
      }
    });
  }

  testWidgets('发布到正式环境 and 停下来 ask once more; what the button will do is said above it', (tester) async {
    for (final (action, label, go, sends) in [
      ('release.to_production', _l.workDoReleaseToProduction, _l.mTkProdGo, 'POST /tickets/1/delivery/production'),
      ('item.stop', _l.workDoItemStop, _l.mAicTaskStopConfirm, 'POST /tickets/1/stop'),
    ]) {
      final server = _Server()
        ..ticket = _ticket('approved')
        ..env = true;
      await _show(
        tester,
        server,
        _page(),
        details: {
          'ticket/1': _detailOf(workFoot(action: action, args: const {'item': 'M-1'}, note: 'work.note.production')),
        },
      );
      expect(find.text(_l.workNoteProduction), findsOneWidget);
      await tester.tap(find.widgetWithText(CcPrimaryButton, label));
      await _settle(tester);
      expect(server.sent, isEmpty);
      await tester.tap(find.widgetWithText(CcPrimaryButton, go));
      await _settle(tester);
      expect(server.sent.single.$1, sends);
    }
  });

  testWidgets('words go where the server says: the task fixing it, or the project\'s talk pointing at it', (
    tester,
  ) async {
    final server = _Server()..ticket = _ticket('fixing', more: _doing());
    Future<Map<Object?, Object?>> say(Map<String, Object?> to, String hint, String gray) async {
      server.sent.clear();
      await _show(
        tester,
        server,
        _page(),
        details: {'ticket/1': _detailOf(null, say: to, hint: hint)},
      );
      final input = find.byType(CupertinoTextField);
      expect(tester.widget<CupertinoTextField>(input).placeholder, gray);
      await tester.enterText(input, '  先别动导出  ');
      await tester.pump();
      await tester.testTextInput.receiveAction(TextInputAction.send);
      await _settle(tester);
      return server.sent.singleWhere((s) => s.$1 == 'POST /ai/commands').$2;
    }

    final task = await say({'kind': 'task', 'id': 'fix'}, 'work.say.hold', _l.workSayHold);
    expect((task['session_id'], task['refs']), ('fix', null));
    final project = await say({'kind': 'project', 'id': 'p1'}, 'work.say.wrong', _l.workSayWrong);
    expect(project['session_id'], 'talk');
    expect(((project['refs']! as List).single as Map)['ticket_no'], 'M-1');
  });

  testWidgets('each state: reading, not read, not for this person, without network', (tester) async {
    final server = _Server()..fail = 1;
    server.ticket = _ticket('in_review', can: ['item.send_back']);
    await _show(tester, server, _page());
    expect(find.text(_l.mTkFailed), findsOneWidget);
    expect(find.textContaining('服务器出错了'), findsOneWidget);
    await _word(tester, _l.mWorkAgain);
    expect(find.text('切换分组后列表卡住'), findsOneWidget);

    await _show(tester, _Server(), _page());
    expect(find.text(_l.mTkGone), findsOneWidget);
    expect(find.text(_l.mTkGoneSub), findsOneWidget);

    // 断网：已经显示的还在，审核要等有网
    final app = await _show(tester, server, _page());
    app.read(onlineProvider.notifier).set(false);
    await _settle(tester);
    expect(find.text('切换分组后列表卡住'), findsOneWidget);
    await tester.tap(find.text(_l.mOfflineReviewLocked));
    await _settle(tester);
    expect(server.sent, isEmpty);
  });

  testWidgets('done at the same time: one open at once, the one asking first, answered where it stands', (
    tester,
  ) async {
    final server = _Server()..ticket = _ticket('fixing', more: _doing());
    for (final id in ['a', 'b']) {
      server.tasks[id] = _task(id, state: id == 'a' ? 'asking' : 'running');
    }
    server.said['a'] = [
      {
        'id': 1,
        'seq': 1,
        'kind': 'tool',
        'text': '',
        'at': _now,
        'tool': {'name': 'ask_user', 'outcome': 'done'},
        'question': {
          'text': '金额用哪种分隔？',
          'why': '',
          'options': ['按千分位', '按万分位'],
        },
      },
    ];
    Map<String, Object?> child(String id, String name, String state, bool answerable) => {
      'session_id': id,
      'name': name,
      'steps': {'done': 1, 'total': 2, 'now': '改导出'},
      'state': state,
      'answerable': answerable,
    };
    await _show(
      tester,
      server,
      _page(),
      height: 1600,
      details: {
        'ticket/1': workDetail(
          workRow(id: '1', no: 'M-1', title: '切换分组后列表卡住'),
          children: [child('a', '导出', 'asking', true), child('b', '列表', 'running', false)],
        ),
      },
    );
    expect(find.text(_l.workChildren(2)), findsOneWidget);
    expect(find.text('金额用哪种分隔？'), findsOneWidget);
    await _word(tester, '按万分位');
    final said = server.sent.singleWhere((s) => s.$1 == 'POST /ai/commands').$2;
    expect((said['session_id'], said['text']), ('a', '按万分位'));
    await _word(tester, '列表');
    expect(find.text('金额用哪种分隔？'), findsNothing);
    expect(find.text('改导出'), findsOneWidget);
    await _word(tester, '列表');
    expect(find.text('改导出'), findsNothing);
  });

  testWidgets('a task without a ticket: its steps, 打开, its own button and where words go', (tester) async {
    final server = _Server();
    server.tasks['s1'] = _task('s1');
    await _show(
      tester,
      server,
      AiTaskPage(id: 's1', onUnbuilt: () {}, onOpen: (_) {}),
      details: {
        'task/t-s1': workDetail(
          workRow(type: 'task', id: 't-s1', title: '导出报表慢'),
          session: 's1',
          say: {'kind': 'task', 'id': 's1'},
          hint: 'work.say.hold',
          foot: workFoot(action: 'task.stop', args: {'session_id': 's1'}),
        ),
      },
    );
    expect(find.text('导出报表慢'), findsOneWidget);
    expect(find.text('改导出'), findsOneWidget);
    expect(find.widgetWithText(CcPrimaryButton, _l.workDoTaskStop), findsOneWidget);
    await tester.enterText(find.byType(CupertinoTextField), '只改导出');
    await tester.pump();
    await tester.testTextInput.receiveAction(TextInputAction.send);
    await _settle(tester);
    expect(server.sent.singleWhere((s) => s.$1 == 'POST /ai/commands').$2['session_id'], 's1');
    await tester.tap(find.byType(OpenPill));
    await _settle(tester);
    // 没改代码的没有「代码改动」
    expect([for (final x in tester.widgetList<DataLine>(find.byType(DataLine))) x.title], [_l.mAicTaskInfo]);
    await _word(tester, _l.mAicTaskInfo);
    expect(tester.takeException(), isNull);
  });
}
