// 手机端的全局 AI、项目和任务列表（docs/10 §17.16 第 39、41、47 条）：对着一个假的服务端走一遍跳转和返回、放到哪个项目、
// 交给项目的那件怎么说，以及读的时候、读不到、一件没有、没联网、看不到了各是什么样。
import 'dart:convert';
import 'dart:io';
import 'dart:typed_data';

import 'package:cloudcraft/api/export.dart' show WorkLine, WorkRowGroup;
import 'package:cloudcraft/app.dart';
import 'package:cloudcraft/core/local_store.dart';
import 'package:cloudcraft/core/session.dart';
import 'package:cloudcraft/core/work.dart';
import 'package:cloudcraft/l10n/app_localizations.dart';
import 'package:cloudcraft/main.dart' show noRetry;
import 'package:cloudcraft/pages/ai_colleague_parts.dart';
import 'package:cloudcraft/pages/place_sheet.dart';
import 'package:cloudcraft/pages/project_page.dart';
import 'package:cloudcraft/pages/shell_page.dart' show shellTabProvider;
import 'package:cloudcraft/pages/ticket_page.dart';
import 'package:cloudcraft/pages/work_page.dart';
import 'package:cloudcraft/ui/tab_bar.dart';
import 'package:cloudcraft/ui/widgets.dart';
import 'package:cupertino_ui/cupertino_ui.dart';
import 'package:dio/dio.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:sqflite/sqflite.dart' show inMemoryDatabasePath;

import 'work_fake.dart';

const _at = '2027-01-01T08:00:00.000Z';
const _ws = '/v1/workspaces/ws1';
final _l = lookupL(const Locale('zh'));

Map<String, Object?> _session(String id, String kind, {Map<String, Object?>? project}) => {
  'id': id,
  'kind': kind,
  'title': null,
  'parent_session_id': null,
  'work_item_id': null,
  'about': null,
  'project': project,
  'turn_state': 'idle',
  'pending_cards': 0,
  'created_at': _at,
  'updated_at': _at,
};

Map<String, Object?> _item(int id, String kind, String text, [Map<String, Object?> more = const {}]) => {
  'id': id,
  'seq': id,
  'kind': kind,
  'text': text,
  'at': _at,
  ...more,
};

Map<String, Object?> _opened(String title, String state) => {
  'ref': {'type': 'ticket', 'id': 't9'},
  'no': 'M-9',
  'title': title,
  'state': state,
  'ticket_id': 't9',
  'session_id': null,
};

const _place = {
  'id': 'q1',
  'origin': 'collect',
  'status': 'waiting',
  'reason': 'not_found',
  'title': '列表导出来的金额对不上',
  'text': '导出的表里，合计比页面上少了两分钱',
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
  'created_by': null,
  'said_by': '王敏',
  'created_at': _at,
  'rev': 4,
};

class _Kept extends LocalStore {
  _Kept() : super(inMemoryDatabasePath);
  final _all = <String, String>{};

  @override
  Future<Kept?> read(String ws, String key) async => switch (_all['$ws $key']) {
    final body? => (body: jsonDecode(body), at: DateTime.now().subtract(const Duration(minutes: 20))),
    null => null,
  };

  @override
  Future<void> write(String ws, String key, Object? body) async => _all['$ws $key'] = jsonEncode(body);

  @override
  Future<void> remove(String ws, String key) async => _all.remove('$ws $key');

  @override
  Future<List<String>> keys(String ws, String prefix) async => [
    for (final k in _all.keys)
      if (k.startsWith('$ws $prefix')) k.substring(ws.length + 1),
  ];

  @override
  Future<void> clear([String? ws]) async => _all.removeWhere((k, _) => ws == null || k.startsWith('$ws '));
}

class _Server implements HttpClientAdapter {
  var offline = false;
  var projects = [
    workProject('p1', '审批', needsYou: 1),
    workProject('p2', '考勤', people: ['林某', '王敏']),
  ];

  /// 问哪一份就回哪一份
  Map<String, Object?> Function(Map<String, List<String>> q) work = (_) => workList(const []);

  /// 读任务列表时先等这么久、先错在哪
  Duration? slow;
  (int, Map<String, Object?>)? failure;

  /// 放到哪个项目时别人先放好了
  Map<String, Object?>? taken;
  final asked = <Map<String, List<String>>>[];

  /// 每段对话里的话
  final said = <String, List<Map<String, Object?>>>{};
  final sent = <(String, Map<String, Object?>)>[];

  /// 看不到了的项目
  final gone = <String>{};

  @override
  Future<ResponseBody> fetch(RequestOptions o, Stream<Uint8List>? body, Future<void>? cancel) async {
    if (offline) throw DioException.connectionError(requestOptions: o, reason: 'no network');
    final route = '${o.method} ${o.path.replaceFirst(_ws, '')}';
    if (route == 'GET /work') {
      asked.add(o.uri.queryParametersAll);
      if (slow case final Duration d) await Future<void>.delayed(d);
      if (failure case (final int status, final Map<String, Object?> e)) return _json(status, e);
      return _json(200, work(o.uri.queryParametersAll));
    }
    if (o.method != 'GET' && o.path.startsWith(_ws)) {
      sent.add((
        route,
        o.data == null ? {...o.queryParameters} : jsonDecode(jsonEncode(o.data)) as Map<String, Object?>,
      ));
    }
    final talk = RegExp(r'^POST /ai/projects/(p\d)/session$').firstMatch(route)?.group(1);
    if (talk != null) {
      return gone.contains(talk)
          ? _json(404, {'code': 'project.not_found', 'message': '没有找到'})
          : _json(200, _session('s-$talk', 'project', project: {'id': talk, 'name': '审批'}));
    }
    final session = RegExp(r'^GET /ai/sessions/([\w-]+)$').firstMatch(route)?.group(1);
    if (session != null) {
      final items = said[session] ?? const [];
      return _json(200, {
        'session': _session(session, session == 'main' ? 'main' : 'project'),
        'turn': null,
        'last_end': null,
        'queued': const <Object>[],
        'approvals': const <Object>[],
        'items': items,
        'has_more': false,
        'head_seq': items.length,
      });
    }
    return switch (route) {
      'POST /v1/auth/login' => _json(200, {'access_token': 'a1', 'expires_in': 900, 'refresh_token': 'r1'}),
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
      'GET /projects' => _list(projects),
      'GET /ai/sessions' => _list([_session('main', 'main')]),
      'GET /requests/q1' => _json(200, _place),
      'POST /requests/q1/answer' =>
        taken == null ? _json(200, {..._place, 'status': 'finding', 'rev': 5}) : _json(409, taken!),
      'DELETE /requests/q1' => _json(200, {'ok': true, 'event_id': 'e1'}),
      _ when o.path.contains('/tickets/') => _json(404, {'code': 'ticket.not_found', 'message': '没有这张单'}),
      _ => _list(const []),
    };
  }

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
  late _Server server;
  late _Kept kept;
  setUp(() {
    server = _Server();
    kept = _Kept();
  });

  Future<ProviderContainer> start(WidgetTester tester) async {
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
          localStoreProvider.overrideWithValue(kept),
        ],
        child: const CcApp(),
      ),
    );
    await tester.pump();
    await tester.pump();
    await tester.enterText(find.byType(EditableText).at(0), 'lin@demo.test');
    await tester.enterText(find.byType(EditableText).at(1), 'right');
    await tester.pump();
    await tester.tap(find.widgetWithText(CcPrimaryButton, _l.authLogin));
    await _settle(tester);
    return ProviderScope.containerOf(tester.element(find.byType(CcApp)));
  }

  Future<void> tap(WidgetTester tester, Finder f) async {
    await tester.tap(f);
    await _settle(tester);
  }

  Future<void> back(WidgetTester tester) async {
    await tester.binding.handlePopRoute();
    await _settle(tester);
  }

  testWidgets('全局 AI 的任务点开：先到它的项目再打开，返回先回项目的对话，再回全局 AI', (tester) async {
    server.work = (q) => workList([
      workRow(id: 't1', title: '补卡提交后一直转圈', project: {'id': 'p2', 'name': '考勤'}),
    ]);
    final app = await start(tester);
    // 角标和右上角的数都是等他处理的
    expect(app.read(workWaitingProvider), 1);
    await tap(tester, find.text(_l.mWorkTasks));
    expect(server.asked.every((q) => q['scope']!.single == 'me'), isTrue);
    expect(find.text(_l.workGroupNeedsYou), findsOneWidget);
    await tap(tester, find.text('补卡提交后一直转圈'));
    expect(tester.widget<TicketPage>(find.byType(TicketPage)).id, 't1');
    expect(find.byType(WorkPage), findsNothing);

    await back(tester);
    expect(find.byType(TicketPage), findsNothing);
    expect(tester.widget<ProjectTalk>(find.byType(ProjectTalk)).id, 'p2');
    expect(find.text('考勤'), findsOneWidget);

    await back(tester);
    expect(app.read(shellTabProvider), CcTab.ai);
    // 「项目」里又是名单
    await toProjects(tester);
    expect(find.byType(ProjectList), findsOneWidget);
  });

  testWidgets('项目：名单写谁看得到、几件等你；里面的任务开在上面，返回还是那份任务', (tester) async {
    server.work = (q) => workList([workRow(id: 't1', title: '导出少一行')]);
    final app = await start(tester);
    await toProjects(tester);
    expect(find.text(_l.mPjOnlyYou), findsOneWidget);
    expect(find.text('${_l.mPjYou}${_l.ikSep}王敏'), findsOneWidget);
    await tap(tester, find.text('审批'));
    expect(find.byType(ProjectTalk), findsOneWidget);
    await tap(tester, find.text(_l.mWorkTasks));
    expect(server.asked.last['project'], ['p1']);
    await tap(tester, find.text('导出少一行'));
    expect(find.byType(TicketPage), findsOneWidget);
    await back(tester);
    expect(find.byType(WorkPage), findsOneWidget);
    await back(tester);
    await back(tester);
    expect(app.read(shellTabProvider), CcTab.project);
    expect(find.byType(ProjectList), findsOneWidget);
  });

  testWidgets('看不到的项目：说清楚，能回名单；一个项目都没有时也说', (tester) async {
    server.gone.add('p1');
    await start(tester);
    await toProjects(tester);
    await tap(tester, find.text('审批'));
    expect(find.text(_l.mPjGone), findsOneWidget);
    expect(find.text(_l.mWorkTasks), findsNothing);
    server.projects = [];
    await tap(tester, find.text(_l.mPjBack));
    expect(find.text(_l.mPjNone), findsOneWidget);
  });

  testWidgets('任务列表：慢了才出骨架，读不到说原因能重试，一件没有也说', (tester) async {
    await start(tester);
    server.slow = const Duration(seconds: 2);
    await toProjects(tester);
    await tap(tester, find.text('审批'));
    await tester.tap(find.text(_l.mWorkTasks));
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 200));
    expect(find.byKey(const Key('work-skeleton')), findsNothing);
    await tester.pump(const Duration(milliseconds: 200));
    expect(find.byKey(const Key('work-skeleton')), findsOneWidget);
    server.failure = (500, {'code': 'app.error', 'message': '服务出错了'});
    await tester.pump(const Duration(seconds: 2));
    await _settle(tester);
    expect(find.text(_l.mWorkFailed), findsOneWidget);
    expect(find.text('服务出错了'), findsOneWidget);
    server
      ..slow = null
      ..failure = null;
    await tap(tester, find.text(_l.mWorkAgain));
    expect(find.text(_l.workEmpty), findsOneWidget);
  });

  testWidgets('没联网：留着的那份照样看，写明是什么时候的；联上了重读', (tester) async {
    await start(tester);
    await toProjects(tester);
    await tap(tester, find.text('审批'));
    await kept.write('ws1', const WorkAsk(project: 'p1').key!, workList([workRow(id: 't1', title: '留着的那件')]));
    server.offline = true;
    await tap(tester, find.text(_l.mWorkTasks));
    expect(find.text('留着的那件'), findsOneWidget);
    expect(find.text(_l.mWorkStale(_l.ikAgoMin(20))), findsOneWidget);
    server
      ..offline = false
      ..work = (_) => workList([workRow(id: 't2', title: '新读到的')]);
    await tap(tester, find.text(_l.mWorkAgain));
    expect(find.text('新读到的'), findsOneWidget);
    expect(find.text(_l.mWorkAgain), findsNothing);
  });

  testWidgets('全部任务：往下翻接着读，已完成只列最近的，更早的单独翻；按状态筛', (tester) async {
    Map<String, Object?> done(int i) =>
        workRow(id: 'd$i', title: '做完的 $i', group: 'done', line: 'work.line.finished', params: {'at': _at});
    const counts = {'going': 20, 'done': 64};
    server.work = (q) => q['group']?.single == 'done'
        ? workList([for (var i = 0; i < 3; i++) done(i + 100)], counts: counts)
        : q['cursor'] == null
        ? workList(
            [for (var i = 0; i < 20; i++) workRow(id: 't$i', title: '在做的 $i', group: 'going')],
            next: 'c1',
            counts: counts,
          )
        : workList([for (var i = 0; i < 20; i++) done(i)], counts: counts);
    await start(tester);
    await toAllWork(tester);
    // 四样筛选一屏放得下
    for (final x in [_l.workFilterProject, _l.workFilterSource, _l.workFilterState, _l.workFilterFixer]) {
      expect(tester.getRect(find.text(x)).right, lessThan(402));
    }
    expect(server.asked.last['cursor'], isNull);
    await tester.drag(find.byType(CustomScrollView).last, const Offset(0, -3000));
    await _settle(tester);
    expect(server.asked.where((q) => q['cursor']?.single == 'c1'), hasLength(1));
    await tester.drag(find.byType(CustomScrollView).last, const Offset(0, -6000));
    await _settle(tester);
    expect(find.text('做完的 19'), findsOneWidget);
    await tap(tester, find.text(_l.mWorkOlder));
    expect(server.asked.last['group'], ['done']);
    expect(find.text('做完的 100'), findsOneWidget);
    expect(find.text('在做的 0'), findsNothing);

    // 选着的那个写在按钮上，「不限」去掉
    await tap(tester, find.text(_l.workGroupDone).first);
    await tap(tester, find.text(_l.mWorkAny));
    expect(server.asked.last['group'], isNull);
    expect(find.text(_l.workFilterState), findsOneWidget);
  });

  testWidgets('放到哪个项目：像的排前面，选好就去修；别的项目里没有的说没有', (tester) async {
    final row = workRow(
      id: 'q1',
      type: 'request',
      title: '列表导出来的金额对不上',
      project: null,
      line: 'work.line.place',
      places: [
        {'id': 'p1', 'name': '审批', 'why': '审批列表也能导出金额'},
        {'id': 'p2', 'name': '考勤', 'why': '最近改过导出'},
      ],
    );
    server.work = (_) => workList([row]);
    await start(tester);
    await tap(tester, find.text(_l.mWorkTasks));
    await tap(tester, find.text('列表导出来的金额对不上'));
    expect(find.text('「导出的表里，合计比页面上少了两分钱」'), findsOneWidget);
    expect(find.text('最近改过导出'), findsOneWidget);
    await tap(tester, find.text('考勤').last);
    server.work = (_) => workList(const []);
    await tap(tester, find.text(_l.mPlaceGo('考勤')));
    final (route, body) = server.sent.last;
    expect(route, 'POST /requests/q1/answer');
    expect(body['place'], 'p2');
    expect(body['rev'], 4);
    expect(find.byType(PlaceSheet), findsNothing);
    expect(find.text('列表导出来的金额对不上'), findsNothing);
  });

  testWidgets('两个人同时选：后一个看到已经放到哪了；不用修的直接去掉', (tester) async {
    final row = workRow(
      id: 'q1',
      type: 'request',
      title: '列表导出来的金额对不上',
      project: null,
      places: [
        {'id': 'p1', 'name': '审批', 'why': ''},
      ],
    );
    server.work = (_) => workList([row]);
    await start(tester);
    await tap(tester, find.text(_l.mWorkTasks));
    await tap(tester, find.text('列表导出来的金额对不上'));
    server.taken = {'code': 'place.taken', 'message': '王敏刚放到「考勤」了'};
    await tap(tester, find.text(_l.mPlaceGo('审批')));
    expect(find.byType(PlaceSheet), findsNothing);
    expect(find.text('王敏刚放到「考勤」了'), findsOneWidget);
    await back(tester);

    await tap(tester, find.text('列表导出来的金额对不上'));
    await tap(tester, find.text(_l.placeDrop));
    expect(server.sent.last.$1, 'DELETE /requests/q1');
    expect(server.sent.last.$2, {'rev': 4});
    expect(find.byType(PlaceSheet), findsNothing);
  });

  testWidgets('交给项目的事：全局 AI 里只说一行，点了到那个项目', (tester) async {
    server.said['main'] = [
      _item(1, 'user', '审批列表日期串了，修一下'),
      _item(2, 'tool', '', {
        'tool': {'name': 'project_ask', 'outcome': 'done'},
        'handoff': {
          'id': 'h1',
          'project': {'id': 'p1', 'name': '审批'},
          'session_id': 's-p1',
          'about': null,
          'items': <Object>[],
        },
      }),
      _item(3, 'report', '', {
        'report': {
          'items': [_opened('审批列表的日期', 'ready')],
          'wait': null,
          'brief': true,
          'project': {'id': 'p1', 'name': '审批', 'session_id': 's-p1'},
        },
      }),
    ];
    server.said['s-p1'] = [
      _item(1, 'user', '审批列表日期串了，修一下', {
        'handed_from': {'kind': 'main', 'name': null, 'session_id': 'main', 'about': null},
      }),
    ];
    final app = await start(tester);
    expect(find.text('${_l.handoffTo('审批')} · ${_l.handoffTalking}'), findsOneWidget);
    expect(find.text(_l.handoffReady('审批')), findsOneWidget);
    await tap(tester, find.descendant(of: find.byType(AicHandoff), matching: find.text(_l.handoffGo('审批'))));
    expect(app.read(shellTabProvider), CcTab.project);
    expect(find.text(_l.handoffFromHome), findsOneWidget);
    await back(tester);
    expect(app.read(shellTabProvider), CcTab.ai);
  });

  testWidgets('第一次打开：照你有的项目给例子，点了先写进输入框', (tester) async {
    await start(tester);
    expect(find.text(_l.mGlFirstTitle), findsOneWidget);
    expect(find.text(_l.mGlExWaiting), findsOneWidget);
    await tap(tester, find.text(_l.mGlExFix('审批')));
    expect(tester.widget<EditableText>(find.byType(EditableText)).controller.text, _l.mGlExFixFill('审批'));
    expect(server.sent.where((x) => x.$1.contains('/ai/sessions')), isEmpty);
  });

  test('第二行的每一句都写得出来；不认识的不写', () {
    final words = jsonDecode(File('../../i18n/zh-CN.json').readAsStringSync()) as Map<String, Object?>;
    final keys = [
      for (final k in words.keys)
        if (k.startsWith('work.line.')) k,
    ];
    expect(keys.length, greaterThan(50));
    final params = {'n': 2, 'total': 4, 'name': '改代码', 'who': '王敏', 'what': '哪个页面', 'child': '补测试', 'at': _at};
    String said(String key) => workLineText(_l, WorkLine.fromJson({'key': key, 'params': params}), DateTime.now());
    for (final k in keys) {
      expect(said(k), isNotEmpty, reason: k);
    }
    expect(said('work.line.not_yet'), '');
    for (final g in WorkRowGroup.$valuesDefined) {
      expect(workGroupText(_l, g), isNotEmpty);
    }
  });
}
