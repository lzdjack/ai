// A ticket written without network, with its pictures (07 M3h, 定稿图 `移动端-离线-新建工单`): kept with its files in
// the app's own space over a restart, made once there is network, its files first; whatever is cut short on the way
// is taken once by the server; another account or workspace neither sees nor sends it; and what does not fit is said.
import 'dart:async';
import 'dart:convert';
import 'dart:io';
import 'dart:typed_data';

import 'package:cloudcraft/api/export.dart';
import 'package:cloudcraft/core/attachments.dart';
import 'package:cloudcraft/core/local_store.dart';
import 'package:cloudcraft/core/new_ticket.dart';
import 'package:cloudcraft/core/outbox.dart';
import 'package:cloudcraft/core/push.dart' show newUuid;
import 'package:cloudcraft/core/session.dart';
import 'package:cloudcraft/core/theme.dart';
import 'package:cloudcraft/l10n/app_localizations.dart';
import 'package:cloudcraft/main.dart' show noRetry;
import 'package:cloudcraft/pages/outbox_parts.dart';
import 'package:cupertino_ui/cupertino_ui.dart' hide ConnectionState;
import 'package:dio/dio.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:sqflite_common_ffi/sqflite_ffi.dart';

/// The server as far as it goes here: it keeps one file and one ticket for each number, as the real one does
/// (apps/server/test/dp13c-ticket-files.int.test.ts).
class _Server implements HttpClientAdapter {
  bool offline = false;
  String user = 'u1';

  /// takes the next request to this path, and the network goes before its answer arrives
  String? lost;

  /// turns the next ticket down with this
  (int, Map<String, Object?>)? refuse;

  /// holds the next upload until completed
  Completer<void>? hold;
  final calls = <String>[];
  final files = <String, List<int>>{};
  final tickets = <String, Map<String, Object?>>{};

  /// message numbers the AI was given
  final asked = <Object?>[];

  @override
  Future<ResponseBody> fetch(RequestOptions o, Stream<Uint8List>? requestStream, Future<void>? cancelFuture) async {
    if (offline) throw DioException.connectionError(requestOptions: o, reason: 'no network');
    final route = '${o.method} ${o.path}';
    final upload = RegExp(r'^POST /v1/workspaces/(\w+)/request-files$').hasMatch(route);
    final create = RegExp(r'^POST /v1/workspaces/(\w+)/requests$').hasMatch(route);
    (int, Map<String, Object?>)? answer;
    if (upload || create) calls.add('${upload ? 'file' : 'ticket'} ${o.path.split('/')[3]}');
    if (upload) {
      final id = o.queryParameters['file_id']! as String;
      final bytes = [await for (final x in requestStream!) ...x];
      await hold?.future;
      files.putIfAbsent(id, () => bytes);
      answer = (201, {'id': id, 'name': o.queryParameters['name']});
    } else if (create) {
      final body = o.data as Map<String, Object?>;
      final ids = (body['file_ids'] as List? ?? const []).cast<String>();
      if (refuse case final no?) {
        refuse = null;
        answer = no;
      } else if (!ids.every(files.containsKey)) {
        answer = (400, {'code': 'attachment.not_found', 'message': '附件不在了'});
      } else {
        final t = tickets.putIfAbsent(body['id']! as String, () => body);
        answer = (
          201,
          {
            'id': t['id'],
            'origin': 'manual',
            'status': 'ticketed',
            'reason': null,
            'title': (t['fields']! as Map)['title'],
            'text': t['text'],
            'masked': false,
            'files': <Object>[],
            'source': null,
            'place': {'project_id': 'p1', 'by': 'person', 'sure': true},
            'evidence': <Object>[],
            'others': <Object>[],
            'looking': null,
            'question': null,
            'moved': null,
            'helper': null,
            'handed_to': null,
            'progress': null,
            'attach': null,
            'can': {'answer': false, 'restart': false, 'move': true, 'attach': false, 'split': false},
            'candidate_project_ids': <Object>[],
            'uncovered': <Object>[],
            'ticket': {'id': 'w1', 'no': 'M-1', 'title': 'x', 'status': 'fixing', 'mine': true, 'no_credit': false},
            'created_by': 'u1',
            'created_at': '2026-12-23T08:00:00Z',
            'rev': 1,
          },
        );
      }
    } else if (route.endsWith('/ai/commands')) {
      final body = o.data as Map;
      if (!asked.contains(body['client_msg_id'])) asked.add(body['client_msg_id']);
      calls.add('question');
      answer = (200, {'client_msg_id': body['client_msg_id'], 'status': 'accepted', 'reason': null});
    }
    if (lost != null && o.path.endsWith(lost!)) {
      lost = null;
      offline = true;
      throw DioException.connectionError(requestOptions: o, reason: 'cut');
    }
    if (answer case (final int status, final body)) return _json(status, body);
    return switch (route) {
      'POST /v1/auth/refresh' => _json(200, {'access_token': 'a1', 'expires_in': 900, 'refresh_token': 'r1'}),
      'GET /v1/me' => _json(200, {
        'id': user,
        'email': '$user@demo.test',
        'display_name': '小刘',
        'locale': 'zh-CN',
        'theme_id': null,
        'workspaces': [
          for (final ws in ['ws1', 'ws2'])
            {'id': ws, 'kind': 'personal', 'name': ws, 'slug': ws, 'unread_notifications': 0},
        ],
      }),
      'POST /v1/workspaces/ws1/ai/sessions' => _json(200, {
        'id': 's1',
        'kind': 'topic',
        'title': null,
        'parent_session_id': null,
        'work_item_id': '1',
        'turn_state': 'idle',
        'pending_cards': 0,
        'created_at': '2026-12-13T08:00:00Z',
        'updated_at': '2026-12-13T08:00:00Z',
      }),
      'GET /v1/workspaces/ws1/projects' => _json(200, {'items': <Object>[], 'next_cursor': null, 'has_more': false}),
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

Future<void> _until(bool Function() done, [String? what]) async {
  for (var i = 0; i < 200 && !done(); i++) {
    await Future<void>.delayed(const Duration(milliseconds: 10));
  }
  expect(done(), isTrue, reason: what);
}

NewFile _file(String name, List<int> bytes, {int? size}) => NewFile(
  key: 0,
  id: newUuid(),
  name: name,
  type: 'image/png',
  size: size ?? bytes.length,
  read: () => Stream.value(bytes),
);

Map<String, Object?> _request(String title) => requestBody(
  id: newUuid(),
  text: '步骤',
  fields: RequestFields(projectId: 'p1', title: title),
  withoutEnv: true,
);

void main() {
  late Directory space;
  late _Server server;
  late LocalStore kept;
  late MemoryTokenStore keychain;
  final open = <ProviderContainer>[];

  setUpAll(sqfliteFfiInit);
  setUp(() async {
    databaseFactory = databaseFactoryFfi;
    space = await Directory.systemTemp.createTemp('cc_offline_ticket');
    await databaseFactory.setDatabasesPath(space.path);
    server = _Server();
    kept = LocalStore(inMemoryDatabasePath);
    // the in-memory database is one for the whole file
    await kept.clear();
    keychain = MemoryTokenStore();
    await keychain.write('r0');
  });
  tearDown(() async {
    for (final a in open) {
      a.dispose();
    }
    open.clear();
    await space.delete(recursive: true);
  });

  /// The app started; the phone's copy, its files and the keychain outlive it.
  Future<ProviderContainer> start() async {
    final app = ProviderContainer(
      retry: noRetry,
      overrides: [
        sessionConfigProvider.overrideWithValue(
          SessionConfig(baseUrl: 'http://cc.test', keychain: keychain, adapter: server),
        ),
        localStoreProvider.overrideWithValue(kept),
      ],
    );
    open.add(app);
    app.listen(authProvider, (_, _) {});
    app.listen(outboxProvider, (_, _) {});
    await _until(() => app.read(authProvider).status == AuthStatus.signedIn, 'signed in');
    return app;
  }

  void close(ProviderContainer app) {
    open.remove(app);
    app.dispose();
  }

  List<Queued> queue(ProviderContainer app) => app.read(outboxProvider);
  OutboxNotifier box(ProviderContainer app) => app.read(outboxProvider.notifier);
  int stored() {
    final dir = Directory('${space.path}/queued');
    try {
      return dir.existsSync() ? dir.listSync(recursive: true).whereType<File>().length : 0;
    } on PathNotFoundException {
      // counted just as a folder in it went: count what is there now
      return stored();
    }
  }

  test('kept with its files over a restart, then made once: the files first, in the order written', () async {
    server.offline = false;
    var app = await start();
    server.offline = true;
    app.read(onlineProvider.notifier).set(false);
    final first = _request('扫不出条码');
    expect(
      await box(app).putTicket('扫不出条码', first, [
        _file('a.png', [1, 2]),
        _file('b.png', [3]),
      ]),
      isNull,
    );
    expect(await box(app).putTicket('合计不对', _request('合计不对'), const []), isNull);
    expect(stored(), 2);
    expect(server.calls, isEmpty);

    // a folder no ticket belongs to: the app was closed before the ticket was kept
    File('${space.path}/queued/ws1/left/0')
      ..createSync(recursive: true)
      ..writeAsBytesSync([9]);
    close(app);
    app = await start();
    await _until(() => queue(app).length == 2, 'read again');
    expect([for (final x in queue(app)) x.text], ['扫不出条码', '合计不对']);
    expect(stored(), 2);

    server.offline = false;
    await box(app).flush();
    expect(server.calls, ['file ws1', 'file ws1', 'ticket ws1', 'ticket ws1']);
    expect(server.files.values, [
      [1, 2],
      [3],
    ]);
    expect(server.tickets[first['id']]!['file_ids'], [...server.files.keys]);
    expect((server.tickets[first['id']]!['fields']! as Map)['title'], '扫不出条码');
    expect((server.tickets.values.last['fields']! as Map)['title'], '合计不对');
    expect(queue(app), isEmpty);
    expect(stored(), 0);
  });

  test('cut short while a file or the ticket goes, or the app is closed: nothing twice, nothing missing', () async {
    var app = await start();
    app.read(onlineProvider.notifier).set(false);
    final t = _request('断断续续');
    await box(app).putTicket('断断续续', t, [
      _file('a.png', [1]),
      _file('b.png', [2]),
    ]);
    // the server has the first file, the phone does not know
    server.lost = '/request-files';
    await box(app).flush();
    expect(queue(app).single.state, QueuedState.waiting);
    expect(server.tickets, isEmpty);

    // closed and opened again, the ticket is made and its answer lost
    close(app);
    app = await start();
    await _until(() => queue(app).isNotEmpty);
    server
      ..offline = false
      ..lost = '/requests';
    await box(app).flush();
    expect(queue(app).single.state, QueuedState.waiting);
    expect(server.tickets, hasLength(1));

    server.offline = false;
    final before = server.calls.length;
    await box(app).flush();
    // what is known to have arrived does not go again
    expect(server.calls.skip(before), ['ticket ws1']);
    expect(server.files, hasLength(2));
    expect(server.tickets.keys, [t['id']]);
    expect(server.tickets[t['id']]!['file_ids'], hasLength(2));
    expect(queue(app), isEmpty);
    expect(stored(), 0);
  });

  test('another workspace or account neither sees nor sends it; signing out removes it and its files', () async {
    final app = await start();
    app.read(onlineProvider.notifier).set(false);
    await box(app).putTicket('只属于 ws1', _request('只属于 ws1'), [
      _file('a.png', [1]),
    ]);
    // it is on its way when the workspace is changed: no ticket of the one goes from the other
    server.hold = Completer();
    final going = box(app).flush();
    await _until(() => server.calls.isNotEmpty);
    app.read(authProvider.notifier).switchWorkspace('ws2');
    expect(queue(app), isEmpty);
    server.hold!.complete();
    server.hold = null;
    await going;
    expect(server.tickets, isEmpty);
    expect(stored(), 1);

    app.read(onlineProvider.notifier).set(false);
    app.read(authProvider.notifier).switchWorkspace('ws1');
    await _until(() => queue(app).isNotEmpty, 'back with its owner');
    // what the caller may see changed: the copy of what was read goes, what they wrote stays
    await kept.clearRead('ws1');
    expect((await kept.read('ws1', 'outbox'))!.body, hasLength(1));

    server.offline = true;
    await app.read(authProvider.notifier).logout();
    await _until(() => stored() == 0, 'files gone');
    expect(await kept.read('ws1', 'outbox'), isNull);
    close(app);
    server
      ..offline = false
      ..user = 'u2';
    await keychain.write('r0');
    final other = await start();
    await box(other).flush();
    expect(queue(other), isEmpty);
    expect(server.tickets, isEmpty);
  });

  test('too many, too large, or a file that can not be copied is refused, and nothing is left behind', () async {
    final app = await start();
    server.offline = true;
    app.read(onlineProvider.notifier).set(false);
    expect(
      await box(app).putTicket('太大', _request('太大'), [
        _file('a.png', [1], size: outboxFilesLimit + 1),
      ]),
      KeepRefusal.size,
    );
    expect(
      await box(app).putTicket('少了一截', _request('少了一截'), [
        _file('a.png', [1], size: 5),
      ]),
      KeepRefusal.file,
    );
    expect(
      await box(app).putTicket('手机满了', _request('手机满了'), [
        NewFile(
          key: 0,
          name: 'a.png',
          type: 'image/png',
          size: 1,
          id: newUuid(),
          read: () => Stream.error(const FileSystemException('write failed', 'x', OSError('full', 28))),
        ),
      ]),
      KeepRefusal.space,
    );
    expect(stored(), 0);
    expect(queue(app), isEmpty);
    for (var i = 0; i < outboxLimit; i++) {
      expect(await box(app).put('1', '第 $i 条'), isNull);
    }
    expect(await box(app).putTicket('多一条', _request('多一条'), const []), KeepRefusal.count);
    expect(queue(app), hasLength(outboxLimit));
  });

  test('turned down it says why and can go again or be deleted; let go by the server, the files go anew', () async {
    final app = await start();
    app.read(onlineProvider.notifier).set(false);
    await box(app).putTicket('修复人不对', _request('修复人不对'), [
      _file('a.png', [1]),
    ]);
    server.refuse = (409, {'code': 'ticket.assignee', 'message': '这个修复人不能修这个项目'});
    await box(app).flush();
    expect(queue(app).single.state, QueuedState.failed);
    expect(queue(app).single.error, '这个修复人不能修这个项目');
    // meanwhile the server let go of the file
    server.files.clear();
    final gone = queue(app).single.draft!.files.single.id;
    await box(app).retry(queue(app).single.id);
    expect(queue(app), isEmpty);
    expect(server.files.keys.single, isNot(gone));
    expect(server.tickets.values.single['file_ids'], [...server.files.keys]);

    // the file is no longer on the phone: no ticket without it
    app.read(onlineProvider.notifier).set(false);
    await box(app).putTicket('图丢了', _request('图丢了'), [
      _file('a.png', [1]),
    ]);
    await Directory('${space.path}/queued/ws1/${queue(app).single.id}').delete(recursive: true);
    await box(app).flush();
    expect(queue(app).single.fileGone, isTrue);
    expect(server.tickets, hasLength(1));
    await box(app).remove(queue(app).single.id);
    expect(queue(app), isEmpty);
  });

  test('written anew it takes its own place: what stays is not copied again, what was taken off goes', () async {
    final app = await start();
    app.read(onlineProvider.notifier).set(false);
    final first = _request('条码');
    await box(app).putTicket('条码', first, [
      _file('a.png', [1]),
      _file('b.png', [2]),
    ]);
    await box(app).putTicket('后面一条', _request('后面一条'), const []);
    final was = await box(app).filesOf(queue(app).first);
    expect(
      [for (final x in was) x.at.readAsBytesSync()],
      [
        [1],
        [2],
      ],
    );
    NewFile again(QueuedFile f) => NewFile(
      key: 0,
      id: newUuid(),
      name: f.name,
      type: f.type,
      size: f.size,
      read: () => Stream.error(StateError('kept already')),
      keptAs: f.file,
    );

    // it does not fit: what was there stays as it was
    expect(
      await box(app).putTicket('太大', first, [
        again(was.first.file),
        _file('c.png', [3], size: 5),
      ]),
      KeepRefusal.file,
    );
    expect(queue(app).first.text, '条码');
    expect(stored(), 2);

    expect(
      await box(app).putTicket('条码扫不出', first, [
        again(was.last.file),
        _file('c.png', [3]),
      ]),
      isNull,
    );
    expect([for (final x in queue(app)) x.text], ['条码扫不出', '后面一条']);
    expect(stored(), 2);
    await box(app).flush();
    expect(server.files.values, [
      [2],
      [3],
    ]);
    expect(server.tickets, hasLength(2));
    expect(server.tickets[first['id']]!['file_ids'], [...server.files.keys]);
    expect(stored(), 0);
  });

  test('a question whose answer was lost goes again under its own number', () async {
    final app = await start();
    app.read(onlineProvider.notifier).set(false);
    await box(app).put('1', '修到哪了');
    server.lost = '/ai/commands';
    await box(app).flush();
    expect(queue(app).single.state, QueuedState.waiting);
    server.offline = false;
    await box(app).flush();
    expect(server.calls, ['question', 'question']);
    expect(server.asked, hasLength(1));
    expect(queue(app), isEmpty);
  });

  test('the form offers what was read last when there is no network', () async {
    final app = await start();
    server.offline = true;
    await expectLater(
      app.read(newTicketFormProvider).choices(),
      throwsA(isA<ApiFailure>().having((e) => e.offline, 'offline', isTrue)),
    );
    server.offline = false;
    await app.read(newTicketFormProvider).choices();
    await _until(() => true);
    await Future<void>.delayed(const Duration(milliseconds: 100));
    server.offline = true;
    expect((await app.read(newTicketFormProvider).choices()).projects, isEmpty);
  });

  testWidgets('while its files go it says which one of how many', (tester) async {
    QueuedFile file(String id, {bool uploaded = false}) =>
        QueuedFile(id: id, name: '$id.png', type: 'image/png', size: 1, file: id, uploaded: uploaded);
    await tester.pumpWidget(
      ProviderScope(
        overrides: [outboxFilesProvider.overrideWith((ref) async => null)],
        child: CupertinoApp(
          locale: const Locale('zh'),
          localizationsDelegates: L.localizationsDelegates,
          supportedLocales: L.supportedLocales,
          builder: (_, child) => CcTheme(dark: false, child: child!),
          home: CupertinoPageScaffold(
            child: QueuedTickets(
              [
                Queued(
                  id: 'q1',
                  text: '扫不出条码',
                  at: DateTime(2026, 12, 23, 9),
                  state: QueuedState.sending,
                  draft: QueuedTicket(request: const {}, files: [file('0', uploaded: true), file('1'), file('2')]),
                ),
              ],
              now: DateTime(2026, 12, 23, 10),
              onMade: (_) {},
            ),
          ),
        ),
      ),
    );
    await tester.pump();
    expect(find.textContaining(RegExp(r'2 / 3')), findsOneWidget);
  });
}
