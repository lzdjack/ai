// 改东西的编号和「刚刚被改过」（docs/10 §13.2、§13.4），against a stand-in server: a save the server broke on is sent again
// under the same number; one that somebody else was faster with asks which side stays, on whatever page is open.
import 'dart:convert';
import 'dart:typed_data';

import 'package:cloudcraft/core/session.dart';
import 'package:cloudcraft/core/theme.dart';
import 'package:cloudcraft/l10n/app_localizations.dart';
import 'package:cloudcraft/pages/clash_sheet.dart';
import 'package:cupertino_ui/cupertino_ui.dart';
import 'package:dio/dio.dart';
import 'package:flutter_localizations/flutter_localizations.dart' show GlobalWidgetsLocalizations;
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';

final _l = lookupL(const Locale('zh'));

class _Server implements HttpClientAdapter {
  final answers = <(int, Object)>[];
  final keys = <Object?>[];
  final over = <Object?>[];

  @override
  Future<ResponseBody> fetch(RequestOptions o, Stream<Uint8List>? requestStream, Future<void>? cancelFuture) async {
    keys.add(o.headers['idempotency-key']);
    over.add(o.headers['x-cc-over-rev']);
    final (status, body) = answers.removeAt(0);
    return ResponseBody.fromString(
      jsonEncode(body),
      status,
      headers: {
        Headers.contentTypeHeader: [Headers.jsonContentType],
      },
    );
  }

  @override
  void close({bool force = false}) {}
}

const _changed = (
  409,
  {
    'code': 'common.rev_conflict',
    'message': '刚刚被改过',
    'data': {
      'rev': 7,
      'by': '小周',
      'at': null,
      'fields': [
        {
          'field': 'draft',
          'now': {'name': '导出规则'},
          'mine': {'name': '导出少一列怎么修'},
        },
      ],
      'names': <String, String>{},
    },
  },
);

void main() {
  testWidgets('同一处被别人改过：看两边再选；没回答的再存还是同一个编号', (tester) async {
    final server = _Server();
    final app = ProviderContainer(
      overrides: [
        sessionConfigProvider.overrideWithValue(
          SessionConfig(baseUrl: 'http://cc.test', keychain: MemoryTokenStore(), adapter: server),
        ),
      ],
    );
    addTearDown(app.dispose);
    await tester.pumpWidget(
      UncontrolledProviderScope(
        container: app,
        child: CupertinoApp(
          locale: const Locale('zh'),
          supportedLocales: L.supportedLocales,
          localizationsDelegates: const [
            L.delegate,
            GlobalCupertinoLocalizations.delegate,
            GlobalWidgetsLocalizations.delegate,
          ],
          builder: (_, child) => CcTheme(dark: false, child: Stack(children: [child!, const ClashHost()])),
          home: const SizedBox.expand(),
        ),
      ),
    );
    final dio = app.read(authProvider.notifier).dio;
    Future<Response<dynamic>> save() => dio.put<dynamic>('/v1/x', data: {'name': '导出少一列怎么修', 'rev': 6});
    Future<void> settle() async {
      for (var i = 0; i < 5; i++) {
        await tester.pump(const Duration(milliseconds: 20));
      }
    }

    // the server broke, then answered: one number for both; the next save is a new one
    server.answers.addAll([(500, <String, Object>{}), (200, <String, Object>{}), (200, <String, Object>{})]);
    final broke = expectLater(save(), throwsA(isA<DioException>()));
    await settle();
    await broke;
    for (var i = 0; i < 2; i++) {
      final ok = save();
      await settle();
      expect((await ok).statusCode, 200);
    }
    expect(server.keys[0], isNotNull);
    expect(server.keys[1], server.keys[0]);
    expect(server.keys[2], isNot(server.keys[0]));

    // 留着现在的: nothing is sent, and the page is told so
    server.answers.add(_changed);
    ApiFailure? kept;
    final first = save().then<void>((_) {}, onError: (Object e) => kept = ApiFailure.from(e));
    await settle();
    expect(find.text(_l.clashTitle), findsOne);
    expect(find.text('导出规则'), findsOne);
    expect(find.text('导出少一列怎么修'), findsOne);
    await tester.tap(find.text(_l.clashKeep));
    await settle();
    await first;
    expect(kept!.message, _l.clashKept);
    expect(find.text(_l.clashTitle), findsNothing);
    expect(server.keys.length, 4);

    // 改成我写的: saved over the version that was shown, under a new number
    server.answers.addAll([_changed, (200, <String, Object>{})]);
    final second = save();
    await settle();
    await tester.tap(find.text(_l.clashUseMine));
    await settle();
    expect((await second).statusCode, 200);
    expect(server.over.last, '7');
    expect(server.keys.last, isNot(server.keys[4]));
  });
}
