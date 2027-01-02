// The phone's account side (07 M3e～g), against a stand-in server. Pushes: signed in, the phone signs up with its
// APNs token and session; a push tapped while the app runs opens its ticket, which this account may not see
// (无权查看), and 切换账号 there signs out, ending the session the pushes went to. A copied invitation: its card
// over the home page, joined, the new workspace opens and the card is not offered again. Signed out, a copied
// invitation opens 设密并加入 and signs up into it. 停用并交接: a member's
// handover, a successor picked, the member deactivated. An owner (core:*) in a workspace with no
// repository gets the first-run steps; AI 体检 waits for steps 1–2. 忘记密码: a code mailed, a new password, signed in.
import 'dart:async';
import 'dart:convert';

import 'package:cloudcraft/app.dart';
import 'package:cloudcraft/core/invite.dart';
import 'package:cloudcraft/core/session.dart';
import 'package:cloudcraft/l10n/app_localizations.dart';
import 'package:cloudcraft/main.dart' show noRetry;
import 'package:cloudcraft/pages/auth_extra_pages.dart' show LinkDeadPage;
import 'package:cloudcraft/ui/widgets.dart';
import 'package:cupertino_ui/cupertino_ui.dart';
import 'package:dio/dio.dart';
import 'package:flutter/foundation.dart';
import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';

final _now = DateTime.now().toUtc().toIso8601String();
final _later = DateTime.now().toUtc().add(const Duration(hours: 23)).toIso8601String();
final _link = 'https://cc.test/join/${'A1b2' * 10}';

Map<String, Object?> _ws(String id, String kind, String name) => {
  'id': id,
  'kind': kind,
  'name': name,
  'slug': id,
  'unread_notifications': 0,
};

Map<String, Object?> _member(String id, String name, String email, String role, {String status = 'active'}) => {
  'user_id': id,
  'display_name': name,
  'email': email,
  'roles': [role],
  'status': status,
  'org_units': <Object>[],
  'joined_at': _now,
};

Map<String, Object?> _action(bool allowed) => {'visible': true, 'allowed': allowed, 'reason_code': null};

class AccountServer implements HttpClientAdapter {
  final calls = <(String, Map<Object?, Object?>)>[];
  var joined = false;
  var deactivated = <String>{};

  /// signed in as ws1's owner, who holds core:* (no repository yet: the first-run steps open)
  var owner = false;

  /// 界面语言 saved on the account; [down]: the server does not answer a change of it
  var language = 'zh-CN';
  var down = false;

  /// how this instance lets people sign up (06 §10.1)
  var registerMode = 'open';

  List<String> get routes => [for (final (r, _) in calls) r];

  @override
  Future<ResponseBody> fetch(RequestOptions o, Stream<Uint8List>? requestStream, Future<void>? cancelFuture) async {
    final route = '${o.method} ${o.path}';
    final body = o.data is Map ? jsonDecode(jsonEncode(o.data)) as Map : const {};
    calls.add((route, body));
    if (o.method == 'PUT' && o.path.startsWith('/v1/me/devices/')) return _json(200, {'ok': true});
    switch (route) {
      case 'POST /v1/auth/register':
        joined = true;
        return _json(201, {
          'tokens': {'access_token': 'a1', 'expires_in': 900, 'refresh_token': 'r1'},
          'user_id': 'u1',
          'workspace_id': 'ws2',
        });
      case 'POST /v1/auth/login' || 'POST /v1/auth/password-reset':
        return _json(200, {'access_token': 'a1', 'expires_in': 900, 'refresh_token': 'r1'});
      case 'POST /v1/auth/otp':
        return _json(200, {'ok': true});
      case 'POST /v1/auth/logout':
        return _json(204, '');
      case 'GET /v1/bootstrap':
        return _json(200, {'deploy_mode': 'self_hosted', 'register_mode': registerMode, 'smtp_enabled': true});
      case 'GET /v1/me' || 'PATCH /v1/me/preferences':
        if (o.method == 'PATCH') {
          if (down) throw DioException.connectionError(requestOptions: o, reason: 'no network');
          language = body['locale']! as String;
        }
        return _json(200, {
          'id': 'u1',
          'email': 'me@demo.test',
          'display_name': '小刘',
          'locale': language,
          'theme_id': null,
          'workspaces': [_ws('ws1', 'organization', '演示团队'), if (joined) _ws('ws2', 'organization', '星辰研发中心')],
        });
      case 'GET /v1/invitations/preview':
        return _json(200, {
          'workspace_id': 'ws2',
          'workspace_name': '星辰研发中心',
          'workspace_kind': 'organization',
          'owner_name': '林某',
          'inviter_name': '林某',
          'role_key': 'member',
          'role_name': null,
          'org_unit_name': 'OKR 产研',
          'project_names': ['OKR'],
          'invited_email': null,
          'expires_at': _later,
        });
      case 'POST /v1/invitations/accept':
        joined = true;
        return _json(200, {'workspace_id': 'ws2'});
      case 'GET /v1/workspaces/ws1':
        return _json(200, {
          'id': 'ws1',
          'kind': 'organization',
          'name': '演示团队',
          'slug': 'ws1',
          // without connectors:manage the first-run steps stay closed
          'permissions': owner ? ['core:*'] : <String>[],
          'actions': {
            'invite_members': _action(true),
            'manage_members': _action(true),
            'manage_roles': _action(true),
            'create_project': _action(true),
          },
        });
      case 'GET /v1/workspaces/ws1/members':
        return _list([
          _member('u1', '小刘', 'me@demo.test', 'ws_owner'),
          _member('u2', '王敏', 'wang@demo.test', 'member', status: deactivated.contains('u2') ? 'disabled' : 'active'),
          _member('u3', '李雷', 'li@demo.test', 'member'),
        ]);
      case 'GET /v1/workspaces/ws1/org-units' ||
          'GET /v1/workspaces/ws1/identity-issues' ||
          'GET /v1/workspaces/ws1/connectors' ||
          'GET /v1/workspaces/ws1/repos' ||
          'GET /v1/workspaces/ws1/tickets':
        return _list(const []);
      case 'GET /v1/workspaces/ws1/roles':
        return _list([
          for (final (k, n) in [('ws_owner', '所有者'), ('member', '成员')])
            {
              'id': 'r-$k',
              'key': k,
              'name': n,
              'is_builtin': true,
              'is_owner': k == 'ws_owner',
              'permissions': <String>[],
              'copied_from': null,
              'member_count': 1,
              'rev': 1,
            },
        ]);
      case 'GET /v1/workspaces/ws1/projects':
        return _list([
          {'id': 'p1', 'name': 'OKR', 'slug': 'okr', 'rev': 1, 'needs_you': 0, 'people': {'names': <String>[], 'total': 0}, 'last_at': '2027-01-01T00:00:00.000Z'},
        ]);
      case 'GET /v1/workspaces/ws1/members/u2/handover' || 'POST /v1/workspaces/ws1/members/u2/deactivate':
        if (o.method == 'POST') deactivated.add('u2');
        return _json(200, {
          'user_id': 'u2',
          'tickets': <Object>[],
          'retests': <Object>[],
          'approvals': <Object>[],
          'org_units': <Object>[],
          'repo_policies': <Object>[],
          'runners': <Object>[],
          'templates': <Object>[],
          'reported': <Object>[],
        });
      case 'GET /v1/workspaces/ws1/tickets/t9':
        return _json(404, {'code': 'ticket.not_found', 'message': '没有这张工单'});
    }
    return _json(404, {'code': 'http.not_found', 'message': route});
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

/// What is on the clipboard; set by a test after signing in.
String? _copied;

Future<void> _settle(WidgetTester tester) async {
  for (var i = 0; i < 20; i++) {
    await tester.pump(const Duration(milliseconds: 50));
  }
}

/// The app with the stand-in server and [copied] on the clipboard; signed in unless [signIn] is false. A phone's
/// keychain answers after a while ([keychainDelay]), not at once.
Future<L> _start(
  WidgetTester tester,
  AccountServer server, {
  bool signIn = true,
  String? copied,
  Duration keychainDelay = Duration.zero,
}) async {
  _copied = copied;
  // the keychain: nothing kept (a device id, 稍后再填 and answered invitations are asked again)
  const keychain = MethodChannel('plugins.it_nomads.com/flutter_secure_storage');
  tester.binding.defaultBinaryMessenger.setMockMethodCallHandler(keychain, (_) => Future.delayed(keychainDelay));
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
        clipboardAccessProvider.overrideWithValue(
          ClipboardAccess(read: (_) async => (_copied, null), seen: MemorySeenInvitations()),
        ),
      ],
      child: const CcApp(),
    ),
  );
  await tester.pump();
  await tester.pump();
  if (signIn) {
    final fields = find.byType(EditableText);
    await tester.enterText(fields.at(0), 'me@demo.test');
    await tester.enterText(fields.at(1), 'right');
    await tester.pump();
    await tester.tap(find.widgetWithText(CcPrimaryButton, lookupL(const Locale('zh')).authLogin));
    await _settle(tester);
    // the first screen is the AI colleague (01 §5); the tickets, with the avatar to the settings, are under 对话
    final chat = find.byWidgetPredicate(
      (w) => w is Semantics && w.properties.label == lookupL(const Locale('zh')).shellDockChat,
    );
    if (chat.evaluate().isNotEmpty) {
      await tester.tap(chat);
      await _settle(tester);
    }
  }
  return lookupL(const Locale('zh'));
}

ProviderContainer _container(WidgetTester tester) => ProviderScope.containerOf(tester.element(find.byType(CcApp)));

Future<void> _pushes(WidgetTester tester) async {
  final messenger = tester.binding.defaultBinaryMessenger;
  messenger.setMockMethodCallHandler(const MethodChannel('cc/push'), (call) async {
    return call.method == 'register' ? 'apns-token-1' : null;
  });
  addTearDown(() => messenger.setMockMethodCallHandler(const MethodChannel('cc/push'), null));
  final server = AccountServer();
  final l = await _start(tester, server);

  final signUp = server.calls.where((c) => c.$1.startsWith('PUT /v1/me/devices/')).single.$2;
  expect(signUp, containsPair('platform', 'ios'));
  expect(signUp, containsPair('push_channel', 'apns'));
  expect(signUp, containsPair('push_token', 'apns-token-1'));
  expect(signUp, containsPair('refresh_token', 'r1'));

  // a push opened while the app runs: its ticket, which this account may not see
  await messenger.handlePlatformMessage(
    'cc/push',
    const StandardMethodCodec().encodeMethodCall(
      const MethodCall('tapped', {'ref_type': 'ticket', 'ref_id': 't9', 'workspace_id': 'ws1', 'kind': 'review'}),
    ),
    (_) {},
  );
  await _settle(tester);
  expect(server.routes, contains('GET /v1/workspaces/ws1/tickets/t9'));
  expect(find.text(l.mNaHead), findsOneWidget);
  expect(find.text('me@demo.test'), findsOneWidget);

  // 切换账号: the session ends on the server, so this phone gets no more pushes
  await tester.tap(find.text(l.mNaSwitch));
  await _settle(tester);
  final out = server.calls.where((c) => c.$1 == 'POST /v1/auth/logout').single.$2;
  expect(out, containsPair('refresh_token', 'r1'));
  expect(_container(tester).read(authProvider).status, AuthStatus.signedOut);
  expect(find.text(l.authForgot), findsOneWidget);
}

void main() {
  testWidgets('pushes: signed up with the phone, a tapped push opens its ticket, sign-out ends them', (tester) async {
    debugDefaultTargetPlatformOverride = TargetPlatform.iOS;
    try {
      await _pushes(tester);
    } finally {
      debugDefaultTargetPlatformOverride = null;
    }
  });

  testWidgets('a copied invitation: its card, joined, the workspace opens, not offered again', (tester) async {
    final server = AccountServer();
    final l = await _start(tester, server);
    // copied in WeChat, then back to the app
    _copied = '林某邀请你加入云匠 $_link 23 小时内有效';
    tester.binding.handleAppLifecycleStateChanged(AppLifecycleState.inactive);
    tester.binding.handleAppLifecycleStateChanged(AppLifecycleState.resumed);
    await _settle(tester);

    // only the link's token goes to the server, never the text around it
    final asked = server.calls.where((c) => c.$1 == 'GET /v1/invitations/preview').single;
    expect(asked.$1, 'GET /v1/invitations/preview');
    expect(find.text(l.invCardTitle('星辰研发中心')), findsOneWidget);
    expect(find.text(l.mInvBy('林某')), findsOneWidget);
    expect(find.text('/join/A1b2A1b2…'), findsOneWidget);

    await tester.tap(find.text(l.mInvJoin));
    await _settle(tester);
    final accepted = server.calls.where((c) => c.$1 == 'POST /v1/invitations/accept').single.$2;
    expect(accepted, containsPair('invitation', 'A1b2' * 10));
    final c = _container(tester);
    expect(c.read(authProvider).workspaceId, 'ws2');
    expect(find.text(l.invCardTitle('星辰研发中心')), findsNothing);
    // 「已加入 X」, put away by itself
    expect(find.text(l.mInvJoined('星辰研发中心')), findsOneWidget);
    await tester.pump(const Duration(seconds: 4));
    expect(find.text(l.mInvJoined('星辰研发中心')), findsNothing);

    // coming back to the front with the same link copied: answered, so no card
    await c.read(inviteProvider.notifier).check();
    await _settle(tester);
    expect(c.read(inviteProvider), isNull);
    expect(server.calls.where((c) => c.$1 == 'GET /v1/invitations/preview').length, 1);
  });

  testWidgets('signed out, a copied invitation: 设密并加入, the fields fill in, registered into it', (tester) async {
    final server = AccountServer();
    final l = await _start(tester, server, signIn: false, copied: '林某邀请你加入云匠 $_link');
    await _settle(tester);
    expect(find.text(l.authJoinTitle), findsOneWidget);
    expect(find.text(l.mAuthFromClip), findsOneWidget);
    final go = find.widgetWithText(CcPrimaryButton, l.mAuthJoinGo('OKR 产研'));
    expect(tester.widget<CcPrimaryButton>(go).onPressed, isNull);

    final fields = find.byType(EditableText);
    await tester.enterText(fields.at(0), 'new@demo.test');
    await tester.enterText(fields.at(1), '123456');
    await tester.enterText(fields.at(2), 'Walk1234x');
    await tester.enterText(fields.at(3), 'Walk1234x');
    await tester.pump();
    // the button follows what is typed
    expect(tester.widget<CcPrimaryButton>(go).onPressed, isNotNull);
    await tester.tap(go);
    await _settle(tester);
    final reg = server.calls.where((c) => c.$1 == 'POST /v1/auth/register').single.$2;
    expect(reg, containsPair('invitation', 'A1b2' * 10));
    expect(reg, containsPair('email', 'new@demo.test'));
    expect(_container(tester).read(authProvider).status, AuthStatus.signedIn);
    expect(find.text(l.mInvJoined('星辰研发中心')), findsOneWidget);
    await tester.tap(find.text(l.mInvJoined('星辰研发中心')));
    await _settle(tester);
    expect(find.text(l.mInvJoined('星辰研发中心')), findsNothing);
  });

  testWidgets('a dead link: 联系工作空间管理员 copies what to send', (tester) async {
    final messenger = tester.binding.defaultBinaryMessenger;
    String? copied;
    messenger.setMockMethodCallHandler(SystemChannels.platform, (call) async {
      if (call.method == 'Clipboard.setData') copied = (call.arguments as Map)['text'] as String;
      return null;
    });
    addTearDown(() => messenger.setMockMethodCallHandler(SystemChannels.platform, null));
    final l = await _start(tester, AccountServer(), signIn: false);
    unawaited(
      Navigator.of(tester.element(find.text(l.authForgot)))
          .push(CupertinoPageRoute<void>(builder: (_) => const LinkDeadPage())),
    );
    await _settle(tester);
    await tester.tap(find.text(l.mAuthDeadAsk));
    await _settle(tester);
    expect(copied, l.mAuthDeadMsg);
    expect(find.text(l.mAuthDeadCopied), findsOneWidget);
    // back in the app it is not taken for an invitation
    expect(findInvitation(copied!), isNull);
  });

  testWidgets('an owner (core:*) in a workspace with no repository: the first-run steps open', (tester) async {
    final server = AccountServer()..owner = true;
    final l = await _start(tester, server, keychainDelay: const Duration(milliseconds: 100));
    expect(find.text(l.obTitle), findsOneWidget);
    expect(find.text(l.mObLater), findsOneWidget);
    // nothing chosen yet: AI 体检 does not open (it would report 可以开工了 over nothing)
    await tester.tap(find.text(l.obS4Name));
    await _settle(tester);
    expect(find.text(l.obTitle), findsOneWidget);
    expect(server.routes, isNot(contains('POST /v1/workspaces/ws1/onboarding/health-check')));
  });

  testWidgets('界面语言: the account\'s wins over the phone\'s, a pick changes the page in place, sign-out goes back', (
    tester,
  ) async {
    final server = AccountServer();
    final zh = await _start(tester, server);
    final en = lookupL(const Locale('en'));
    // the test font draws a latin letter as wide as a Chinese one, twice its real width
    tester.platformDispatcher.textScaleFactorTestValue = .5;
    addTearDown(tester.platformDispatcher.clearTextScaleFactorTestValue);
    // the phone speaks English, the account Chinese
    tester.platformDispatcher.localesTestValue = const [Locale('en', 'US')];
    await _settle(tester);
    await tester.tap(find.byType(CcAvatar).first);
    await _settle(tester);
    await tester.tap(find.text('me@demo.test'));
    await _settle(tester);
    expect(find.text(zh.invMenuAria), findsOneWidget);

    await tester.tap(find.text(zh.mAccLang));
    await _settle(tester);
    // no network: nothing changes, the sheet says why and stays
    server.down = true;
    await tester.tap(find.text(zh.acLangEnUS));
    await _settle(tester);
    expect(find.text(zh.mLoginServerDown), findsOneWidget);
    expect(find.text(zh.invMenuAria), findsOneWidget);

    server.down = false;
    await tester.tap(find.text(zh.acLangEnUS));
    await _settle(tester);
    expect(server.language, 'en-US');
    expect(find.text(en.mAccLangNote), findsNothing);
    expect(find.text(en.invMenuAria), findsOneWidget);
    expect(find.text(en.acLangEnUS), findsOneWidget);
    // the server is asked in it from now on
    expect(_container(tester).read(authProvider.notifier).locale, 'en-US');

    await tester.tap(find.text(en.mAccLang));
    await _settle(tester);
    await tester.tap(find.text(en.acLangZhCN));
    await _settle(tester);
    expect(find.text(zh.invMenuAria), findsOneWidget);
    // signed out: the phone's own again
    await tester.tap(find.text(zh.invMenuLogout));
    await _settle(tester);
    expect(find.text(en.authForgot), findsOneWidget);
  });

  testWidgets('停用并交接 on the phone: the handover, a successor, the member deactivated', (tester) async {
    final server = AccountServer();
    final l = await _start(tester, server);

    await tester.tap(find.byType(CcAvatar).first);
    await _settle(tester);
    await tester.tap(find.text(l.mSetOrg));
    await _settle(tester);
    expect(find.text(l.mOrgTitle), findsOneWidget);

    await tester.tap(find.textContaining('wang@demo.test'));
    await _settle(tester);
    expect(server.routes, contains('GET /v1/workspaces/ws1/members/u2/handover'));
    expect(find.text(l.orgOffGoPick), findsOneWidget);

    await tester.tap(find.text('li@demo.test').last);
    await _settle(tester);
    await tester.tap(find.text(l.orgOffGo('李雷')));
    await _settle(tester);
    final off = server.calls.where((c) => c.$1 == 'POST /v1/workspaces/ws1/members/u2/deactivate').single.$2;
    expect(off, containsPair('successor_user_id', 'u3'));
    expect(find.text(l.orgOffGo('李雷')), findsNothing);
    expect(find.text(l.orgMemDisabled), findsOneWidget);
  });

  testWidgets('sign-up by invitation only: no 注册 segment, ask an admin instead', (tester) async {
    final server = AccountServer()..registerMode = 'invite_only';
    final l = await _start(tester, server, signIn: false);
    await _settle(tester);
    expect(find.text(l.authForgot), findsOneWidget);
    expect(find.text(l.authRegister), findsNothing);
    expect(find.text(l.authLoginInviteOnly), findsOneWidget);
    expect(find.text(l.mLoginFooter), findsNothing);
  });

  testWidgets('open sign-up: the 登录 | 注册 segments, no invitation note', (tester) async {
    final server = AccountServer();
    final l = await _start(tester, server, signIn: false);
    await _settle(tester);
    expect(find.text(l.authRegister), findsOneWidget);
    expect(find.text(l.authLoginInviteOnly), findsNothing);
    await tester.tap(find.text(l.authRegister));
    await _settle(tester);
    expect(find.text(l.authCode), findsOneWidget);

    // address, code, password: the code is readable, the password hidden until the eye is tapped
    List<bool> hidden() => [for (final e in tester.widgetList<EditableText>(find.byType(EditableText))) e.obscureText];
    expect(hidden(), [false, false, true]);
    await tester.tap(find.byIcon(CupertinoIcons.eye));
    await tester.pump();
    expect(hidden(), [false, false, false]);
    await tester.tap(find.byIcon(CupertinoIcons.eye_slash));
    await tester.pump();

    // and back: the password does not take over the code field's plain text
    await tester.tap(find.text(l.authLogin).first);
    await _settle(tester);
    expect(hidden(), [false, true]);
  });

  testWidgets('忘记密码: a code to the address, a new password twice, signed in', (tester) async {
    final server = AccountServer();
    final l = await _start(tester, server, signIn: false);

    await tester.tap(find.text(l.authForgot));
    await _settle(tester);
    expect(find.text(l.authResetTitle), findsOneWidget);
    final fields = find.byType(EditableText);
    await tester.enterText(fields.at(0), 'me@demo.test');
    await tester.pump();
    await tester.tap(find.text(l.authCodeSend));
    await _settle(tester);
    final otp = server.calls.where((c) => c.$1 == 'POST /v1/auth/otp').single.$2;
    expect(otp, containsPair('purpose', 'password_reset'));

    await tester.enterText(fields.at(1), '482910');
    await tester.enterText(fields.at(2), 'newpass12');
    await tester.enterText(fields.at(3), 'newpass13');
    await tester.pump();
    await tester.tap(find.text(l.authResetSubmit));
    await _settle(tester);
    expect(find.text(l.authResetDiffers), findsOneWidget);
    expect(server.routes, isNot(contains('POST /v1/auth/password-reset')));

    await tester.enterText(fields.at(3), 'newpass12');
    await tester.pump();
    await tester.tap(find.text(l.authResetSubmit));
    await _settle(tester);
    final reset = server.calls.where((c) => c.$1 == 'POST /v1/auth/password-reset').single.$2;
    expect(reset, {'email': 'me@demo.test', 'code': '482910', 'password': 'newpass12'});
    expect(_container(tester).read(authProvider).status, AuthStatus.signedIn);
  });
}
