// 用单点登录 on the phone (07 M3p), against a stand-in server and a stand-in sign-in sheet: the company's
// page is asked for with a PKCE challenge, the sheet ends at cloudcraft://sso?code=…, and the code is traded
// with the verifier whose hash was sent, into the workspace of that sign-in; refused at the company, the
// reason (with the address it names) comes back instead; a closed sheet changes nothing.
import 'dart:convert';
import 'dart:typed_data';

import 'package:cloudcraft/core/local_store.dart';
import 'package:cloudcraft/core/session.dart';
import 'package:cloudcraft/core/sso.dart';
import 'package:cloudcraft/main.dart' show noRetry;
import 'package:crypto/crypto.dart';
import 'package:dio/dio.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:sqflite_common_ffi/sqflite_ffi.dart';

const _code = 'C0de_C0de_C0de_C0de_C0de';

class _Server implements HttpClientAdapter {
  String? challenge;
  String? verifier;

  @override
  Future<ResponseBody> fetch(RequestOptions o, Stream<Uint8List>? requestStream, Future<void>? cancelFuture) async {
    final body = o.data is Map ? jsonDecode(jsonEncode(o.data)) as Map : const {};
    switch ('${o.method} ${o.path}') {
      case 'POST /v1/auth/sso/start':
        if (body['email'] != 'lin@acme.test') {
          return _json(404, {
            'code': 'sso.not_enabled',
            'message': '没有开通',
            'data': {'domain': 'other.test'},
          });
        }
        expect(body['client'], 'mobile');
        challenge = body['code_challenge'] as String;
        return _json(200, {
          'url': 'https://idp.test/authorize?state=s1',
          'provider_name': '公司统一登录',
          'expires_at': DateTime.now().add(const Duration(minutes: 10)).toUtc().toIso8601String(),
        });
      case 'POST /v1/auth/sso/exchange':
        verifier = body['code_verifier'] as String;
        final hash = base64Url.encode(sha256.convert(utf8.encode(verifier!)).bytes).replaceAll('=', '');
        if (body['code'] != _code || hash != challenge) return _json(401, {'code': 'sso.code_invalid', 'message': ''});
        return _json(200, {
          'tokens': {'access_token': 'a1', 'expires_in': 900, 'refresh_token': 'r1'},
          'workspace_id': 'ws2',
        });
      case 'GET /v1/me':
        return _json(200, {
          'id': 'u1',
          'email': 'lin@acme.test',
          'display_name': '林某',
          'locale': 'zh-CN',
          'theme_id': null,
          'workspaces': [
            for (final (id, name) in [('ws1', '我的空间'), ('ws2', '星辰研发中心')])
              {'id': id, 'kind': 'organization', 'name': name, 'slug': id, 'unread_notifications': 0},
          ],
        });
    }
    return _json(404, {'code': 'common.not_found', 'message': ''});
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

Future<ProviderContainer> _open(_Server server, List<String?> sheet) async {
  final app = ProviderContainer(
    retry: noRetry,
    overrides: [
      sessionConfigProvider.overrideWithValue(
        SessionConfig(baseUrl: 'http://cc.test', keychain: MemoryTokenStore(), adapter: server),
      ),
      localStoreProvider.overrideWithValue(LocalStore(inMemoryDatabasePath)),
      // what the sign-in sheet ends at, one answer each time it opens
      ssoBrowserProvider.overrideWithValue((_) async => sheet.removeAt(0)),
    ],
  );
  addTearDown(app.dispose);
  app.read(authProvider);
  await Future<void>.delayed(Duration.zero);
  expect(app.read(authProvider).status, AuthStatus.signedOut);
  return app;
}

void main() {
  setUpAll(() {
    sqfliteFfiInit();
    databaseFactory = databaseFactoryFfi;
  });

  test('the code from the sheet is traded with its own verifier, into the workspace of that sign-in', () async {
    final server = _Server();
    final app = await _open(server, [null, 'cloudcraft://sso?code=$_code']);
    final flow = app.read(ssoProvider);

    final a = await flow.start('lin@acme.test');
    expect(a.start.providerName, '公司统一登录');
    // closed before signing in: still signed out, the same sign-in can be opened again
    expect(await flow.open(a), isA<SsoClosed>());
    expect(app.read(authProvider).status, AuthStatus.signedOut);

    expect(await flow.open(a), isA<SsoDone>());
    final auth = app.read(authProvider);
    expect(auth.status, AuthStatus.signedIn);
    expect(auth.workspaceId, 'ws2');
    expect(server.verifier, isNotNull);
  });

  test('refused at the company or not set up: why, and still signed out', () async {
    final server = _Server();
    final app = await _open(server, ['cloudcraft://sso?error=sso.wrong_domain&email=lin%40gmail.test']);
    final flow = app.read(ssoProvider);

    await expectLater(
      flow.start('lin@other.test'),
      throwsA(isA<ApiFailure>().having((f) => f.code, 'code', 'sso.not_enabled')),
    );
    final r = await flow.open(await flow.start('lin@acme.test'));
    expect(r, isA<SsoFailed>().having((f) => f.error, 'error', 'sso.wrong_domain'));
    expect((r as SsoFailed).email, 'lin@gmail.test');
    expect(app.read(authProvider).status, AuthStatus.signedOut);
  });
}
