// 首次使用步骤器 on the phone, steps 2–3 (07 M3g), against a stand-in server that keeps what is filled in, as the
// real one does for the PC and the phone alike. Walked through once: no code source yet, repositories picked, one
// made editable, adjusted, one removed and put back, an environment, an account Bot signs in with, AI 体检; opened
// again it carries on. Then what goes wrong: refused by permission, no network, a sign-in that fails. Step 3
// skipped. A secret goes out only in the request, sealed while 数据加密 is on.
import 'dart:convert';

import 'package:cloudcraft/app.dart';
import 'package:cloudcraft/core/invite.dart';
import 'package:cloudcraft/core/session.dart';
import 'package:cloudcraft/l10n/app_localizations.dart';
import 'package:cloudcraft/main.dart' show noRetry;
import 'package:cloudcraft/ui/widgets.dart';
import 'package:cupertino_ui/cupertino_ui.dart';
import 'package:dio/dio.dart';
import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';

import 'account_test.dart' show AccountServer;

const _ws = '/v1/workspaces/ws1';
final l = lookupL(const Locale('zh'));

const _settings = {
  'default_branch': 'main',
  'package_manager': 'pnpm',
  'build_command': 'pnpm build',
  'test_command': 'pnpm test',
  'typecheck_command': null,
  'dist_dir': 'dist',
  'verify_strategy': 'browser_dist_replace',
  'asset_url_patterns': <String>[],
};

class SetupServer extends AccountServer {
  SetupServer() {
    owner = true;
  }

  var source = false;
  final repos = <Map<String, Object?>>[];
  final envs = <Map<String, Object?>>[];
  final accounts = <Map<String, Object?>>[];
  Map<String, Object?>? _removed;

  /// 「METHOD path」 answered with 403, or not at all
  final refused = <String>{};

  /// answers of a test's own, by 「METHOD path」
  final more = <String, Object>{};
  final silent = <String>{};

  /// what Bot finds when it signs in, after one look at a flow still running
  Map<String, Object?> login = {'state': 'ok', 'opened': true, 'identity': '王小明'};
  var _asked = 0;
  String? key;

  Map<String, Object?> repo(String name, {String mode = 'read_only'}) => {
    'id': 'r-$name',
    'connector_id': 'c1',
    'remote_repo_id': name,
    'path': 'frontend/$name',
    'clone_url': 'http://git.test/frontend/$name.git',
    'access_mode': mode,
    'project_id': mode == 'read_write' ? 'p1' : null,
    'settings': mode == 'read_write' ? _settings : null,
    'detected': mode == 'read_write' ? _settings : null,
    'manual_overrides': <String>[],
    'probe': {'state': mode == 'read_write' ? 'done' : 'pending', 'at': null, 'notes': <Object>[]},
    'rev': 1,
  };

  Map<Object?, Object?> body(String route) => calls.lastWhere((c) => c.$1 == route).$2;

  @override
  Future<ResponseBody> fetch(RequestOptions o, Stream<Uint8List>? requestStream, Future<void>? cancelFuture) async {
    final route = '${o.method} ${o.path}';
    final b = o.data is Map ? jsonDecode(jsonEncode(o.data)) as Map : const {};
    ResponseBody? r;
    if (silent.contains(route)) throw DioException.connectionError(requestOptions: o, reason: 'no network');
    if (refused.contains(route)) r = _json(403, {'code': 'permission.denied', 'message': '你没有管理仓库的权限'});
    if (r == null) {
      if (more[route] case final x?) r = _json(200, x);
    }
    r ??= switch (route) {
      'GET $_ws/connectors' => _list([
        if (source)
          {
            'id': 'c1',
            'plugin_id': 'any-code',
            'name': '公司代码平台',
            'category': 'code_source',
            'config': <String, Object>{},
            'credential_hint': '',
            'status': 'enabled',
            'rev': 1,
            'usage': null,
            'ticket_fields': <Object>[],
            'field_unmatched': 'fill',
          },
      ]),
      'GET $_ws/repos' => _list(repos),
      'GET $_ws/connectors/c1/remote-repos' => _list([
        for (final n in ['okr-web', 'okr-api', 'ui-kit'])
          if (n.contains('${o.queryParameters['q'] ?? ''}'))
            {
              'remote_id': n,
              'path': 'frontend/$n',
              'name': n,
              'description': null,
              'default_branch': 'main',
              'clone_url': 'http://git.test/frontend/$n.git',
            },
      ]),
      'POST $_ws/repos/batch-attach' => () {
        final added = [for (final x in b['remote_ids'] as List) repo('$x')];
        repos.addAll(added);
        return _json(201, {'items': added});
      }(),
      'GET $_ws/repos/r-okr-web/branches' => _list([
        {'name': 'dev', 'commit': 'a', 'default': false, 'protected': false},
        {'name': 'main', 'commit': 'a', 'default': true, 'protected': true},
      ]),
      'GET $_ws/projects/p1/environments' => _list(envs),
      'POST $_ws/projects/p1/environments' => () {
        envs.add({...b.cast<String, Object?>(), 'id': 'e${envs.length + 1}'});
        return _json(201, envs.last);
      }(),
      'GET $_ws/projects/p1/env-accounts' => _list(accounts),
      'POST $_ws/projects/p1/environments/e1/accounts' => () {
        accounts.add(_account(b));
        return _json(201, {'account': accounts.last, 'flow_id': 'f1'});
      }(),
      'POST $_ws/projects/p1/environments/e1/accounts/try' => _json(202, {'flow_id': 'f1'}),
      'PATCH $_ws/projects/p1/env-accounts/a1' => () {
        accounts[0] = {...accounts[0], ...b.cast<String, Object?>()}..remove('secret');
        return _json(200, {'account': accounts[0], 'flow_id': null});
      }(),
      'DELETE $_ws/projects/p1/env-accounts/a1' => () {
        accounts.clear();
        return _json(200, {'ok': true, 'event_id': 'ev2'});
      }(),
      'GET $_ws/flows/f1' => () {
        final done = ++_asked > 1;
        if (done && accounts.isNotEmpty) {
          accounts[0] = {
            ...accounts[0],
            'login': {'at': null, 'error': null, 'identity': null, 'expires_at': null, 'state': login['state']},
          };
        }
        return _json(200, {
          'id': 'f1',
          'kind': 'env_login',
          'status': done ? 'done' : 'running',
          'nodes': [
            {
              'key': 'env_login',
              'status': done ? 'done' : 'running',
              'attempt_no': 1,
              'output': done
                  ? {
                      'results': [login],
                    }
                  : null,
              'error': null,
            },
          ],
        });
      }(),
      'GET $_ws/encryption/key' => _json(200, {
        'mode': key == null ? 'platform' : 'e2e',
        'key': key == null ? null : {'id': 'k1', 'public_key': key},
      }),
      'GET $_ws/operation-logs/ev1/restore-preview' => _json(200, {'state_digest': 'd1'}),
      'POST $_ws/operation-logs/ev1/restore' => () {
        repos.add(_removed!);
        return _json(200, {'ok': true});
      }(),
      _ => null,
    };
    if (r == null && o.path.startsWith('$_ws/repos/')) {
      final i = repos.indexWhere((x) => o.path.endsWith('/${x['id']}'));
      if (o.method == 'DELETE') {
        _removed = repos.removeAt(i);
        r = _json(200, {'ok': true, 'event_id': 'ev1'});
      } else if (o.method == 'PATCH') {
        final now = repos[i];
        repos[i] = {
          ...now,
          if (b['access_mode'] != null) ...repo(o.path.split('/r-').last, mode: '${b['access_mode']}'),
          if (b['settings'] is Map) ...{
            'settings': {
              ...now['settings']! as Map<String, Object?>,
              ...(b['settings'] as Map).cast<String, Object?>(),
            },
            'manual_overrides': [...(b['settings'] as Map).keys],
          },
          if (b['reset_overrides'] is List) ...{'settings': _settings, 'manual_overrides': <String>[]},
          'rev': (now['rev']! as int) + 1,
        };
        r = _json(200, repos[i]);
      }
    }
    if (r == null) return super.fetch(o, requestStream, cancelFuture);
    calls.add((route, b));
    return r;
  }

  Map<String, Object?> _account(Map<Object?, Object?> b) => {
    'id': 'a1',
    'environment_id': 'e1',
    'role_name': b['role_name'],
    'account_name': b['account_name'],
    'credential_type': b['credential_type'],
    'data_permission': b['data_permission'],
    'hint': '',
    'login': {'state': 'unchecked', 'at': null, 'error': null, 'identity': null, 'expires_at': null},
  };

  ResponseBody _list(List<Object?> items) => _json(200, {'items': items, 'next_cursor': null, 'has_more': false});

  ResponseBody _json(int status, Object body) => ResponseBody.fromString(
    jsonEncode(body),
    status,
    headers: {
      Headers.contentTypeHeader: [Headers.jsonContentType],
    },
  );
}

Future<void> _settle(WidgetTester tester) async {
  for (var i = 0; i < 20; i++) {
    await tester.pump(const Duration(milliseconds: 50));
  }
}

/// Signs in with [kept] as the phone's keychain.
Future<void> _open(WidgetTester tester, SetupServer server, Map<String, String> kept) async {
  const keychain = MethodChannel('plugins.it_nomads.com/flutter_secure_storage');
  tester.binding.defaultBinaryMessenger.setMockMethodCallHandler(keychain, (call) async {
    final key = (call.arguments as Map)['key'] as String?;
    if (call.method == 'write') kept[key!] = (call.arguments as Map)['value'] as String;
    if (call.method == 'delete') kept.remove(key);
    return call.method == 'read' ? kept[key] : null;
  });
  addTearDown(() => tester.binding.defaultBinaryMessenger.setMockMethodCallHandler(keychain, null));
  tester.view.physicalSize = const Size(402 * 3, 1100 * 3);
  tester.view.devicePixelRatio = 3;
  tester.platformDispatcher.localesTestValue = const [Locale('zh', 'CN')];
  addTearDown(tester.view.reset);
  addTearDown(tester.platformDispatcher.clearLocalesTestValue);
  // a new one each time: the app was closed in between
  await tester.pumpWidget(const SizedBox());
  await tester.pumpWidget(
    ProviderScope(
      key: UniqueKey(),
      retry: noRetry,
      overrides: [
        sessionConfigProvider.overrideWithValue(
          SessionConfig(baseUrl: 'http://cc.test', keychain: MemoryTokenStore(), adapter: server),
        ),
        clipboardAccessProvider.overrideWithValue(
          ClipboardAccess(read: (_) async => (null, null), seen: MemorySeenInvitations()),
        ),
      ],
      child: const CcApp(),
    ),
  );
  await tester.pump();
  await tester.pump();
  await tester.enterText(find.byType(EditableText).at(0), 'me@demo.test');
  await tester.enterText(find.byType(EditableText).at(1), 'right');
  await tester.pump();
  await tester.tap(_button(l.authLogin));
  await _settle(tester);
}

Finder _button(String label) => find.widgetWithText(CcPrimaryButton, label);

/// Whether the button can be pressed.
bool _live(WidgetTester tester, String label) => tester.widget<CcPrimaryButton>(_button(label)).onPressed != null;

Future<void> _tap(WidgetTester tester, Finder f) async {
  await tester.ensureVisible(f);
  await tester.pump();
  await tester.tap(f);
  await _settle(tester);
}

/// The [i]th field of the open sheet.
Future<void> _type(WidgetTester tester, int i, String text) async {
  await tester.enterText(find.byType(EditableText).at(i), text);
  await _settle(tester);
}

void main() {
  testWidgets('steps 2 and 3 filled on the phone, and carried on after closing the app', (tester) async {
    final server = SetupServer();
    final kept = <String, String>{};
    await _open(tester, server, kept);
    expect(find.text(l.obTitle), findsOneWidget);

    // no code source yet: why it takes the computer, and after it was connected there the same page goes on
    await _tap(tester, find.text(l.obS2Name));
    expect(find.text(l.mObS1PcTitle), findsOneWidget);
    server.source = true;
    await _tap(tester, _button(l.mObS1Refresh));
    expect(find.text(l.mObS2None), findsOneWidget);
    expect(_live(tester, l.obS2Next), isFalse);

    // picked by searching; what was ticked before the search stays ticked
    await _tap(tester, find.text(l.obS2Pick));
    expect(_live(tester, l.mObPkAdd(0)), isFalse);
    await _tap(tester, find.text('ui-kit'));
    await _type(tester, 0, 'web');
    expect(find.text('ui-kit'), findsNothing);
    await _tap(tester, find.text('okr-web'));
    await _tap(tester, _button(l.mObPkAdd(2)));
    expect(server.body('POST $_ws/repos/batch-attach'), {
      'connector_id': 'c1',
      'remote_ids': ['ui-kit', 'okr-web'],
    });
    expect(find.text(l.obS2RoBadge), findsNWidgets(2));

    // 可修改: probed, its guesses shown
    await _tap(tester, find.text(l.obS2Rw).last);
    expect(server.body('PATCH $_ws/repos/r-okr-web'), {'access_mode': 'read_write', 'rev': 1});
    expect(find.text(l.obS2Probed), findsOneWidget);
    expect(find.text('pnpm build'), findsOneWidget);

    // 微调: only what changed goes out, an emptied command as null
    await _tap(tester, find.text(l.mObRepoTune));
    await _tap(tester, find.text('main').last);
    await _tap(tester, find.text('dev'));
    await _type(tester, 1, '');
    await _tap(tester, _button(l.mObSave));
    expect(server.body('PATCH $_ws/repos/r-okr-web'), {
      'settings': {'default_branch': 'dev', 'test_command': null},
      'rev': 2,
    });
    expect(find.text('dev'), findsOneWidget);

    // 移出 and 撤销
    await _tap(tester, find.text(l.mObRepoRemove).first);
    expect(find.text('ui-kit'), findsNothing);
    expect(find.text(l.mObRepoRemoved('ui-kit')), findsOneWidget);
    await tester.tap(find.text(l.mObRepoUndo));
    await _settle(tester);
    expect(server.body('POST $_ws/operation-logs/ev1/restore'), {'state_digest': 'd1'});
    expect(find.text('ui-kit'), findsOneWidget);
    expect(find.text(l.mObRepoUndo), findsNothing);

    // step 3: a wrong address is told at once
    await _tap(tester, _button(l.obS2Next));
    expect(find.text(l.mObS3None), findsOneWidget);
    await _tap(tester, _button(l.obS3Add));
    await _type(tester, 0, '测试环境');
    await _type(tester, 1, 'test.example.com');
    expect(find.text(l.mObEnvBadUrl), findsOneWidget);
    expect(_live(tester, l.obS3FSave), isFalse);
    await _type(tester, 1, 'http://test.example.com');
    await _tap(tester, _button(l.obS3FSave));
    expect(server.body('POST $_ws/projects/p1/environments'), {
      'env_code': 'test',
      'env_tier': 'test_gate',
      'name': '测试环境',
      'entry_url': 'http://test.example.com',
    });

    // an account: Bot signs in, its card says how that went
    await _tap(tester, find.text(l.obS3AccAdd));
    await _type(tester, 0, '普通员工');
    await _type(tester, 1, 'emp01');
    expect(_live(tester, l.mObAccSave), isFalse);
    await _type(tester, 2, 'pw-secret');
    await _tap(tester, _button(l.mObAccSave));
    expect(server.body('POST $_ws/projects/p1/environments/e1/accounts'), {
      'role_name': '普通员工',
      'credential_type': 'password',
      'account_name': 'emp01',
      'secret': 'pw-secret',
      'data_permission': 'read_write',
    });
    expect(find.text(l.obLoginTrying), findsOneWidget);
    await tester.pump(const Duration(seconds: 2));
    await _settle(tester);
    expect(find.text(l.obLoginOk), findsOneWidget);
    expect(find.text(l.obS3EnvOpened), findsOneWidget);
    expect(kept.values.join(), isNot(contains('pw-secret')));

    // closed here and opened again: although there are repositories by now, it carries on at AI 体检
    await _open(tester, server, kept);
    expect(find.text(l.obProgressDone(3)), findsOneWidget);
    expect(find.text(l.obS2Summary(1, 1)), findsOneWidget);
    await _tap(tester, _button(l.mObContinue(l.obS4Name)));
    expect(server.routes, contains('POST $_ws/onboarding/health-check'));
    expect(find.text('test_gate'), findsNothing);

    // 稍后再填: not asked again
    await _open(tester, server, kept);
    await _tap(tester, find.text(l.mObLater));
    await _open(tester, server, kept);
    expect(find.text(l.obTitle), findsNothing);
  });

  testWidgets('set up on the PC already: the phone does not ask', (tester) async {
    final server = SetupServer()..source = true;
    server.repos.add(server.repo('okr-web', mode: 'read_write'));
    await _open(tester, server, {});
    expect(find.text(l.obTitle), findsNothing);
  });

  testWidgets('refused or without network: why is told, what was filled in stays', (tester) async {
    final server = SetupServer()..source = true;
    final kept = {'cc.onboarding.started.ws1': '1'};
    server.repos.add(server.repo('okr-web'));
    server.refused.add('PATCH $_ws/repos/r-okr-web');
    await _open(tester, server, kept);
    await _tap(tester, find.text(l.obS2Name));

    await _tap(tester, find.text(l.obS2Rw).last);
    expect(find.text('你没有管理仓库的权限'), findsOneWidget);
    expect(find.text(l.obS2RoBadge), findsOneWidget);

    await _tap(tester, find.text(l.obS2Pick));
    await _tap(tester, find.text('okr-api'));
    server.silent.add('POST $_ws/repos/batch-attach');
    await _tap(tester, _button(l.mObPkAdd(1)));
    expect(find.text(l.mLoginServerDown), findsOneWidget);
    server.silent.clear();
    await _tap(tester, _button(l.mObPkAdd(1)));
    expect(find.text(l.mObPkTitle), findsNothing);
    expect(find.text('okr-api'), findsOneWidget);

    // nothing editable: step 3 says so, and can be skipped
    await _tap(tester, _button(l.obS2Next));
    expect(find.text(l.mObS3NoRw), findsOneWidget);
    await _tap(tester, _button(l.mObS3To2));
    expect(find.text(l.mObS2Title), findsOneWidget);
    await _tap(tester, _button(l.obS2Next));
    await _tap(tester, _button(l.mObS3Next));
    expect(server.routes, contains('POST $_ws/onboarding/health-check'));
  });

  testWidgets('an account: tried before saving, changed without its password, deleted', (tester) async {
    final server = SetupServer()..source = true;
    server.repos.add(server.repo('okr-web', mode: 'read_write'));
    server.envs.add({
      'id': 'e1',
      'env_code': 'prod',
      'env_tier': 'production',
      'name': '正式',
      'entry_url': 'https://x.test',
    });
    server.login = {'state': 'failed', 'opened': true};
    // 数据加密 on: an X25519 key (its DER prefix and 32 bytes)
    server.key = base64.encode([
      ...[0x30, 0x2a, 0x30, 0x05, 0x06, 0x03, 0x2b, 0x65, 0x6e, 0x03, 0x21, 0x00],
      ...List.filled(31, 7),
      9,
    ]);
    await _open(tester, server, {'cc.onboarding.started.ws1': '1'});
    // one that may be changed, none only to read (the arguments go by name order: ro, rw)
    expect(find.text(l.obS2Summary(0, 1)), findsOneWidget);
    await _tap(tester, find.text(l.obS3Name));

    await _tap(tester, find.text(l.obS3AccAdd));
    await _type(tester, 0, '员工');
    await _tap(tester, find.text(l.obCredCookie));
    await _type(tester, 1, 'sid=top-secret');
    await tester.tap(find.text(l.obAdTry));
    await tester.runAsync(() => Future<void>.delayed(const Duration(milliseconds: 300)));
    await _settle(tester);
    await tester.pump(const Duration(seconds: 2));
    await _settle(tester);
    expect(find.text(l.obAdTriedRefused), findsOneWidget);
    final sent = server.body('POST $_ws/projects/p1/environments/e1/accounts/try');
    // the production environment starts with looking only
    expect(sent, containsPair('data_permission', 'read_only'));
    expect(sent.containsKey('secret'), isFalse);
    expect((sent['sealed_secret']! as Map)['secret_id'], 'ws1:env_account');
    expect(jsonEncode(sent), isNot(contains('top-secret')));

    await tester.tap(_button(l.mObAccSave));
    await tester.runAsync(() => Future<void>.delayed(const Duration(milliseconds: 300)));
    await _settle(tester);
    await tester.pump(const Duration(seconds: 2));
    await _settle(tester);
    expect(find.text(l.obLoginFailed), findsOneWidget);
    expect(find.text(l.mObAccFix), findsOneWidget);

    // only what changed; the cookie, left empty, stays the old one
    await _tap(tester, find.text(l.mObAccFix));
    await _type(tester, 0, '管理员');
    await _tap(tester, _button(l.mObAccSave));
    expect(server.body('PATCH $_ws/projects/p1/env-accounts/a1'), {'role_name': '管理员'});

    await _tap(tester, find.text('管理员'));
    await _tap(tester, find.text(l.obAdDelete));
    await tester.tap(find.widgetWithText(CupertinoDialogAction, l.obAdDelete));
    await _settle(tester);
    expect(find.text('管理员'), findsNothing);
  });

  // what an empty page says (07 M3g)
  Map<String, Object?> list(List<Object?> items) => {'items': items, 'next_cursor': null, 'has_more': false};
  Finder dock(String label) => find.byWidgetPredicate((w) => w is Semantics && w.properties.label == label);

  SetupServer ready() => SetupServer()
    ..source = true
    ..repos.add({})
    ..more['GET $_ws/ai/sessions'] = list([
      {
        'id': 's1',
        'kind': 'main',
        'title': null,
        'work_item_id': null,
        'about': null,
        'turn_state': 'idle',
        'pending_cards': 0,
        'created_at': '2026-12-24T01:00:00Z',
        'updated_at': '2026-12-24T01:00:00Z',
      },
    ])
    ..more['GET $_ws/ai/sessions/s1'] = {
      'session': {
        'id': 's1',
        'kind': 'main',
        'title': null,
        'work_item_id': null,
        'about': null,
        'turn_state': 'idle',
        'pending_cards': 0,
        'created_at': '2026-12-24T01:00:00Z',
        'updated_at': '2026-12-24T01:00:00Z',
      },
      'turn': null,
      'last_end': null,
      'queued': <Object>[],
      'approvals': <Object>[],
      'items': <Object>[],
      'has_more': false,
      'head_seq': 1,
    }
    ..more['GET $_ws/releases'] = {...list([]), 'people': <String, Object>{}}
    ..more['GET $_ws/projects/p1/release-config'] = {
      'items': [
        {
          'repo_id': 'r-okr-web',
          'repo_path': 'frontend/okr-web',
          'connector_name': null,
          'main_branch': 'main',
          'test_branch': null,
          'build_command': null,
          'policies': {
            for (final k in ['test_reviewers', 'test_deployers', 'retest_policy', 'main_reviewers', 'prod_deployers'])
              k: {'type': 'anyone', 'users': null},
          },
          'config': null,
          'release_missing': true,
        },
      ],
      'stages': {'test': true, 'production': true},
      'can_manage': true,
      'locked': <String>[],
    }
    ..more['GET $_ws/intake/sources'] = {
      'items': [
        {
          'connector_id': 'c1',
          'name': '公司缺陷平台',
          'plugin_id': 'any-tickets',
          'config': <String, Object>{},
          'poll_interval_sec': 60,
          'last_run': null,
          'last_ok_at': null,
          'next_run_at': null,
          'stale': false,
          'auth_failed': false,
        },
      ],
    }
    ..more['GET $_ws/plugins'] = list([
      {
        'id': 'any-tickets',
        'name': '缺陷平台',
        'trigger_schema': {
          'type': 'object',
          'required': ['status'],
          'properties': {
            'projects': {'type': 'array', 'x-cc-widget': 'remote-projects'},
            'status': {'type': 'string'},
            'extra': {'type': 'string', 'x-cc-widget': 'query'},
          },
        },
      },
    ])
    ..more['GET $_ws/connectors/c1/triggers'] = list([
      {
        'id': 't1',
        'project_id': 'p1',
        'connector_id': 'c1',
        'mode': 'poll',
        'poll_interval_sec': 60,
        'retry_count': 3,
        'stale_after_sec': 600,
        'condition': {
          'projects': ['SP', 'OKR'],
          'status': 'AI干活',
          'extra': 'x = 1',
        },
        'query_text': '',
        'priority_mapping': {'default': 'P2', 'values': <String, String>{}},
        'env_field_mapping': {'default': null, 'values': <String, String>{}},
        'field_conditions': [
          {
            'key': 'module',
            'values': [
              {'id': 'v1', 'text': '支付'},
              {'id': '', 'text': ''},
            ],
          },
        ],
        'collect_since': '2026-12-01T00:00:00Z',
        'rev': 1,
      },
    ]);

  testWidgets('no ticket yet: each source with its conditions; without the permission only its state', (tester) async {
    for (final allowed in [true, false]) {
      final s = ready();
      s.repos[0] = s.repo('okr-web', mode: 'read_write');
      if (!allowed) s.refused.add('GET $_ws/connectors/c1/triggers');
      await _open(tester, s, {});
      await _tap(tester, dock(l.shellDockChat));
      expect(find.text('公司缺陷平台'), findsOneWidget);
      final rule = 'SP${l.ikSep}OKR${l.ikQuote('AI干活')} · ${l.ikRulesField('module', '支付${l.ikSep}${l.sfNotFilled}')}';
      expect(find.text(rule), allowed ? findsOneWidget : findsNothing);
      expect(tester.takeException(), isNull);
    }
  });

  testWidgets('no release yet: the way it goes, and the project still to set up on the computer', (tester) async {
    final s = ready();
    s.repos[0] = s.repo('okr-web', mode: 'read_write');
    await _open(tester, s, {});
    await _tap(tester, dock(l.shellDockRelease));
    expect(find.text(l.relEmptyTitle), findsOneWidget);
    expect(find.text(l.relEmptyRetest), findsOneWidget);
    expect(find.text(l.mRelTodo('OKR')), findsOneWidget);
  });

  testWidgets('a search with no result: the question waits in the AI colleague\'s input, not sent', (tester) async {
    final s = ready();
    s.repos[0] = s.repo('okr-web', mode: 'read_write');
    await _open(tester, s, {});
    await _tap(tester, dock(l.shellDockChat));
    await _type(tester, 0, '导出');
    expect(find.text(l.mHomeNoneFoot), findsOneWidget);
    final question = l.mHomeNoneAskQ('导出');
    await _tap(tester, find.text(l.mHomeNoneAsk(question)));
    expect(tester.widget<EditableText>(find.byType(EditableText)).controller.text, question);
    expect(s.calls.where((c) => c.$1.startsWith('POST') && c.$1.contains('/ai/')), isEmpty);
  });
}
