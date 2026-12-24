// The button under a Skill's text, by kind (skills-page.tsx EditorRail): 出卡, 搭界面 and 分诊 are published and never
// offer projects, which the server refuses for them; 编码 and 验证 are enabled in projects.
import 'dart:convert';
import 'dart:typed_data';

import 'package:cloudcraft/core/session.dart';
import 'package:cloudcraft/core/theme.dart';
import 'package:cloudcraft/l10n/app_localizations.dart';
import 'package:cloudcraft/main.dart' show noRetry;
import 'package:cloudcraft/pages/skills_page.dart';
import 'package:cloudcraft/ui/widgets.dart';
import 'package:cupertino_ui/cupertino_ui.dart';
import 'package:dio/dio.dart';
import 'package:flutter_localizations/flutter_localizations.dart' show GlobalWidgetsLocalizations;
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';

final _l = lookupL(const Locale('zh'));
const _now = '2026-12-23T08:00:00.000Z';
const _names = {'coding': '改表单', 'verify': '回归表单', 'card': '周报卡', 'layout': '搭列表页', 'triage': '分诊前端单'};

class _Server implements HttpClientAdapter {
  _Server({String status = 'draft'})
    : skills = [
        for (final MapEntry(key: kind, value: name) in _names.entries)
          {
            'id': kind,
            'skill_key': kind,
            'name': name,
            'kind': kind,
            'description': '',
            'project_id': null,
            'load_mode': 'on_demand',
            'provenance': 'manual',
            'trust_tier': 'trusted',
            'status': status,
            'default_on': false,
            'latest': {
              'id': '$kind-v',
              'version_no': 2,
              'summary': '',
              'body': '# $name',
              'token_estimate': 10,
              'note': null,
              'created_by': null,
              'created_at': _now,
            },
            'editable': true,
            'draft': null,
            'origin': null,
            'usage': <Object>[],
            'everywhere': false,
          },
      ];
  final List<Map<String, Object?>> skills;
  final drafts = <String, Map<String, Object?>>{};
  final rollouts = <String, Map<String, Object?>>{};

  Map<String, Object?> _detail(Map<String, Object?> s) => {
    ...s,
    'rev': 7,
    'versions': [s['latest']],
    'projects': <Object>[],
    'rounds': <Object>[],
    'people': <String, String>{},
  };

  @override
  Future<ResponseBody> fetch(RequestOptions o, Stream<Uint8List>? requestStream, Future<void>? cancelFuture) async {
    final body = o.data == null ? const <String, Object?>{} : jsonDecode(jsonEncode(o.data)) as Map<String, Object?>;
    if (o.method == 'POST' && o.path.startsWith('/v1/auth/')) {
      return _json(200, {'access_token': 'a1', 'expires_in': 900, 'refresh_token': 'r1'});
    }
    switch ('${o.method} ${o.path}') {
      case 'GET /v1/me':
        return _json(200, {
          'id': 'u1',
          'email': 'lin@demo.test',
          'display_name': '林某',
          'locale': 'zh-CN',
          'theme_id': null,
          'workspaces': [
            {'id': 'ws1', 'kind': 'organization', 'name': '演示团队', 'slug': 'demo', 'unread_notifications': 0},
          ],
        });
      case 'GET /v1/workspaces/ws1/skills':
        return _json(200, {
          'items': skills,
          'next_cursor': null,
          'has_more': false,
          'people': <String, String>{},
          'link_sources': <String>[],
        });
    }
    for (final s in skills) {
      final at = '/v1/workspaces/ws1/skills/${s['id']}';
      switch ('${o.method} ${o.path}') {
        case final r when r == 'GET $at':
          return _json(200, _detail(s));
        case final r when r == 'PUT $at/draft':
          drafts['${s['id']}'] = body;
          s['draft'] = {
            for (final k in ['name', 'kind', 'description', 'body']) k: body[k],
            'saved_at': _now,
            'saved_by': 'u1',
          };
          return _json(200, _detail(s));
        case final r when r == 'POST $at/rollout':
          rollouts['${s['id']}'] = body;
          s['status'] = 'active';
          if (body['publish_draft'] == true) {
            s['latest'] = {...s['latest']! as Map<String, Object?>, 'version_no': 3};
            s['draft'] = null;
          }
          return _json(200, _detail(s));
      }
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

Future<void> _settle(WidgetTester tester) async {
  for (var i = 0; i < 20; i++) {
    await tester.pump(const Duration(milliseconds: 50));
  }
}

Future<void> _pump(WidgetTester tester, _Server server, Widget page) async {
  tester.view.physicalSize = const Size(393 * 3, 1100 * 3);
  tester.view.devicePixelRatio = 3;
  addTearDown(tester.view.reset);
  final keychain = MemoryTokenStore();
  await keychain.write('r0');
  await tester.pumpWidget(
    ProviderScope(
      retry: noRetry,
      overrides: [
        sessionConfigProvider.overrideWithValue(
          SessionConfig(baseUrl: 'http://cc.test', keychain: keychain, adapter: server),
        ),
      ],
      child: CupertinoApp(
        localizationsDelegates: const [
          L.delegate,
          GlobalCupertinoLocalizations.delegate,
          GlobalWidgetsLocalizations.delegate,
        ],
        supportedLocales: L.supportedLocales,
        locale: const Locale('zh'),
        builder: (_, child) => CcTheme(dark: false, child: child!),
        home: Consumer(
          builder: (_, ref, _) =>
              ref.watch(authProvider).status == AuthStatus.signedIn ? page : const SizedBox.shrink(),
        ),
      ),
    ),
  );
  await _settle(tester);
}

Finder _button(String label) => find.widgetWithText(CcPrimaryButton, label);

void main() {
  for (final kind in ['card', 'layout', 'triage']) {
    testWidgets('$kind: published without projects, an edit goes out as the next version of its kind', (tester) async {
      final server = _Server();
      await _pump(tester, server, SkillEditPage(id: kind));
      expect(find.text(_l.mSkEnable), findsNothing);
      final how = {
        'card': _l.skRailCardHow(_names[kind]!),
        'layout': _l.skRailLayoutHow,
        'triage': _l.skRailTriageHow,
      };
      expect(find.text(how[kind]!), findsOneWidget);

      // not published yet: it goes out as the version it has
      await tester.tap(_button(_l.skRailPublish(2)));
      await _settle(tester);
      expect(server.rollouts[kind], containsPair('projects', isEmpty));
      expect(server.rollouts[kind], isNot(contains('publish_draft')));
      expect(tester.widget<CcPrimaryButton>(_button(_l.skRailPublished(2))).onPressed, isNull);

      await tester.enterText(find.byType(EditableText).last, '# 改过的正文');
      await tester.pump();
      await tester.tap(_button(_l.skRailPublish(3)));
      await _settle(tester);
      expect(server.drafts[kind], containsPair('kind', kind));
      expect(server.rollouts[kind], containsPair('publish_draft', true));
      expect(server.rollouts[kind], containsPair('projects', isEmpty));
      expect(_button(_l.skRailPublished(3)), findsOneWidget);
    });
  }

  for (final kind in ['coding', 'verify']) {
    testWidgets('$kind: enabled in projects', (tester) async {
      await _pump(tester, _Server(), SkillEditPage(id: kind));
      expect(_button(_l.mSkEnable), findsOneWidget);
      expect(find.text(_l.skRailPublish(2)), findsNothing);
    });
  }

  testWidgets('the list says which version can be used, not 未启用, for the kinds without projects', (tester) async {
    await _pump(tester, _Server(status: 'active'), const SkillsPage());
    expect(find.text(_l.skUseCard(2)), findsNWidgets(3));
    expect(find.text(_l.skUseNone), findsNWidgets(2));
  });
}
