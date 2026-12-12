// A ticket on the phone, against a stand-in server: an L1 round whose checks all passed is approved with one tap;
// one with a check that did not hold asks for 「我知道有 N 项检查没过，仍然通过」 first; an L2 round has no approve button and
// is sent back with a reason; the Bot's question is answered with one tap. Every request says it comes from the phone.
// The change page: a file's diff, a line taken along with the send-back, files marked seen until an L2 round may be
// approved on the phone (when the project allows it), and 发到 PC. 本单 AI: a picked line asked about shows the answer
// under it once it comes; 发给 Bot puts the line into the input, and the card it makes is confirmed in the
// conversation; 我来人工复现 starts a typed answer to the Bot. Evidence and logs: a shot marked seen on the card and in
// the large view, a shot taken along with the send-back, the error of the step that stopped and the Bot sent back
// to it with a note, and the whole file opened from a picked line. Releases (M3d-2): the Dock list, a release
// retested from there, the ticket's 发布 tab. Pictures (M3d-3): a photo uploaded and sent back with the review, a
// picture asked about with 本单 AI, the large preview's shot taken along. 紧急回滚 (M3d-4): no way to the rollback
// without a plugin that rolls back, its page opened on the rollback with one.
import 'dart:convert';
import 'dart:typed_data';

import 'package:cloudcraft/app.dart';
import 'package:cloudcraft/core/attachments.dart';
import 'package:cloudcraft/core/plugins.dart';
import 'package:cloudcraft/core/session.dart';
import 'package:cloudcraft/l10n/app_localizations.dart';
import 'package:cloudcraft/pages/attachment_parts.dart';
import 'package:cloudcraft/pages/change_page.dart' show ChangePage;
import 'package:cloudcraft/pages/review_dock.dart' show TintButton;
import 'package:cloudcraft/pages/shell_page.dart' show shellTabProvider;
import 'package:cloudcraft/main.dart' show noRetry;
import 'package:cloudcraft/ui/tab_bar.dart';
import 'package:cloudcraft/ui/widgets.dart';
import 'package:cupertino_ui/cupertino_ui.dart';
import 'package:dio/dio.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';

final _now = DateTime.now().toUtc().toIso8601String();

Map<String, Object?> _summary(Map<String, Object?> d) => {
  'id': d['id'],
  'no': d['no'],
  'title': d['title'],
  'status': d['status'],
  'close_reason': null,
  'priority': 'P2',
  'current_round': 1,
  'executor': 'bot',
  'reporter_name': '王敏',
  'help_reason': null,
  'question_open': d['status'] == 'needs_help',
  'is_assignee': true,
  'waiting_on_me': null,
  'source': null,
  'missing_fixer': false,
  'platform_pending': false,
  'prod_rolled_back': false,
  'waiting_runner_since': null,
  'updated_at': _now,
};

Map<String, Object?> _round({required String status, Map<String, Object?>? delivery, Map<String, Object?>? review}) => {
  'round_no': 1,
  'started_at': _now,
  'cause': 'initial',
  'status': status,
  'reason': null,
  'executor': 'bot',
  'takeover': null,
  'supplements': <Object>[],
  'skills': <Object>[],
  'flow_id': null,
  'steps': <Object>[],
  'auto_retries': <Object>[],
  'review_rev': 3,
  'delivery': delivery,
  'second_review': null,
  'review': review,
};

Map<String, Object?> _delivery(String risk, List<(String, bool)> checks) => {
  'round_no': 1,
  'delivered_at': _now,
  'root_cause': '切换分组时旧请求晚返回，覆盖新数据',
  'summary': '加了请求取消',
  'verification': '',
  'repos': [
    {
      'repo': 'demo-web',
      'base_sha': 'b' * 40,
      'head_sha': 'a3f9c21${'0' * 33}',
      'branch': 'fix/M-1',
      'files': ['M src/GroupPicker.tsx', 'M src/list.ts'],
      'added': 12,
      'deleted': 3,
    },
  ],
  'checks': [
    for (final (k, ok) in checks) {'key': k, 'ok': ok},
  ],
  if (checks.any((x) => !x.$2))
    'failed_checks': [
      for (final (k, ok) in checks)
        if (!ok) {'key': k, 'repo': 'demo-web', 'line': 'src/money.ts(18,9): error TS2322'},
    ],
  'repro': {'tests': <Object>[], 'browser': false},
  'screenshots': <Object>[],
  'videos': <Object>[],
  'touched_tests': <Object>[],
  'risk_level': risk,
  'risk_reasons': <Object>[],
  'delivery_digest': 'digest-1',
  'model': null,
  'executor': 'bot',
  'by': null,
  'skills': null,
  'diagnosis': null,
};

Map<String, Object?> _detail(
  String id,
  String title,
  String status,
  Map<String, Object?> round, {
  List<Object>? qs,
  bool l2OnPhone = false,
}) => {
  'id': id,
  'no': 'M-$id',
  'title': title,
  'body': '',
  'priority': 'P2',
  'status': status,
  'close_reason': null,
  'project_id': 'p1',
  'current_round': 1,
  'rev': 1,
  'is_assignee': true,
  'mobile_l2_approve': l2OnPhone,
  'source': null,
  'missing_fixer': false,
  'assignees': <Object>[],
  'restart': null,
  'questions': qs ?? <Object>[],
  'completion': null,
  'platform_confirm': null,
  'source_recall': null,
  'waiting_runner': null,
  'plugin_cards': <Object>[],
  'plugin_badges': <Object>[],
  'rounds': [round],
};

/// A shot before or after the fix, its bytes the evidence file `evidenceId`.
Map<String, Object?> _shot(String evidenceId, String name, String side) => {
  'evidence_id': evidenceId,
  'name': name,
  'sha256': 'c' * 64,
  'side': side,
  'captured_at': _now,
  'purged': false,
};

Map<String, Object?> _run(bool ok) => {'ok': ok, 'error': null, 'actual': null, 'start_ms': null, 'end_ms': null};

/// A step of the round's log, each attempt's log the evidence file `log_id`.
Map<String, Object?> _step(String key, String? title, String status, {String? error, String? logId}) => {
  'key': key,
  'title': title,
  'node_kind': 'agent',
  'status': status,
  'attempts': [
    {
      'attempt_no': 1,
      'auto_retry': false,
      'returned': false,
      'status': status,
      'started_at': _now,
      'finished_at': _now,
      'error': error,
      'skip_reason': null,
      'log_id': logId,
      'output': null,
      'images': <Object>[],
    },
  ],
};

/// The round's record: one repository, its change since the start as the snapshot `ev1`; with [evidence], the
/// browser repro with a shot before and after the fix and the checks; with [stopped], the log of a round whose fix
/// step failed its tests.
Map<String, Object?> _record(Map<String, Object?> d, Set<String> seen, {bool evidence = false, bool stopped = false}) =>
    {
      'round_no': 1,
      'prev_round_no': null,
      'delivered_at': _now,
      'repos': [
        {
          'repo': 'demo-web',
          'branch': 'fix/M-5',
          'base_sha': 'b' * 40,
          'head_sha': 'a3f9c21${'0' * 33}',
          'prev_sha': null,
          'files': ['M src/GroupPicker.tsx', 'M src/list.ts'],
          'added': 12,
          'deleted': 3,
          'base_diff': 'ev1',
          'prev_diff': null,
        },
      ],
      'images': evidence
          ? [_shot('img1', 'base-group-list', 'before'), _shot('img2', 'head-group-list', 'after')]
          : <Object>[],
      'videos': <Object>[],
      'browser_repos': ['demo-web'],
      'retest': null,
      'browser': evidence
          ? {
              'repo': 'demo-web',
              'env_url': 'http://test.demo.local/app',
              'steps': [
                {
                  'plan': {'goto': '/groups'},
                  'before': _run(true),
                  'after': _run(true),
                },
                {
                  'plan': {'screenshot': 'group-list'},
                  'before': _run(true),
                  'after': _run(true),
                },
              ],
            }
          : null,
      'tests': <Object>[],
      'checks': evidence
          ? [
              {'key': 'tests', 'ok': true},
            ]
          : <Object>[],
      'steps': stopped
          ? [
              _step('intake', '收单', 'done'),
              _step('repro', '复现', 'done'),
              _step('fix', null, 'failed', error: 'tests failed', logId: 'log1'),
            ]
          : <Object>[],
      'seen': seen.toList(),
    };

final _log = {
  'schema': 1,
  'sections': [
    {
      'kind': 'head-tests',
      'repo': 'demo-web',
      'exit_code': 1,
      'ok': false,
      'lines': [
        {'text': 'FAIL src/list.test.ts'},
        {'text': 'Expected 3 members, got 5', 'level': 'error'},
      ],
      'omitted': 0,
    },
  ],
};

/// a 1×1 picture, the bytes of every shot
final _png = base64Decode(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
);

final _snapshot = {
  'schema': 1,
  'repo': 'demo-web',
  'vs': 'base',
  'from_sha': 'b' * 40,
  'to_sha': 'a3f9c21${'0' * 33}',
  'files': [
    {
      'path': 'src/GroupPicker.tsx',
      'status': 'M',
      'added': 3,
      'deleted': 1,
      'patch': [
        '@@ -42,6 +43,8 @@ GroupPicker',
        ' const onSelectGroup = (id) => {',
        '   setActive(id);',
        '-  fetchMembers(id).then(l => {',
        '+  reqRef.current?.abort();',
        '+  const req = abortable(fetchMembers(id));',
        '+  req.promise.then(l => {',
        '     setMembers(l);',
        '   });',
        '',
      ].join('\n'),
      'full': false,
      'not_loaded': null,
    },
    {
      'path': 'src/list.ts',
      'status': 'M',
      'added': 9,
      'deleted': 2,
      'patch': null,
      'full': false,
      'not_loaded': 'too_large',
    },
  ],
};

Map<String, Object?> _node(String key, String stage, String status) => {
  'key': key,
  'node_kind': 'release_deploy',
  'step': 'build',
  'stage': stage,
  'template_key': null,
  'title': null,
  'status': status,
  'attempt_no': 1,
  'started_at': _now,
  'finished_at': status == 'done' ? _now : null,
  'error': null,
  'repo': null,
  'conflict': null,
};

Map<String, Object?> _env(String id, String name, String tier, String live, {Map<String, Object?>? rolledBack}) => {
  'id': id,
  'env_code': id,
  'name': name,
  'tier': tier,
  'entry_url': 'http://$id.demo.local',
  'live_version': live,
  'previous_version': 'v1.4.1',
  'rolled_back': rolledBack,
};

Map<String, Object?> _task(String id, String envId, String name, String tier, String status, String version) => {
  'id': id,
  'no': 'R-$id',
  'flow_id': 'f1',
  'environment': {'id': envId, 'env_code': envId, 'name': name, 'tier': tier},
  'repo': 'demo-web',
  'status': status,
  'source_branch': 'fix/M-1',
  'build_commit': 'a3f9c21${'0' * 33}',
  'version': version,
  'verified_revision': null,
  'triggered_by': 'u1',
  'created_at': _now,
  'steps': <Object>[],
};

const _testKeys = [
  'test_mr_open',
  'test_mr_review',
  'test_mr_merge',
  'test_build',
  'test_publish',
  'test_release',
  'test_verify',
  'test_notify',
];
const _prodKeys = [
  'main_mr_open',
  'main_mr_review',
  'main_mr_merge',
  'prod_build',
  'prod_publish',
  'prod_release',
  'prod_verify',
  'prod_notify',
];

/// Ticket 1 released to test and waiting on the caller's retest.
Map<String, Object?> _retestDelivery() => {
  'ticket_id': '1',
  'flow': {'id': 'f1', 'round_no': 1, 'status': 'running'},
  'nodes': [for (final k in _testKeys) _node(k, 'test', 'done'), _node('retest', 'retest', 'waiting_human')],
  'merge_requests': <Object>[],
  'release_tasks': [_task('rt1', 'test', '测试环境', 'test_gate', 'effective_pending_retest', 'v1.4.3-rc.2')],
  'test_records': [
    {
      'id': 'tr1',
      'release_task_id': 'rt1',
      'version': 'v1.4.3-rc.2',
      'tester_id': 'u1',
      'result': 'pending',
      'comment': null,
      'at': _now,
    },
  ],
  'prod_gates': {'code_review': true, 'retest': false, 'main_merged': false},
  'can': {
    'start_test': false,
    'review_mr': false,
    'retest': true,
    'request_main': false,
    'release_prod': false,
    'approve': false,
    'retry': null,
  },
  'restart': null,
  'missing_accounts': <Object>[],
  'approval_records': <Object>[],
  'environments': [_env('test', '测试环境', 'test_gate', 'v1.4.3-rc.2'), _env('prod', '正式环境', 'production', 'v1.4.2')],
  'config': null,
  'tester_id': 'u1',
  'bundles': <Object>[],
  'people': {'u1': '小刘'},
};

/// Ticket 1 retested, held before production by the template's own approval step (人工确认).
Map<String, Object?> _approvalDelivery() => {
  ..._retestDelivery(),
  'nodes': [
    for (final k in _testKeys) _node(k, 'test', 'done'),
    _node('retest', 'retest', 'done'),
    {
      ..._node('gate_owner', 'approval', 'waiting_human'),
      'step': 'approve',
      'title': '负责人审批',
      'approvers': {'type': 'anyone'},
      'description': '发正式前由负责人确认',
    },
    _node('main_request', 'production', 'pending'),
    for (final k in _prodKeys) _node(k, 'production', 'pending'),
  ],
  'release_tasks': [_task('rt1', 'test', '测试环境', 'test_gate', 'effective', 'v1.4.3-rc.2')],
  'test_records': [
    {
      'id': 'tr1',
      'release_task_id': 'rt1',
      'version': 'v1.4.3-rc.2',
      'tester_id': 'u1',
      'result': 'passed',
      'comment': '四个浏览器都试过',
      'at': _now,
    },
  ],
  'prod_gates': {'code_review': true, 'retest': true, 'main_merged': false},
  'can': {..._retestDelivery()['can']! as Map<String, Object?>, 'retest': false, 'approve': true},
  'approval_records': [
    {
      'id': 'ap0',
      'flow_id': 'f1',
      'node_key': 'gate_owner',
      'user_id': 'u1',
      'result': 'rejected',
      'comment': '回归没跑全',
      'at': _now,
    },
  ],
};

/// Ticket 3 released to production, then taken off it by an emergency rollback.
Map<String, Object?> _rolledBackDelivery() => {
  ..._retestDelivery(),
  'ticket_id': '3',
  'flow': {'id': 'f1', 'round_no': 1, 'status': 'done'},
  'nodes': [
    for (final k in _testKeys) _node(k, 'test', 'done'),
    _node('retest', 'retest', 'done'),
    _node('main_request', 'main', 'done'),
    for (final k in _prodKeys) _node(k, k.startsWith('main') ? 'main' : 'production', 'done'),
  ],
  'release_tasks': [
    _task('rt1', 'test', '测试环境', 'test_gate', 'effective', 'v1.4.3-rc.2'),
    _task('rt2', 'prod', '正式环境', 'production', 'effective', 'v1.4.3'),
  ],
  'test_records': [
    {
      'id': 'tr1',
      'release_task_id': 'rt1',
      'version': 'v1.4.3-rc.2',
      'tester_id': 'u1',
      'result': 'passed',
      'comment': null,
      'at': _now,
    },
  ],
  'prod_gates': {'code_review': true, 'retest': true, 'main_merged': true},
  'can': {
    'start_test': false,
    'review_mr': false,
    'retest': false,
    'request_main': false,
    'release_prod': false,
    'approve': false,
    'retry': null,
  },
  'environments': [
    _env('test', '测试环境', 'test_gate', 'v1.4.3-rc.2'),
    _env(
      'prod',
      '正式环境',
      'production',
      'v1.4.2',
      rolledBack: {
        'id': 'rb1',
        'from_version': 'v1.4.3',
        'to_version': 'v1.4.2',
        'operator_id': 'u1',
        'reason': '登录后白屏',
        'started_at': _now,
        'finished_at': _now,
        'readback': 'matched',
        'business': 'passed',
        'covers_ticket': true,
      },
    ),
  ],
};

Map<String, Object?> _releaseRow(String ticket, String title, String state, String group) => {
  'key': '$ticket:1:test',
  'ticket_id': ticket,
  'ticket_no': 'M-$ticket',
  'ticket_title': title,
  'round_no': 1,
  'stage': 'test',
  'environment_name': '测试环境',
  'repo': 'demo-web',
  'version': 'v1.4.3-rc.2',
  'bundle_no': null,
  'group': group,
  'state': state,
  'step': null,
  'steps_done': 5,
  'mine': true,
  'conflict': false,
  'person_id': 'u1',
  'assignee_id': 'u1',
  'reviewers': null,
  'tester_id': 'u1',
  'at': _now,
  'rolled_back': null,
};

class TicketServer implements HttpClientAdapter {
  TicketServer() {
    final ok = [('repro_fails_before', true), ('repro_passes_after', true), ('tests', true)];
    put(_detail('1', '分组切换后列表卡住', 'in_review', _round(status: 'delivered', delivery: _delivery('L1', ok))));
    put(
      _detail(
        '2',
        '管理员切到销售部会卡',
        'in_review',
        _round(status: 'delivered', delivery: _delivery('L1', [...ok, ('typecheck', false)])),
      ),
    );
    put(_detail('3', '改了登录鉴权', 'in_review', _round(status: 'delivered', delivery: _delivery('L2', ok))));
    put(
      _detail(
        '5',
        '切换分组时取消旧请求',
        'in_review',
        _round(status: 'delivered', delivery: _delivery('L2', ok)),
        l2OnPhone: true,
      ),
    );
    put(
      _detail(
        '4',
        '按部门筛选后列表没变化',
        'needs_help',
        _round(status: 'needs_help'),
        qs: [
          {
            'id': 'q1',
            'round_no': 1,
            'step_title': null,
            'title': '复现要用哪个角色？',
            'why': '原单没写角色',
            'tried': null,
            'options': ['用普通员工', '用部门负责人'],
            'evidence': <Object>[],
            'status': 'open',
            'answer': null,
            'answered_by': null,
            'asked_at': _now,
            'answered_at': null,
            'rule_skill_id': null,
          },
        ],
      ),
    );
    put(_detail('6', '筛选条件保存后丢失', 'needs_help', {..._round(status: 'needs_help'), 'flow_id': 'f1'}));
  }

  final tickets = <String, Map<String, Object?>>{};

  /// each ticket's release, by ticket id
  final deliveries = <String, Map<String, Object?>>{'1': _retestDelivery(), '3': _rolledBackDelivery()};

  /// a plugin that rolls back production is on (its page in the tab bar's extension slot)
  var rollbackPlugin = false;

  /// pictures uploaded so far
  var uploads = 0;

  /// the round's record carries the browser repro and its shots; the snapshot holds whole files
  var evidence = false;
  var fullFiles = false;

  /// the reviewer's marks, `file:<repo>/<path>` and `evidence:<name>`
  final seen = <String>{};
  void put(Map<String, Object?> d) => tickets[d['id']! as String] = d;

  /// what the phone sent: route and body
  final posts = <(String, Map<Object?, Object?>)>[];

  /// 本单 AI's conversation of each ticket; an answer is on its way until the thread is read again
  final ai = <String, List<Map<String, Object?>>>{};
  Map<String, Object?> _thread(String id) {
    final items = ai[id] ?? [];
    return {'items': items, 'busy': items.any((x) => x['status'] == 'pending')};
  }

  static Map<String, Object?> _text(String text) => {
    'id': 'b',
    'block_type': 'text',
    'text': text,
    'fallback_text': text,
  };

  /// what the AI says when the answer comes: why with a source for a question, else a card for the Bot
  static List<Object> _answer(String question) => !question.endsWith('？')
      ? [
          _text('会把这段话交给 Bot，等你确认。'),
          {
            'id': 'c',
            'block_type': 'confirm_card',
            'fallback_text': '',
            'action_id': 'a1',
            'action': <String, Object?>{
              'id': 'a1',
              'action_type': 'bot_instruct',
              'status': 'pending',
              'comment': question,
              'items': [
                {
                  'target_id': '5',
                  'label': 'M-5 切换分组时取消旧请求',
                  'included': true,
                  'off_target': false,
                  'result': 'pending',
                  'error': null,
                  'how': 'reject',
                },
              ],
              'expires_at': DateTime.now().add(const Duration(minutes: 10)).toUtc().toIso8601String(),
              'token': 't1',
              'drifted': false,
            },
          },
        ]
      : [
          _text('改成可取消的请求，旧的晚返回时直接丢掉。'),
          {
            'id': 's',
            'block_type': 'citations',
            'fallback_text': '',
            'items': [
              {
                'ref': 'diff:1:demo-web/src/GroupPicker.tsx',
                'kind': 'diff',
                'label': 'GroupPicker.tsx:45-47',
                'round_no': 1,
                'target': 'demo-web/src/GroupPicker.tsx',
                'lines': {'from': 45, 'to': 47},
              },
            ],
          },
        ];
  final clients = <Object?>{};

  @override
  Future<ResponseBody> fetch(RequestOptions o, Stream<Uint8List>? requestStream, Future<void>? cancelFuture) async {
    final route = '${o.method} ${o.path}';
    // as it goes over the wire
    final body = o.data is Map ? jsonDecode(jsonEncode(o.data)) as Map : const {};
    if (o.path.contains('/workspaces/')) clients.add(o.headers['x-cc-client']);
    final m = RegExp(r'^/v1/workspaces/ws1/tickets/(\w+)(/.*)?$').firstMatch(o.path);
    switch (route) {
      case 'POST /v1/auth/login':
        return _json(200, {'access_token': 'a1', 'expires_in': 900, 'refresh_token': 'r1'});
      case 'GET /v1/me':
        return _json(200, {
          'id': 'u1',
          'email': 'me@demo.test',
          'display_name': '小刘',
          'locale': 'zh-CN',
          'theme_id': null,
          'workspaces': [
            {'id': 'ws1', 'kind': 'personal', 'name': '我的空间', 'slug': 'me', 'unread_notifications': 0},
          ],
        });
      case 'GET /v1/workspaces/ws1/tickets':
        return _json(200, {
          'items': [for (final d in tickets.values) _summary(d)],
          'next_cursor': null,
          'has_more': false,
        });
    }
    if (route == 'GET /v1/workspaces/ws1/evidence/ev1') {
      if (!fullFiles) return _json(200, _snapshot);
      final files = [
        for (final f in _snapshot['files']! as List) {...f as Map, 'full': f['patch'] != null},
      ];
      return _json(200, {..._snapshot, 'files': files});
    }
    if (route == 'GET /v1/workspaces/ws1/releases') {
      final waiting = (deliveries['1']!['can']! as Map)['retest'] == true;
      final gate = (deliveries['1']!['nodes']! as List).cast<Map<String, Object?>>().any(
        (n) => n['stage'] == 'approval' && n['status'] == 'waiting_human',
      );
      final mine = (deliveries['1']!['can']! as Map)['approve'] == true;
      return _json(200, {
        'items': [
          if (gate)
            {
              ..._releaseRow('1', '分组切换后列表卡住', 'approval', mine ? 'waiting' : 'running'),
              'key': '1:1:production',
              'stage': 'production',
              'environment_name': '正式环境',
            }
          else
            _releaseRow('1', '分组切换后列表卡住', waiting ? 'pending_retest' : 'retest_passed', waiting ? 'waiting' : 'done'),
        ],
        'next_cursor': null,
        'has_more': false,
        'people': {'u1': '小刘'},
      });
    }
    if (route == 'GET /v1/workspaces/ws1/views') {
      return _json(200, {
        'items': [
          if (rollbackPlugin)
            {
              'module_id': 'rollback',
              'module_name': '紧急回滚',
              'module_version': '1.0.0',
              'icon': null,
              'view_id': 'main',
              'slot': 'dock.items',
              'title': '回滚',
              'has_settings': false,
              'glyph': null,
              'ui': 'ui://rollback/main',
              'app_url': null,
              // a page for computers: the widget test cannot host its WebView
              'mobile': false,
              'host_scopes': ['releases.rollback'],
            },
        ],
        'themes': const <Object>[],
        'app_sandbox_url': 'http://apps.cc.test/',
      });
    }
    if (route == 'GET /v1/workspaces/ws1/modules') {
      return _json(200, {'items': const <Object>[], 'next_cursor': null, 'has_more': false});
    }
    if (route.startsWith('GET /v1/workspaces/ws1/evidence/att')) {
      return ResponseBody.fromBytes(
        _png,
        200,
        headers: {
          Headers.contentTypeHeader: ['image/png'],
        },
      );
    }
    if (route == 'GET /v1/workspaces/ws1/evidence/log1') return _json(200, _log);
    if (route == 'GET /v1/workspaces/ws1/evidence/img1' || route == 'GET /v1/workspaces/ws1/evidence/img2') {
      return ResponseBody.fromBytes(
        _png,
        200,
        headers: {
          Headers.contentTypeHeader: ['image/png'],
        },
      );
    }
    if (route == 'POST /v1/workspaces/ws1/assistant/actions/a1/resolve') {
      posts.add(('/assistant/actions/a1/resolve', body));
      final card = ((ai['5']!.last['blocks']! as List)[1] as Map)['action']! as Map<String, Object?>;
      if (body['token'] != card['token']) {
        return _json(409, {'code': 'assistant_action.token_invalid', 'message': '已处理'});
      }
      final confirm = body['decision'] == 'confirm';
      card['status'] = confirm ? 'executed' : 'cancelled';
      card['token'] = null;
      ((card['items']! as List).first as Map)['result'] = confirm ? 'done' : 'skipped';
      if (confirm) tickets['5']!['status'] = 'rework';
      return _json(200, card);
    }
    if (m != null) {
      final d = tickets[m.group(1)]!;
      final rest = m.group(2) ?? '';
      if (o.method == 'GET' && rest.isEmpty) return _json(200, d);
      if (o.method == 'GET' && rest == '/ai') {
        final t = _thread(d['id']! as String);
        for (final x in ai[d['id']] ?? <Map<String, Object?>>[]) {
          if (x['status'] != 'pending') continue;
          x['status'] = 'committed';
          x['blocks'] = _answer(x['q']! as String);
        }
        return _json(200, t);
      }
      if (o.method == 'POST' && rest == '/ai') {
        posts.add((rest, body));
        final items = ai.putIfAbsent(d['id']! as String, () => []);
        final n = items.length;
        items
          ..add({
            'id': 'm$n',
            'role': 'user',
            'blocks': [
              _text(body['text']! as String),
              if (body['attachment_ids'] case final List<Object?> ids)
                {
                  'id': 'p',
                  'block_type': 'attachments',
                  'fallback_text': '',
                  'items': [
                    for (final x in ids) {'id': x, 'name': '$x.png'},
                  ],
                },
            ],
            'status': 'committed',
            'error': null,
            'created_at': _now,
          })
          ..add({
            'id': 'm${n + 1}',
            'role': 'assistant',
            'blocks': <Object>[],
            'status': 'pending',
            'error': null,
            'created_at': _now,
            'q': body['text'],
          });
        return _json(200, _thread(d['id']! as String));
      }
      if (o.method == 'GET' && rest == '/rounds/1') {
        return _json(200, _record(d, seen, evidence: evidence, stopped: d['id'] == '6'));
      }
      if (o.method == 'PUT' && rest == '/rounds/1/marks') {
        posts.add((rest, body));
        final key = '${body['kind']}:${body['key']}';
        body['seen'] == true ? seen.add(key) : seen.remove(key);
        return _json(200, {'seen': body['seen']});
      }
      if (o.method == 'GET' && rest == '/delivery') return _json(200, deliveries[d['id']]!);
      if (o.method == 'POST' && rest == '/attachments') {
        posts.add((rest, body));
        uploads++;
        return _json(200, {'id': 'att$uploads', 'name': body['name']});
      }
      if (o.method == 'POST' && rest == '/delivery/retest') {
        posts.add((rest, body));
        final x = deliveries[d['id']]!;
        final pass = body['decision'] == 'pass';
        ((x['test_records']! as List).first as Map)['result'] = pass ? 'passed' : 'rejected';
        ((x['nodes']! as List).last as Map)['status'] = pass ? 'done' : 'failed';
        (x['can']! as Map)['retest'] = false;
        (x['prod_gates']! as Map)['retest'] = pass;
        if (pass) ((x['release_tasks']! as List).first as Map)['status'] = 'effective';
        return _json(200, {'ok': true});
      }
      if (o.method == 'POST' && rest == '/delivery/approval') {
        posts.add((rest, body));
        final x = deliveries[d['id']]!;
        final approve = body['decision'] == 'approve';
        (x['nodes']! as List).cast<Map<String, Object?>>().firstWhere((n) => n['stage'] == 'approval')['status'] =
            approve ? 'done' : 'failed';
        (x['can']! as Map)['approve'] = false;
        if (!approve) (x['flow']! as Map)['status'] = 'cancelled';
        return _json(200, {'ok': true});
      }
      if (o.method == 'POST') {
        posts.add((rest, body));
        final round = (d['rounds']! as List).first as Map<String, Object?>;
        if (rest == '/review') {
          final approve = body['decision'] == 'approve';
          // the server's guard: an L2 change is approved on a computer, unless the project allows the phone
          if (approve && (round['delivery']! as Map)['risk_level'] == 'L2' && d['mobile_l2_approve'] != true) {
            return _json(409, {'code': 'review.l2_on_pc', 'message': 'L2'});
          }
          d['status'] = approve ? 'approved' : 'rework';
          round['review'] = {
            'result': approve ? 'approved' : 'rejected',
            'reviewer_id': 'u1',
            'comment': body['comment'],
            'reject_category': body['reject_category'],
            'location': body['location'],
            'attachments': [
              for (final x in (body['attachment_ids'] as List?) ?? const <Object?>[]) {'id': x, 'name': '$x.png'},
            ],
            'at': _now,
          };
          return _json(200, d);
        }
        if (rest == '/send-to-pc') return _json(200, {'ok': true});
        if (rest == '/retry') {
          d['status'] = 'fixing';
          round['status'] = 'fixing';
          return _json(200, d);
        }
        if (rest == '/questions/q1/answer') {
          final q = (d['questions']! as List).first as Map<String, Object?>;
          q['status'] = 'answered';
          q['answer'] = body['answer'];
          q['answered_by'] = '小刘';
          q['answered_at'] = _now;
          d['status'] = 'fixing';
          round['status'] = 'fixing';
          return _json(200, d);
        }
      }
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

Future<void> _settle(WidgetTester tester) async {
  for (var i = 0; i < 20; i++) {
    await tester.pump(const Duration(milliseconds: 50));
  }
}

Future<L> _start(WidgetTester tester, TicketServer server) async {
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
        // the camera and the album: a small picture each time
        picturePickerProvider.overrideWithValue(
          (source) async =>
              (name: source == PictureSource.camera ? 'IMG_0001.png' : 'shot.png', type: 'image/png', bytes: _png),
        ),
      ],
      child: const CcApp(),
    ),
  );
  await tester.pump();
  await tester.pump();
  final fields = find.byType(EditableText);
  await tester.enterText(fields.at(0), 'me@demo.test');
  await tester.enterText(fields.at(1), 'right');
  await tester.pump();
  await tester.tap(find.widgetWithText(CcPrimaryButton, lookupL(const Locale('zh')).authLogin));
  await _settle(tester);
  return lookupL(const Locale('zh'));
}

Future<void> _open(WidgetTester tester, String title) async {
  await tester.tap(find.text(title));
  await _settle(tester);
}

Future<void> _back(WidgetTester tester) async {
  await tester.tap(find.byIcon(CupertinoIcons.chevron_left));
  await _settle(tester);
}

void main() {
  testWidgets('reviewing and answering on the phone', (tester) async {
    final server = TicketServer();
    final l = await _start(tester, server);

    // L1, every check passed: one tap
    await _open(tester, '分组切换后列表卡住');
    expect(find.text(l.mTkDeliveryTitle(1)), findsOneWidget);
    await tester.tap(find.text(l.wbReviewApprove('a3f9c21')));
    await _settle(tester);
    expect(server.posts.last.$1, '/review');
    expect(server.posts.last.$2, containsPair('decision', 'approve'));
    expect(server.posts.last.$2, containsPair('delivery_digest', 'digest-1'));
    expect(server.posts.last.$2, containsPair('review_rev', 3));
    expect(find.text(l.wbStatusApproved(1)), findsOneWidget);
    expect(find.text(l.mTkReject), findsNothing);
    await _back(tester);

    // L1 with a check that did not hold: the card says so and leads to the log, the send-back takes it along, and the
    // box comes before the approval
    await _open(tester, '管理员切到销售部会卡');
    expect(find.text(l.mTkDeliveryUnchecked(1, 1)), findsOneWidget);
    expect(find.text(l.wbCheckFailedTypecheck), findsOneWidget);
    expect(find.text(l.wbCheckFailedWhy), findsOneWidget);
    await tester.tap(find.text(l.wbReviewApprove('a3f9c21')));
    await _settle(tester);
    await tester.tap(find.text(l.wbApproveSendBack));
    await _settle(tester);
    expect(
      tester.widget<CupertinoTextField>(find.byType(CupertinoTextField).last).controller!.text,
      contains('${l.wbCheckFailedTypecheck} · ${l.wbCheckFailedRepo('demo-web')} · src/money.ts(18,9): error TS2322'),
    );
    await tester.tap(find.text(l.obCancel));
    await _settle(tester);
    await tester.tap(find.text(l.wbReviewApprove('a3f9c21')));
    await _settle(tester);
    expect(find.text(l.wbApproveFailed(1)), findsOneWidget);
    expect(find.text(l.mTkAckLocked), findsOneWidget);
    final sent = server.posts.length;
    await tester.tap(find.text(l.mTkAckLocked));
    await _settle(tester);
    expect(server.posts.length, sent);
    await tester.tap(find.text(l.wbApproveAck(1)));
    await _settle(tester);
    await tester.tap(find.text(l.wbReviewApprove('a3f9c21')).last);
    await _settle(tester);
    expect(server.posts.length, sent + 1);
    expect(server.posts.last.$2, containsPair('accept_failed_checks', true));
    expect(find.text(l.wbStatusApproved(1)), findsOneWidget);
    await _back(tester);

    // L2: approved on a computer; sent back from here with a reason
    await _open(tester, '改了登录鉴权');
    expect(find.text(l.mTkL2Locked), findsOneWidget);
    expect(find.text(l.wbReviewApprove('a3f9c21')), findsNothing);
    await tester.tap(find.text(l.mTkReject));
    await _settle(tester);
    await tester.tap(find.text(l.wbRejectCatStillBroken));
    await tester.enterText(find.byType(CupertinoTextField).last, '管理员切到销售部还是会卡');
    await tester.pump();
    await tester.tap(find.text(l.wbRejectSubmit));
    await _settle(tester);
    expect(server.posts.last.$2, containsPair('decision', 'reject'));
    expect(server.posts.last.$2, containsPair('comment', '管理员切到销售部还是会卡'));
    expect(server.posts.last.$2, containsPair('reject_category', 'still_broken'));
    expect(find.text(l.wbStatusRework(1)), findsOneWidget);
    await _back(tester);

    // the Bot's question: one tap answers it
    await _open(tester, '按部门筛选后列表没变化');
    expect(find.text(l.wbStatusAsking), findsOneWidget);
    await tester.tap(find.text('用普通员工'));
    await _settle(tester);
    expect(server.posts.last.$1, '/questions/q1/answer');
    expect(server.posts.last.$2, containsPair('answer', '用普通员工'));
    expect(server.posts.last.$2, containsPair('save_rule', false));
    expect(find.text(l.mTkAdopted), findsOneWidget);

    // every call to the workspace said it came from the phone
    expect(server.clients, {'mobile'});
  });

  testWidgets('the change on the phone: a line with the send-back, files marked seen, L2 approved with a tick, 发到 PC', (
    tester,
  ) async {
    final server = TicketServer();
    final l = await _start(tester, server);

    // the project lets the phone approve L2: files marked seen are not counted, 审核通过 is there
    await _open(tester, '切换分组时取消旧请求');
    expect(find.text(l.wbReviewApprove('a3f9c21')), findsOneWidget);
    await tester.tap(find.text(l.mTkTabCode(2)));
    await _settle(tester);
    expect(find.text(l.mCodeTitle), findsOneWidget);
    expect(find.text('GroupPicker.tsx'), findsOneWidget);
    expect(find.text('1 / 2'), findsOneWidget);

    // a line picked, stretched over three with a long press, and taken along
    await tester.tap(find.textContaining('reqRef.current?.abort()', findRichText: true));
    await _settle(tester);
    expect(find.text(l.rvCodeLine(45)), findsOneWidget);
    await tester.longPress(find.textContaining('req.promise.then', findRichText: true));
    await _settle(tester);
    expect(find.text(l.mCodeLines(45, 3, 47)), findsOneWidget);
    expect(find.text(l.rvCodeAskPhLines), findsOneWidget);
    await tester.tap(find.text(l.mCodeAttach));
    await _settle(tester);
    expect(find.text(l.mTkAttachedNote), findsOneWidget);

    // each file marked seen; one the snapshot did not hold says why
    await tester.tap(find.text(l.mCodeSeenFile));
    await _settle(tester);
    expect(server.posts.last.$1, '/rounds/1/marks');
    expect(server.posts.last.$2, {'kind': 'file', 'key': 'demo-web/src/GroupPicker.tsx', 'seen': true});
    expect(find.text(l.mCodeSeenCount(2, 1)), findsOneWidget);
    await tester.tap(find.text('1 / 2'));
    await _settle(tester);
    await tester.tap(find.text('src/list.ts'));
    await _settle(tester);
    expect(find.text(l.rvCodeFileMissingTooLarge), findsOneWidget);
    await tester.tap(find.text(l.mCodeSeenFile));
    await _settle(tester);
    expect(find.text(l.mCodeSeenCount(2, 2)), findsOneWidget);

    // 审核通过 asks to confirm the L2 change once more
    await tester.tap(find.text(l.wbReviewApprove('a3f9c21')));
    await _settle(tester);
    expect(find.text(l.mTkL2Ack(2)), findsOneWidget);
    expect(find.text(l.mTkAckLocked), findsOneWidget);
    await tester.tap(find.text(l.mTkL2Ack(2)));
    await _settle(tester);
    expect(find.text(l.mTkAckLocked), findsNothing);
    await tester.tap(find.text(l.obCancel));
    await _settle(tester);

    // 发到 PC from the menu
    await tester.tap(find.byIcon(CupertinoIcons.ellipsis));
    await _settle(tester);
    await tester.tap(find.text(l.mTkSendToPc));
    await _settle(tester);
    expect(server.posts.last.$1, '/send-to-pc');
    expect(find.text(l.mTkSendToPcDone), findsOneWidget);
    await tester.tap(find.text(l.plActionOk));
    await _settle(tester);

    // 打回 takes the line along
    await tester.tap(find.text(l.mTkReject));
    await _settle(tester);
    expect(find.text('GroupPicker.tsx:45–47'), findsOneWidget);
    await tester.enterText(find.byType(CupertinoTextField).last, '第 45 行之后加载态没收起来');
    await tester.pump();
    await tester.tap(find.text(l.wbRejectSubmit));
    await _settle(tester);
    expect(server.posts.last.$1, '/review');
    expect(server.posts.last.$2['location'], {
      'repo': 'demo-web',
      'path': 'src/GroupPicker.tsx',
      'line': 45,
      'end_line': 47,
      'text': '+   reqRef.current?.abort();\n+   const req = abortable(fetchMembers(id));\n+   req.promise.then(l => {',
    });
    expect(server.clients, {'mobile'});
  });

  testWidgets('本单 AI on the phone: picked lines asked about and the Bot told how to change them, a typed answer', (
    tester,
  ) async {
    final server = TicketServer();
    final l = await _start(tester, server);
    String typed() => tester.widget<CupertinoTextField>(find.byType(CupertinoTextField).last).controller!.text;

    // a picked line asked why: the answer shows under it once it comes, with the line it relied on
    await _open(tester, '切换分组时取消旧请求');
    await tester.tap(find.text(l.mTkTabCode(2)));
    await _settle(tester);
    await tester.tap(find.textContaining('reqRef.current?.abort()', findRichText: true));
    await _settle(tester);
    expect(find.text(l.rvCodeAskPh), findsOneWidget);
    await tester.tap(find.text(l.rvCodeWhyLine));
    await _settle(tester);
    final prefix = l.rvCodeAskLine('GroupPicker.tsx:45', 'reqRef.current?.abort();', 1);
    expect(server.posts.last.$1, '/ai');
    expect(server.posts.last.$2, {'text': '$prefix${l.rvCodeWhyLine}'});
    expect(find.text(l.rvCodeAiThinking), findsOneWidget);
    // one question at a time: the input under the lines and the one at the bottom both wait
    expect(find.text(l.wbAiPlaceholderBusy), findsNWidgets(2));
    await tester.pump(const Duration(milliseconds: 1600));
    await _settle(tester);
    expect(find.text('改成可取消的请求，旧的晚返回时直接丢掉。'), findsOneWidget);
    expect(find.text('GroupPicker.tsx:45-47'), findsOneWidget);
    expect(find.text(l.rvCodeWhyLine), findsOneWidget);
    expect(find.text(l.rvCodeAskPhMore), findsOneWidget);

    // the same input says how the Bot should change it: the card to confirm comes under the line
    await tester.enterText(find.widgetWithText(CupertinoTextField, l.rvCodeAskPhMore), '加载失败时也要收起加载态');
    await tester.testTextInput.receiveAction(TextInputAction.send);
    await _settle(tester);
    expect(server.posts.last.$1, '/ai');
    expect(server.posts.last.$2, {'text': '$prefix加载失败时也要收起加载态'});
    await tester.pump(const Duration(milliseconds: 1600));
    await _settle(tester);
    expect(find.text('加载失败时也要收起加载态'), findsOneWidget);
    expect(find.text(l.astCardBotTitle), findsOneWidget);
    expect(find.text(l.astCardBotWayReject), findsOneWidget);
    await tester.ensureVisible(find.text(l.astCardBotConfirmReject));
    await tester.pump();
    await tester.tap(find.text(l.astCardBotConfirmReject));
    await _settle(tester);
    expect(server.posts.last.$1, '/assistant/actions/a1/resolve');
    expect(server.posts.last.$2, {'decision': 'confirm', 'token': 't1'});
    expect(find.text(l.astCardBotExecutedReject), findsOneWidget);
    await _back(tester);

    // both questions are in the conversation too
    expect(find.text('改成可取消的请求，旧的晚返回时直接丢掉。'), findsOneWidget);
    expect(find.text(l.wbStatusRework(1)), findsOneWidget);
    await _back(tester);

    // 我来人工复现: the answer starts in the input, typed on and sent to the Bot
    await _open(tester, '按部门筛选后列表没变化');
    expect(find.text(l.wbAiPlaceholderAnswer), findsOneWidget);
    await tester.tap(find.text(l.wbQuestionReproduced));
    await _settle(tester);
    expect(typed(), l.wbQuestionReproducedPrefix);
    await tester.enterText(find.byType(CupertinoTextField).last, '${l.wbQuestionReproducedPrefix}普通员工能复现');
    await tester.pump();
    await tester.tap(find.byIcon(CupertinoIcons.arrow_up));
    await _settle(tester);
    expect(server.posts.last.$1, '/questions/q1/answer');
    expect(server.posts.last.$2, {'answer': '${l.wbQuestionReproducedPrefix}普通员工能复现', 'save_rule': false});
    expect(find.text(l.mTkAdopted), findsOneWidget);
    expect(server.clients, {'mobile'});
  });

  testWidgets('evidence and logs on the phone: shots seen, a shot sent back, a retry with a note, the whole file', (
    tester,
  ) async {
    final server = TicketServer()
      ..evidence = true
      ..fullFiles = true;
    final l = await _start(tester, server);

    // the round stopped at its fix: the log opens on the error, and the Bot is sent back to it with a note
    await _open(tester, '筛选条件保存后丢失');
    await tester.tap(find.text(l.mTkTabLog));
    await _settle(tester);
    expect(find.text('收单 · 复现'), findsOneWidget);
    expect(find.text(l.mLogErrorTitle), findsOneWidget);
    expect(find.text(l.rvLogExit(1)), findsOneWidget);
    expect(find.textContaining('Expected 3 members, got 5', findRichText: true), findsOneWidget);
    await tester.tap(find.text(l.mLogRetry));
    await _settle(tester);
    expect(find.text(l.rvLogNeedTitle), findsOneWidget);
    await tester.enterText(find.byType(CupertinoTextField).last, '用管理员账号复现');
    await tester.pump();
    await tester.tap(find.text(l.rvLogRetry));
    await _settle(tester);
    expect(server.posts.last.$1, '/retry');
    expect(server.posts.last.$2, {'note': '用管理员账号复现'});
    expect(find.text(l.mLogRetry), findsNothing);
    await _back(tester);

    // the evidence: a shot marked seen on its card, then the one after the fix in the large view, sent back with it
    await _open(tester, '切换分组时取消旧请求');
    await tester.tap(find.text(l.mTkTabEvidence(0)));
    await _settle(tester);
    expect(find.text(l.wbDeliveryUnseen), findsNWidgets(2));
    await tester.tap(find.text(l.wbDeliveryUnseen).first);
    await _settle(tester);
    expect(server.posts.last.$1, '/rounds/1/marks');
    expect(server.posts.last.$2, {'kind': 'evidence', 'key': 'base-group-list', 'seen': true});
    expect(find.text(l.wbDeliverySeen), findsOneWidget);
    // the step reads 「截图 group-list」 too: the link is the one on its right
    final link = find.text(l.rvEvSeeShot('group-list')).last;
    await tester.ensureVisible(link);
    await tester.pump();
    await tester.tap(link);
    await _settle(tester);
    expect(find.text(l.rvPvImages), findsOneWidget);
    expect(find.text('2 / 2'), findsOneWidget);
    await tester.tap(find.text(l.rvEvSee));
    await _settle(tester);
    expect(server.posts.last.$2, {'kind': 'evidence', 'key': 'head-group-list', 'seen': true});
    expect(find.text(l.rvEvUnsee), findsOneWidget);
    await tester.tap(find.text(l.rvPvReject));
    await _settle(tester);
    final words = l.rvAboutImage('${l.rvEvTagAfter} · group-list');
    expect(tester.widget<CupertinoTextField>(find.byType(CupertinoTextField).last).controller!.text, words);
    await tester.tap(find.text(l.wbRejectSubmit));
    await _settle(tester);
    expect(server.posts.last.$1, '/review');
    expect(server.posts.last.$2, containsPair('comment', words));
    // the shot itself went along
    expect(server.posts.last.$2, containsPair('attachment_ids', ['img2']));
    await tester.tap(find.text(l.mPvBackEvidence));
    await _settle(tester);
    await _back(tester);

    // the whole file from a picked line, the line taken along with the send-back from there
    await _open(tester, '分组切换后列表卡住');
    await tester.tap(find.text(l.mTkTabCode(2)));
    await _settle(tester);
    await tester.tap(find.textContaining('reqRef.current?.abort()', findRichText: true));
    await _settle(tester);
    await tester.tap(find.text(l.mCodeFullFile));
    await _settle(tester);
    expect(find.text(l.mPvBackCode), findsOneWidget);
    expect(find.text('GroupPicker.tsx'), findsOneWidget);
    expect(find.text(l.rvPvCopy(45)), findsOneWidget);
    await tester.tap(find.text(l.rvPvReject));
    await _settle(tester);
    expect(find.text('GroupPicker.tsx:45'), findsOneWidget);
    expect(server.clients, {'mobile'});
  });

  testWidgets('发布 on the phone: the Dock list, a release retested from there, the ticket\'s 发布 tab', (tester) async {
    final server = TicketServer();
    final l = await _start(tester, server);
    final app = ProviderScope.containerOf(tester.element(find.byType(CcApp)));

    // Dock「发布」: the release waiting on the caller's retest, in its group
    app.read(shellTabProvider.notifier).select(CcTab.release);
    await _settle(tester);
    expect(find.text(l.relListTitle), findsWidgets);
    expect(find.text(l.relGroupWaiting), findsOneWidget);
    await _open(tester, l.relListRow('测试环境', 'M-1'));

    // the release: the ticket it belongs to, the five steps, and 复测 at the bottom on the version that was built
    expect(find.text('${l.mRelOpenTicket} ›'), findsOneWidget);
    expect(find.text(l.relStepReleaseTest), findsWidgets);
    expect(find.text(l.mRelRetestOn('a3f9c21', 'v1.4.3-rc.2')), findsOneWidget);
    expect(find.text(l.mRelYouTest), findsOneWidget);
    expect(find.byType(TintButton), findsOneWidget);
    await tester.tap(find.text(l.relPillRetestPassed).last);
    await _settle(tester);
    expect(server.posts.last.$1, '/delivery/retest');
    expect(server.posts.last.$2, containsPair('decision', 'pass'));
    expect(server.posts.last.$2, containsPair('release_task_id', 'rt1'));
    expect(find.byType(TintButton), findsNothing);
    expect(find.text(l.mRelYouTest), findsNothing);

    // 进入工单 › → the ticket's 发布 tab says the same; with nothing to do there, the review dock stays
    await tester.tap(find.text('${l.mRelOpenTicket} ›'));
    await _settle(tester);
    await tester.tap(find.text(l.wbTabRelease));
    await _settle(tester);
    expect(find.text(l.relEnvTagRetestPassed), findsWidgets);
    expect(find.text(l.wbReviewApprove('a3f9c21')), findsOneWidget);
    expect(server.clients, {'mobile'});
  });

  testWidgets('an approval step before production: who decides, what it is about, 打回 with a reason, 通过', (
    tester,
  ) async {
    final server = TicketServer()..deliveries['1'] = _approvalDelivery();
    final l = await _start(tester, server);
    final app = ProviderScope.containerOf(tester.element(find.byType(CcApp)));
    app.read(shellTabProvider.notifier).select(CcTab.release);
    await _settle(tester);
    expect(find.text(l.relGroupWaiting), findsOneWidget);
    expect(find.text(l.relListRetested(l.relPillApprovalYou)), findsOneWidget);
    await _open(tester, l.relListRow('正式环境', 'M-1'));

    // the step in the template's own words, above the steps it holds up; what approvers said before
    expect(find.text('负责人审批'), findsOneWidget);
    expect(find.text('发正式前由负责人确认'), findsOneWidget);
    expect(find.text(l.relApprovalWho(l.relApprovalReleasers)), findsOneWidget);
    expect(find.text('“回归没跑全”'), findsOneWidget);
    expect(find.text(l.relPkgTestedVersion('v1.4.3-rc.2')), findsOneWidget);
    expect(find.text(l.relEnvRebuild), findsOneWidget);

    // 看改动 › opens the ticket's change
    await tester.ensureVisible(find.text(l.relPkgOpenChange));
    await tester.tap(find.text(l.relPkgOpenChange));
    await _settle(tester);
    expect(find.byType(ChangePage), findsOneWidget);
    await _back(tester);

    // 打回 cannot go without a reason
    await tester.tap(find.byType(TintButton));
    await _settle(tester);
    expect(find.text(l.relApprovalRejectTitle('负责人审批')), findsOneWidget);
    await tester.tap(find.text(l.wbRejectSubmit));
    await _settle(tester);
    expect(server.posts.where((p) => p.$1 == '/delivery/approval'), isEmpty);
    await tester.tap(find.text(l.mkCancel));
    await _settle(tester);

    await tester.tap(find.text(l.relRecPass));
    await _settle(tester);
    expect(server.posts.last.$1, '/delivery/approval');
    expect(server.posts.last.$2, containsPair('decision', 'approve'));
    expect(find.byType(TintButton), findsNothing);
  });

  testWidgets('an approval step of someone else: where it stands, and no buttons', (tester) async {
    final d = _approvalDelivery();
    (d['can']! as Map)['approve'] = false;
    ((d['nodes']! as List).cast<Map<String, Object?>>().firstWhere((n) => n['stage'] == 'approval'))['approvers'] = {
      'type': 'users',
      'users': ['u2'],
    };
    d['people'] = {'u1': '小刘', 'u2': '张悦'};
    d['approval_records'] = <Object>[];
    final l = await _start(tester, TicketServer()..deliveries['1'] = d);
    final app = ProviderScope.containerOf(tester.element(find.byType(CcApp)));
    app.read(shellTabProvider.notifier).select(CcTab.release);
    await _settle(tester);
    expect(find.text(l.relGroupRunning), findsOneWidget);
    expect(find.text(l.relListRetested(l.relPillApprovalWait)), findsOneWidget);
    await _open(tester, l.relListRow('正式环境', 'M-1'));
    expect(find.text('张悦'), findsWidgets);
    expect(find.text(l.relApprovalNamed), findsOneWidget);
    expect(find.text(l.relRecApprovalTitle), findsNothing);
    expect(find.byType(TintButton), findsNothing);
    expect(find.text(l.relRecPass), findsNothing);
  });

  testWidgets('a ticket waiting for an executor: the guide when none is online, the queue card when one is', (
    tester,
  ) async {
    final wait = <String, Object?>{
      'engine_id': 'e1',
      'engine_name': 'Pi',
      'route_no': null,
      'since': _now,
      'online_name': null,
      'last': {'name': '小刘的 Mac', 'at': _now},
    };
    final server = TicketServer()
      ..put({..._detail('7', '导出按钮没反应', 'fixing', _round(status: 'fixing')), 'waiting_runner': wait});
    final l = await _start(tester, server);

    // none online: what there is (the last one that ran this engine) and how to start it from the PC
    await _open(tester, '导出按钮没反应');
    expect(find.text(l.mRnTitle), findsOneWidget);
    expect(find.text(l.mRnSub('Pi')), findsOneWidget);
    expect(find.text('小刘的 Mac'), findsOneWidget);
    expect(find.text(l.mRnOff), findsOneWidget);
    await _back(tester);

    // another one online: no guide, the ticket only waits its turn
    wait['online_name'] = '小王的 Mac';
    await _open(tester, '导出按钮没反应');
    expect(find.text(l.wbStatusWaitingRunner(1)), findsWidgets);
    expect(find.text(l.mRnTitle), findsNothing);
  });

  testWidgets('pictures on the phone: a photo with the send-back, a picture asked about with 本单 AI', (tester) async {
    final server = TicketServer();
    final l = await _start(tester, server);

    // 打回 with a photo: uploaded as soon as it is taken, then sent back by its id
    await _open(tester, '改了登录鉴权');
    await tester.tap(find.text(l.mTkReject));
    await _settle(tester);
    expect(find.text(l.mAttTitle(attachmentsPerMessage)), findsOneWidget);
    await tester.tap(find.text(l.mAttCamera));
    await _settle(tester);
    expect(server.posts.last.$1, '/attachments');
    expect(server.posts.last.$2, {
      'name': 'IMG_0001.png',
      'content_type': 'image/png',
      'data_base64': base64Encode(_png),
    });
    expect(find.bySemanticsLabel(l.mAttRemove), findsOneWidget);
    await tester.enterText(find.byType(CupertinoTextField).last, '登录后还是白屏，见照片');
    await tester.pump();
    await tester.tap(find.text(l.wbRejectSubmit));
    await _settle(tester);
    expect(server.posts.last.$1, '/review');
    expect(server.posts.last.$2, containsPair('attachment_ids', ['att1']));

    // 本单 AI: a picture from the album asked about; the question shows it under the words
    await tester.tap(find.byIcon(CupertinoIcons.paperclip));
    await _settle(tester);
    await tester.tap(find.text(l.mAttAlbum));
    await _settle(tester);
    expect(server.posts.last.$1, '/attachments');
    expect(server.posts.last.$2, containsPair('name', 'shot.png'));
    await tester.enterText(find.byType(CupertinoTextField).last, '这张图里的报错是什么');
    await tester.pump();
    await tester.tap(find.byIcon(CupertinoIcons.arrow_up));
    await _settle(tester);
    expect(server.posts.last.$1, '/ai');
    expect(server.posts.last.$2, containsPair('attachment_ids', ['att2']));
    expect(find.byType(AttachedPictures), findsOneWidget);
  });

  testWidgets('紧急回滚 on the phone: no entry without a rollback plugin, its page on the rollback with one', (
    tester,
  ) async {
    final server = TicketServer();
    final l = await _start(tester, server);
    final app = ProviderScope.containerOf(tester.element(find.byType(CcApp)));
    final detail = find.textContaining(l.relRbDetail, findRichText: true);

    // the release was taken off production: it says so, but there is nothing to open it in
    await _open(tester, '改了登录鉴权');
    await tester.tap(find.text(l.wbTabRelease));
    await _settle(tester);
    expect(find.text(l.relRbTitle('正式环境', 'v1.4.2')), findsOneWidget);
    expect(detail, findsNothing);
    await _back(tester);

    // a plugin that rolls back is on: 「看回滚详情」 opens its page in the extension slot on this rollback
    server.rollbackPlugin = true;
    app.invalidate(pluginPagesProvider);
    await _settle(tester);
    await _open(tester, '改了登录鉴权');
    await tester.tap(find.text(l.wbTabRelease));
    await _settle(tester);
    expect(detail, findsOneWidget);
    await tester.tap(detail);
    await _settle(tester);
    expect(app.read(shellTabProvider), CcTab.plugin);
    expect(app.read(pluginTabProvider), (key: 'rollback/main', focus: 'rb1'));
    expect(app.read(pluginFocusProvider), 'rb1');
    expect(find.text(l.mPluginDesktopBody('回滚')), findsOneWidget);
  });
}
