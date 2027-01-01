// The phone without network (07 M3h) as one flow against a stand-in server and change stream: what was read is
// kept, the app opens signed in with it when the server cannot be reached, and once it can, the change stream
// resumes where it stopped: a removed ticket drops its kept detail, and a change of what the caller may see
// drops the workspace's whole copy before it is read again. The AI colleague rides the same socket: one `ai.watch`
// for every session open on the phone, its events applied, a card answered from the phone counted once.
import 'dart:async';
import 'dart:convert';
import 'dart:typed_data';

import 'package:cloudcraft/api/export.dart' show AiApprovalOutcomeStatus;
import 'package:cloudcraft/core/ai_colleague.dart';
import 'package:cloudcraft/core/live.dart';
import 'package:cloudcraft/core/local_store.dart';
import 'package:cloudcraft/core/plugins.dart';
import 'package:cloudcraft/core/outbox.dart';
import 'package:cloudcraft/core/release.dart';
import 'package:cloudcraft/core/session.dart';
import 'package:cloudcraft/core/ticket.dart';
import 'package:cloudcraft/core/tickets.dart';
import 'package:cloudcraft/main.dart' show noRetry;
import 'package:dio/dio.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:sqflite_common_ffi/sqflite_ffi.dart';

final _now = DateTime.now().toUtc().toIso8601String();

Map<String, Object?> _summary(String id, String title) => {
  'id': id,
  'no': 'M-$id',
  'title': title,
  'status': 'fixing',
  'phase': 'doing',
  'close_reason': null,
  'priority': 'P2',
  'kind': 'bug',
  'labels': <Object>[],
  'item_fields': <Object>[],
  'current_round': 1,
  'executor': 'bot',
  'reporter_name': '王敏',
  'people': 1,
  'said_by_me': false,
  'help_reason': null,
  'question_open': false,
  'no_credit': false,
  'missing': null,
  'finished': null,
  'is_assignee': true,
  'waiting_on_me': null,
  'source': null,
  'missing_fixer': false,
  'platform_pending': false,
  'prod_rolled_back': false,
  'updated_at': _now,
};

Map<String, Object?> _detail(String id, String title) => {
  'id': id,
  'no': 'M-$id',
  'title': title,
  'body': '',
  'priority': 'P2',
  'kind': 'bug',
  'labels': <Object>[],
  'item_fields': <Object>[],
  'status': 'fixing',
  'phase': 'doing',
  'close_reason': null,
  'project_id': 'p1',
  'current_round': 1,
  'rev': 1,
  'is_assignee': true,
  'mobile_l2_approve': false,
  'actions': [
    {'id': 'item.send_back', 'can': false, 'why': null},
  ],
  'source': null,
  'missing_fixer': false,
  'attachments': <Object>[],
  'created_by_name': '林某',
  'assignees': <Object>[],
  'restart': null,
  'questions': <Object>[],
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
      'started_at': _now,
      'lessons': <Object?>[],
      'cause': 'initial',
      'repro_env': {'name': '测试环境', 'url': null, 'tier': 'test_gate', 'missing': null},
      'status': 'fixing',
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
      'second_review': null,
      'later': <Object>[],
      'stops': null,
      'resumed': 0,
      'review': null,
    },
  ],
};

Map<String, Object?> _page(String module) => {
  'module_id': module,
  'module_name': module,
  'module_version': '1.0.0',
  'icon': null,
  'view_id': 'main',
  'slot': 'dock.items',
  'title': module,
  'has_settings': false,
  'glyph': null,
  'ui': 'ui://$module/main',
  'app_url': null,
  'mobile': true,
  'host_scopes': <String>[],
};

/// The server, or no answer at all while [offline].
class _Server implements HttpClientAdapter {
  bool offline = false;
  final calls = <String>[];

  /// what was posted, with the words it took
  final sent = <String>[];
  final tickets = {'1': '分组切换后列表卡住', '2': '导出报表时日期错一天'};

  /// the Dock pages of the plugins the caller may see
  var pages = <String>[];

  /// answers to card c1: which client, what
  final decisions = <String>[];

  @override
  Future<ResponseBody> fetch(RequestOptions o, Stream<Uint8List>? requestStream, Future<void>? cancelFuture) async {
    if (offline) throw DioException.connectionError(requestOptions: o, reason: 'no network');
    final route = '${o.method} ${o.path}';
    calls.add(route);
    final body = o.data is Map ? o.data as Map : const {};
    sent.add('$route ${body['answer'] ?? body['text'] ?? ''}'.trim());
    // a question to the AI: the caller's topic about the ticket first, then the words into it (06 §16.9)
    if (route == 'POST /v1/workspaces/ws1/ai/sessions' && body['work_item_id'] == '1') {
      return _json(200, {
        'id': 's1',
        'kind': 'topic',
        'title': null,
        'parent_session_id': null,
        'work_item_id': '1',
        'turn_state': 'idle',
        'pending_cards': 0,
        'created_at': '2026-12-13T08:00:00Z',
        'updated_at': '2026-12-13T08:00:00Z',
      });
    }
    if (route == 'POST /v1/workspaces/ws1/ai/commands' && body['text'] == '先别改了') {
      return _json(409, {'code': 'ai.topic_busy', 'message': '这个话题正在处理别的消息'});
    }
    if (route == 'POST /v1/workspaces/ws1/ai/commands' && body['session_id'] == 's1') {
      return _json(200, {'client_msg_id': body['client_msg_id'], 'status': 'accepted', 'reason': null});
    }
    final ai = RegExp(r'^GET /v1/workspaces/ws1/ai/sessions/(s\d)$').firstMatch(route)?.group(1);
    if (ai != null) return _json(200, _aiDetail(ai));
    if (route == 'POST /v1/workspaces/ws1/ai/approvals/c1/decision') {
      decisions.add('${o.headers['x-cc-client']} ${body['decision']}');
      // only the first answer counts (06 §16.10)
      return _json(200, {'status': decisions.length == 1 ? 'done' : 'approved', 'decided_by_name': '小刘'});
    }
    final id = RegExp(r'^GET /v1/workspaces/ws1/tickets/(\w+)$').firstMatch(route)?.group(1);
    if (id != null) {
      final t = tickets[id];
      return t == null ? _json(404, {'code': 'ticket.not_found', 'message': '没有这张单'}) : _json(200, _detail(id, t));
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
      'GET /v1/workspaces/ws1/tickets' => _json(200, {
        'items': [for (final e in tickets.entries) _summary(e.key, e.value)],
        'next_cursor': null,
        'has_more': false,
      }),
      'GET /v1/workspaces/ws1/views' => _json(200, {
        'items': [for (final m in pages) _page(m)],
        'themes': <Object>[],
        'app_sandbox_url': 'http://apps.cc.test/',
      }),
      'GET /v1/workspaces/ws1/modules' => _json(200, {
        'items': <Object>[],
        'next_cursor': null,
        'has_more': false,
        'total': 0,
        'groups': const <Object>[],
        'counts': {'all': 0, 'installed': 0, 'mine': 0},
        'manage': {'visible': true, 'allowed': true, 'reason_code': null},
      }),
      'POST /v1/ws-ticket' => _json(200, {'ticket': 't-${calls.length}', 'expires_in': 15}),
      _ => _json(404, {'code': 'http.not_found', 'message': route}),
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

Map<String, Object?> _aiDetail(String id) => {
  'session': {
    'id': id,
    'kind': id == 's1' ? 'main' : 'topic',
    'title': null,
    'parent_session_id': null,
    'work_item_id': null,
    'turn_state': id == 's1' ? 'waiting' : 'idle',
    'pending_cards': id == 's1' ? 1 : 0,
    'created_at': _now,
    'updated_at': _now,
  },
  'turn': id == 's1' ? {'id': 3, 'state': 'waiting', 'asking': false} : null,
  'last_end': null,
  'queued': <Object>[],
  'approvals': [
    if (id == 's1')
      {
        'id': 'c1',
        'description': '把 M-1 打回重修',
        'risk_level': 'L1',
        'expires_at': _now,
        'mobile_allowed': true,
        'tool_name': 'x',
        'tier': 'workspace',
        'fields': <Object>[],
        'rationale': null,
        'created_at': _now,
        'strong_auth': false,
        'taint_sources': <Object>[],
        'can_remember': false,
        'review_failed': false,
        'unexamined': false,
        'items': <Object>[],
        'total': null,
      },
  ],
  'items': [
    {'id': 3, 'seq': 3, 'kind': 'user', 'text': '把 M-1 打回', 'at': _now},
  ],
  'has_more': false,
  'head_seq': id == 's1' ? 5 : 2,
};

/// The change stream: the addresses it was opened at, what the server says on the open one, what the phone said.
class _Stream {
  final urls = <Uri>[];
  final said = <Object?>[];
  StreamController<Object?>? _open;

  Future<LiveSocket> connect(Uri url) async {
    urls.add(url);
    final c = _open = StreamController<Object?>();
    return (messages: c.stream, send: said.add, close: () => unawaited(c.close()));
  }

  Future<void> say(String op, Map<String, Object?> data) async {
    _open!.add(jsonEncode({'v': 1, 'op': op, 'ts': _now, 'data': data}));
    await _settle();
  }
}

Future<void> _settle() => Future<void>.delayed(const Duration(milliseconds: 60));

/// Waits for what is to come true, however slow the machine is; what never does fails here by its name.
Future<void> _until(String what, FutureOr<bool> Function() reached) async {
  final waited = Stopwatch()..start();
  while (!await reached()) {
    if (waited.elapsed > const Duration(seconds: 15)) fail('not in time: $what');
    await Future<void>.delayed(const Duration(milliseconds: 5));
  }
}

/// The app started on a phone with a remembered sign-in; `kept` and `keychain` outlive it, as on the phone.
Future<ProviderContainer> _open(_Server server, _Stream stream, LocalStore kept, MemoryTokenStore keychain) async {
  final app = ProviderContainer(
    retry: noRetry,
    overrides: [
      sessionConfigProvider.overrideWithValue(
        SessionConfig(baseUrl: 'http://cc.test', keychain: keychain, adapter: server, live: stream.connect),
      ),
      localStoreProvider.overrideWithValue(kept),
    ],
  );
  app.listen(authProvider, (_, _) {});
  // the home page, on screen
  app.listen(ticketsProvider, (_, _) {}, onError: (_, _) {});
  for (var i = 0; i < 50 && app.read(authProvider).status == AuthStatus.starting; i++) {
    await _settle();
  }
  return app;
}

void main() {
  setUpAll(() {
    sqfliteFfiInit();
    databaseFactory = databaseFactoryFfi;
  });

  test('plugin pages come and go with the caller\'s own permissions and with the plugins', () async {
    final server = _Server();
    final stream = _Stream();
    final kept = LocalStore(inMemoryDatabasePath);
    final keychain = MemoryTokenStore();
    await keychain.write('r0');
    final app = await _open(server, stream, kept, keychain);
    app.listen(liveProvider, (_, _) {});
    app.listen(currentPluginPageProvider, (_, _) {});
    for (var i = 0; i < 50 && stream.urls.isEmpty; i++) {
      await _settle();
    }
    await stream.say('hello', {'workspace_id': 'ws1', 'seq': 1});
    // what is shown once the change went through: the caller is read again first
    Future<List<String>> shown() async {
      List<String> now() => [for (final p in app.read(pluginPagesProvider).value ?? <PluginPage>[]) p.view.moduleId];
      for (var i = 0; i < 50 && now().join() != server.pages.join(); i++) {
        await _settle();
      }
      return now();
    }

    Future<void> changed(int seq, String entity, String id, Map<String, Object?> row) =>
        stream.say('change', {'seq': seq, 'entity': entity, 'entity_id': id, 'op': 'upsert', 'rev': seq, 'row': row});
    expect(await shown(), isEmpty);

    // a role of the caller's was given the plugin's permission
    server.pages = ['cost'];
    await changed(2, 'member', 'u1', {'user_id': 'u1', 'authz_epoch': 2});
    expect(await shown(), ['cost']);
    final open = app.read(currentPluginPageProvider);

    // another plugin was installed; the page on screen is the same one and stays open
    server.pages = ['cost', 'board'];
    await changed(3, 'module', 'm1', {'module_id': 'board', 'status': 'enabled'});
    expect(await shown(), ['cost', 'board']);
    expect(app.read(currentPluginPageProvider), open);

    // taken back
    server.pages = [];
    await changed(4, 'member', 'u1', {'user_id': 'u1', 'authz_epoch': 3});
    expect(await shown(), isEmpty);
    expect(app.read(currentPluginPageProvider), isNull);
    // the tests share the database in memory
    await kept.clear('ws1');
    app.dispose();
  });

  test('a step of the flow reached on the server: the release list and that delivery are read again', () async {
    final server = _Server();
    final stream = _Stream();
    final kept = LocalStore(inMemoryDatabasePath);
    final keychain = MemoryTokenStore();
    await keychain.write('r0');
    final app = await _open(server, stream, kept, keychain);
    app.listen(liveProvider, (_, _) {});
    app.listen(releasesProvider, (_, _) {}, onError: (_, _) {});
    app.listen(deliveryProvider('1'), (_, _) {}, onError: (_, _) {});
    await _until('the stream opened', () => stream.urls.isNotEmpty);
    await stream.say('hello', {'workspace_id': 'ws1', 'seq': 1});
    int reads(String path) => server.calls.where((c) => c == 'GET /v1/workspaces/ws1/$path').length;
    await _settle();
    final lists = reads('releases');
    final deliveries = reads('tickets/1/delivery');

    await stream.say('change', {
      'seq': 2,
      'entity': 'node_run',
      'entity_id': 'n1',
      'op': 'upsert',
      'rev': 2,
      'row': {'ticket_id': '1', 'status': 'waiting_human'},
    });
    await _until('the release list read again', () => reads('releases') > lists);
    await _until('the delivery read again', () => reads('tickets/1/delivery') > deliveries);
    await kept.clear('ws1');
    app.dispose();
  });

  test(
    'without network: the last synced tickets, then the stream resumes, removals and permissions included',
    () async {
      final server = _Server();
      final stream = _Stream();
      final kept = LocalStore(inMemoryDatabasePath);
      final keychain = MemoryTokenStore();
      await keychain.write('r0');

      // online: the list and two details are read, and kept
      var app = await _open(server, stream, kept, keychain);
      expect(app.read(authProvider).status, AuthStatus.signedIn);
      app.listen(liveProvider, (_, _) {});
      app.listen(ticketProvider('1'), (_, _) {}, onError: (_, _) {});
      app.listen(ticketProvider('2'), (_, _) {}, onError: (_, _) {});
      expect((await app.read(ticketsProvider.future)).length, 2);
      await app.read(ticketProvider('1').future);
      await app.read(ticketProvider('2').future);
      await _until('the stream opened', () => stream.urls.isNotEmpty);
      expect(stream.urls.single.queryParameters['since'], isNull);
      await stream.say('hello', {'workspace_id': 'ws1', 'seq': 40});
      await _until('change 40 kept', () async => (await kept.read('ws1', 'seq'))?.body == 40);
      expect((await kept.read('ws1', 'seq'))?.body, 40);
      expect(await kept.read('ws1', 'ticket/2'), isNotNull);

      // ticket 2 is removed: its kept detail goes, the list is read again
      server.tickets.remove('2');
      final lists = server.calls.where((c) => c == 'GET /v1/workspaces/ws1/tickets').length;
      await stream.say('change', {
        'seq': 41,
        'entity': 'ticket',
        'entity_id': '2',
        'op': 'tombstone',
        'rev': 9,
        'row': {'id': '2'},
      });
      await _until('change 41 kept', () async => (await kept.read('ws1', 'seq'))?.body == 41);
      await app.read(ticketsProvider.future);
      expect(server.calls.where((c) => c == 'GET /v1/workspaces/ws1/tickets').length, lists + 1);
      expect(await kept.read('ws1', 'ticket/2'), isNull);
      expect((await kept.read('ws1', 'seq'))?.body, 41);
      app.dispose();

      // no network: the app opens signed in, with the list and the detail it kept
      server.offline = true;
      app = await _open(server, stream, kept, keychain);
      expect(app.read(authProvider).status, AuthStatus.signedIn);
      expect(app.read(authProvider).workspaceId, 'ws1');
      expect(app.read(onlineProvider), isFalse);
      final list = await app.read(ticketsProvider.future);
      expect([for (final x in list) x.title], ['分组切换后列表卡住']);
      final keptAt = app.read(ticketsReadAtProvider)!;
      expect(keptAt.isBefore(DateTime.now()), isTrue);
      app.listen(ticketProvider('1'), (_, _) {}, onError: (_, _) {});
      expect((await app.read(ticketProvider('1').future)).title, '分组切换后列表卡住');

      // the network is back: the stream picks up after 41; the caller's permissions changed meanwhile
      server.offline = false;
      app.listen(liveProvider, (_, _) {});
      await _until('the stream opened again', () => stream.urls.length > 1);
      expect(stream.urls.last.queryParameters['since'], '41');
      final mes = server.calls.where((c) => c == 'GET /v1/me').length;
      await stream.say('hello', {'workspace_id': 'ws1', 'seq': 41});
      await _until('the list is read again', () => app.read(ticketsReadAtProvider)!.isAfter(keptAt));
      expect(app.read(onlineProvider), isTrue);
      expect(server.calls.where((c) => c == 'GET /v1/me').length, mes + 1);
      expect(app.read(ticketsReadAtProvider)!.isAfter(keptAt), isTrue);

      // a ticket read once and closed again: kept, though no longer on screen
      server.tickets['9'] = '首页头像偶尔不显示';
      final sub = app.listen(ticketProvider('9'), (_, _) {}, onError: (_, _) {});
      await app.read(ticketProvider('9').future);
      sub.close();
      await app.read(ticketsProvider.future);
      await _until('ticket 9 kept', () async => await kept.read('ws1', 'ticket/9') != null);
      expect(await kept.read('ws1', 'ticket/9'), isNotNull);

      // someone else's permissions: nothing dropped
      await stream.say('change', {
        'seq': 42,
        'entity': 'member',
        'entity_id': 'u9',
        'op': 'upsert',
        'rev': 3,
        'row': {'user_id': 'u9', 'authz_epoch': 2},
      });
      await _until('change 42 kept', () async => (await kept.read('ws1', 'seq'))?.body == 42);
      expect(await kept.read('ws1', 'ticket/9'), isNotNull);

      // the caller's own: the workspace's copy goes, and what is on screen is read again
      final before = server.calls.length;
      await stream.say('change', {
        'seq': 43,
        'entity': 'member',
        'entity_id': 'u1',
        'op': 'upsert',
        'rev': 4,
        'row': {'user_id': 'u1', 'authz_epoch': 5},
      });
      await app.read(ticketsProvider.future);
      await _until('change 43 kept', () async => (await kept.read('ws1', 'seq'))?.body == 43);
      await _until('ticket 1 read and kept again', () async => await kept.read('ws1', 'ticket/1') != null);
      expect(await kept.read('ws1', 'ticket/9'), isNull);
      expect(
        server.calls.sublist(before),
        containsAll(['GET /v1/me', 'GET /v1/workspaces/ws1/tickets', 'GET /v1/workspaces/ws1/tickets/1']),
      );
      expect(await kept.read('ws1', 'ticket/1'), isNotNull);
      expect((await kept.read('ws1', 'seq'))?.body, 43);
      app.dispose();

      // 退出登录 takes the phone's copy with it
      app = await _open(server, stream, kept, keychain);
      await app.read(authProvider.notifier).logout();
      await _until('the copy is gone', () async => await kept.read('', 'me') == null);
      expect(await kept.read('', 'me'), isNull);
      expect(await kept.read('ws1', 'tickets'), isNull);
      app.dispose();
    },
  );

  test(
    'words written without network wait, outlive the app, go out in order; a refusal stays to resend or delete',
    () async {
      final server = _Server();
      final stream = _Stream();
      final kept = LocalStore(inMemoryDatabasePath);
      await kept.clear();
      final keychain = MemoryTokenStore();
      await keychain.write('r0');

      var app = await _open(server, stream, kept, keychain);
      app.listen(outboxProvider, (_, _) {});
      await app.read(ticketsProvider.future);

      // the network goes: one the server will turn down, then two more
      server.offline = true;
      await app.read(ticketsProvider.notifier).reload();
      expect(app.read(onlineProvider), isFalse);
      final box = app.read(outboxProvider.notifier);
      await box.put('1', '先别改了');
      await box.put('1', '用部门负责人试试');
      await box.put('1', '第 49 行为什么直接 return？');
      expect(app.read(outboxProvider).map((x) => x.state), everyElement(QueuedState.waiting));
      app.dispose();

      // closed and opened again, still without network: still waiting
      app = await _open(server, stream, kept, keychain);
      app.listen(outboxProvider, (_, _) {});
      await _until('the kept words are read', () => app.read(outboxProvider).isNotEmpty);
      expect([for (final x in app.read(outboxProvider)) x.text], ['先别改了', '用部门负责人试试', '第 49 行为什么直接 return？']);

      // the network is back: sent in the order written; the refused one stays with the server's words
      server.offline = false;
      await app.read(ticketsProvider.notifier).reload();
      // the phone's copy is written after each one: down to the refused one, all three have been out
      await _until('all sent, one refused', () async {
        final left = (await kept.read('ws1', 'outbox'))!.body! as List;
        return left.length == 1 && (left.single as Map)['state'] == 'failed';
      });
      expect(server.sent.where((x) => x.startsWith('POST /v1/workspaces/ws1/')), [
        // each one finds the caller's topic of the ticket first (made once, found after)
        'POST /v1/workspaces/ws1/ai/sessions',
        'POST /v1/workspaces/ws1/ai/commands 先别改了',
        'POST /v1/workspaces/ws1/ai/sessions',
        'POST /v1/workspaces/ws1/ai/commands 用部门负责人试试',
        'POST /v1/workspaces/ws1/ai/sessions',
        'POST /v1/workspaces/ws1/ai/commands 第 49 行为什么直接 return？',
      ]);
      final left = app.read(outboxProvider).single;
      expect((left.text, left.state, left.error), ('先别改了', QueuedState.failed, '这个话题正在处理别的消息'));

      // 重发: turned down again, still there; 删除: gone, from the phone's copy too
      await app.read(outboxProvider.notifier).retry(left.id);
      expect(app.read(outboxProvider).single.state, QueuedState.failed);
      await app.read(outboxProvider.notifier).remove(left.id);
      expect(app.read(outboxProvider), isEmpty);
      expect((await kept.read('ws1', 'outbox'))!.body, isEmpty);
      app.dispose();
    },
  );

  test('the AI colleague on the change stream: one watch for all, events applied, a card answered once', () async {
    final server = _Server();
    final stream = _Stream();
    final keychain = MemoryTokenStore();
    await keychain.write('r0');
    final app = await _open(server, stream, LocalStore(inMemoryDatabasePath), keychain);
    app.listen(liveProvider, (_, _) {});
    await _until('the stream opened', () => stream.urls.isNotEmpty);
    await stream.say('hello', {'workspace_id': 'ws1', 'seq': 40});
    Object? watched() => stream.said.whereType<Map<String, Object?>>().lastWhere((m) => m['op'] == 'ai.watch');

    // the main conversation and a topic open: the socket is told both, each from where it was read
    final main = app.listen(aiSessionProvider('s1'), (_, _) {});
    final topic = app.listen(aiSessionProvider('s2'), (_, _) {});
    await _until('both are watched', () => '${watched()}'.contains('s1') && '${watched()}'.contains('s2'));
    expect(watched(), {
      'op': 'ai.watch',
      'sessions': [
        {'session_id': 's1', 'last_seq': 5},
        {'session_id': 's2', 'last_seq': 2},
      ],
    });

    // what the AI said comes on the socket, for that session only
    await stream.say('ai.ev', {
      'session_id': 's1',
      'turn': {'id': 3, 'state': 'running', 'asking': true},
      'last_end': null,
      'queued': <Object>[],
      'approvals': <Object>[
        {
          'id': 'c1',
          'description': '把 M-1 打回重修',
          'risk_level': 'L1',
          'expires_at': _now,
          'mobile_allowed': true,
          'tool_name': 'x',
          'tier': 'workspace',
          'fields': <Object>[],
          'rationale': null,
          'created_at': _now,
          'strong_auth': false,
          'taint_sources': <Object>[],
          'can_remember': false,
          'review_failed': false,
          'unexamined': false,
          'items': <Object>[],
          'total': null,
        },
      ],
      'items': [
        {'id': 4, 'seq': 6, 'kind': 'assistant', 'text': '好的，等你确认。', 'at': _now},
      ],
      'head_seq': 6,
    });
    await _until('what the AI said is in', () => app.read(aiSessionProvider('s1')).detail!.items.length > 1);
    expect([for (final x in app.read(aiSessionProvider('s1')).detail!.items) x.text], ['把 M-1 打回', '好的，等你确认。']);
    expect(app.read(aiSessionProvider('s2')).detail!.items.length, 1);

    // the card answered on the phone: said to be from the phone, gone once counted; a second answer changes nothing
    final n = app.read(aiSessionProvider('s1').notifier);
    expect((await n.decide('c1', true)).status, AiApprovalOutcomeStatus.done);
    expect(app.read(aiSessionProvider('s1')).detail!.approvals, isEmpty);
    expect((await n.decide('c1', false)).status, AiApprovalOutcomeStatus.approved);
    expect(server.decisions, ['mobile approved', 'mobile denied']);

    // the topic closed: the socket is told only the main conversation is still looked at
    topic.close();
    await _until('the topic is let go', () => !'${watched()}'.contains('s2'));
    expect(watched(), {
      'op': 'ai.watch',
      'sessions': [
        {'session_id': 's1', 'last_seq': 6},
      ],
    });
    main.close();
    app.dispose();
  });
}
