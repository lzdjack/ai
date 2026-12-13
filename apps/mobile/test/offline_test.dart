// The phone without network (07 M3h) as one flow against a stand-in server and change stream: what was read is
// kept, the app opens signed in with it when the server cannot be reached, and once it can, the change stream
// resumes where it stopped: a removed ticket drops its kept detail, and a change of what the caller may see
// drops the workspace's whole copy before it is read again.
import 'dart:async';
import 'dart:convert';
import 'dart:typed_data';

import 'package:cloudcraft/core/live.dart';
import 'package:cloudcraft/core/local_store.dart';
import 'package:cloudcraft/core/outbox.dart';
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
  'close_reason': null,
  'priority': 'P2',
  'current_round': 1,
  'executor': 'bot',
  'reporter_name': '王敏',
  'help_reason': null,
  'question_open': false,
  'is_assignee': true,
  'waiting_on_me': null,
  'source': null,
  'missing_fixer': false,
  'platform_pending': false,
  'prod_rolled_back': false,
  'waiting_runner_since': null,
  'updated_at': _now,
};

Map<String, Object?> _detail(String id, String title) => {
  'id': id,
  'no': 'M-$id',
  'title': title,
  'body': '',
  'priority': 'P2',
  'status': 'fixing',
  'close_reason': null,
  'project_id': 'p1',
  'current_round': 1,
  'rev': 1,
  'is_assignee': true,
  'mobile_l2_approve': false,
  'source': null,
  'missing_fixer': false,
  'assignees': <Object>[],
  'restart': null,
  'questions': <Object>[],
  'completion': null,
  'platform_confirm': null,
  'source_recall': null,
  'waiting_runner': null,
  'plugin_cards': <Object>[],
  'plugin_badges': <Object>[],
  'rounds': [
    {
      'round_no': 1,
      'started_at': _now,
      'cause': 'initial',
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
      'review': null,
    },
  ],
};

/// The server, or no answer at all while [offline].
class _Server implements HttpClientAdapter {
  bool offline = false;
  final calls = <String>[];

  /// what was posted, with the words it took
  final sent = <String>[];
  final tickets = {'1': '分组切换后列表卡住', '2': '导出报表时日期错一天'};

  @override
  Future<ResponseBody> fetch(RequestOptions o, Stream<Uint8List>? requestStream, Future<void>? cancelFuture) async {
    if (offline) throw DioException.connectionError(requestOptions: o, reason: 'no network');
    final route = '${o.method} ${o.path}';
    calls.add(route);
    final body = o.data is Map ? o.data as Map : const {};
    sent.add('$route ${body['answer'] ?? body['text'] ?? ''}'.trim());
    if (route == 'POST /v1/workspaces/ws1/tickets/1/questions/q1/answer') {
      return _json(409, {'code': 'question.answered', 'message': '这个问题已经有人回答了'});
    }
    if (route == 'POST /v1/workspaces/ws1/tickets/1/questions/q2/answer') {
      return _json(200, _detail('1', tickets['1']!));
    }
    if (route == 'POST /v1/workspaces/ws1/tickets/1/ai') return _json(200, {'items': <Object>[], 'busy': true});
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

/// The change stream: the addresses it was opened at, and what the server says on the open one.
class _Stream {
  final urls = <Uri>[];
  StreamController<Object?>? _open;

  Future<LiveSocket> connect(Uri url) async {
    urls.add(url);
    final c = _open = StreamController<Object?>();
    return (messages: c.stream, close: () => unawaited(c.close()));
  }

  Future<void> say(String op, Map<String, Object?> data) async {
    _open!.add(jsonEncode({'v': 1, 'op': op, 'ts': _now, 'data': data}));
    await _settle();
  }
}

Future<void> _settle() => Future<void>.delayed(const Duration(milliseconds: 60));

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
      await _settle();
      expect(stream.urls.single.queryParameters['since'], isNull);
      await stream.say('hello', {'workspace_id': 'ws1', 'seq': 40});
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
      await _settle();
      expect(stream.urls.last.queryParameters['since'], '41');
      final mes = server.calls.where((c) => c == 'GET /v1/me').length;
      await stream.say('hello', {'workspace_id': 'ws1', 'seq': 41});
      expect(app.read(onlineProvider), isTrue);
      expect(server.calls.where((c) => c == 'GET /v1/me').length, mes + 1);
      expect(app.read(ticketsReadAtProvider)!.isAfter(keptAt), isTrue);

      // a ticket read once and closed again: kept, though no longer on screen
      server.tickets['9'] = '首页头像偶尔不显示';
      final sub = app.listen(ticketProvider('9'), (_, _) {}, onError: (_, _) {});
      await app.read(ticketProvider('9').future);
      sub.close();
      await app.read(ticketsProvider.future);
      await _settle();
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
      await _settle();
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
      await _settle();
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

      // the network goes: an answer to a question someone else answered meanwhile, one to an open one, a question
      server.offline = true;
      await app.read(ticketsProvider.notifier).reload();
      expect(app.read(onlineProvider), isFalse);
      final box = app.read(outboxProvider.notifier);
      await box.put('1', '用普通员工', question: 'q1');
      await box.put('1', '用部门负责人', question: 'q2', saveRule: true);
      await box.put('1', '第 49 行为什么直接 return？');
      expect(app.read(outboxProvider).map((x) => x.state), everyElement(QueuedState.waiting));
      app.dispose();

      // closed and opened again, still without network: still waiting
      app = await _open(server, stream, kept, keychain);
      app.listen(outboxProvider, (_, _) {});
      await _settle();
      expect([for (final x in app.read(outboxProvider)) x.text], ['用普通员工', '用部门负责人', '第 49 行为什么直接 return？']);

      // the network is back: sent in the order written; the refused one stays with the server's words
      server.offline = false;
      await app.read(ticketsProvider.notifier).reload();
      await _settle();
      expect(server.sent.where((x) => x.startsWith('POST /v1/workspaces/ws1/tickets/1/')), [
        'POST /v1/workspaces/ws1/tickets/1/questions/q1/answer 用普通员工',
        'POST /v1/workspaces/ws1/tickets/1/questions/q2/answer 用部门负责人',
        'POST /v1/workspaces/ws1/tickets/1/ai 第 49 行为什么直接 return？',
      ]);
      final left = app.read(outboxProvider).single;
      expect((left.text, left.state, left.error), ('用普通员工', QueuedState.failed, '这个问题已经有人回答了'));

      // 重发: turned down again, still there; 删除: gone, from the phone's copy too
      await app.read(outboxProvider.notifier).retry(left.id);
      expect(app.read(outboxProvider).single.state, QueuedState.failed);
      await app.read(outboxProvider.notifier).remove(left.id);
      expect(app.read(outboxProvider), isEmpty);
      expect((await kept.read('ws1', 'outbox'))!.body, isEmpty);
      app.dispose();
    },
  );
}
