// SE4 (06 §16.20.1 第 29～43 条; 定稿图 `移动端-新建工单-说一句`, `移动端-离线-新建工单`): something is said with a picture
// and a recording, and handed over once; what became of it is shown in every state, and answered; it stands in the
// ticket list until it is a ticket, whose page then opens with where it was found.
import 'dart:convert';

import 'package:cloudcraft/api/export.dart';
import 'package:cloudcraft/app.dart';
import 'package:cloudcraft/core/attachments.dart';
import 'package:cloudcraft/core/outbox.dart';
import 'package:cloudcraft/core/request.dart';
import 'package:cloudcraft/core/session.dart';
import 'package:cloudcraft/core/tickets.dart';
import 'package:cloudcraft/l10n/app_localizations.dart';
import 'package:cloudcraft/main.dart' show noRetry;
import 'package:cloudcraft/pages/new_ticket_page.dart';
import 'package:cloudcraft/pages/request_page.dart';
import 'package:cloudcraft/pages/request_parts.dart';
import 'package:cloudcraft/pages/same_parts.dart' show SameNoticeActions;
import 'package:cloudcraft/pages/ticket_page.dart';
import 'package:cloudcraft/ui/page_parts.dart';
import 'package:cloudcraft/ui/widgets.dart';
import 'package:cupertino_ui/cupertino_ui.dart';
import 'package:dio/dio.dart';
import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';

import 'phase.dart';

final _png = base64Decode(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
);
final _l = lookupL(const Locale('zh'));
final _ago = DateTime.now().toUtc().subtract(const Duration(minutes: 3, seconds: 5)).toIso8601String();

const _said = '补卡提交后一直转圈，没有提示。早上好几个人都这样。';
const _ticket = {'id': 't1', 'no': 'M-105', 'title': '补卡提交后一直转圈', 'status': 'fixing', 'mine': true, 'no_credit': false};
const _code = {
  'kind': 'code',
  'project_id': 'p1',
  'repo': 'hr/gate-sdk',
  'path': 'src/attendance/patch.ts',
  'line': 88,
  'text': "  message.error('补卡失败，请稍后重试')",
  'quote': '补卡失败，请稍后重试',
  'from': 'picture',
  'ref': null,
  'label': null,
  'by': null,
};

/// A report as the server says it, with [change] on top.
Map<String, Object?> _request([Map<String, Object?> change = const {}]) => {
  'id': 'q1',
  'origin': 'manual',
  'status': 'finding',
  'reason': null,
  'title': '补卡提交后一直转圈',
  'text': _said,
  'masked': false,
  'files': <Object>[],
  'source': null,
  'place': null,
  'evidence': <Object>[],
  'others': <Object>[],
  'looking': null,
  'question': null,
  'moved': null,
  'helper': null,
  'handed_to': null,
  'progress': null,
  'attach': null,
  'can': {'answer': true, 'restart': false, 'move': false, 'attach': false, 'split': false},
  'candidate_project_ids': <Object>[],
  'uncovered': <Object>[],
  'ticket': null,
  'joined': null,
  'created_by': 'u1',
  'said_by': '林某',
  'created_at': _ago,
  'rev': 1,
  ...change,
};

/// What two people said, the earliest first; the second is the caller's, put with it later.
List<Map<String, Object?>> _both({bool split = true, String by = 'ai'}) => [
  _request({
    'id': 'q0',
    'status': 'ticketed',
    'text': '补卡点了提交就一直转，也不报错',
    'created_by': 'u2',
    'said_by': '李娜',
    'ticket': _ticket,
    'can': {'answer': false, 'restart': false, 'move': false, 'attach': false, 'split': false},
  }),
  _request({
    'status': 'joined',
    'ticket': _ticket,
    'can': {'answer': false, 'restart': false, 'move': false, 'attach': false, 'split': split},
    'joined': {
      'by': by,
      'by_name': null,
      'at': _ago,
      'first': {'name': '李娜', 'at': _ago, 'me': false},
      'filled': <Object>[],
      'evidence': [
        {'kind': 'code', 'path': 'src/patch.ts', 'line': 88, 'text': 'x'},
      ],
    },
  }),
];

Map<String, Object?> _ticketDetail({String id = 't1', String status = 'fixing'}) => {
  'id': id,
  'no': 'M-105',
  'title': '补卡提交后一直转圈',
  'body': _said,
  'priority': 'P2',
  'kind': 'bug',
  'labels': <Object>[],
  'item_fields': <Object>[],
  'status': status,
  'phase': phaseOf(status),
  'close_reason': null,
  'project_id': 'p1',
  'current_round': 1,
  'rev': 1,
  'is_assignee': true,
  'mobile_l2_approve': false,
  'actions': [
    {'id': 'item.send_back', 'can': status == 'in_review', 'why': null},
  ],
  'source': null,
  'missing_fixer': false,
  'attachments': <Object>[],
  'created_by_name': '林某',
  'assignees': [
    {'user_id': 'u1', 'display_name': '林某'},
  ],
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
  'rounds': [
    {
      'round_no': 1,
      'started_at': _ago,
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
      'review_rev': 1,
      'delivery': null,
      'acceptance': null,
      'later': <Object>[],
      'resumed': 0,
      'stops': null,
      'second_review': null,
      'review': null,
    },
  ],
};

class _Server implements HttpClientAdapter {
  /// the report by its id; null: gone, or not the caller's to see
  Map<String, Object?>? request;
  (int, Object)? failure;

  /// everything said that a ticket answers, instead of [request]; the server's order: the newest first
  List<Map<String, Object?>>? reports;

  /// what is different about every ticket read
  Map<String, Object?> detail = const {};

  /// t1 was put with this one
  String? mergedInto;

  /// what it is after the next answer
  Map<String, Object?>? next;

  /// what was done with it: the last part of the path, and what was sent
  final done = <(String, Map<String, Object?>)>[];
  final sent = <Map<String, Object?>>[];
  final uploads = <(Object?, Object?, String?)>[];
  var failRecording = false;
  var refuse = false;
  var offline = false;

  /// how long a report takes to be read
  Duration? slow;

  @override
  Future<ResponseBody> fetch(RequestOptions o, Stream<Uint8List>? body, Future<void>? cancel) async {
    final p = o.path.replaceFirst('/v1/workspaces/ws1', '');
    if (offline) throw DioException.connectionError(requestOptions: o, reason: 'no network');
    if (p == '/request-files') {
      await body!.drain<void>();
      uploads.add((o.queryParameters['file_id'], o.queryParameters['name'], o.contentType));
      if (failRecording && '${o.queryParameters['name']}'.endsWith('.mov')) {
        failRecording = false;
        return _json(500, {'code': 'app.error', 'message': '出错了'});
      }
      return _json(201, {'id': o.queryParameters['file_id'], 'name': o.queryParameters['name']});
    }
    Map<String, Object?> said() =>
        o.data == null ? {...o.queryParameters} : jsonDecode(jsonEncode(o.data)) as Map<String, Object?>;
    if (p == '/requests' && o.method == 'POST') {
      sent.add(said());
      if (refuse) return _json(400, {'code': 'request.empty', 'message': '附件不在了'});
      return _json(201, request = _request({'id': said()['id']}));
    }
    if (p.startsWith('/requests/')) {
      if (failure case (final int status, final Object body)) return _json(status, body);
      if (o.method != 'GET') {
        done.add((o.method == 'DELETE' ? 'delete' : p.split('/').last, said()));
        if (o.method == 'DELETE') {
          request = null;
          return _json(200, {'ok': true, 'event_id': 'ev1'});
        }
        request = next ?? request;
      } else if (slow case final Duration d) {
        await Future<void>.delayed(d);
      }
      return request == null
          ? _json(404, {'code': 'request.not_found', 'message': '没有找到这条，可能已经处理过了'})
          : _json(200, request!);
    }
    Object list(List<Object?> items) => {'items': items, 'next_cursor': null, 'has_more': false};
    if (p == '/requests') {
      final r = request;
      final ofTicket = o.queryParameters['ticket_id'];
      if (reports != null && ofTicket != null) return _json(200, list([...reports!.reversed]));
      return _json(
        200,
        list([
          if (r != null)
            if (ofTicket == null
                ? r['ticket'] == null && o.uri.queryParametersAll['status']!.contains(r['status'])
                : (r['ticket'] as Map?)?['id'] == ofTicket)
              r,
        ]),
      );
    }
    final ticket = RegExp(r'^/tickets/(t\d)(?:/(merge|not-same))?$').firstMatch(p);
    if (ticket != null) {
      if (ticket.group(2) case final String act) {
        done.add((act, said()));
        if (failure case (final int status, final Object body)) return _json(status, body);
        if (act == 'merge') return _json(200, _ticketDetail(id: 't2'));
        detail = const {};
      } else if (mergedInto != null && ticket.group(1) == 't1') {
        return _json(409, {
          'code': 'ticket.merged',
          'message': '已经合到 M-126',
          'data': {'ticket_id': mergedInto, 'no': 'M-126', 'was': 'M-131'},
        });
      }
      return _json(200, {..._ticketDetail(id: ticket.group(1)!), ...detail});
    }
    final ready = RegExp(r'^/projects/(p\d)/readiness$').firstMatch(p)?.group(1);
    if (ready != null) {
      return _json(200, {
        'ready': ready != 'p0',
        'sees_pictures': true,
        'items': [
          {'key': 'code', 'ok': ready != 'p0', 'required': true, 'hint_code': 'project.readiness.code.ok'},
        ],
      });
    }
    return switch ('${o.method} $p') {
      'POST /v1/auth/login' => _json(200, {'access_token': 'a1', 'expires_in': 900, 'refresh_token': 'r1'}),
      'GET /v1/bootstrap' => _json(200, {'deploy_mode': 'self_hosted', 'register_mode': 'open', 'smtp_enabled': true}),
      'GET /v1/me' => _json(200, {
        'id': 'u1',
        'email': 'lin@demo.test',
        'display_name': '林某',
        'locale': 'zh-CN',
        'theme_id': null,
        'workspaces': [
          {'id': 'ws1', 'kind': 'organization', 'name': '演示', 'slug': 'demo', 'unread_notifications': 0},
        ],
      }),
      'GET ' => _json(200, {
        'id': 'ws1',
        'kind': 'organization',
        'name': '演示',
        'slug': 'demo',
        'permissions': <String>[],
        'actions': <String, Object?>{},
      }),
      'GET /projects' => _json(
        200,
        list([
          for (final (i, name) in ['网关', '考勤', '审批', 'OKR'].indexed)
            {'id': 'p$i', 'name': name, 'slug': 'p$i', 'rev': 1},
        ]),
      ),
      'GET /projects/p1/environments' => _json(
        200,
        list([
          {'id': 'e1', 'env_code': 'test', 'env_tier': 'test_gate', 'name': '测试环境', 'entry_url': 'http://t'},
          {'id': 'e2', 'env_code': 'pre', 'env_tier': 'custom', 'name': '预发', 'entry_url': 'https://pre.t/a'},
        ]),
      ),
      'GET /projects/p1/fixers' => _json(200, {
        'items': [
          {'user_id': 'u1', 'name': '林某', 'avatar': null, 'open_count': 1},
          {'user_id': 'u2', 'name': '王敏', 'avatar': null, 'open_count': 3},
        ],
      }),
      'GET /tickets' => _json(200, list([])),
      _ when p.endsWith('/environments') => _json(200, list([])),
      _ when p.endsWith('/triage') => _json(404, {'code': 'not_found', 'message': 'none'}),
      _ => _json(200, <String, Object>{'items': <Object>[], 'has_more': false}),
    };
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

void main() {
  late _Server server;
  PickedRecording? recording;

  void phone(WidgetTester tester) {
    const keychain = MethodChannel('plugins.it_nomads.com/flutter_secure_storage');
    tester.binding.defaultBinaryMessenger.setMockMethodCallHandler(keychain, (_) async => null);
    addTearDown(() => tester.binding.defaultBinaryMessenger.setMockMethodCallHandler(keychain, null));
    tester.view.physicalSize = const Size(402 * 3, 874 * 3);
    tester.view.devicePixelRatio = 3;
    tester.platformDispatcher.localesTestValue = const [Locale('zh', 'CN')];
    addTearDown(tester.view.reset);
    addTearDown(tester.platformDispatcher.clearLocalesTestValue);
  }

  /// Signed in, on the ticket list.
  Future<void> start(WidgetTester tester) async {
    phone(tester);
    await tester.pumpWidget(
      ProviderScope(
        retry: noRetry,
        overrides: [
          sessionConfigProvider.overrideWithValue(
            SessionConfig(baseUrl: 'http://cc.test', keychain: MemoryTokenStore(), adapter: server),
          ),
          picturePickerProvider.overrideWithValue((_) async => (name: 'shot.png', type: 'image/png', bytes: _png)),
          recordingPickerProvider.overrideWithValue(() async => recording),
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
    await tester.tap(find.widgetWithText(CcPrimaryButton, _l.authLogin));
    await _settle(tester);
    await tester.tap(find.byWidgetPredicate((w) => w is Semantics && w.properties.label == _l.shellDockChat));
    await _settle(tester);
  }

  ProviderContainer app(WidgetTester tester) => ProviderScope.containerOf(tester.element(find.byType(CcApp)));

  /// The report opened from the list, as [change] has it.
  Future<void> open(WidgetTester tester, Map<String, Object?> change) async {
    server.request = _request(change);
    await start(tester);
    await tester.tap(find.text('补卡提交后一直转圈'));
    await _settle(tester);
    expect(find.byType(RequestPage), findsOneWidget);
  }

  setUp(() {
    server = _Server();
    recording = null;
  });

  testWidgets('one sentence, a picture and a recording: handed over once, and it says what it is at', (tester) async {
    await start(tester);
    await tester.tap(find.byIcon(CupertinoIcons.add));
    await _settle(tester);
    expect(find.text(_l.requestTitle), findsOneWidget);
    // nothing said yet: nothing goes
    await tester.tap(find.text(_l.requestSubmit));
    await _settle(tester);
    expect(server.sent, isEmpty);

    await tester.enterText(find.byType(CupertinoTextField), _said);
    await tester.tap(find.text(_l.mNewShot));
    await _settle(tester);
    recording = (name: 'x.avi', type: 'video/avi', size: 3, read: () => Stream.value([1, 2, 3]));
    await tester.tap(find.text(_l.mNewRecording));
    await _settle(tester);
    expect(find.text(_l.errorAttachmentBadFile), findsOneWidget);
    recording = (name: 'rec.mov', type: 'video/quicktime', size: 3, read: () => Stream.value([1, 2, 3]));
    await tester.tap(find.text(_l.mNewRecording));
    await _settle(tester);
    expect(find.text(_l.errorAttachmentBadFile), findsNothing);
    expect(server.uploads, isEmpty);

    // the recording does not make it the first time: nothing is handed over without it
    server.failRecording = true;
    await tester.tap(find.text(_l.requestSubmit));
    await _settle(tester);
    expect(find.text(_l.requestFilesBad), findsOneWidget);
    expect(server.sent, isEmpty);
    await tester.tap(find.text(_l.wbNewFilesRetry));
    await _settle(tester);
    await tester.tap(find.text(_l.requestSubmit));
    await _settle(tester);
    // the recording went again under its own number, the picture once
    final ids = [for (final x in server.uploads) x.$1];
    expect(ids, hasLength(3));
    expect(ids[1], ids[2]);
    expect(server.sent.single['text'], _said);
    expect(server.sent.single['file_ids'], [ids.first, ids.last]);
    // what was not filled in is not said
    expect(server.sent.single.containsKey('fields'), isFalse);

    expect(find.byType(RequestPage), findsOneWidget);
    expect(find.text(_l.requestFindingStart), findsOneWidget);
    // it is read again by itself, until it is a ticket: then that is what is shown
    server.request = _request({
      'rev': 2,
      'looking': {'for': 'place', 'similar': 3, 'query': '补卡失败'},
    });
    await tester.pump(const Duration(seconds: 3));
    await _settle(tester);
    expect(
      find.text([_l.requestFindingSimilar(3), _l.requestFindingQuery('补卡失败')].join(_l.requestSep)),
      findsOneWidget,
    );
    server.request = _request({
      'rev': 3,
      'status': 'ticketed',
      'place': {'project_id': 'p1', 'by': 'ai', 'sure': true},
      'evidence': [_code],
      'can': {'answer': false, 'restart': false, 'move': true, 'attach': false, 'split': false},
      'ticket': _ticket,
    });
    await tester.pump(const Duration(seconds: 3));
    await _settle(tester);
    expect(find.byType(RequestPage), findsNothing);
    expect(find.byType(TicketPage), findsOneWidget);
    expect(find.text(_l.requestFoundSure('考勤')), findsOneWidget);
    expect(find.text(_l.requestByPicture('补卡失败，请稍后重试')), findsOneWidget);
    expect(find.text('src/attendance/patch.ts:88'), findsOneWidget);
    expect(find.text(_l.mReqFixingFor(3)), findsOneWidget);
    expect(find.text(_l.wbTabChat), findsNothing);
  });

  testWidgets('自己填更多: only what was chosen is said', (tester) async {
    await start(tester);
    await tester.tap(find.byIcon(CupertinoIcons.add));
    await _settle(tester);
    await tester.enterText(find.byType(CupertinoTextField), _said);
    await tester.tap(find.text(_l.requestMore));
    await _settle(tester);
    Future<void> pick(String row, String option) async {
      await tester.tap(find.text(row));
      await _settle(tester);
      await tester.tap(find.text(option).last);
      await _settle(tester);
    }

    await tester.tap(find.text(_l.requestFPlace));
    await _settle(tester);
    // one that can't be fixed in is not offered
    expect(find.text('网关'), findsNothing);
    await tester.tap(find.text('考勤'));
    await _settle(tester);
    await pick(_l.requestFPriority, _l.requestFPriorityP1);
    await pick(_l.requestFReviewer, '王敏');
    await pick(_l.requestFEnv, _l.requestFEnvNone);
    await tester.tap(find.text(_l.requestSubmit));
    await _settle(tester);
    expect(server.sent.single['fields'], {
      'project_id': 'p1',
      'priority': 'P1',
      'assignee_user_id': 'u2',
      'repro_env_code': null,
    });
  });

  testWidgets('not found: where it was looked for, then a place, a few words, or someone else', (tester) async {
    await open(tester, {
      'status': 'waiting',
      'reason': 'not_found',
      'question': {
        'looked': [
          {'project_id': 'p1', 'looked': true},
          {'project_id': 'p2', 'looked': true},
          // one the caller may not see is not named
          {'project_id': 'hidden', 'looked': true},
        ],
        'candidates': <Object>[],
        'named': null,
      },
      'helper': {'user_id': 'u2', 'name': '王敏'},
    });
    expect(find.text(_l.mReqStNotFound), findsOneWidget);
    final [title, sub] = _l.requestWaitLooked('考勤${_l.triageSep}审批').split(_l.requestStop);
    expect(find.text(title), findsOneWidget);
    expect(find.text('$sub${_l.requestStop}'), findsOneWidget);
    expect(find.textContaining('hidden'), findsNothing);
    expect(find.text('网关'), findsNothing);

    // its name typed is the place itself; anything else is looked for
    await tester.enterText(find.byType(CupertinoTextField), 'okr');
    await tester.testTextInput.receiveAction(TextInputAction.done);
    await _settle(tester);
    expect(server.done.last.$1, 'answer');
    expect(server.done.last.$2, {'place': 'p3', 'rev': 1});
    await tester.enterText(find.byType(CupertinoTextField), '补卡那一页');
    await _settle(tester);
    await tester.tap(find.text(_l.requestSayGo));
    await _settle(tester);
    expect(server.done.last.$2, {'text': '补卡那一页', 'rev': 1});
    // as many words as the computer takes, by the key as by the button
    await tester.enterText(find.byType(CupertinoTextField), '补' * 1200);
    await tester.testTextInput.receiveAction(TextInputAction.done);
    await _settle(tester);
    expect(server.done.last.$2, {'text': '补' * 1000, 'rev': 1});
    await tester.tap(find.text('审批'));
    await _settle(tester);
    expect(server.done.last.$2, {'place': 'p2', 'rev': 1});

    server.next = _request({
      'rev': 2,
      'status': 'waiting',
      'reason': 'handed_over',
      'progress': 'looking',
      'handed_to': {'user_id': 'u2', 'name': '王敏', 'at': _ago},
      'can': {'answer': false, 'restart': false, 'move': false, 'attach': false, 'split': false},
    });
    await tester.tap(find.text(_l.requestHandOver('王敏')));
    await _settle(tester);
    expect(server.done.last.$1, 'hand-over');
    // the tag, and the card
    expect(find.text(_l.requestPgLooking('王敏')), findsNWidgets(2));
    expect(find.text(_l.requestPgLookingSub), findsOneWidget);
    expect(find.byIcon(CupertinoIcons.ellipsis), findsNothing);
  });

  testWidgets('asked which one, out of quota, no model, asked by another, no build command, failed', (tester) async {
    await open(tester, {
      'status': 'asking',
      'reason': 'not_found',
      'question': {
        'looked': <Object>[],
        'candidates': [
          {'project_id': 'p2', 'why': '也有这句话'},
        ],
        'named': null,
      },
    });
    Future<void> now(Map<String, Object?> change) async {
      server.request = _request({'rev': (server.request!['rev']! as int) + 1, ...change});
      app(tester).invalidate(requestProvider);
      await _settle(tester);
    }

    expect(find.text('也有这句话'), findsOneWidget);
    expect(find.byType(CupertinoTextField), findsNothing);
    await tester.tap(find.text(_l.requestNone));
    await _settle(tester);
    expect(find.byType(CupertinoTextField), findsOneWidget);

    String head(String s) => s.split(_l.requestStop).first;
    for (final (reason, said) in [('quota', _l.requestWaitQuota), ('no_model', _l.requestWaitNoModel)]) {
      await now({'status': 'waiting', 'reason': reason});
      expect(find.text(head(said)), findsOneWidget, reason: reason);
      // nobody looks: only a place helps
      expect(find.byType(CupertinoTextField), findsNothing);
      expect(find.text(_l.requestPick), findsOneWidget);
      expect(find.text('考勤'), findsOneWidget);
    }

    await now({
      'status': 'waiting',
      'reason': 'failed',
      'can': {'answer': true, 'restart': true, 'move': false, 'attach': false, 'split': false},
    });
    await tester.tap(find.text(_l.requestRestartAgain));
    await _settle(tester);
    expect(server.done.last.$1, 'restart');

    await now({
      'status': 'waiting',
      'reason': 'handed_over',
      'created_by': 'u2',
      'handed_to': {'user_id': 'u1', 'name': '林某', 'at': _ago},
      'can': {'answer': true, 'restart': true, 'move': false, 'attach': false, 'split': false},
    });
    expect(find.text(_l.requestRestart), findsOneWidget);
    expect(find.byType(CupertinoTextField), findsOneWidget);

    await now({
      'status': 'waiting',
      'reason': 'failed',
      'attach': {'repo': 'gate-sdk', 'state': 'no_build', 'granted_by': null},
      'can': {'answer': true, 'restart': true, 'move': false, 'attach': false, 'split': false},
    });
    // what is missing, not that the AI went wrong
    expect(find.textContaining('gate-sdk 接进来了，但认不出怎么构建'), findsOneWidget);
    expect(find.textContaining('填好构建命令'), findsOneWidget);
    expect(find.text(_l.requestWaitFailed), findsNothing);
    await tester.tap(find.text(_l.requestRestartAgain));
    await _settle(tester);
    expect(server.done.last.$1, 'restart');
  });

  testWidgets('its code is not connected: 加进来，开始修 or 不是这个, and what was connected is told', (tester) async {
    final ask = {
      'status': 'waiting',
      'reason': 'not_connected',
      'evidence': [_code],
      'attach': {'repo': 'gate-sdk', 'state': 'ask', 'granted_by': null},
      'can': {'answer': true, 'restart': false, 'move': false, 'attach': true, 'split': false},
    };
    await open(tester, ask);
    expect(find.text(_l.mReqStConfirm), findsOneWidget);
    expect(find.text(_l.requestAttachAsk('gate-sdk')), findsOneWidget);
    expect(find.text('src/attendance/patch.ts:88'), findsOneWidget);
    // nothing else to choose from
    expect(find.byType(CupertinoTextField), findsNothing);

    // someone else was first: said, and the buttons stay
    server.failure = (409, {'code': 'app.conflict', 'message': '刚刚有人改过'});
    await tester.tap(find.text(_l.requestAttachYes));
    await _settle(tester);
    expect(find.text('刚刚有人改过'), findsOneWidget);
    server.failure = null;

    server.next = _request({'rev': 2});
    await tester.tap(find.text(_l.requestAttachNo));
    await _settle(tester);
    expect(server.done.last.$1, 'attach-repo');
    expect(server.done.last.$2, {'accept': false, 'rev': 1});
    expect(find.text(_l.requestAttachYes), findsNothing);
    expect(find.text(_l.requestFindingStart), findsOneWidget);

    server
      ..request = _request({...ask, 'rev': 3})
      ..next = _request({
        'rev': 4,
        'status': 'ticketed',
        'place': {'project_id': 'p1', 'by': 'ai', 'sure': true},
        'evidence': [_code],
        'attach': {
          'repo': 'gate-sdk',
          'state': 'added',
          'granted_by': {'user_id': 'u2', 'name': '王敏'},
        },
        'can': {'answer': false, 'restart': false, 'move': true, 'attach': false, 'split': false},
        'ticket': _ticket,
      });
    await tester.pump(const Duration(seconds: 3));
    await _settle(tester);
    await tester.tap(find.text(_l.requestAttachYes));
    await _settle(tester);
    expect(server.done.last.$2, {'accept': true, 'rev': 3});
    expect(find.byType(TicketPage), findsOneWidget);
    expect(find.text(_l.requestAttachAdded('gate-sdk')), findsOneWidget);
    expect(find.text(_l.requestAttachBy('王敏')), findsOneWidget);
    expect(find.text(_l.requestFoundSure('考勤')), findsOneWidget);
  });

  testWidgets('不修了 takes it off the list; one that is gone, or not theirs, says one sentence', (tester) async {
    await open(tester, {'status': 'waiting', 'reason': 'not_found'});
    await tester.tap(find.byIcon(CupertinoIcons.ellipsis));
    await _settle(tester);
    await tester.tap(find.text(_l.requestDrop));
    await _settle(tester);
    await tester.tap(find.text(_l.requestDrop).last);
    await _settle(tester);
    expect(server.done.single.$1, 'delete');
    expect(find.byType(RequestPage), findsNothing);
    expect(find.text('补卡提交后一直转圈'), findsNothing);

    server.request = _request({'status': 'waiting', 'reason': 'not_found'});
    app(tester).invalidate(openRequestsProvider);
    await _settle(tester);
    server.failure = (500, {'code': 'app.error', 'message': '出错了'});
    await tester.tap(find.text('补卡提交后一直转圈'));
    await _settle(tester);
    expect(find.text('出错了'), findsOneWidget);
    server
      ..failure = null
      ..request = null;
    await tester.tap(find.text(_l.requestRetry));
    await _settle(tester);
    expect(find.text(_l.requestGone), findsOneWidget);
    expect(find.text(_l.requestRetry), findsNothing);
  });

  testWidgets('it became a ticket while leaving or with the menu open: only its own page is swapped', (tester) async {
    final ticketed = _request({
      'status': 'ticketed',
      'rev': 2,
      'place': {'project_id': 'p1', 'by': 'ai', 'sure': true},
      'evidence': [_code],
      'can': {'answer': false, 'restart': false, 'move': true, 'attach': false, 'split': false},
      'ticket': _ticket,
    });
    Future<void> found() async {
      server.request = ticketed;
      app(tester).invalidate(requestProvider('q1'));
    }

    // on the way back the list stays what is underneath
    await open(tester, {'status': 'waiting', 'reason': 'not_found'});
    await found();
    await tester.tap(find.descendant(of: find.byType(CcNavBar), matching: find.text(_l.wbListTitle)));
    await _settle(tester);
    expect(find.byType(TicketPage), findsNothing);
    expect(find.byIcon(CupertinoIcons.add), findsOneWidget);

    // under the menu: the menu goes on, the page beneath is the ticket's, and back leads to the list
    server.request = _request({'status': 'waiting', 'reason': 'not_found'});
    app(tester).invalidate(openRequestsProvider);
    await _settle(tester);
    await tester.tap(find.text('补卡提交后一直转圈'));
    await _settle(tester);
    await tester.tap(find.byIcon(CupertinoIcons.ellipsis));
    await _settle(tester);
    await found();
    await _settle(tester);
    await tester.tap(find.text(_l.mkCancel));
    await _settle(tester);
    expect(find.byType(TicketPage), findsOneWidget);
    await tester.tap(find.descendant(of: find.byType(CcNavBar), matching: find.text(_l.wbListTitle)));
    await _settle(tester);
    expect(find.byType(TicketPage), findsNothing);
    expect(find.byIcon(CupertinoIcons.add), findsOneWidget);
  });

  testWidgets('a guess is fixed at once; 换成 goes on elsewhere, and 都不是 looks again without the ticket', (tester) async {
    server.request = _request({
      'status': 'ticketed',
      'place': {'project_id': 'p1', 'by': 'ai', 'sure': false},
      'evidence': [
        {..._code, 'from': 'report'},
        {
          'kind': 'similar',
          'project_id': 'p1',
          'repo': null,
          'path': null,
          'line': null,
          'text': null,
          'quote': null,
          'from': null,
          'ref': 't9',
          'label': 'TK-20877',
          'by': null,
        },
      ],
      'others': [
        {'project_id': 'p2', 'why': '也有这句话'},
        {'project_id': 'hidden', 'why': '也有这句话'},
      ],
      'can': {'answer': false, 'restart': false, 'move': true, 'attach': false, 'split': false},
      'ticket': _ticket,
    });
    await start(tester);
    Navigator.of(tester.element(find.byIcon(CupertinoIcons.add)))
        .push(
          CupertinoPageRoute<void>(
            builder: (_) => TicketPage(id: 't1', onUnbuilt: () {}),
          ),
        )
        .ignore();
    await _settle(tester);
    expect(find.text(_l.requestFoundGuess('考勤')), findsOneWidget);
    expect(find.text('src/attendance/patch.ts:88'), findsNothing);
    expect(find.text(_l.requestOtherPlace('审批', '也有这句话')), findsOneWidget);

    server.next = {
      ...server.request!,
      'rev': 2,
      'place': {'project_id': 'p2', 'by': 'person', 'sure': true},
      'others': <Object>[],
      'moved': {'by': 'person', 'at': _ago},
    };
    await tester.tap(find.text(_l.requestSwitch('审批')));
    await _settle(tester);
    expect(server.done.last.$1, 'not-here');
    expect(server.done.last.$2, {'place': 'p2', 'rev': 1});
    expect(find.text(_l.requestFoundMoved('审批')), findsOneWidget);

    server.next = _request({'rev': 3});
    await tester.tap(find.text(_l.requestNotHere));
    await _settle(tester);
    expect(find.text('考勤'), findsOneWidget);
    await tester.tap(find.text(_l.requestNotHereAgain));
    await _settle(tester);
    expect(server.done.last.$2, {'rev': 2});
    expect(find.byType(TicketPage), findsNothing);
    expect(find.byType(FindingCard), findsOneWidget);
  });

  testWidgets('in the conversation it is a card, and a gone one leaves nothing', (tester) async {
    server.request = _request({'status': 'waiting', 'reason': 'not_found'});
    await start(tester);
    Navigator.of(tester.element(find.byIcon(CupertinoIcons.add)))
        .push(
          CupertinoPageRoute<void>(
            builder: (_) => CupertinoPageScaffold(
              child: RequestCard(id: 'q1', onTicket: (_) {}),
            ),
          ),
        )
        .ignore();
    await _settle(tester);
    expect(find.text('补卡提交后一直转圈'), findsOneWidget);
    expect(find.text(_l.mReqStNotFound), findsOneWidget);
    server.request = null;
    app(tester).invalidate(requestProvider);
    await _settle(tester);
    expect(find.text('补卡提交后一直转圈'), findsNothing);
  });

  testWidgets('turned down on the way: 去改 brings the words back, and it goes under the same id', (tester) async {
    await start(tester);
    final box = app(tester).read(outboxProvider.notifier);
    server.offline = true;
    app(tester).read(onlineProvider.notifier).set(false);
    await _settle(tester);
    await tester.tap(find.byIcon(CupertinoIcons.add));
    await _settle(tester);
    expect(find.text(_l.mOfflineNew), findsOneWidget);
    expect(find.text(_l.mOfflineAuto), findsOneWidget);
    await tester.enterText(find.byType(CupertinoTextField), _said);
    await _settle(tester);
    await tester.tap(find.text(_l.mOfflineKeep));
    await _settle(tester);
    expect(find.byType(NewTicketPage), findsNothing);
    expect(find.text(_l.mOfflineWaitCreate), findsOneWidget);
    expect(server.sent, isEmpty);

    server
      ..offline = false
      ..refuse = true;
    app(tester).read(onlineProvider.notifier).set(true);
    box.flush().ignore();
    await _settle(tester);
    expect(find.text(_l.mOfflineFailed('附件不在了')), findsOneWidget);
    server.refuse = false;
    await tester.tap(find.text(_l.mOfflineEdit));
    await _settle(tester);
    expect(find.text(_said), findsWidgets);
    await tester.enterText(find.byType(CupertinoTextField), '补卡一直转圈');
    await tester.tap(find.text(_l.requestSubmit));
    await _settle(tester);
    expect(server.sent, hasLength(2));
    expect(server.sent.last['text'], '补卡一直转圈');
    expect(server.sent.last['id'], server.sent.first['id']);
    expect(app(tester).read(outboxProvider), isEmpty);
    expect(find.byType(RequestPage), findsOneWidget);
  });

  test('the list has the caller’s own and what they are asked to look at, before the tickets', () {
    RequestView r(String id, Map<String, Object?> x) => RequestView.fromJson(_request({'id': id, 'title': id, ...x}));
    final groups = groupTickets(
      const [],
      _l,
      DateTime.now(),
      reports: (
        items: [
          r('looking', {}),
          r('mine', {'status': 'waiting', 'reason': 'not_found'}),
          r('to connect', {
            'status': 'waiting',
            'reason': 'not_connected',
            'attach': {'repo': 'gate-sdk', 'state': 'ask', 'granted_by': null},
            'can': {'answer': true, 'restart': false, 'move': false, 'attach': true, 'split': false},
          }),
          r('to build', {
            'status': 'waiting',
            'reason': 'failed',
            'attach': {'repo': 'gate-sdk', 'state': 'no_build', 'granted_by': null},
          }),
          r('collected', {'status': 'waiting', 'reason': 'quota', 'created_by': null}),
          r('not mine', {'status': 'waiting', 'reason': 'not_found', 'created_by': 'u3'}),
          r('asked', {
            'status': 'waiting',
            'reason': 'handed_over',
            'created_by': 'u2',
            'handed_to': {'user_id': 'u1', 'name': '林某', 'at': null},
          }),
          r('with another', {
            'status': 'waiting',
            'reason': 'handed_over',
            'progress': 'fixing',
            'handed_to': {'user_id': 'u2', 'name': '王敏', 'at': null},
          }),
        ],
        me: 'u1',
        names: {'u2': '王敏'},
      ),
    );
    expect(
      {
        for (final e in groups.entries) e.key: [for (final x in e.value) (x.title, x.note)],
      },
      {
        TicketGroup.waitingYou: [
          ('mine', _l.requestRowWaiting),
          ('to connect', _l.requestRowAttach),
          ('to build', _l.requestRowNoBuild),
          ('collected', _l.requestRowPick),
          ('asked', _l.requestRowAsked('王敏')),
        ],
        TicketGroup.botFixing: [('looking', _l.requestRowFinding), ('with another', _l.requestPgFixing)],
      },
    );
  });

  group('several people said the same (06 §16.22; 定稿图 `移动端-工单-同一个问题只修一遍`)', () {
    Future<void> ticket(WidgetTester tester) async {
      await start(tester);
      Navigator.of(tester.element(find.byIcon(CupertinoIcons.add)))
          .push(
            CupertinoPageRoute<void>(
              builder: (_) => TicketPage(id: 't1', onUnbuilt: () {}),
            ),
          )
          .ignore();
      await _settle(tester);
    }

    testWidgets('said before: their own words, who said it first, who else; 不是同一个 opens one of its own', (
      tester,
    ) async {
      server.reports = _both();
      await ticket(tester);
      expect(find.text(_l.sameSaid(_l.sameDayToday, '李娜', _l.sameStFixing)), findsOneWidget);
      expect(find.text(_said), findsOneWidget);
      expect(find.text('补卡点了提交就一直转，也不报错'), findsNothing);

      await tester.tap(find.text('${_l.sameRowPeople(2)} ›'));
      await _settle(tester);
      expect(find.text(_l.sameRailPeople(2)), findsOneWidget);
      expect(find.text('补卡点了提交就一直转，也不报错'), findsOneWidget);
      // only what was put here later comes off
      expect(find.text(_l.sameApart), findsOneWidget);

      server.next = _request({
        'status': 'ticketed',
        'rev': 2,
        'ticket': {..._ticket, 'id': 't2', 'no': 'M-131'},
      });
      await tester.tap(find.text(_l.sameApart));
      await tester.pump();
      server.reports = [server.next!];
      await _settle(tester);
      expect(server.done.single.$1, 'split');
      expect(server.done.single.$2, {'rev': 1});
      expect(find.text(_l.sameSplit), findsOneWidget);
      expect(find.text(_l.sameSplitSub('M-105', 'M-131')), findsOneWidget);
      expect(find.byType(TicketPage), findsOneWidget);
    });

    testWidgets('one person said it twice: listed too, so the second can come off', (tester) async {
      server.reports = [
        for (final r in _both())
          r
            ..['said_by'] = '李娜'
            ..['created_by'] = 'u-li',
      ];
      await ticket(tester);
      expect(find.text('${_l.sameRowPeople(2)} ›'), findsNothing);
      await tester.tap(find.text('${_l.sameRailSee} ›'));
      await _settle(tester);
      expect(find.text(_l.sameApart), findsOneWidget);
    });

    testWidgets('还没好 in the notice opens the new ticket, not the one it was taken off', (tester) async {
      server.request = _both().last;
      await start(tester);
      Navigator.of(tester.element(find.byIcon(CupertinoIcons.add)))
          .push(
            CupertinoPageRoute<void>(
              builder: (context) => CupertinoPageScaffold(
                child: Center(
                  child: SameNoticeActions(
                    request: 'q1',
                    dropped: false,
                    onOpen: () => Navigator.of(context)
                        .push(
                          CupertinoPageRoute<void>(
                            builder: (_) => RequestPage(id: 'q1', onUnbuilt: () {}),
                          ),
                        )
                        .ignore(),
                  ),
                ),
              ),
            ),
          )
          .ignore();
      await _settle(tester);
      server.next = _request({
        'status': 'ticketed',
        'rev': 2,
        'ticket': {..._ticket, 'id': 't2', 'no': 'M-131'},
      });
      server.slow = const Duration(milliseconds: 200);
      await tester.tap(find.text(_l.sameUsableSplit));
      await _settle(tester);
      expect(server.done.single.$1, 'split');
      expect(tester.widget<TicketPage>(find.byType(TicketPage)).id, 't2');
    });

    testWidgets('may be the same: 合到一起 leads to the other; refused, it says why and stays', (tester) async {
      server
        ..reports = [_both().last..['joined'] = null]
        ..detail = {
          'maybe_same': [
            {'ticket_id': 't2', 'no': 'M-126', 'title': '补卡页面点提交没反应', 'why': '', 'can_merge': true},
          ],
        }
        ..failure = (409, {'code': 'ticket.merge_approved', 'message': '合不过去了'});
      await ticket(tester);
      expect(find.text(_l.sameMaybe('补卡页面点提交没反应')), findsOneWidget);
      await tester.tap(find.text(_l.sameMerge));
      await _settle(tester);
      expect(find.text('合不过去了'), findsOneWidget);
      server.failure = null;
      await tester.tap(find.text(_l.sameMerge));
      await _settle(tester);
      expect(server.done.last.$1, 'merge');
      expect(server.done.last.$2, {'into': 't2', 'rev': 1});
      expect(find.text(_l.sameMoved('M-105', 'M-105')), findsOneWidget);
    });

    testWidgets('without the right to both, neither button does anything', (tester) async {
      server
        ..reports = [_both().last..['joined'] = null]
        ..detail = {
          'can': {'merge': false},
          'maybe_same': [
            {'ticket_id': 't2', 'no': 'M-126', 'title': '补卡页面点提交没反应', 'why': '', 'can_merge': true},
          ],
        };
      await ticket(tester);
      expect(find.text(_l.sameMaybeSubNoRight('M-126')), findsOneWidget);
      await tester.tap(find.text(_l.sameMerge));
      await tester.tap(find.text(_l.sameMaybeNo));
      await _settle(tester);
      expect(server.done, isEmpty);
    });

    testWidgets('the other one may not be edited: 合到一起 is off, 不是 still works', (tester) async {
      server
        ..reports = [_both().last..['joined'] = null]
        ..detail = {
          'maybe_same': [
            {'ticket_id': 't2', 'no': 'M-126', 'title': '补卡页面点提交没反应', 'why': '', 'can_merge': false},
          ],
        };
      await ticket(tester);
      expect(find.text(_l.sameMaybeSubNoRight('M-126')), findsOneWidget);
      await tester.tap(find.text(_l.sameMerge));
      await _settle(tester);
      expect(server.done, isEmpty);
      await tester.tap(find.text(_l.sameMaybeNo));
      await _settle(tester);
      expect(server.done, hasLength(1));
    });

    testWidgets('an old link opens the one it was put with, and says so', (tester) async {
      server
        ..reports = _both()
        ..mergedInto = 't2';
      await ticket(tester);
      expect(find.text(_l.sameMoved('M-126', 'M-131')), findsOneWidget);
      expect(find.byType(TicketPage), findsOneWidget);
    });

    testWidgets('given up: who, why, and 单独修我这个', (tester) async {
      server
        ..reports = _both()
        ..detail = {
          'status': 'done',
          'phase': 'done',
          'close_reason': 'cancelled',
          'cancelled': {'by_name': '李娜', 'at': _ago, 'reason': '换新的补卡页'},
        };
      await ticket(tester);
      expect(find.text(_l.sameDroppedMine('补卡提交后一直转圈')), findsOneWidget);
      expect(find.textContaining('换新的补卡页'), findsOneWidget);
      server.next = _request({'rev': 2});
      await tester.tap(find.text(_l.sameDroppedSplit));
      await _settle(tester);
      expect(server.done.single.$1, 'split');
      // its place is looked for again: the report's own page
      expect(find.byType(RequestPage), findsOneWidget);
    });
  });
}
