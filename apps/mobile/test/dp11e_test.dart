// DP11e (06 §17.1 #1-#6, 01 §10.18): acceptance check confirmation card & sheet, approve lock & error toast,
// manual new ticket page (+ button, kind, fixer picker), and single-trunk release view (wait banner, no external_iid,
// explicit 修复完成). DP13c1 (06 §17.1 #17): the new ticket picks its environment and takes a screenshot and a
// recording along; one that did not go up is tried again by itself.
import 'dart:convert';

import 'package:cloudcraft/app.dart';
import 'package:cloudcraft/api/export.dart' show DeliveryView, TicketDetail;
import 'package:cloudcraft/core/attachments.dart';
import 'package:cloudcraft/core/release.dart';
import 'package:cloudcraft/core/session.dart';
import 'package:cloudcraft/l10n/app_localizations.dart';
import 'package:cloudcraft/main.dart' show noRetry;
import 'package:cloudcraft/pages/acceptance_card.dart';
import 'package:cloudcraft/pages/attachment_parts.dart' show AttachedFiles;
import 'package:cloudcraft/pages/new_ticket_page.dart';
import 'package:cloudcraft/pages/release_page.dart' show ReleaseDock;
import 'package:cloudcraft/ui/page_parts.dart' show CcSheet;
import 'package:cloudcraft/ui/widgets.dart';
import 'package:cupertino_ui/cupertino_ui.dart';
import 'package:dio/dio.dart';
import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';

final _png = base64Decode(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
);

final _now = DateTime.now().toUtc().toIso8601String();

Map<String, Object?> _me() => {
  'id': 'u1',
  'email': 'lin@demo.test',
  'display_name': '林某',
  'locale': 'zh-CN',
  'theme_id': null,
  'workspaces': [
    {'id': 'ws1', 'kind': 'organization', 'name': '演示团队', 'slug': 'demo', 'unread_notifications': 0},
  ],
};

Map<String, Object?> _ws() => {
  'id': 'ws1',
  'kind': 'organization',
  'name': '演示团队',
  'slug': 'demo',
  'permissions': <String>[],
  'actions': <String, Object?>{},
};

Map<String, Object?> _acceptance({String? confirmedBy}) => {
  'id': 'acc-1',
  'kind': 'acceptance',
  'author_kind': 'blind_session',
  'expected': '满 100 减 20 的券，小计正好 100 时也要减；减完不能是负数。',
  'tests': ['test/fixed-coupon-acceptance.test.js'],
  'checks': {'before': 'failed', 'after': 'passed', 'reversed': 'failed'},
  'confirmed_by': confirmedBy,
  'confirmed_at': confirmedBy == null ? null : _now,
  'need_confirm': true,
  'version': 2,
};

Map<String, Object?> _ticketDetail({
  String id = 't1',
  String no = 'M-1',
  String title = '满减优惠券金额计算不对',
  String status = 'in_review',
  Map<String, Object?>? acceptance,
  bool delivered = false,
  bool canComplete = false,
}) => {
  'id': id,
  'no': no,
  'title': title,
  'body': '用满 100 减 20 的券，小计正好 100 元时没减',
  'priority': 'P1',
  'kind': 'bug',
  'labels': <Object>[],
  'status': status,
  'close_reason': null,
  'project_id': 'p1',
  'current_round': 1,
  'rev': 1,
  'is_assignee': true,
  'mobile_l2_approve': false,
  'source': null,
  'missing_fixer': false,
  'attachments': <Object>[],
  'created_by_name': '林某',
  'assignees': [
    {'user_id': 'u1', 'display_name': '林某'},
  ],
  'restart': null,
  'completion': status == 'approved'
      ? {
          'prod_live': false,
          'delivered': delivered,
          'stages': {'test': false, 'production': false},
          'releasing': false,
          'platform_confirmed': null,
          'can': canComplete,
        }
      : null,
  'platform_confirm': null,
  'source_recall': null,
  'round_task': null,
  'plugin_cards': <Object>[],
  'plugin_badges': <Object>[],
  'rounds': [
    {
      'round_no': 1,
      'started_at': _now,
      'cause': 'initial',
      'repro_env': {'name': '测试环境', 'url': null, 'tier': 'test_gate', 'missing': null},
      'status': status == 'approved' || status == 'done' ? 'approved' : 'delivered',
      'reason': null,
      'executor': 'bot',
      'takeover': null,
      'supplements': <Object>[],
      'skills': <Object>[],
      'flow_id': null,
      'steps': <Object>[],
      'auto_retries': <Object>[],
      'review_rev': 1,
      'acceptance': acceptance,
      'delivery': {
        'round_no': 1,
        'delivered_at': _now,
        'root_cause': '门槛判断写成大于而不是大于等于',
        'summary': '门槛改为大于等于，扣减后金额最低为 0，补上了等于门槛的测试。',
        'verification': '测试全过',
        'repos': [
          {
            'repo': 'my-test',
            'base_sha': 'a' * 40,
            'head_sha': '14e5f19${'0' * 33}',
            'branch': 'fix/my-test/$no',
            'files': ['M src/coupon.js', 'M test/coupon.test.js'],
            'added': 14,
            'deleted': 2,
          },
        ],
        'checks': [
          {'key': 'tests', 'ok': true},
        ],
        'repro': {'tests': <Object>[], 'browser': false},
        'screenshots': <Object>[],
        'videos': <Object>[],
        'touched_tests': <Object>[],
        'risk_level': 'L1',
        'risk_reasons': <Object>[],
        'delivery_digest': 'digest-1',
        'model': null,
        'claims': <Object>[],
        'executor': 'bot',
        'by': null,
        'skills': null,
        'diagnosis': null,
      },
      'second_review': null,
      'review': status == 'approved' || status == 'done'
          ? {
              'result': 'approved',
              'reviewer_id': 'u1',
              'at': _now,
              'comment': null,
              'reject_category': null,
              'location': null,
              'attachments': <Object>[],
            }
          : null,
    },
  ],
  'created_at': _now,
  'updated_at': _now,
};

Map<String, Object?> _ticketSummary(Map<String, Object?> d) => {
  'id': d['id'],
  'no': d['no'],
  'title': d['title'],
  'status': d['status'],
  'close_reason': null,
  'priority': d['priority'],
  'kind': d['kind'],
  'labels': <Object>[],
  'current_round': 1,
  'executor': 'bot',
  'reporter_name': '林某',
  'help_reason': null,
  'question_open': false,
  'is_assignee': true,
  'waiting_on_me': null,
  'source': null,
  'missing_fixer': false,
  'platform_pending': false,
  'prod_rolled_back': false,
  'updated_at': _now,
};

Map<String, Object?> _trunkDelivery({required bool merged, String? waitReason}) => {
  'ticket_id': 't2',
  'flow': {'id': 'f1', 'round_no': 1, 'status': merged ? 'done' : 'running'},
  'stages': {'test': false, 'production': false},
  'nodes': [
    {
      'key': 'main_mr_trial',
      'node_kind': 'RELEASE_STEP',
      'step': 'trial',
      'stage': 'production',
      'template_key': null,
      'title': null,
      'status': 'done',
      'attempt_no': 1,
      'started_at': _now,
      'finished_at': _now,
      'error': null,
      'repo': 'my-test',
      'conflict': null,
      'approvers': null,
      'description': null,
      'wait_reason': null,
    },
    {
      'key': 'main_mr_open',
      'node_kind': 'RELEASE_STEP',
      'step': 'open',
      'stage': 'production',
      'template_key': null,
      'title': null,
      'status': 'done',
      'attempt_no': 1,
      'started_at': _now,
      'finished_at': _now,
      'error': null,
      'repo': 'my-test',
      'conflict': null,
      'approvers': null,
      'description': null,
      'wait_reason': null,
    },
    {
      'key': 'main_mr_review',
      'node_kind': 'HUMAN_GATE',
      'step': 'review',
      'stage': 'production',
      'template_key': null,
      'title': null,
      'status': 'done',
      'attempt_no': 1,
      'started_at': _now,
      'finished_at': _now,
      'error': null,
      'repo': 'my-test',
      'conflict': null,
      'approvers': null,
      'description': null,
      'wait_reason': null,
    },
    {
      'key': 'main_mr_merge',
      'node_kind': 'RELEASE_STEP',
      'step': 'merge',
      'stage': 'production',
      'template_key': null,
      'title': null,
      'status': merged ? 'done' : 'running',
      'attempt_no': 1,
      'started_at': _now,
      'finished_at': merged ? _now : null,
      'error': null,
      'repo': 'my-test',
      'conflict': null,
      'approvers': null,
      'description': null,
      'wait_reason': merged ? null : waitReason,
    },
  ],
  'merge_requests': [
    {
      'id': 'mr1',
      'direction': 'to_main',
      'repo': 'my-test',
      'external_iid': 'WyJmaXgvbXktdGVzdCJd',
      'web_url': 'https://git.example.test/my-test/-/merge_requests/9',
      'source_branch': 'fix/my-test/M-2',
      'target_branch': 'main',
      'head_sha': '4265bd8${'0' * 33}',
      'merge_sha': merged ? '4265bd8${'0' * 33}' : null,
      'state': merged ? 'merged' : 'open',
      'reviewer_id': 'u1',
      'merged_by': merged ? 'u1' : null,
      'comment': null,
      'created_at': _now,
    },
  ],
  'release_tasks': <Object>[],
  'test_records': <Object>[],
  'approval_records': <Object>[],
  'prod_gates': {'code_review': true, 'retest': true, 'main_merged': merged},
  'can': {
    'start_test': false,
    'review_mr': false,
    'retest': false,
    'approve': false,
    'request_main': false,
    'release_prod': false,
    'retry': null,
  },
  'restart': null,
  'setup_gaps': <Object>[],
  'missing_accounts': <Object>[],
  'environments': <Object>[],
  'config': {
    'provider_connector_id': 'c1',
    'code_connector_id': 'c1',
    'test_branch': null,
    'main_branch': 'main',
    'test_deployers': {'type': 'anyone', 'users': null},
    'test_reviewers': {'type': 'assignee', 'users': null},
    'main_reviewers': {'type': 'assignee', 'users': null},
    'prod_deployers': {'type': 'anyone', 'users': null},
  },
  'tester_id': null,
  'barred_testers': null,
  'bundles': <Object>[],
  'people': {'u1': '林某'},
};

class _FakeServer implements HttpClientAdapter {
  _FakeServer(this.handle);
  final (int, Object?) Function(RequestOptions req) handle;

  /// the files sent so far: name, type and bytes
  final uploads = <(Object?, String?, List<int>)>[];
  final uploadIds = <Object?>[];

  @override
  Future<ResponseBody> fetch(
    RequestOptions options,
    Stream<Uint8List>? requestStream,
    Future<void>? cancelFuture,
  ) async {
    final p = options.path;
    if (options.method == 'POST' && p == '/v1/auth/login') {
      return _json(200, {'access_token': 'a1', 'expires_in': 900, 'refresh_token': 'r1'});
    }
    if (p == '/v1/bootstrap') {
      return _json(200, {'deploy_mode': 'self_hosted', 'register_mode': 'open', 'smtp_enabled': true});
    }
    if (p == '/v1/me') return _json(200, _me());
    if (p == '/v1/workspaces/ws1') return _json(200, _ws());
    if (options.method == 'PUT' && p.startsWith('/v1/me/devices/')) return _json(200, {'ok': true});
    if (p.startsWith('/v1/workspaces/ws1/evidence/')) return ResponseBody.fromBytes(_png, 200);
    if (p.endsWith('/request-files')) {
      final bytes = [await for (final x in requestStream!) ...x];
      uploads.add((options.queryParameters['name'], options.contentType, bytes));
      uploadIds.add(options.queryParameters['file_id']);
    }
    final (code, body) = handle(options);
    return _json(code, body);
  }

  ResponseBody _json(int code, Object? body) => ResponseBody.fromString(
    body == null ? '' : jsonEncode(body),
    code,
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

Future<void> _start(WidgetTester tester, _FakeServer server, {PickedRecording? Function()? recording}) async {
  const keychain = MethodChannel('plugins.it_nomads.com/flutter_secure_storage');
  tester.binding.defaultBinaryMessenger.setMockMethodCallHandler(keychain, (_) async => null);
  addTearDown(() => tester.binding.defaultBinaryMessenger.setMockMethodCallHandler(keychain, null));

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
        // the album: a small picture, or the recording the test puts there
        picturePickerProvider.overrideWithValue((_) async => (name: 'shot.png', type: 'image/png', bytes: _png)),
        recordingPickerProvider.overrideWithValue(() async => recording?.call()),
      ],
      child: const CcApp(),
    ),
  );
  await tester.pump();
  await tester.pump();

  final fields = find.byType(EditableText);
  await tester.enterText(fields.at(0), 'lin@demo.test');
  await tester.enterText(fields.at(1), 'right');
  await tester.pump();
  await tester.tap(find.widgetWithText(CcPrimaryButton, lookupL(const Locale('zh')).authLogin));
  await _settle(tester);

  final chat = find.byWidgetPredicate(
    (w) => w is Semantics && w.properties.label == lookupL(const Locale('zh')).shellDockChat,
  );
  if (chat.evaluate().isNotEmpty) {
    await tester.tap(chat);
    await _settle(tester);
  }
}

void main() {
  testWidgets('acceptance check locks approve until confirmed via sheet, then unlocks', (tester) async {
    var confirmed = false;
    var approved = false;
    var reviewCalls = 0;
    Map<String, Object?>? confirmBody;

    final server = _FakeServer((req) {
      final p = req.path;
      if (p == '/v1/workspaces/ws1/tickets') {
        final d = _ticketDetail(
          status: approved ? 'approved' : 'in_review',
          acceptance: _acceptance(confirmedBy: confirmed ? '林某' : null),
        );
        return (
          200,
          {
            'items': [_ticketSummary(d)],
            'next_cursor': null,
            'has_more': false,
          },
        );
      }
      if (p == '/v1/workspaces/ws1/tickets/t1') {
        return (
          200,
          _ticketDetail(
            status: approved ? 'approved' : 'in_review',
            acceptance: _acceptance(confirmedBy: confirmed ? '林某' : null),
          ),
        );
      }
      if (p == '/v1/workspaces/ws1/ai/acceptance-checks/acc-1/confirm' && req.method == 'POST') {
        confirmBody = Map<String, Object?>.from(jsonDecode(jsonEncode(req.data)) as Map);
        confirmed = true;
        return (200, {'ok': true});
      }
      if (p == '/v1/workspaces/ws1/tickets/t1/review' && req.method == 'POST') {
        reviewCalls++;
        approved = true;
        return (
          200,
          _ticketDetail(
            status: 'approved',
            acceptance: _acceptance(confirmedBy: '林某'),
          ),
        );
      }
      if (p.endsWith('/plugins/installed') || p.endsWith('/layouts')) return (200, {'items': <Object>[]});
      if (p.endsWith('/releases')) {
        return (200, {'items': <Object>[], 'next_cursor': null, 'has_more': false, 'people': <String, Object>{}});
      }
      if (p.endsWith('/triage')) return (404, {'code': 'not_found', 'message': 'none'});
      if (p.contains('/ai/sessions')) return (200, {'items': <Object>[], 'next_cursor': null, 'has_more': false});
      return (200, <String, Object>{});
    });

    await _start(tester, server);

    await tester.tap(find.text('满减优惠券金额计算不对'));
    await _settle(tester);

    expect(find.byType(AcceptanceCheckCard), findsOneWidget);
    expect(find.text('等你确认'), findsOneWidget);
    expect(find.text('先确认上面的验收检查，才能审核通过'), findsOneWidget);

    await tester.tap(find.text('审核通过 14e5f19'));
    await _settle(tester);
    expect(reviewCalls, 0);

    // it comes after what the ticket was made with and the delivery: from under the dock
    await Scrollable.ensureVisible(tester.element(find.text('看内容')), alignment: .3);
    await _settle(tester);
    await tester.tap(find.text('看内容'));
    await _settle(tester);
    expect(find.text('另一个看不到改动的 AI'), findsOneWidget);
    expect(find.text('test/fixed-coupon-acceptance.test.js'), findsOneWidget);
    expect(find.text('失败 · 对得上问题'), findsOneWidget);
    expect(find.text('又失败了'), findsOneWidget);

    await tester.tap(find.text('确认验收检查'));
    await _settle(tester);

    expect(confirmBody, {'version': 2});
    expect(find.text('已确认'), findsOneWidget);
    expect(find.text('先确认上面的验收检查，才能审核通过'), findsNothing);

    await tester.tap(find.text('审核通过 14e5f19'));
    await _settle(tester);
    expect(reviewCalls, 1);
  });

  testWidgets('review failure shows red error toast and does not swallow 409', (tester) async {
    final server = _FakeServer((req) {
      final p = req.path;
      if (p == '/v1/workspaces/ws1/tickets') {
        final d = _ticketDetail();
        return (
          200,
          {
            'items': [_ticketSummary(d)],
            'next_cursor': null,
            'has_more': false,
          },
        );
      }
      if (p == '/v1/workspaces/ws1/tickets/t1') return (200, _ticketDetail());
      if (p == '/v1/workspaces/ws1/tickets/t1/review' && req.method == 'POST') {
        return (409, {'code': 'ticket.stale', 'message': '这一轮又交了新的改动，看完最新一版再审'});
      }
      if (p.endsWith('/plugins/installed') || p.endsWith('/layouts')) return (200, {'items': <Object>[]});
      if (p.endsWith('/releases')) {
        return (200, {'items': <Object>[], 'next_cursor': null, 'has_more': false, 'people': <String, Object>{}});
      }
      if (p.endsWith('/triage')) return (404, {'code': 'not_found', 'message': 'none'});
      if (p.contains('/ai/sessions')) return (200, {'items': <Object>[], 'next_cursor': null, 'has_more': false});
      return (200, <String, Object>{});
    });

    await _start(tester, server);

    await tester.tap(find.text('满减优惠券金额计算不对'));
    await _settle(tester);

    await tester.tap(find.text('审核通过 14e5f19'));
    await _settle(tester);

    expect(find.byType(CcToast), findsOneWidget);
    expect(find.textContaining('这一轮又交了新的改动，看完最新一版再审'), findsOneWidget);
  });

  testWidgets('manual new ticket from + button loads fixers, picks kind and assignee, and opens ticket', (
    tester,
  ) async {
    Map<String, Object?>? createdBody;
    var askedBlocked = false;
    var dropped = false;
    PickedRecording? recording;
    final tickets = <Map<String, Object?>>[];

    final server = _FakeServer((req) {
      final p = req.path;
      if (p == '/v1/workspaces/ws1/tickets') {
        return (200, {'items': tickets.map(_ticketSummary).toList(), 'next_cursor': null, 'has_more': false});
      }
      if (p == '/v1/workspaces/ws1/projects') {
        return (
          200,
          {
            'items': [
              {'id': 'p0', 'name': '网关', 'slug': 'gateway', 'rev': 1},
              {'id': 'p1', 'name': 'my-test', 'slug': 'my-test', 'rev': 1},
            ],
            'next_cursor': null,
            'has_more': false,
          },
        );
      }
      final readiness = RegExp(r'^/v1/workspaces/ws1/projects/(p\d)/readiness$').firstMatch(p);
      if (readiness != null) {
        final ok = readiness.group(1) == 'p1';
        return (
          200,
          {
            'ready': ok,
            'sees_pictures': false,
            'items': [
              {'key': 'code', 'ok': ok, 'required': true, 'hint_code': 'project.readiness.code.ok'},
            ],
          },
        );
      }
      if (p == '/v1/workspaces/ws1/projects/p0/environments') {
        return (200, {'items': <Object>[], 'next_cursor': null, 'has_more': false});
      }
      if (p == '/v1/workspaces/ws1/projects/p1/environments') {
        return (
          200,
          {
            'items': [
              {'id': 'e1', 'env_code': 'test', 'env_tier': 'test_gate', 'name': '测试环境', 'entry_url': 'http://t'},
              {'id': 'e2', 'env_code': 'pre', 'env_tier': 'custom', 'name': '预发', 'entry_url': 'https://pre.t/a'},
              {'id': 'e3', 'env_code': 'prod', 'env_tier': 'production', 'name': '正式环境', 'entry_url': 'https://t'},
            ],
            'next_cursor': null,
            'has_more': false,
          },
        );
      }
      if (p == '/v1/workspaces/ws1/projects/p0/fixers') askedBlocked = true;
      if (p == '/v1/workspaces/ws1/projects/p1/fixers') {
        return (
          200,
          {
            'items': [
              {'user_id': 'u1', 'name': '林某', 'avatar': null, 'open_count': 1},
              {'user_id': 'u2', 'name': '王某', 'avatar': null, 'open_count': 3},
            ],
          },
        );
      }
      if (p == '/v1/workspaces/ws1/request-files') {
        final name = '${req.queryParameters['name']}'.split('.').last;
        // the server fails on the recording, once
        if (name == 'mov' && !dropped) {
          dropped = true;
          return (500, {'code': 'app.error', 'message': '出错了'});
        }
        // kept under the number the phone gave it
        return (201, {'id': req.queryParameters['file_id'], 'name': name});
      }
      if (p == '/v1/workspaces/ws1/requests' && req.method == 'POST') {
        createdBody = Map<String, Object?>.from(jsonDecode(jsonEncode(req.data)) as Map);
        final title = (createdBody!['fields']! as Map)['title']! as String;
        final created = _ticketDetail(id: 't-new', no: 'M-9', title: title);
        created['attachments'] = [
          {'id': 'att-shot.png', 'name': 'shot.png', 'content_type': 'image/png', 'size_bytes': 70},
          {'id': 'att-rec.mov', 'name': 'rec.mov', 'content_type': 'video/quicktime', 'size_bytes': 3},
        ];
        tickets.add(created);
        return (
          201,
          {
            'id': createdBody!['id'],
            'origin': 'manual',
            'status': 'ticketed',
            'reason': null,
            'title': title,
            'text': createdBody!['text'],
            'masked': false,
            'files': created['attachments'],
            'source': null,
            'place': {'project_id': 'p1', 'by': 'person'},
            'candidate_project_ids': <Object>[],
            'uncovered': <Object>[],
            'ticket': {'id': 't-new', 'no': 'M-9', 'title': title, 'status': 'pending'},
            'created_by': 'u1',
            'created_at': '2026-12-23T08:00:00Z',
            'rev': 1,
          },
        );
      }
      if (p == '/v1/workspaces/ws1/tickets/t-new') return (200, tickets.first);
      if (p.endsWith('/plugins/installed') || p.endsWith('/layouts')) return (200, {'items': <Object>[]});
      if (p.endsWith('/releases')) {
        return (200, {'items': <Object>[], 'next_cursor': null, 'has_more': false, 'people': <String, Object>{}});
      }
      if (p.endsWith('/triage')) return (404, {'code': 'not_found', 'message': 'none'});
      if (p.contains('/ai/sessions')) return (200, {'items': <Object>[], 'next_cursor': null, 'has_more': false});
      return (200, <String, Object>{});
    });

    await _start(tester, server, recording: () => recording);

    await tester.tap(find.byIcon(CupertinoIcons.add));
    await _settle(tester);
    expect(find.byType(NewTicketPage), findsOneWidget);
    final l = lookupL(const Locale('zh'));
    // a project with no editable repo is listed but can't be picked; the first one that can is
    expect(find.text(l.wbNewProjectNoRepo('网关')), findsOneWidget);
    expect(find.text(l.wbNewProjectReady('my-test')), findsOneWidget);
    expect(find.text('测试环境'), findsOneWidget);
    expect(find.text('林某（我）'), findsOneWidget);
    await tester.tap(find.text(l.wbNewProjectNoRepo('网关')));
    await _settle(tester);
    expect(askedBlocked, isFalse);
    expect(find.text('林某（我）'), findsOneWidget);

    await tester.tap(find.text('需求'));
    await _settle(tester);

    await tester.tap(find.text('林某（我）'));
    await _settle(tester);
    expect(find.text('手上 3 张'), findsOneWidget);
    expect(find.text('只列这个项目里能修单的成员'), findsOneWidget);
    await tester.tap(find.text('王某'));
    await _settle(tester);

    final fields = find.byType(CupertinoTextField);
    await tester.enterText(fields.first, '下单页加优惠券说明');
    await tester.enterText(fields.last, '满 100 减 20 说明文字');
    await _settle(tester);

    // where the Bot reproduces it: every environment, or none
    await tester.tap(find.text('测试环境'));
    await _settle(tester);
    expect(find.text(l.wbNewEnvReadonly), findsOneWidget);
    expect(find.text(l.wbNewEnvOff), findsOneWidget);
    await tester.tap(find.text('预发'));
    await _settle(tester);

    // a screenshot and a recording; a file the server does not take is refused at once
    await tester.ensureVisible(find.text(l.mNewFoot));
    await tester.tap(find.text(l.mNewShot));
    await _settle(tester);
    recording = (name: 'x.avi', type: 'video/avi', size: 3, read: () => Stream.value([1, 2, 3]));
    await tester.tap(find.text(l.mNewRecording));
    await _settle(tester);
    expect(find.text(l.errorAttachmentBadFile), findsOneWidget);
    recording = (name: 'rec.mov', type: 'video/quicktime', size: 3, read: () => Stream.value([1, 2, 3]));
    await tester.tap(find.text(l.mNewRecording));
    await _settle(tester);
    expect(find.text(l.errorAttachmentBadFile), findsNothing);
    expect(find.text(l.mNewFilesNote(attachmentsPerMessage, 2)), findsOneWidget);
    expect(server.uploads, isEmpty);

    // 创建 uploads them first: one did not make it, so there is no ticket yet
    await tester.tap(find.text('创建'));
    await _settle(tester);
    expect(find.text(l.mNewFilesFailed(1)), findsOneWidget);
    expect(createdBody, isNull);
    await tester.tap(find.text(l.wbNewFilesRetry));
    await _settle(tester);
    expect(find.text(l.mNewFilesFailed(1)), findsNothing);

    await tester.tap(find.text('创建'));
    await _settle(tester);

    // the screenshot went up once, the recording twice
    expect(
      [for (final (name, type, _) in server.uploads) (name, type)],
      [
        ('${l.mNewShot}-1.png', 'image/png'),
        ('${l.mNewRecording}-3.mov', 'video/quicktime'),
        ('${l.mNewRecording}-3.mov', 'video/quicktime'),
      ],
    );
    expect(server.uploads.last.$3, [1, 2, 3]);
    final said = createdBody!['fields']! as Map;
    expect(said['repro_env_code'], 'pre');
    expect(said['project_id'], 'p1');
    expect(createdBody?['file_ids'], [server.uploadIds.first, server.uploadIds.last]);
    // the recording went again under its own number, so the server keeps it once
    expect(server.uploadIds[1], server.uploadIds[2]);
    expect(said['title'], '下单页加优惠券说明');
    expect(said['kind'], 'requirement');
    expect(said['assignee_user_id'], 'u2');
    expect(find.text('M-9'), findsOneWidget);
    // the conversation opens with what it was made with
    expect(find.byType(AttachedFiles), findsOneWidget);
    expect(find.textContaining(l.wbFlowCreatedIn('测试环境')), findsOneWidget);
  });

  test('a merge-only delivery of two repositories lists each one with its own reviewers', () {
    final json = _trunkDelivery(merged: false);
    List<Object?> of(String key, String repo, void Function(Map<String, Object?> x) change) => [
      for (final x in json[key]! as List<Object?>)
        () {
          final m = {...x! as Map<String, Object?>, 'repo': repo};
          if (key == 'nodes') m['key'] = '${m['key']}@$repo';
          change(m);
          return m;
        }(),
    ];
    final view = DeliveryView.fromJson({
      ...json,
      // the config of a project that releases nothing: no release connector
      'config': {...(json['config']! as Map<String, Object?>), 'provider_connector_id': null},
      'nodes': [
        ...of('nodes', 'org/lib', (x) {
          x['status'] = 'done';
          if (x['step'] == 'review') {
            x['approvers'] = {
              'type': 'users',
              'users': ['u1'],
            };
          }
        }),
        ...of('nodes', 'org/app', (x) {
          if (x['step'] == 'review') {
            x['status'] = 'waiting_human';
            x['approvers'] = {
              'type': 'users',
              'users': ['u2'],
            };
          }
          if (x['step'] == 'merge') x['status'] = 'pending';
        }),
      ],
      'merge_requests': [
        ...of('merge_requests', 'org/lib', (x) => x['state'] = 'merged'),
        ...of('merge_requests', 'org/app', (x) => x['reviewer_id'] = null),
      ],
      'people': {'u1': '林某', 'u2': '赵某'},
    });
    final vm = releaseVM(
      view,
      ticket: TicketDetail.fromJson(
        _ticketDetail(id: 't2', no: 'M-2', title: 'x', status: 'approved', delivered: false, canComplete: true),
      ),
      me: 'u1',
      l: lookupL(const Locale('zh')),
    );
    expect(vm.trunk!.repos.map((r) => (r.name, r.sub, r.tag.text)), [('lib', '林某 通过', '已合入'), ('app', '审核人：赵某', '等审核')]);
    expect(vm.trunk!.merged, isFalse);
    expect(vm.trunk!.steps.map((s) => s.tone), [StepTone.ok, StepTone.ok, StepTone.you, StepTone.wait]);
  });

  test('a merge-only delivery that has not started offers the merge to who may begin it, without a release config', () {
    ReleaseVM vm({required bool can}) {
      final json = _trunkDelivery(merged: false);
      return releaseVM(
        DeliveryView.fromJson({
          ...json,
          'flow': null,
          'nodes': <Object?>[],
          'merge_requests': <Object?>[],
          'config': null,
          'can': {...(json['can']! as Map<String, Object?>), 'start_test': can},
        }),
        ticket: TicketDetail.fromJson(
          _ticketDetail(id: 't2', no: 'M-2', title: 'x', status: 'approved', delivered: false, canComplete: true),
        ),
        me: 'u1',
        l: lookupL(const Locale('zh')),
      );
    }

    expect(vm(can: true).trunk!.start?.label, '合回主分支');
    expect(ReleaseDock(id: 't2', vm: vm(can: true)).has, isTrue);
    expect(vm(can: false).trunk!.start, isNull);
    expect(ReleaseDock(id: 't2', vm: vm(can: false)).has, isFalse);
  });

  testWidgets('single-trunk release shows wait banner, hides external_iid, and allows explicit complete', (
    tester,
  ) async {
    var merged = false;
    var completed = false;
    var completeCalls = 0;

    final server = _FakeServer((req) {
      final p = req.path;
      if (p == '/v1/workspaces/ws1/tickets') {
        final d = _ticketDetail(
          id: 't2',
          no: 'M-2',
          title: '下单页加优惠券说明',
          status: completed ? 'done' : 'approved',
          delivered: merged,
          canComplete: !completed,
        );
        return (
          200,
          {
            'items': [_ticketSummary(d)],
            'next_cursor': null,
            'has_more': false,
          },
        );
      }
      if (p == '/v1/workspaces/ws1/tickets/t2') {
        return (
          200,
          _ticketDetail(
            id: 't2',
            no: 'M-2',
            title: '下单页加优惠券说明',
            status: completed ? 'done' : 'approved',
            delivered: merged,
            canComplete: !completed,
          ),
        );
      }
      if (p == '/v1/workspaces/ws1/tickets/t2/delivery') {
        return (200, _trunkDelivery(merged: merged, waitReason: 'no_release_runner'));
      }
      if (p == '/v1/workspaces/ws1/tickets/t2/complete' && req.method == 'POST') {
        completeCalls++;
        completed = true;
        return (
          200,
          _ticketDetail(id: 't2', no: 'M-2', title: '下单页加优惠券说明', status: 'done', delivered: true, canComplete: false),
        );
      }
      if (p.endsWith('/plugins/installed') || p.endsWith('/layouts')) return (200, {'items': <Object>[]});
      if (p.endsWith('/releases')) {
        return (200, {'items': <Object>[], 'next_cursor': null, 'has_more': false, 'people': <String, Object>{}});
      }
      if (p.endsWith('/triage')) return (404, {'code': 'not_found', 'message': 'none'});
      if (p.contains('/ai/sessions')) return (200, {'items': <Object>[], 'next_cursor': null, 'has_more': false});
      return (200, <String, Object>{});
    });

    await _start(tester, server);

    await tester.tap(find.text('下单页加优惠券说明'));
    await _settle(tester);

    await tester.tap(find.text('发布'));
    await _settle(tester);

    expect(find.text('第 1 轮 → 合回主分支 main'), findsOneWidget);
    expect(find.text('现在没有在线的发布执行器'), findsOneWidget);
    expect(find.text('等执行器'), findsOneWidget);
    expect(find.text('fix/my-test/M-2 → main'), findsOneWidget);
    expect(find.textContaining('WyJmaXg'), findsNothing);
    expect(find.text('发布到正式环境'), findsNothing);

    merged = true;
    await tester.tap(find.text('对话'));
    await _settle(tester);
    await tester.tap(find.text('发布'));
    await _settle(tester);

    expect(find.text('已合入'), findsOneWidget);
    expect(find.text('交付完成'), findsOneWidget);
    expect(find.text('修复完成'), findsOneWidget);

    await tester.tap(find.text('修复完成'));
    await _settle(tester);
    expect(completeCalls, 1);
  });

  // 07 M3g: 先填你的发布账号
  for (final sealed in [false, true]) {
    testWidgets(
      'releasing without an account: ${sealed ? '数据加密 on, nothing is asked for' : 'asked for, saved, released'}',
      (tester) async {
        final l = lookupL(const Locale('zh'));
        const at = '/v1/workspaces/ws1/tickets/t2/delivery';
        var saved = false;
        final tries = <bool>[];
        final sent = <Object?>[];
        final d = _ticketDetail(id: 't2', no: 'M-2', title: '下单页加优惠券说明', status: 'approved');
        final delivery = _trunkDelivery(merged: true)
          ..['stages'] = {'test': false, 'production': true}
          ..['can'] = {
            'start_test': false,
            'review_mr': false,
            'retest': false,
            'approve': false,
            'request_main': false,
            'release_prod': true,
            'retry': null,
          };
        final server = _FakeServer((req) {
          final p = req.path;
          if (p == '$at/production') {
            tries.add(saved);
            if (saved) return (200, delivery);
            return (
              409,
              {
                'code': 'delivery.account_missing',
                'message': '先填你本人的账号',
                'data': {
                  'connector_ids': ['c9'],
                },
              },
            );
          }
          if (p == '/v1/workspaces/ws1/me/accounts') {
            return (
              200,
              {
                'items': [
                  {
                    'connector_id': 'c9',
                    'connector_name': '发布平台',
                    'plugin_id': 'any-release',
                    'category': 'release',
                    'personal_auth_schema': {
                      'type': 'object',
                      'properties': {
                        'username': {'type': 'string'},
                        'password': {'type': 'string'},
                      },
                    },
                    'account': null,
                  },
                ],
              },
            );
          }
          if (p == '/v1/workspaces/ws1/me/accounts/c9') {
            final body = jsonDecode(jsonEncode(req.data)) as Map;
            sent.add(body);
            if ((body['credential'] as Map)['password'] != 'right') {
              return (422, {'code': 'account.verify_failed', 'message': '账号或密码不对'});
            }
            saved = true;
            return (200, {'connector_id': 'c9', 'identity': 'lin'});
          }
          if (p.endsWith('/encryption/key')) {
            return (
              200,
              {
                'mode': sealed ? 'e2e' : 'platform',
                'key': sealed ? {'id': 'k1', 'public_key': 'AAAA'} : null,
              },
            );
          }
          if (p == at) return (200, delivery);
          if (p == '/v1/workspaces/ws1/tickets/t2') return (200, d);
          if (p == '/v1/workspaces/ws1/tickets') {
            return (
              200,
              {
                'items': [_ticketSummary(d)],
                'next_cursor': null,
                'has_more': false,
              },
            );
          }
          if (p.endsWith('/triage')) return (404, {'code': 'not_found', 'message': 'none'});
          return (200, {'items': <Object>[], 'next_cursor': null, 'has_more': false, 'people': <String, Object>{}});
        });
        await _start(tester, server);
        await tester.tap(find.text('下单页加优惠券说明'));
        await _settle(tester);
        await tester.tap(find.text('发布'));
        await _settle(tester);
        await tester.tap(find.widgetWithText(CcPrimaryButton, l.relGateTitle));
        await _settle(tester);

        expect(find.text(l.mAcctTitle), findsOneWidget);
        final go = find.widgetWithText(CcPrimaryButton, l.relAcctSaveAnd(l.relGateTitle));
        if (sealed) {
          expect(find.text(l.mAcctSealed), findsOneWidget);
          expect(go, findsNothing);
          await tester.tap(find.text(l.mkCancel));
          await _settle(tester);
          expect(find.text(l.mAcctTitle), findsNothing);
          expect(sent, isEmpty);
          expect(tries, [false]);
          return;
        }
        final fields = find.descendant(of: find.byType(CcSheet), matching: find.byType(EditableText));
        expect(tester.widget<EditableText>(fields.at(1)).obscureText, isTrue);
        await tester.enterText(fields.at(0), 'lin');
        await tester.enterText(fields.at(1), 'wrong');
        await tester.pump();
        await tester.tap(go);
        await _settle(tester);
        // refused by the platform: why, over what was typed
        expect(find.text('账号或密码不对'), findsOneWidget);
        expect(tries, [false]);

        await tester.enterText(fields.at(1), 'right');
        await tester.pump();
        await tester.tap(go);
        await _settle(tester);
        expect(sent.last, {
          'credential': {'username': 'lin', 'password': 'right'},
        });
        expect(tries, [false, true]);
        expect(find.text(l.mAcctTitle), findsNothing);
      },
    );
  }
}
