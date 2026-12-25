// What waits to be sent while the phone's copy is still being read (core/outbox.dart): nothing kept from before is
// written over, whatever happens before the reading is done. The reading is held by hand, so no test waits for a time.
import 'dart:async';
import 'dart:convert';
import 'dart:typed_data';

import 'package:cloudcraft/api/export.dart' show CcApi, Me;
import 'package:cloudcraft/core/local_store.dart';
import 'package:cloudcraft/core/outbox.dart';
import 'package:cloudcraft/core/session.dart';
import 'package:cloudcraft/main.dart' show noRetry;
import 'package:dio/dio.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';

/// The phone's copy in memory; a reading of a workspace in [held] answers once it is let go.
class _Store extends LocalStore {
  _Store() : super('');
  final kept = <String, String>{};
  final held = <String, Completer<void>>{};

  void keep(String ws, List<String> texts) => kept['$ws/outbox'] = jsonEncode([
    for (final t in texts) Queued(id: t, ticket: '1', text: t, at: DateTime.utc(2026)),
  ]);

  List<String>? texts(String ws) {
    final k = kept['$ws/outbox'];
    return k == null ? null : [for (final x in jsonDecode(k) as List) (x as Map)['text'] as String];
  }

  @override
  Future<Kept?> read(String ws, String key) async {
    // what was there when it was asked for, as the database answers in turn
    final k = kept['$ws/$key'];
    await held[ws]?.future;
    return k == null ? null : (body: jsonDecode(k) as Object?, at: DateTime.utc(2026));
  }

  @override
  Future<void> write(String ws, String key, Object? body) async => kept['$ws/$key'] = jsonEncode(body);

  @override
  Future<void> clear([String? ws]) async => kept.removeWhere((k, _) => ws == null || k.startsWith('$ws/'));
}

const _me = Me(id: 'u1', email: 'u1@demo.test', displayName: '小刘', locale: 'zh-CN', themeId: null, aiInstructions: null, workspaces: []);

/// Signed in to workspace a, moved by hand.
class _Auth extends AuthNotifier {
  _Auth(this.server);
  final HttpClientAdapter server;

  @override
  Auth build() {
    api = CcApi(Dio(BaseOptions(baseUrl: 'http://cc.test'))..httpClientAdapter = server);
    return const Auth(AuthStatus.signedIn, me: _me, workspaceId: 'a');
  }

  void go(String ws) => state = Auth(AuthStatus.signedIn, me: _me, workspaceId: ws);

  void leave() {
    unawaited(ref.read(localStoreProvider).clear());
    state = const Auth(AuthStatus.signedOut);
  }
}

/// Turns everything down, once it is let go.
class _Server implements HttpClientAdapter {
  final asked = Completer<void>();
  final answer = Completer<void>();

  @override
  Future<ResponseBody> fetch(RequestOptions o, Stream<Uint8List>? requestStream, Future<void>? cancelFuture) async {
    if (!asked.isCompleted) asked.complete();
    await answer.future;
    return ResponseBody.fromString(
      jsonEncode({'code': 'ai.topic_busy', 'message': '这个话题正在处理别的消息'}),
      409,
      headers: {
        Headers.contentTypeHeader: [Headers.jsonContentType],
      },
    );
  }

  @override
  void close({bool force = false}) {}
}

void main() {
  late _Store store;
  late _Server server;
  late ProviderContainer app;

  List<String> shown() => [for (final x in app.read(outboxProvider)) x.text];

  Future<void> until(bool Function(List<Queued>) ok) {
    final done = Completer<void>();
    app.listen(outboxProvider, (_, now) {
      if (ok(now) && !done.isCompleted) done.complete();
    }, fireImmediately: true);
    return done.future;
  }

  void open({required bool online}) {
    app = ProviderContainer(
      retry: noRetry,
      overrides: [localStoreProvider.overrideWithValue(store), authProvider.overrideWith(() => _Auth(server))],
    );
    addTearDown(app.dispose);
    app.read(onlineProvider.notifier).set(online);
    app.listen(outboxProvider, (_, _) {});
  }

  _Auth auth() => app.read(authProvider.notifier) as _Auth;
  OutboxNotifier box() => app.read(outboxProvider.notifier);

  setUp(() {
    store = _Store();
    server = _Server();
  });

  test('words written before the kept ones are read come after them, once each', () async {
    store.keep('a', ['旧一', '旧二']);
    final reading = store.held['a'] = Completer();
    open(online: false);
    final put = [box().put('1', '新一'), box().put('1', '新二')];
    reading.complete();
    await Future.wait(put);
    expect(store.texts('a'), ['旧一', '旧二', '新一', '新二']);
    expect(shown(), ['旧一', '旧二', '新一', '新二']);

    await box().put('1', '新三');
    expect(store.texts('a'), ['旧一', '旧二', '新一', '新二', '新三']);
  });

  test('another workspace opened meanwhile: the words stay with the one they were written in', () async {
    store
      ..keep('a', ['甲旧'])
      ..keep('b', ['乙旧']);
    final reading = store.held['a'] = Completer();
    open(online: false);
    final put = box().put('1', '甲新');
    auth().go('b');
    app.read(outboxProvider);
    reading.complete();
    await put;
    await until((now) => now.isNotEmpty);
    expect(shown(), ['乙旧']);
    expect(store.texts('a'), ['甲旧', '甲新']);
    expect(store.texts('b'), ['乙旧']);

    auth().go('a');
    await until((now) => now.length == 2);
    expect(shown(), ['甲旧', '甲新']);
  });

  test('signed out meanwhile: nothing is left on the phone', () async {
    store.keep('a', ['旧']);
    final reading = store.held['a'] = Completer();
    open(online: false);
    final put = box().put('1', '新');
    auth().leave();
    app.read(outboxProvider);
    reading.complete();
    await put;
    expect(shown(), isEmpty);
    expect(store.kept, isEmpty);
  });

  test('one still being sent when another workspace opens does not empty that one', () async {
    store
      ..keep('a', ['甲旧'])
      ..keep('b', ['乙旧']);
    open(online: true);
    await server.asked.future;
    final reading = store.held['b'] = Completer();
    auth().go('b');
    app.read(outboxProvider);
    server.answer.complete();
    // the answer about 甲旧 is through before b is read
    await pumpEventQueue();
    expect(store.texts('b'), ['乙旧']);
    reading.complete();
    await until((now) => now.any((x) => x.state == QueuedState.failed));
    expect(shown(), ['乙旧']);
    expect(store.texts('b'), ['乙旧']);
  });

  test('a kept copy that cannot be read does not stop new words', () async {
    store.kept['a/outbox'] = '[{"broken":true}]';
    open(online: false);
    expect(await box().put('1', '新'), isNull);
    expect(shown(), ['新']);
    expect(store.texts('a'), ['新']);
  });

  test('deleted or sent again before the kept ones are read: the others stay', () async {
    store.keep('a', ['旧一', '旧二']);
    final reading = store.held['a'] = Completer();
    // sent again it is asked at once
    server.answer.complete();
    open(online: false);
    final both = [box().remove('旧一'), box().retry('旧二')];
    await pumpEventQueue();
    expect(store.texts('a'), ['旧一', '旧二']);
    reading.complete();
    await Future.wait(both);
    expect(store.texts('a'), ['旧二']);
  });
}
