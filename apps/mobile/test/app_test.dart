// Sign-in to home as one flow against a stand-in server: a wrong password shows the server's words, a good one
// lands on 「我的」 tickets grouped by what waits on whom, and an expired access token is refreshed once and
// the request replayed.
import 'dart:convert';
import 'dart:typed_data';

import 'package:cloudcraft/app.dart';
import 'package:cloudcraft/core/session.dart';
import 'package:cloudcraft/l10n/app_localizations.dart';
import 'package:cloudcraft/main.dart' show noRetry;
import 'package:cloudcraft/ui/widgets.dart';
import 'package:cupertino_ui/cupertino_ui.dart';
import 'package:dio/dio.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';

import 'phase.dart';

Map<String, Object?> _ticket(
  String id,
  String title, {
  String status = 'fixing',
  bool assignee = true,
  String? waiting,
  bool asking = false,
  String? help,
}) => {
  'id': id,
  'no': 'T-$id',
  'title': title,
  'status': status,
  'phase': phaseOf(status),
  'close_reason': null,
  'priority': 'p2',
  'kind': 'bug',
  'labels': <Object>[],
  'item_fields': <Object>[],
  'current_round': 1,
  'executor': 'bot',
  'reporter_name': '王敏',
  'people': 1,
  'said_by_me': false,
  'help_reason': help,
  'question_open': asking,
  'no_credit': false,
  'missing': null,
  'finished': null,
  'is_assignee': assignee,
  'waiting_on_me': waiting,
  'source': null,
  'missing_fixer': false,
  'platform_pending': false,
  'prod_rolled_back': false,
  'updated_at': DateTime.now().toUtc().toIso8601String(),
};

/// The server, as far as sign-in and the home list go.
class FakeServer implements HttpClientAdapter {
  FakeServer({this.ticketsToken = 'a1'});

  /// the access token the ticket list accepts; anything else gets a 401
  final String ticketsToken;
  final calls = <String>[];

  static const loginFailed = '邮箱或密码不对，再试一次';

  @override
  Future<ResponseBody> fetch(RequestOptions o, Stream<Uint8List>? requestStream, Future<void>? cancelFuture) async {
    final auth = o.headers['Authorization'] as String?;
    final route = '${o.method} ${o.path}';
    calls.add(route);
    final body = o.data is Map ? o.data as Map : const {};
    switch (route) {
      case 'POST /v1/auth/login':
        return body['password'] == 'right'
            ? _json(200, {'access_token': 'a1', 'expires_in': 900, 'refresh_token': 'r1'})
            : _json(401, {'code': 'auth.login_failed', 'message': loginFailed});
      case 'POST /v1/auth/refresh':
        return body['refresh_token'] == 'r1'
            ? _json(200, {'access_token': 'a2', 'expires_in': 900, 'refresh_token': 'r2'})
            : _json(401, {'code': 'auth.refresh_invalid', 'message': ''});
      case 'GET /v1/me':
        return _json(200, {
          'id': 'u1',
          'email': 'me@demo.test',
          'display_name': '小刘',
          'locale': 'zh-CN',
          'theme_id': null,
          'workspaces': [
            {'id': 'ws1', 'kind': 'personal', 'name': '我的空间', 'slug': 'me', 'unread_notifications': 2},
          ],
        });
      case 'GET /v1/workspaces/ws1/tickets':
        if (auth != 'Bearer $ticketsToken') {
          return _json(401, {'code': 'auth.token_expired', 'message': ''});
        }
        return _json(200, {
          'items': [
            _ticket('1', '合并前请看一下支付回调的改动', status: 'in_review', waiting: 'merge_review'),
            _ticket('2', '导出报表时日期错一天', status: 'fixing', asking: true),
            _ticket('3', '首页头像偶尔不显示'),
            _ticket('4', '已经修完的旧单', status: 'done'),
            _ticket('5', '别人负责的单', status: 'pending', assignee: false),
          ],
          'next_cursor': null,
          'has_more': false,
        });
    }
    return _json(404, {'code': 'http.not_found', 'message': route});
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

Future<(ProviderContainer, L)> _start(WidgetTester tester, FakeServer server) async {
  tester.view.physicalSize = const Size(390 * 3, 844 * 3);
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
      ],
      child: const CcApp(),
    ),
  );
  await tester.pump();
  await tester.pump();
  return (ProviderScope.containerOf(tester.element(find.byType(CcApp))), lookupL(const Locale('zh')));
}

Future<void> _signIn(WidgetTester tester, String password) async {
  final fields = find.byType(EditableText);
  await tester.enterText(fields.at(0), 'me@demo.test');
  await tester.enterText(fields.at(1), password);
  await tester.pump();
  await tester.tap(find.widgetWithText(CcPrimaryButton, lookupL(const Locale('zh')).authLogin));
  for (var i = 0; i < 20; i++) {
    await tester.pump(const Duration(milliseconds: 50));
  } // the first screen is the AI colleague (01 §5); the tickets are under 对话
  await _toTickets(tester);
}

Future<void> _toTickets(WidgetTester tester) async {
  final chat = find.byWidgetPredicate(
    (w) => w is Semantics && w.properties.label == lookupL(const Locale('zh')).shellDockChat,
  );
  if (chat.evaluate().isEmpty) return;
  await tester.tap(chat);
  for (var i = 0; i < 10; i++) {
    await tester.pump(const Duration(milliseconds: 50));
  }
}

void main() {
  testWidgets('a wrong password stays on the sign-in page with the server\'s message', (tester) async {
    final (app, _) = await _start(tester, FakeServer());
    await _signIn(tester, 'wrong');

    expect(app.read(authProvider).status, AuthStatus.signedOut);
    expect(find.text(FakeServer.loginFailed), findsOneWidget);
  });

  testWidgets('signing in shows my tickets grouped by what waits on whom', (tester) async {
    final server = FakeServer();
    final (app, l) = await _start(tester, server);
    await _signIn(tester, 'right');

    expect(app.read(authProvider).status, AuthStatus.signedIn);
    expect(app.read(authProvider).workspaceId, 'ws1');
    expect(find.text(l.wbGroupWaitingYou), findsWidgets);
    expect(find.text(l.wbGroupBotAsking), findsWidgets);
    expect(find.text(l.wbGroupBotFixing), findsWidgets);
    expect(find.text('合并前请看一下支付回调的改动'), findsOneWidget);
    expect(find.text('导出报表时日期错一天'), findsOneWidget);
    expect(find.text('首页头像偶尔不显示'), findsOneWidget);
    // the task doing the AI step asks its owner
    expect(find.text('T-2 · ${l.wbListTaskAsking}'), findsOneWidget);
    // done, and someone else's, are not 「我的」
    expect(find.text('已经修完的旧单'), findsNothing);
    expect(find.text('别人负责的单'), findsNothing);
  });

  // iOS plays the keyboard's spring itself and, when frames are late, may report a height far below zero
  testWidgets('a keyboard height below zero while it closes does not break signing in', (tester) async {
    final (app, l) = await _start(tester, FakeServer());
    tester.view.viewPadding = const FakeViewPadding(top: 62 * 3, bottom: 34 * 3);
    tester.view.viewInsets = const FakeViewPadding(bottom: -3674 * 3);
    // as the engine works it out: viewPadding - viewInsets
    tester.view.padding = const FakeViewPadding(top: 62 * 3, bottom: 3708 * 3);
    await tester.pump();
    expect(tester.takeException(), isNull);
    // the page keeps its height: the sign-in button stays above the home indicator
    final button = tester.getRect(find.widgetWithText(CcPrimaryButton, l.authLogin));
    expect(button.top, greaterThan(0));
    expect(button.bottom, lessThan(844 - 34));

    await _signIn(tester, 'right');
    expect(tester.takeException(), isNull);
    expect(app.read(authProvider).status, AuthStatus.signedIn);
    expect(find.byType(ErrorWidget), findsNothing);
    expect(find.text(l.wbGroupWaitingYou), findsWidgets);
  });

  testWidgets('an expired access token is refreshed once and the list loads', (tester) async {
    final server = FakeServer(ticketsToken: 'a2');
    final (app, l) = await _start(tester, server);
    await _signIn(tester, 'right');

    expect(app.read(authProvider).status, AuthStatus.signedIn);
    expect(find.text('首页头像偶尔不显示'), findsOneWidget);
    expect(find.text(l.mHomeLoadFailed), findsNothing);
    expect(server.calls.where((c) => c == 'POST /v1/auth/refresh').length, 1);
    expect(server.calls.where((c) => c == 'GET /v1/workspaces/ws1/tickets').length, 2);
  });
}
