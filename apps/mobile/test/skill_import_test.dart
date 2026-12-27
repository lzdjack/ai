// 导入 Skill on the phone (01 §13.2b), against a stand-in server and a stand-in file browser: a file's name, purpose and
// masked secrets are read out, it becomes a draft that the list shows; a text like a Skill already there can become its
// next version, a name already taken or a lost connection keeps what was filled in; a file that cannot be read says
// why; a file link is read by its connector; without the right nothing can be filled in.
import 'dart:convert';
import 'dart:typed_data';

import 'package:cloudcraft/core/secret_mask.dart';
import 'package:cloudcraft/core/session.dart';
import 'package:cloudcraft/core/skill_import.dart';
import 'package:cloudcraft/core/theme.dart';
import 'package:cloudcraft/l10n/app_localizations.dart';
import 'package:cloudcraft/main.dart' show noRetry;
import 'package:cloudcraft/pages/skill_import_page.dart';
import 'package:cloudcraft/pages/skills_page.dart';
import 'package:cloudcraft/ui/page_parts.dart';
import 'package:cloudcraft/ui/widgets.dart';
import 'package:cupertino_ui/cupertino_ui.dart';
import 'package:dio/dio.dart';
import 'package:flutter_localizations/flutter_localizations.dart' show GlobalWidgetsLocalizations;
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';

final _l = lookupL(const Locale('zh'));
final _now = DateTime.now().toUtc().toIso8601String();

const _formBody = '# 复用表单组件\n表单优先用现成组件。\n1. 先在组件库里找，没有再新写。\n2. 新写的要补用法说明。';
const _file = '# 接口错误处理\n调接口的页面都按这份来。\n\n## 规则\n1. 失败要给提示。\n2. 测试账号 test01 / Abc123\n3. 不吞掉报错。';

class _Server implements HttpClientAdapter {
  _Server({this.may = true, this.sources = const ['GitLab']});
  final bool may;
  final List<String> sources;
  bool offline = false;
  Map<String, Object?>? created;
  Map<String, Object?>? saved;
  final skills = <Map<String, Object?>>[_skill('s1', '复用表单组件', _formBody, versionNo: 3, status: 'active')];

  static Map<String, Object?> _skill(
    String id,
    String name,
    String body, {
    String description = '写表单时用',
    required int versionNo,
    required String status,
  }) => {
    'id': id,
    'skill_key': id,
    'name': name,
    'description': description,
    'project_id': null,
    'load_mode': 'on_demand',
    'provenance': 'manual',
    'trust_tier': 'trusted',
    'status': status,
    'default_on': false,
    'latest': {
      'id': '$id-v',
      'version_no': versionNo,
      'summary': '',
      'body': body,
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
    'used_in': {'projects': 0, 'stages': <String>[], 'schedules': 0, 'workflows': 0},
    'last_used_at': null,
    'stale': false,
  };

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
    if (offline) throw DioException.connectionError(requestOptions: o, reason: 'down');
    final body = o.data == null ? const <String, Object?>{} : jsonDecode(jsonEncode(o.data)) as Map<String, Object?>;
    final p = o.path;
    if (o.method == 'POST' && p.startsWith('/v1/auth/')) {
      return _json(200, {'access_token': 'a1', 'expires_in': 900, 'refresh_token': 'r1'});
    }
    switch ('${o.method} $p') {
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
      case 'GET /v1/workspaces/ws1':
        return _json(200, {
          'id': 'ws1',
          'kind': 'organization',
          'name': '演示团队',
          'slug': 'demo',
          'permissions': [if (may) 'core:projects:manage'],
          'actions': {
            for (final a in ['invite_members', 'manage_members', 'manage_roles', 'create_project'])
              a: {'visible': true, 'allowed': false, 'reason_code': null},
          },
        });
      case 'GET /v1/workspaces/ws1/skills':
        return _json(200, {
          'items': skills,
          'next_cursor': null,
          'has_more': false,
          'people': <String, String>{},
          'link_sources': sources,
          'stale_days': 60,
          'catalog': {'max': 30, 'over': <Object>[]},
        });
      case 'POST /v1/workspaces/ws1/skills/read-link':
        if (!'${body['url']}'.contains('/form.md')) {
          return _json(404, {'code': 'skill.link_not_found', 'message': '没找到这个文件'});
        }
        return _json(200, {'file_name': 'form.md', 'path': 'docs/form.md', 'text': _formBody});
      case 'POST /v1/workspaces/ws1/skills':
        if (skills.any((s) => s['name'] == body['name'])) {
          return _json(409, {'code': 'skill.key_taken', 'message': '已经有同名的 Skill 了'});
        }
        created = body;
        skills.add(
          _skill(
            's2',
            '${body['name']}',
            '${body['body']}',
            description: '${body['description']}',
            versionNo: 1,
            status: 'draft',
          ),
        );
        return _json(201, _detail(skills.last));
      case 'PUT /v1/workspaces/ws1/skills/s1/draft':
        saved = body;
        skills.first['draft'] = {
          'name': body['name'],
          'description': body['description'],
          'body': body['body'],
          'saved_at': _now,
          'saved_by': 'u1',
          'lesson_ids': <String>[],
        };
        return _json(200, _detail(skills.first));
    }
    for (final s in skills) {
      if (o.method == 'GET' && p == '/v1/workspaces/ws1/skills/${s['id']}') return _json(200, _detail(s));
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

PickedFile _picked(String name, String text, {int? size}) {
  final bytes = utf8.encode(text);
  return (name: name, size: size ?? bytes.length, read: () async => bytes);
}

/// The Skills page of someone signed in, with 导入 tapped. [files] is what the file browser gives, one each time.
Future<void> _open(WidgetTester tester, _Server server, [List<PickedFile?> files = const []]) async {
  tester.view.physicalSize = const Size(393 * 3, 1100 * 3);
  tester.view.devicePixelRatio = 3;
  addTearDown(tester.view.reset);
  final keychain = MemoryTokenStore();
  await keychain.write('r0');
  final left = [...files];
  await tester.pumpWidget(
    ProviderScope(
      retry: noRetry,
      overrides: [
        sessionConfigProvider.overrideWithValue(
          SessionConfig(baseUrl: 'http://cc.test', keychain: keychain, adapter: server),
        ),
        skillFilePickerProvider.overrideWithValue(() async => left.removeAt(0)),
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
              ref.watch(authProvider).status == AuthStatus.signedIn ? const SkillsPage() : const SizedBox.shrink(),
        ),
      ),
    ),
  );
  await _settle(tester);
  await tester.tap(find.byIcon(CupertinoIcons.arrow_down_to_line));
  await _settle(tester);
  expect(find.byType(SkillImportPage), findsOneWidget);
}

Future<void> _tap(WidgetTester tester, Finder f) async {
  await tester.tap(f);
  await _settle(tester);
}

Finder get _go => find.widgetWithText(CcPrimaryButton, _l.skImpGo);
bool _ready(WidgetTester tester) => tester.widget<CcPrimaryButton>(_go).onPressed != null;
String _said(WidgetTester tester, String placeholder) => tester
    .widget<SkillField>(find.byWidgetPredicate((w) => w is SkillField && w.placeholder == placeholder))
    .controller
    .text;

void main() {
  testWidgets('a file: name and purpose read out, the password masked, a draft the list shows', (tester) async {
    final server = _Server();
    await _open(tester, server, [_picked('接口规范.MD', _file)]);
    expect(_ready(tester), isFalse);

    await _tap(tester, find.text(_l.mSkImpPick));
    expect(find.text('${utf8.encode(_file).length} B · 7 行 · 点这里换一个'), findsOneWidget);
    expect(_said(tester, _l.skFNamePh), '接口错误处理');
    expect(_said(tester, _l.skFDescPh), '调接口的页面都按这份来。');
    expect(find.text(_l.skImpMasked('6', secretMask)), findsOneWidget);
    expect(find.textContaining('Abc123'), findsNothing);
    // the first lines, and all of them when asked
    expect(find.text('3. 不吞掉报错。'), findsNothing);
    await _tap(tester, find.text(_l.mSkImpMore));
    expect(find.text('3. 不吞掉报错。'), findsOneWidget);

    await _tap(tester, _go);
    expect(server.created, containsPair('name', '接口错误处理'));
    expect(server.created, isNot(contains('kind')));
    expect(server.created, containsPair('draft', true));
    expect(server.created!['body'], _file.replaceAll('Abc123', secretMask));
    expect(server.created!['origin'], {'via': 'file', 'file_name': '接口规范.MD'});

    // its editor took the import page's place; back is the list, with the draft in it
    expect(find.byType(SkillImportPage), findsNothing);
    expect(find.byType(SkillEditPage), findsOneWidget);
    Navigator.of(tester.element(find.byType(SkillEditPage))).pop();
    await _settle(tester);
    expect(find.text('接口错误处理'), findsOneWidget);
    expect(find.text(_l.skUseNone), findsNWidgets(2));
  });

  testWidgets('a link: not found says so, a text like one already there becomes its next version', (tester) async {
    final server = _Server();
    await _open(tester, server);
    await _tap(tester, find.text(_l.mSkImpLink('GitLab')));
    final url = find.byType(EditableText).first;
    await tester.enterText(url, 'https://gitlab.test/a/-/blob/main/none.md');
    await tester.pump();
    await _tap(tester, find.text(_l.skImpLinkRead));
    expect(find.text('没找到这个文件'), findsOneWidget);
    expect(_ready(tester), isFalse);

    await tester.enterText(url, 'https://gitlab.test/a/-/blob/main/form.md');
    await tester.pump();
    await _tap(tester, find.text(_l.skImpLinkRead));
    expect(find.text('没找到这个文件'), findsNothing);
    expect(find.text('docs/form.md · 4 行'), findsOneWidget);
    expect(find.text(_l.skImpSimilar('复用表单组件')), findsOneWidget);
    await _tap(tester, find.text(_l.skImpAsVersion(4)));
    await _tap(tester, _go);
    // it keeps its own name, and is saved over the revision just read
    expect(server.created, isNull);
    expect(server.saved, containsPair('name', '复用表单组件'));
    expect(server.saved, containsPair('rev', 7));
    expect(server.saved, containsPair('body', _formBody));
    expect(find.byType(SkillEditPage), findsOneWidget);
  });

  testWidgets('a taken name and a lost connection: why, with everything still filled in', (tester) async {
    final server = _Server(sources: const []);
    await _open(tester, server);
    // no code source connected: no links
    expect(tester.widgetList(find.text(_l.mSkImpLinkAny)), isEmpty);
    await _tap(tester, find.text(_l.skImpPaste));
    await tester.enterText(find.byType(EditableText).first, '# 复用表单组件\n另一套完全不同的说明文字。');
    await _settle(tester);
    await _tap(tester, _go);
    expect(find.text('已经有同名的 Skill 了'), findsOneWidget);

    await tester.enterText(find.byType(EditableText).at(1), '表单说明');
    server.offline = true;
    await _tap(tester, _go);
    expect(find.text(_l.mLoginServerDown), findsOneWidget);
    expect(_said(tester, _l.skFNamePh), '表单说明');

    server.offline = false;
    await _tap(tester, _go);
    expect(server.created, containsPair('name', '表单说明'));
    expect(server.created!['origin'], {'via': 'paste'});
    expect(find.byType(SkillEditPage), findsOneWidget);
  });

  testWidgets('a file that cannot be imported says why; closing the file browser changes nothing', (tester) async {
    await _open(tester, _Server(), [
      _picked('规范.docx', 'x'),
      _picked('空.txt', ' \n'),
      _picked('大.md', 'x', size: skillBodyChars * 4 + 1),
      _picked('长.md', 'x' * (skillBodyChars + 1)),
      (name: '乱码.txt', size: 2, read: () async => Uint8List.fromList([0xff, 0xfe])),
      null,
    ]);
    final box = find.byIcon(CupertinoIcons.doc);
    for (final why in [
      _l.skImpBadFile,
      _l.errorSkillLinkEmpty,
      _l.errorSkillLinkTooBig(skillBodyChars),
      _l.errorSkillLinkTooBig(skillBodyChars),
      _l.mSkImpUnreadable,
      _l.mSkImpUnreadable,
    ]) {
      await _tap(tester, box);
      expect(find.text(why), findsOneWidget);
      expect(_ready(tester), isFalse);
    }
  });

  testWidgets('without the right: said at once, nothing to fill in', (tester) async {
    await _open(tester, _Server(may: false));
    expect(find.widgetWithText(CcNotice, _l.mSkImpNoPerm), findsOneWidget);
    expect(_go, findsNothing);
    expect(find.text(_l.skImpPaste), findsNothing);
  });
}
