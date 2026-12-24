// Pages that read several things at once, `(a, b).wait`: when one request is refused, what the page has to show
// is the server's own words, not the program's error about waiting for several requests.
import 'dart:convert';
import 'dart:typed_data';

import 'package:cloudcraft/core/ai_colleague.dart';
import 'package:cloudcraft/core/onboarding.dart';
import 'package:cloudcraft/core/org.dart';
import 'package:cloudcraft/core/session.dart';
import 'package:cloudcraft/main.dart' show noRetry;
import 'package:dio/dio.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_riverpod/misc.dart' show ProviderListenable;
import 'package:flutter_test/flutter_test.dart';

import 'app_test.dart' show FakeServer;

const _said = '你在这个空间里没有查看权限';

/// Every list is empty, except that the paths in [refused] answer 403 with [_said].
class RefusingServer extends FakeServer {
  RefusingServer(this.refused);
  final Set<String> refused;

  @override
  Future<ResponseBody> fetch(RequestOptions o, Stream<Uint8List>? requestStream, Future<void>? cancelFuture) async {
    const base = '/v1/workspaces/ws1';
    if (!o.path.startsWith(base)) return super.fetch(o, requestStream, cancelFuture);
    return refused.contains(o.path.substring(base.length))
        ? _json(403, {'code': 'permission.denied', 'message': _said})
        : _json(200, {
            'items': const <Object>[],
            'next_cursor': null,
            'has_more': false,
            'can_approve': false,
            'keeps': 30,
          });
  }

  ResponseBody _json(int status, Object body) => ResponseBody.fromString(
    jsonEncode(body),
    status,
    headers: {
      Headers.contentTypeHeader: [Headers.jsonContentType],
    },
  );
}

/// What [provider] fails with for someone signed in, when the server refuses [refused].
Future<Object?> _failure<T>(ProviderListenable<AsyncValue<T>> provider, Set<String> refused) async {
  final app = ProviderContainer(
    retry: noRetry,
    overrides: [
      sessionConfigProvider.overrideWithValue(
        SessionConfig(baseUrl: 'http://cc.test', keychain: MemoryTokenStore(), adapter: RefusingServer(refused)),
      ),
    ],
  );
  addTearDown(app.dispose);
  await app.read(authProvider.notifier).login('me@demo.test', 'right', remember: false);
  final sub = app.listen(provider, (_, _) {});
  for (var i = 0; i < 100 && sub.read().isLoading; i++) {
    await Future<void>.delayed(const Duration(milliseconds: 10));
  }
  return sub.read().error;
}

Future<int> _no(String message) => Future.error(ApiFailure('x', message));

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();

  final refusedWith = isA<ApiFailure>()
      .having((f) => f.message, 'message', _said)
      .having((f) => f.code, 'code', 'permission.denied');

  test('记忆与规则: the memories or the rules are refused', () async {
    expect(await _failure(aiMemoryBookProvider, {'/ai/memories'}), refusedWith);
    expect(await _failure(aiMemoryBookProvider, {'/ai/constraints'}), refusedWith);
  });

  test('组织与成员: the last of its seven requests is refused', () async {
    expect(await _failure(orgProvider, {''}), refusedWith);
  });

  test('首次使用步骤器: the connectors, the repositories or the projects are refused', () async {
    expect(await _failure(onboardingProvider, {'/connectors'}), refusedWith);
    expect(await _failure(onboardingProvider, {'/repos'}), refusedWith);
    expect(await _failure(onboardingProvider, {'/projects'}), refusedWith);
  });

  test('two to nine requests, or a list of them: the first refused one is told', () async {
    final ok = Future.value(1);
    final waits = <Future<Object?> Function()>[
      () => (ok, _no('二')).wait,
      () => (ok, ok, _no('三')).wait,
      () => (ok, ok, ok, _no('四')).wait,
      () => (ok, ok, ok, ok, _no('五')).wait,
      () => (ok, ok, ok, ok, ok, _no('六')).wait,
      () => (ok, ok, ok, ok, ok, ok, _no('七')).wait,
      () => (ok, ok, ok, ok, ok, ok, ok, _no('八')).wait,
      () => (ok, ok, ok, ok, ok, ok, ok, ok, _no('九')).wait,
      () => [ok, _no('列表')].wait,
      () => (ok, _no('先'), _no('后')).wait,
    ];
    final told = [
      for (final w in waits) await w().then<String>((_) => '', onError: (Object e) => ApiFailure.from(e).message),
    ];
    expect(told, ['二', '三', '四', '五', '六', '七', '八', '九', '列表', '先']);
  });
}
