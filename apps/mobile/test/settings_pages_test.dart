// 手机「设置」里只看的四页（定稿图 `移动端-设置-来源采集和连接器`、`移动端-设置-项目和全局AI`）：从设置点进去看到的状态，
// 「立即采集」只给能管连接器的人、采完重读，没读到时能再读一次。
import 'dart:convert';
import 'dart:typed_data';

import 'package:cloudcraft/api/export.dart' hide Key;
import 'package:cloudcraft/core/session.dart';
import 'package:cloudcraft/core/theme.dart';
import 'package:cloudcraft/l10n/app_localizations.dart';
import 'package:cloudcraft/pages/settings_page.dart';
import 'package:cupertino_ui/cupertino_ui.dart';
import 'package:dio/dio.dart';
import 'package:flutter_localizations/flutter_localizations.dart' show GlobalWidgetsLocalizations;
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';

const _ws = '/v1/workspaces/ws1';

String _before(int minutes) => DateTime.now().toUtc().subtract(Duration(minutes: minutes)).toIso8601String();

Map<String, Object?> _page(List<Object?> items) => {'items': items, 'next_cursor': null, 'has_more': false};

class _Server implements HttpClientAdapter {
  var permissions = ['core:tickets:view', 'core:projects:manage', 'core:connectors:manage'];
  var broken = true;
  var projectsDown = false;
  var collected = 0;

  Map<String, Object?> _connector(String id, String category, String name, String host, {bool bad = false}) => {
    'id': id,
    'plugin_id': 'p-$id',
    'name': name,
    'category': category,
    'config': {'base_url': 'https://$host'},
    'credential_hint': '••••7f2c',
    'status': 'enabled',
    'rev': 1,
    'usage': {'projects': 3, 'repos': 6, 'release_configs': 0, 'triggers': 2},
    'auth_failed': bad,
    'ticket_fields': <Object>[],
    'field_unmatched': 'queue',
  };

  Object? _answer(String route) => switch (route) {
    'GET $_ws' => {
      'id': 'ws1',
      'kind': 'organization',
      'name': '演示团队',
      'slug': 'ws1',
      'permissions': permissions,
      'actions': {
        for (final k in ['invite_members', 'manage_members', 'manage_roles', 'create_project'])
          k: {'visible': true, 'allowed': true, 'reason_code': null},
      },
    },
    'GET $_ws/connectors' => _page([
      _connector('git', 'code_source', '公司 GitLab', 'gitlab.company.com'),
      _connector('jira', 'ticket_source', '公司 Jira', 'jira.company.com', bad: broken),
    ]),
    'GET $_ws/intake/sources' => {
      'items': [
        {
          'connector_id': 'jira',
          'name': '公司 Jira',
          'plugin_id': 'p-jira',
          'config': {'base_url': 'https://jira.company.com'},
          'poll_interval_sec': 300,
          'last_run': {
            'started_at': _before(1),
            'finished_at': _before(1),
            'ok': !broken,
            'attempts': 3,
            'error': broken ? 'HTTP 401 Unauthorized' : null,
            'fetched': 3,
            'created': 3,
          },
          'last_ok_at': _before(broken ? 42 : 2),
          'next_run_at': null,
          'stale': false,
          'auth_failed': broken,
        },
      ],
    },
    'GET $_ws/plugins' => {
      'items': [
        {
          'id': 'p-jira',
          'name': 'Jira',
          'trigger_schema': {
            'properties': {
              'projects': {'x-cc-widget': 'remote-projects'},
            },
          },
        },
      ],
    },
    'GET $_ws/connectors/jira/triggers' => _page([
      for (final (i, p) in ['p1', null].indexed)
        {
          'id': 't$i',
          'project_id': p,
          'connector_id': 'jira',
          'mode': 'poll',
          'poll_interval_sec': 300,
          'retry_count': 3,
          'stale_after_sec': 3600,
          'condition': {
            'projects': [p == null ? 'OPS' : 'KQ'],
          },
          'query_text': '',
          'priority_mapping': {'default': 'P2', 'values': <String, Object>{}},
          'env_field_mapping': {'default': null, 'values': <String, Object>{}},
          'field_conditions': <Object>[],
          'collect_since': _before(1440),
          'rev': 1,
        },
    ]),
    'GET $_ws/projects' => _page([
      for (final (id, name) in [('p1', '考勤'), ('p2', '目标管理'), ('p3', '绩效')])
        {'id': id, 'name': name, 'slug': id, 'rev': 1, 'needs_you': 0, 'people': {'names': <String>[], 'total': 0}, 'last_at': '2027-01-01T00:00:00.000Z'},
    ]),
    'GET $_ws/repos' => _page([
      for (final (id, p, path, mode) in [
        ('r1', 'p1', 'web/kq', 'read_write'),
        ('r2', 'p2', 'web/okr', 'read_write'),
        ('r3', 'p2', 'web/shared-ui', 'read_only'),
      ])
        {
          'id': id,
          'connector_id': 'git',
          'remote_repo_id': id,
          'path': path,
          'clone_url': 'https://gitlab.company.com/$path.git',
          'access_mode': mode,
          'project_id': p,
          'settings': {
            'default_branch': 'main',
            'package_manager': 'pnpm',
            'build_command': 'pnpm build',
            'test_command': null,
            'typecheck_command': null,
            'dist_dir': null,
            'verify_strategy': 'browser_dist_replace',
            'asset_url_patterns': <Object>[],
          },
          'detected': null,
          'manual_overrides': <Object>[],
          'probe': {'state': 'done', 'at': null, 'notes': <Object>[]},
          'rev': 1,
        },
    ]),
    'GET $_ws/projects/p1/readiness' => _ready(const {}),
    'GET $_ws/projects/p2/readiness' => _ready(const {'test_env'}),
    'GET $_ws/projects/p3/readiness' => _ready(const {'code', 'build', 'test_env'}),
    'GET $_ws/ai-settings' => {
      'rev': 1,
      'can_edit': false,
      'proxy_online': true,
      'gateway': {
        'source': 'own',
        'api': 'openai-completions',
        'model': 'model-a',
        'base_url': 'https://gw.company.com',
        'key_hint': '••••c03e',
      },
      'server_default': false,
      'last_try': {'ok': false, 'ms': 80, 'error': 'HTTP 402', 'at': _before(5)},
      'vision_models': ['model-a'],
      'prompt': '',
      'browser_repro': true,
      'learn_from_feedback': true,
      'join_same': true,
      'limits': {'timeout_minutes': 60, 'max_requests': 200, 'auto_retry': 1},
      'stats': {'runners_online': 2, 'requests': 318, 'failed': 0, 'avg_ms': 2300},
      'changes': <Object>[],
    },
    'GET $_ws/ai-roles' => _page([
      {
        'role': 'colleague',
        'name': 'AI 同事',
        'description': '和人对话、做任务时',
        'skill': {
          'stage': 'colleague',
          'skill_id': 's1',
          'skill_name': 'AI 同事（团队版）',
          'version_no': 2,
          'follows_latest': true,
          'builtin': false,
          'fallback': false,
          'can_edit': true,
        },
        'body': '先说结论',
        'can_write': true,
        'groups': [
          {
            'key': 'colleague',
            'title': null,
            'rules': [
              {
                'key': 'release',
                'label': '不能审核、合入、发布',
                'text': 'You cannot approve',
                'enforced': false,
              },
              {'key': 'looks', 'label': '只查和分派', 'text': 'Only looks', 'enforced': true},
            ],
            'tools': [
              {'name': 'find_tickets', 'label': '查工单', 'text': 'Searches'},
            ],
          },
        ],
      },
      {
        'role': 'reviewer',
        'name': '自动审查',
        'description': '先看该不该放行',
        'skill': null,
        'body': null,
        'can_write': false,
        'groups': [
          {
            'key': 'reviewer',
            'title': null,
            'rules': [
              {'key': 'format', 'label': '只回答放不放行', 'text': 'Answer', 'enforced': false},
            ],
            'tools': <Object>[],
          },
        ],
      },
    ]),
    _ => null,
  };

  Map<String, Object?> _ready(Set<String> lacks) => {
    'ready': lacks.isEmpty,
    'sees_pictures': true,
    'items': [
      for (final k in ['code', 'build', 'test_env'])
        {
          'key': k,
          'ok': !lacks.contains(k),
          'required': true,
          'hint_code': 'project.readiness.$k.${lacks.contains(k) ? 'missing' : 'ok'}',
        },
      {
        'key': 'release_runner',
        'ok': false,
        'required': false,
        'hint_code': 'project.readiness.release_runner.optional',
      },
    ],
  };

  @override
  Future<ResponseBody> fetch(RequestOptions o, Stream<Uint8List>? stream, Future<void>? cancel) async {
    final route = '${o.method} ${o.path}';
    Object? body;
    var code = 200;
    if (route == 'POST $_ws/connectors/jira/collect') {
      collected++;
      broken = false;
      body = {'ok': true};
    } else if (projectsDown && o.path == '$_ws/projects') {
      code = 503;
      body = {'code': 'common.unavailable', 'message': '服务暂时用不了'};
    } else {
      body = _answer(route);
    }
    if (body == null) {
      code = 404;
      body = {'code': 'common.not_found', 'message': '没有'};
    }
    return ResponseBody.fromString(
      jsonEncode(body),
      code,
      headers: {
        Headers.contentTypeHeader: ['application/json; charset=utf-8'],
      },
    );
  }

  @override
  void close({bool force = false}) {}
}

class _FakeAuth extends AuthNotifier {
  _FakeAuth(this.dio);

  @override
  final Dio dio;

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

Future<void> _open(WidgetTester t, _Server server) async {
  t.view.physicalSize = const Size(1170, 3200);
  t.view.devicePixelRatio = 3;
  addTearDown(t.view.reset);
  final dio = Dio(BaseOptions(baseUrl: 'http://set.test'))..httpClientAdapter = server;
  await t.pumpWidget(
    ProviderScope(
      retry: (_, _) => null,
      overrides: [
        sessionConfigProvider.overrideWithValue(SessionConfig(baseUrl: 'http://set.test', adapter: server)),
        apiProvider.overrideWithValue(CcApi(dio)),
        authProvider.overrideWith(() => _FakeAuth(dio)),
      ],
      child: CupertinoApp(
        locale: const Locale('zh', 'CN'),
        supportedLocales: L.supportedLocales,
        localizationsDelegates: const [
          L.delegate,
          GlobalCupertinoLocalizations.delegate,
          GlobalWidgetsLocalizations.delegate,
        ],
        builder: (context, inner) => CcTheme(dark: false, child: inner!),
        home: const SettingsPage(),
      ),
    ),
  );
  await t.pumpAndSettle();
}

Future<void> _tap(WidgetTester t, String text) async {
  await t.tap(find.text(text).last);
  await t.pumpAndSettle();
}

void main() {
  testWidgets('连接器 → 工单平台的来源采集：写清断了多久和原因，立即重试后重读成正常', (t) async {
    final server = _Server()..broken = false;
    await _open(t, server);
    // it broke while 设置 was open: the page says how it is now
    server.broken = true;
    await _tap(t, '连接器');
    expect(find.text('代码存储'), findsOneWidget);
    expect(find.text('gitlab.company.com'), findsOneWidget);
    expect(find.text('令牌 ••••7f2c · 读写分支、不合入主干 · 6 个仓库'), findsOneWidget);
    expect(find.text('令牌已过期'), findsOneWidget);
    expect(find.text('已断 42 分钟（恢复后补收）'), findsOneWidget);

    await _tap(t, '公司 Jira');
    expect(find.text('采集失败'), findsOneWidget);
    expect(find.text('已断 42 分钟'), findsOneWidget);
    expect(find.text('接入令牌失效了'), findsOneWidget);
    expect(find.textContaining('HTTP 401 Unauthorized'), findsOneWidget);
    // each project's rule, and the one with no project chosen
    expect(find.text('考勤'), findsOneWidget);
    expect(find.text('KQ'), findsOneWidget);
    expect(find.text('AI 自己找'), findsOneWidget);

    await t.tap(find.text('立即重试'));
    await t.pump();
    expect(find.text('已排队，马上采'), findsOneWidget);
    await t.pump(const Duration(seconds: 3));
    await t.pumpAndSettle();
    expect(server.collected, 1);
    expect(find.text('正常'), findsOneWidget);
    expect(find.text('2 分钟前 · 收到 3 张'), findsOneWidget);
    expect(find.text('立即采集'), findsOneWidget);
  });

  testWidgets('不能管连接器的人：看得到采集状态，没有「立即采集」', (t) async {
    final server = _Server()..permissions = ['core:tickets:view'];
    await _open(t, server);
    await _tap(t, '公司 Jira');
    expect(find.text('采集失败'), findsOneWidget);
    expect(find.text('立即重试'), findsNothing);
  });

  testWidgets('项目：没读到能再读；每个项目差几项，点开看差的是哪一项和它的仓库', (t) async {
    final server = _Server()..projectsDown = true;
    await _open(t, server);
    await _tap(t, '项目');
    expect(find.text('服务暂时用不了'), findsOneWidget);
    server.projectsDown = false;
    await _tap(t, '重新加载');
    expect(find.text('已就绪'), findsOneWidget);
    expect(find.text('差 1 项'), findsOneWidget);
    expect(find.text('未开始'), findsOneWidget);

    await _tap(t, '目标管理');
    expect(find.text('还差 1 项必需条件，Bot 还修不了 目标管理 的单'), findsOneWidget);
    expect(find.text('要在页面上验证，但还没登记测试环境'), findsNWidgets(2));
    expect(find.text('缺'), findsOneWidget);
    expect(find.text('可选'), findsOneWidget);
    expect(find.text('main · pnpm build'), findsOneWidget);
    // one only read is not built
    expect(find.text('main'), findsOneWidget);
    expect(find.text('仅查看'), findsOneWidget);
  });

  testWidgets('全局 AI：没连通时写原因，下面是 Bot 能做的事、上限和运行情况', (t) async {
    await _open(t, _Server());
    await _tap(t, '全局 AI');
    expect(find.textContaining('HTTP 402'), findsOneWidget);
    expect(find.text('model-a'), findsOneWidget);
    expect(find.text('OpenAI 兼容网关'), findsOneWidget);
    expect(find.text('要人点'), findsNWidgets(2));
    await t.drag(find.byType(ListView).last, const Offset(0, -900));
    await t.pumpAndSettle();
    // 用量和上限：没设的写「不设上限」
    expect(find.text('整个空间，每个月最多'), findsOneWidget);
    expect(find.text('不设上限'), findsNWidgets(2));
    expect(find.text('318 次'), findsOneWidget);
    expect(find.text('2.3 秒'), findsOneWidget);
    expect(find.text('连接、上限和提示词，到电脑上改。'), findsOneWidget);

    // 给 AI 的说明：改过的写着「改过」，点开看怎么做、固定的规则和工具；自动审查全是固定的
    expect(find.text('改过'), findsOneWidget);
    expect(find.text('固定'), findsOneWidget);
    await _tap(t, 'AI 同事');
    expect(find.text('先说结论'), findsOneWidget);
    expect(find.text('照「AI 同事（团队版）」第 2 版'), findsOneWidget);
    expect(find.text('不能审核、合入、发布'), findsOneWidget);
    expect(find.text('只查和分派（系统会拦）'), findsOneWidget);
    expect(find.text('查工单'), findsOneWidget);
    expect(find.text('You cannot approve'), findsNothing);
  });
}
