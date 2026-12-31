// 填字段（docs/10 §8.2）：先不存，点「保存」才走分诊的修改；没存上的写在那一项下面。
import 'dart:convert';
import 'dart:typed_data';

import 'package:cloudcraft/api/export.dart' hide Key;
import 'package:cloudcraft/core/session.dart';
import 'package:cloudcraft/core/theme.dart';
import 'package:cloudcraft/l10n/app_localizations.dart';
import 'package:cloudcraft/ui_spec/item_parts.dart';
import 'package:cupertino_ui/cupertino_ui.dart';
import 'package:dio/dio.dart';
import 'package:flutter_localizations/flutter_localizations.dart' show GlobalWidgetsLocalizations;
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';

class _Server implements HttpClientAdapter {
  final sent = <(String, Object?)>[];
  @override
  void close({bool force = false}) {}
  @override
  Future<ResponseBody> fetch(RequestOptions o, Stream<Uint8List>? s, Future<void>? c) async {
    if (o.method != 'GET') sent.add(('${o.method} ${o.path}', jsonDecode(jsonEncode(o.data))));
    return ResponseBody.fromString(
      jsonEncode({'code': 'auth.forbidden', 'message': '你没有修改的权限'}),
      403,
      headers: {
        Headers.contentTypeHeader: ['application/problem+json'],
      },
    );
  }
}

class _Auth extends AuthNotifier {
  @override
  Auth build() => Auth(
    AuthStatus.signedIn,
    me: Me.fromJson({
      'id': 'u1',
      'email': 'lin@demo.test',
      'display_name': '林某',
      'locale': 'zh-CN',
      'theme_id': null,
      'workspaces': [
        {'id': 'ws1', 'kind': 'organization', 'name': '演示团队', 'slug': 'ws1', 'unread_notifications': 0},
      ],
    }),
    workspaceId: 'ws1',
  );
}

void main() {
  final l = lookupL(const Locale('zh'));
  Future<_Server> pump(WidgetTester tester, {VoidCallback? onSaved}) async {
    final server = _Server();
    await tester.pumpWidget(
      ProviderScope(
        overrides: [
          apiProvider.overrideWithValue(CcApi(Dio(BaseOptions(baseUrl: 'http://x.test'))..httpClientAdapter = server)),
          authProvider.overrideWith(_Auth.new),
        ],
        child: CupertinoApp(
          locale: const Locale('zh'),
          localizationsDelegates: const [
            L.delegate,
            GlobalCupertinoLocalizations.delegate,
            GlobalWidgetsLocalizations.delegate,
          ],
          supportedLocales: L.supportedLocales,
          builder: (context, child) => CcTheme(dark: false, child: child!),
          home: CupertinoPageScaffold(
            child: SafeArea(
              child: FieldsPart(
                onSaved: onSaved,
                data: const {
                  'result_id': 'r1',
                  'ticket_id': 't1',
                  'items': [
                    {
                      'key': 'severity',
                      'name': '严重程度',
                      'many': false,
                      'value': 'major',
                      'text': '严重',
                      'can_change': true,
                      'options': [
                        {'value': 'major', 'text': '严重'},
                        {'value': 'minor', 'text': '一般'},
                      ],
                    },
                    {
                      'key': 'project',
                      'name': '项目',
                      'many': false,
                      'value': 'p1',
                      'text': '商城',
                      'can_change': false,
                      'why': '已经开始修了，不能换项目',
                      'options': <Object>[],
                    },
                  ],
                },
              ),
            ),
          ),
        ),
      ),
    );
    await tester.pumpAndSettle();
    return server;
  }

  testWidgets('picked is not saved until 保存; what is refused says why under the field and stays picked', (
    tester,
  ) async {
    var saved = 0;
    final server = await pump(tester, onSaved: () => saved++);
    expect(find.text('已经开始修了，不能换项目'), findsOneWidget);
    expect(find.text(l.lySave), findsNothing);
    await tester.tap(find.text('严重程度'));
    await tester.pumpAndSettle();
    await tester.tap(find.text('一般'));
    await tester.pumpAndSettle();
    expect(find.text(l.uisChangedN(1)), findsOneWidget);
    expect(server.sent, isEmpty);
    await tester.tap(find.text(l.lySave));
    await tester.pumpAndSettle();
    expect(server.sent.single.$1, contains('/tickets/t1/triage'));
    expect(jsonEncode(server.sent.single.$2), contains('minor'));
    expect(find.text('你没有修改的权限'), findsOneWidget);
    expect(find.text('一般'), findsOneWidget);
    expect(saved, 0);
    await tester.tap(find.text(l.uisDropChanges));
    await tester.pumpAndSettle();
    expect(find.text('严重'), findsOneWidget);
  });

  testWidgets('in a draft it can only be looked at', (tester) async {
    await pump(tester);
    await tester.tap(find.text('严重程度'));
    await tester.pumpAndSettle();
    expect(find.text('一般'), findsNothing);
  });
}
