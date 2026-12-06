// A ticket on the phone, against a stand-in server: an L1 round whose checks all passed is approved with one tap;
// one with a check the Bot could not run asks for 「我知道有 N 项没测」 first; an L2 round has no approve button and
// is sent back with a reason; the Bot's question is answered with one tap. Every request says it comes from the phone.
import 'dart:convert';
import 'dart:typed_data';

import 'package:cloudcraft/app.dart';
import 'package:cloudcraft/core/session.dart';
import 'package:cloudcraft/l10n/app_localizations.dart';
import 'package:cloudcraft/main.dart' show noRetry;
import 'package:cloudcraft/ui/widgets.dart';
import 'package:cupertino_ui/cupertino_ui.dart';
import 'package:dio/dio.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';

final _now = DateTime.now().toUtc().toIso8601String();

Map<String, Object?> _summary(Map<String, Object?> d) => {
  'id': d['id'],
  'no': d['no'],
  'title': d['title'],
  'status': d['status'],
  'close_reason': null,
  'priority': 'P2',
  'current_round': 1,
  'executor': 'bot',
  'reporter_name': '王敏',
  'help_reason': null,
  'question_open': d['status'] == 'needs_help',
  'is_assignee': true,
  'waiting_on_me': null,
  'source': null,
  'missing_fixer': false,
  'platform_pending': false,
  'prod_rolled_back': false,
  'waiting_runner_since': null,
  'updated_at': _now,
};

Map<String, Object?> _round({required String status, Map<String, Object?>? delivery, Map<String, Object?>? review}) => {
  'round_no': 1,
  'started_at': _now,
  'cause': 'initial',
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
  'delivery': delivery,
  'second_review': null,
  'review': review,
};

Map<String, Object?> _delivery(String risk, List<(String, bool)> checks) => {
  'round_no': 1,
  'delivered_at': _now,
  'root_cause': '切换分组时旧请求晚返回，覆盖新数据',
  'summary': '加了请求取消',
  'verification': '',
  'repos': [
    {
      'repo': 'demo-web',
      'base_sha': 'b' * 40,
      'head_sha': 'a3f9c21${'0' * 33}',
      'branch': 'fix/M-1',
      'files': ['M src/GroupPicker.tsx', 'M src/list.ts'],
      'added': 12,
      'deleted': 3,
    },
  ],
  'checks': [
    for (final (k, ok) in checks) {'key': k, 'ok': ok},
  ],
  'repro': {'tests': <Object>[], 'browser': false},
  'screenshots': <Object>[],
  'touched_tests': <Object>[],
  'risk_level': risk,
  'risk_reasons': <Object>[],
  'delivery_digest': 'digest-1',
  'model': null,
  'executor': 'bot',
  'by': null,
  'skills': null,
  'diagnosis': null,
};

Map<String, Object?> _detail(String id, String title, String status, Map<String, Object?> round, {List<Object>? qs}) =>
    {
      'id': id,
      'no': 'M-$id',
      'title': title,
      'body': '',
      'priority': 'P2',
      'status': status,
      'close_reason': null,
      'project_id': 'p1',
      'current_round': 1,
      'rev': 1,
      'is_assignee': true,
      'source': null,
      'missing_fixer': false,
      'assignees': <Object>[],
      'restart': null,
      'questions': qs ?? <Object>[],
      'completion': null,
      'platform_confirm': null,
      'source_recall': null,
      'waiting_runner': null,
      'plugin_cards': <Object>[],
      'plugin_badges': <Object>[],
      'rounds': [round],
    };

class TicketServer implements HttpClientAdapter {
  TicketServer() {
    final ok = [('repro_fails_before', true), ('repro_passes_after', true), ('tests', true)];
    put(_detail('1', '分组切换后列表卡住', 'in_review', _round(status: 'delivered', delivery: _delivery('L1', ok))));
    put(
      _detail(
        '2',
        '管理员切到销售部会卡',
        'in_review',
        _round(status: 'delivered', delivery: _delivery('L1', [...ok, ('browser_passes_after', false)])),
      ),
    );
    put(_detail('3', '改了登录鉴权', 'in_review', _round(status: 'delivered', delivery: _delivery('L2', ok))));
    put(
      _detail(
        '4',
        '按部门筛选后列表没变化',
        'needs_help',
        _round(status: 'needs_help'),
        qs: [
          {
            'id': 'q1',
            'round_no': 1,
            'step_title': null,
            'title': '复现要用哪个角色？',
            'why': '原单没写角色',
            'tried': null,
            'options': ['用普通员工', '用部门负责人'],
            'evidence': <Object>[],
            'status': 'open',
            'answer': null,
            'answered_by': null,
            'asked_at': _now,
            'answered_at': null,
            'rule_skill_id': null,
          },
        ],
      ),
    );
  }

  final tickets = <String, Map<String, Object?>>{};
  void put(Map<String, Object?> d) => tickets[d['id']! as String] = d;

  /// what the phone sent: route and body
  final posts = <(String, Map<Object?, Object?>)>[];
  final clients = <Object?>{};

  @override
  Future<ResponseBody> fetch(RequestOptions o, Stream<Uint8List>? requestStream, Future<void>? cancelFuture) async {
    final route = '${o.method} ${o.path}';
    // as it goes over the wire
    final body = o.data is Map ? jsonDecode(jsonEncode(o.data)) as Map : const {};
    if (o.path.contains('/workspaces/')) clients.add(o.headers['x-cc-client']);
    final m = RegExp(r'^/v1/workspaces/ws1/tickets/(\w+)(/.*)?$').firstMatch(o.path);
    switch (route) {
      case 'POST /v1/auth/login':
        return _json(200, {'access_token': 'a1', 'expires_in': 900, 'refresh_token': 'r1'});
      case 'GET /v1/me':
        return _json(200, {
          'id': 'u1',
          'email': 'me@demo.test',
          'display_name': '小刘',
          'locale': 'zh-CN',
          'theme_id': null,
          'workspaces': [
            {'id': 'ws1', 'kind': 'personal', 'name': '我的空间', 'slug': 'me', 'unread_notifications': 0},
          ],
        });
      case 'GET /v1/workspaces/ws1/tickets':
        return _json(200, {
          'items': [for (final d in tickets.values) _summary(d)],
          'next_cursor': null,
          'has_more': false,
        });
    }
    if (m != null) {
      final d = tickets[m.group(1)]!;
      final rest = m.group(2) ?? '';
      if (o.method == 'GET' && rest.isEmpty) return _json(200, d);
      if (o.method == 'POST') {
        posts.add((rest, body));
        final round = (d['rounds']! as List).first as Map<String, Object?>;
        if (rest == '/review') {
          final approve = body['decision'] == 'approve';
          // the server's guard: an L2 change is approved on a computer
          if (approve && (round['delivery']! as Map)['risk_level'] == 'L2') {
            return _json(409, {'code': 'review.l2_on_pc', 'message': 'L2'});
          }
          d['status'] = approve ? 'approved' : 'rework';
          round['review'] = {
            'result': approve ? 'approved' : 'rejected',
            'reviewer_id': 'u1',
            'comment': body['comment'],
            'reject_category': body['reject_category'],
            'location': null,
            'at': _now,
          };
          return _json(200, d);
        }
        if (rest == '/questions/q1/answer') {
          final q = (d['questions']! as List).first as Map<String, Object?>;
          q['status'] = 'answered';
          q['answer'] = body['answer'];
          q['answered_by'] = '小刘';
          q['answered_at'] = _now;
          d['status'] = 'fixing';
          round['status'] = 'fixing';
          return _json(200, d);
        }
      }
    }
    return _json(404, {'code': 'http.not_found', 'message': route});
  }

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

Future<L> _start(WidgetTester tester, TicketServer server) async {
  tester.view.physicalSize = const Size(402 * 3, 874 * 3);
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
  await tester.tap(find.byType(CcPrimaryButton));
  await _settle(tester);
  return lookupL(const Locale('zh'));
}

Future<void> _open(WidgetTester tester, String title) async {
  await tester.tap(find.text(title));
  await _settle(tester);
}

Future<void> _back(WidgetTester tester) async {
  await tester.tap(find.byIcon(CupertinoIcons.chevron_left));
  await _settle(tester);
}

void main() {
  testWidgets('reviewing and answering on the phone', (tester) async {
    final server = TicketServer();
    final l = await _start(tester, server);

    // L1, every check passed: one tap
    await _open(tester, '分组切换后列表卡住');
    expect(find.text(l.mTkDeliveryTitle(1)), findsOneWidget);
    await tester.tap(find.text(l.wbReviewApprove('a3f9c21')));
    await _settle(tester);
    expect(server.posts.last.$1, '/review');
    expect(server.posts.last.$2, containsPair('decision', 'approve'));
    expect(server.posts.last.$2, containsPair('delivery_digest', 'digest-1'));
    expect(server.posts.last.$2, containsPair('review_rev', 3));
    expect(find.text(l.wbStatusApproved(1)), findsOneWidget);
    expect(find.text(l.mTkReject), findsNothing);
    await _back(tester);

    // L1 with a check the Bot could not run: the box first
    await _open(tester, '管理员切到销售部会卡');
    await tester.tap(find.text(l.wbReviewApprove('a3f9c21')));
    await _settle(tester);
    expect(find.text(l.mTkUntestedTitle(1)), findsOneWidget);
    expect(find.text(l.mTkAckLocked), findsOneWidget);
    final sent = server.posts.length;
    await tester.tap(find.text(l.mTkAckLocked));
    await _settle(tester);
    expect(server.posts.length, sent);
    await tester.tap(find.text(l.mTkAck(1)));
    await _settle(tester);
    await tester.tap(find.text(l.wbReviewApprove('a3f9c21')).last);
    await _settle(tester);
    expect(server.posts.length, sent + 1);
    expect(find.text(l.wbStatusApproved(1)), findsOneWidget);
    await _back(tester);

    // L2: approved on a computer; sent back from here with a reason
    await _open(tester, '改了登录鉴权');
    expect(find.text(l.mTkL2Locked), findsOneWidget);
    expect(find.text(l.wbReviewApprove('a3f9c21')), findsNothing);
    await tester.tap(find.text(l.mTkReject));
    await _settle(tester);
    await tester.tap(find.text(l.wbRejectCatStillBroken));
    await tester.enterText(find.byType(CupertinoTextField), '管理员切到销售部还是会卡');
    await tester.pump();
    await tester.tap(find.text(l.wbRejectSubmit));
    await _settle(tester);
    expect(server.posts.last.$2, containsPair('decision', 'reject'));
    expect(server.posts.last.$2, containsPair('comment', '管理员切到销售部还是会卡'));
    expect(server.posts.last.$2, containsPair('reject_category', 'still_broken'));
    expect(find.text(l.wbStatusRework(1)), findsOneWidget);
    await _back(tester);

    // the Bot's question: one tap answers it
    await _open(tester, '按部门筛选后列表没变化');
    expect(find.text(l.wbStatusAsking), findsOneWidget);
    await tester.tap(find.text('用普通员工'));
    await _settle(tester);
    expect(server.posts.last.$1, '/questions/q1/answer');
    expect(server.posts.last.$2, containsPair('answer', '用普通员工'));
    expect(server.posts.last.$2, containsPair('save_rule', false));
    expect(find.text(l.mTkAdopted), findsOneWidget);

    // every call to the workspace said it came from the phone
    expect(server.clients, {'mobile'});
  });
}
