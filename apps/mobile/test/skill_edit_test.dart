// Skills have no type (06 §16.20.1): any of them is enabled in projects or only published, from the same sheet, and
// the list says where each one is used.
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
const _names = {'fix': '改表单', 'hidden': '回归表单', 'triage': '分诊前端单', 'brief': '周报卡', 'old': '旧弹窗规范'};
const _noUse = {'projects': 0, 'stages': <String>[], 'schedules': 0, 'workflows': 0};
const _used = <String, Map<String, Object?>>{
  'fix': {'projects': 1, 'stages': <String>[], 'schedules': 0, 'workflows': 0},
  'hidden': {'projects': 2, 'stages': <String>[], 'schedules': 0, 'workflows': 1},
  'triage': {
    'projects': 0,
    'stages': ['triage'],
    'schedules': 0,
    'workflows': 0,
  },
  'brief': {'projects': 0, 'stages': <String>[], 'schedules': 2, 'workflows': 0},
};

class _Server implements HttpClientAdapter {
  _Server({String status = 'draft', String provenance = 'manual', bool editable = true})
    : skills = [
        for (final MapEntry(key: id, value: name) in _names.entries)
          {
            'id': id,
            'skill_key': id,
            'name': name,
            'description': '',
            'project_id': null,
            'load_mode': 'on_demand',
            'provenance': provenance,
            'trust_tier': 'trusted',
            'status': status,
            'default_on': false,
            'latest': {
              'id': '$id-v',
              'version_no': 2,
              'summary': '',
              'body': '# $name',
              'token_estimate': 10,
              'note': null,
              'created_by': null,
              'created_at': _now,
            },
            'editable': editable,
            'draft': null,
            'origin': null,
            'usage': [
              if (id == 'fix') {'project_id': 'p1', 'project_name': '审批', 'version_no': 2},
            ],
            'everywhere': false,
            'used_in': _used[id] ?? _noUse,
            'last_used_at': null,
            'stale': id == 'old',
          },
      ];
  final List<Map<String, Object?>> skills;
  final drafts = <String, Map<String, Object?>>{};
  final rollouts = <String, Map<String, Object?>>{};

  Map<String, Object?> _detail(Map<String, Object?> s) => {
    ...s,
    'rev': 7,
    'versions': [s['latest']],
    'projects': [
      {
        'project_id': 'p1',
        'name': '审批',
        'can_manage': true,
        'applies': s['id'] == 'fix',
        'version_id': s['id'] == 'fix' ? 'fix-v' : null,
        'version_no': s['id'] == 'fix' ? 2 : null,
        'replaces': null,
      },
    ],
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
          'stale_days': 60,
          'catalog': {'max': 30, 'over': <Object>[]},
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
            for (final k in ['name', 'description', 'body']) k: body[k],
            'saved_at': _now,
            'saved_by': 'u1',
            'lesson_ids': <String>[],
          };
          return _json(200, _detail(s));
        case final r when r == 'POST $at/rollout':
          rollouts['${s['id']}'] = body;
          s['status'] = 'active';
          if (body['publish_draft'] == true) {
            s['latest'] = {
              ...s['latest']! as Map<String, Object?>,
              'version_no': 3,
              'body': drafts['${s['id']}']!['body'],
            };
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
  testWidgets('with no project changed the sheet only publishes; an edit goes out as the next version', (tester) async {
    final server = _Server();
    await _pump(tester, server, const SkillEditPage(id: 'triage'));

    // not published yet: it goes out as the version it has
    await tester.tap(_button(_l.mSkEnable));
    await _settle(tester);
    await tester.tap(_button(_l.skRailPublish(2)));
    await _settle(tester);
    expect(server.rollouts['triage'], containsPair('projects', isEmpty));
    expect(server.rollouts['triage'], isNot(contains('publish_draft')));

    await tester.enterText(find.byType(EditableText).last, '# 改过的正文');
    await tester.pump();
    await tester.tap(_button(_l.mSkEnable));
    await _settle(tester);
    expect(server.drafts['triage'], isNot(contains('kind')));
    await tester.tap(_button(_l.skRailPublish(3)));
    await _settle(tester);
    expect(server.rollouts['triage'], containsPair('publish_draft', true));
    expect(server.rollouts['triage'], containsPair('projects', isEmpty));

    // everything is out: nothing to publish again
    await tester.tap(_button(_l.mSkEnable));
    await _settle(tester);
    expect(tester.widget<CcPrimaryButton>(_button(_l.skRailConfirmNone(3))).onPressed, isNull);
  });

  testWidgets('a project on the older version takes the draft once ticked', (tester) async {
    final server = _Server(status: 'active');
    await _pump(tester, server, const SkillEditPage(id: 'fix'));
    await tester.enterText(find.byType(EditableText).last, '# 改过的正文');
    await tester.pump();
    await tester.tap(_button(_l.mSkEnable));
    await _settle(tester);
    await tester.tap(find.text('审批'));
    await _settle(tester);
    await tester.tap(_button(_l.skRailConfirm(3, '「审批」')));
    await _settle(tester);
    expect(server.rollouts['fix'], containsPair('publish_draft', true));
    expect(server.rollouts['fix']!['projects'], [
      {'project_id': 'p1', 'enabled': true},
    ]);
  });

  testWidgets('the list says where each one is used, and which nobody used for 60 days', (tester) async {
    await _pump(tester, _Server(status: 'active'), const SkillsPage());
    expect(find.text(_l.skUseProjects('审批')), findsOneWidget);
    expect(find.text('${_l.skUseProjectsN(2)} · ${_l.skUseWorkflows(1)}'), findsOneWidget);
    expect(find.text(_l.skUseStageTriage), findsOneWidget);
    expect(find.text(_l.skUseSchedules(2)), findsOneWidget);
    expect(find.text(_l.skUseNone), findsOneWidget);
    expect(find.text(_l.skStale(60)), findsOneWidget);
  });

  testWidgets('one only others may change is not called built-in, and offers no copy', (tester) async {
    await _pump(tester, _Server(status: 'active', editable: false), const SkillEditPage(id: 'fix'));
    expect(find.text(_l.mSkReadonly(2)), findsOneWidget);
    expect(find.text(_l.skHeadBuiltin(2)), findsNothing);
    expect(_button(_l.skCopy), findsNothing);
  });

  testWidgets('a built-in one is copied to change it', (tester) async {
    await _pump(
      tester,
      _Server(status: 'active', provenance: 'official', editable: false),
      const SkillEditPage(id: 'fix'),
    );
    expect(find.text(_l.skHeadBuiltin(2)), findsOneWidget);
    expect(_button(_l.skCopy), findsOneWidget);
  });

  group('going back', () {
    Future<_Server> open(WidgetTester tester) async {
      final server = _Server();
      await _pump(
        tester,
        server,
        Builder(
          builder: (context) => CupertinoButton(
            onPressed: () =>
                Navigator.of(context).push(CupertinoPageRoute<void>(builder: (_) => const SkillEditPage(id: 'fix'))),
            child: const Text('open'),
          ),
        ),
      );
      await tester.tap(find.text('open'));
      await _settle(tester);
      return server;
    }

    Future<void> back(WidgetTester tester) async {
      await tester.tap(find.text(_l.skTitle));
      await _settle(tester);
    }

    testWidgets('with nothing changed just goes', (tester) async {
      await open(tester);
      await back(tester);
      expect(find.text(_l.mSkLeaveTitle), findsNothing);
      expect(find.byType(SkillEditPage), findsNothing);
    });

    testWidgets('with a change asks: stay, save it, or let it go', (tester) async {
      final server = await open(tester);
      Future<void> write(String body) async {
        await tester.enterText(find.byType(CupertinoTextField).last, body);
        await _settle(tester);
        await back(tester);
        expect(find.text(_l.mSkLeaveTitle), findsOneWidget);
      }

      await write('# 新的写法');
      await tester.tap(find.text(_l.mSkLeaveStay));
      await _settle(tester);
      expect(find.byType(SkillEditPage), findsOneWidget);
      expect(find.text('# 新的写法'), findsOneWidget);

      await back(tester);
      await tester.tap(find.text(_l.mSkLeaveSave));
      await _settle(tester);
      expect(server.drafts['fix'], containsPair('body', '# 新的写法'));
      expect(find.byType(SkillEditPage), findsNothing);

      await tester.tap(find.text('open'));
      await _settle(tester);
      await write('# 不要了');
      await tester.tap(find.text(_l.mSkLeaveDrop));
      await _settle(tester);
      expect(server.drafts['fix'], containsPair('body', '# 新的写法'));
      expect(find.byType(SkillEditPage), findsNothing);
    });
  });

  testWidgets('headings of the text stand out, also while an input method is at work', (tester) async {
    await _pump(tester, _Server(), const SkillEditPage(id: 'fix'));
    final field = tester.widget<CupertinoTextField>(find.byType(CupertinoTextField).last);
    field.controller!.value = const TextEditingValue(
      text: '## 复现\n1. 登录 shi\n#不是标题',
      composing: TextRange(start: 12, end: 15),
    );
    final span = field.controller!.buildTextSpan(
      context: tester.element(find.byType(CupertinoTextField).last),
      withComposing: true,
    );
    final parts = [for (final x in span.children!.cast<TextSpan>()) (x.text, x.style!.fontWeight, x.style!.decoration)];
    expect(parts, [
      ('## 复现', FontWeight.w600, null),
      ('\n1. 登录 ', null, null),
      ('shi', null, TextDecoration.underline),
      ('\n#不是标题', null, null),
    ]);
  });
}
