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
import 'dart:async';
import 'dart:convert';
import 'dart:typed_data';

import 'package:cloudcraft/app.dart';
import 'package:cloudcraft/core/ai_colleague.dart' show aiSessionProvider;
import 'package:cloudcraft/core/attachments.dart';
import 'package:cloudcraft/core/logs.dart' show ticketLookupsProvider;
import 'package:cloudcraft/core/item_page.dart';
import 'package:cloudcraft/core/plugins.dart';
import 'package:cloudcraft/gen/item_page.dart';
import 'package:cloudcraft/api/export.dart' show TicketSummary;
import 'package:cloudcraft/core/session.dart';
import 'package:cloudcraft/core/tickets.dart' show lastNight;
import 'package:cloudcraft/l10n/app_localizations.dart';
import 'package:cloudcraft/pages/ticket_page.dart';
import 'package:cloudcraft/tabs/code/change_page.dart' show ChangePage;
import 'package:cloudcraft/tabs/common/evidence_parts.dart' show EvidenceImage;
import 'package:cloudcraft/pages/review_dock.dart' show TintButton;
import 'package:cloudcraft/pages/night_parts.dart';
import 'package:cloudcraft/pages/shell_page.dart' show shellTabProvider;
import 'package:cloudcraft/pages/task_parts.dart' show OpenPill;
import 'package:cloudcraft/pages/work_parts.dart' show DataLine;
import 'package:cloudcraft/ui/page_parts.dart' show CcSheet;
import 'package:cloudcraft/main.dart' show noRetry;
import 'package:cloudcraft/ui/tab_bar.dart';
import 'package:cloudcraft/ui/widgets.dart';
import 'package:cupertino_ui/cupertino_ui.dart';
import 'package:dio/dio.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';

import 'phase.dart';
import 'work_fake.dart';

final _now = DateTime.now().toUtc().toIso8601String();

Map<String, Object?> _summary(Map<String, Object?> d) => {
  'id': d['id'],
  'no': d['no'],
  'title': d['title'],
  'status': d['status'],
  'phase': phaseOf(d['status']),
  'close_reason': null,
  'priority': 'P2',
  'kind': 'bug',
  'labels': <Object>[],
  'current_round': 1,
  'executor': 'bot',
  'reporter_name': '王敏',
  'people': 1,
  'said_by_me': false,
  'help_reason': null,
  'question_open': false,
  'no_credit': false,
  'missing': null,
  'finished': null,
  'is_assignee': true,
  'waiting_on_me': null,
  'source': null,
  'missing_fixer': false,
  'platform_pending': false,
  'prod_rolled_back': false,
  'updated_at': _now,
};

Map<String, Object?> _round({required String status, Map<String, Object?>? delivery, Map<String, Object?>? review}) => {
  'round_no': 1,
  'started_at': _now,
  'lessons': <Object?>[],
  'cause': 'initial',
  'repro_env': {'name': '测试环境', 'url': null, 'tier': 'test_gate', 'missing': null},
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
  'later': <Object>[],
  'stops': null,
  'resumed': 0,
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
  'claims': <Object>[],
  'executor': 'bot',
  'by': null,
  'skills': null,
  'diagnosis': null,
  'decisions': <Object>[],
  'not_done': <Object>[],
};

Map<String, Object?> _detail(
  String id,
  String title,
  String status,
  Map<String, Object?> round, {
  bool l2OnPhone = false,
}) => {
  'id': id,
  'no': 'M-$id',
  'title': title,
  'body': '',
  'priority': 'P2',
  'kind': 'bug',
  'labels': <Object>[],
  'status': status,
  'phase': phaseOf(status),
  'close_reason': null,
  'project_id': 'p1',
  'current_round': 1,
  'rev': 1,
  'is_assignee': true,
  'mobile_l2_approve': l2OnPhone,
  'actions': [
    {'id': 'item.send_back', 'can': status == 'in_review', 'why': null},
  ],
  'source': null,
  'missing_fixer': false,
  'attachments': <Object>[],
  'created_by_name': '林某',
  'assignees': <Object>[],
  'restart': null,
  'completion': null,
  'platform_confirms': <Object>[],
  'maybe_same': <Object>[],
  'late_reports': <Object>[],
  'cancelled': null,
  'can': {'merge': true},
  'source_recall': null,
  'no_credit': false,
  'round_task': null,
  'plugin_cards': <Object>[],
  'plugin_badges': <Object>[],
  'plugin_data': <Object>[],
  'owner_likely': false,
  'stages': null,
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
      'retest_planned': true,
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
  'stages': {'test': true, 'production': true},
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
  'setup_gaps': <Object>[],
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
  'stages': {'test': true, 'production': true},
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
  'stages': {'test': true, 'production': true},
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
    put(_detail('4', '按部门筛选后列表没变化', 'needs_help', _round(status: 'needs_help')));
    put(_detail('6', '筛选条件保存后丢失', 'needs_help', {..._round(status: 'needs_help'), 'flow_id': 'f1'}));
  }

  final tickets = <String, Map<String, Object?>>{};

  /// each ticket's release, by ticket id
  final deliveries = <String, Map<String, Object?>>{'1': _retestDelivery(), '3': _rolledBackDelivery()};

  /// a plugin that rolls back production is on (its page in the tab bar's extension slot)
  var rollbackPlugin = false;

  /// a plugin's tab on a ticket, made for computers
  var tabPlugin = false;

  /// one without a page of its own: the workbench draws what it says
  var linesPlugin = false;

  /// what the team made of the page of a work item, and which version that is
  Map<String, Object?> page = defaultItemPage;
  int? pageNo;

  /// pictures uploaded so far
  var uploads = 0;

  /// the round's record carries the browser repro and its shots; the snapshot holds whole files
  var evidence = false;

  /// what a ticket's round record says instead, by ticket
  final records = <String, Map<String, Object?>>{};
  var fullFiles = false;

  /// the reviewer's marks, `file:<repo>/<path>` and `evidence:<name>`
  final seen = <String>{};
  void put(Map<String, Object?> d) => tickets[d['id']! as String] = d;

  /// what the phone sent: route and body
  final posts = <(String, Map<Object?, Object?>)>[];

  /// the caller's conversation of the project: what was asked with references and what came back
  final topic = <Map<String, Object?>>[];
  final cards = <Map<String, Object?>>[];
  Map<String, Object?> _session() => {
    'id': 's5',
    'kind': 'project',
    'title': null,
    'parent_session_id': null,
    'project': {'id': 'p1', 'name': '审批'},
    'work_item_id': null,
    'about': null,
    'turn_state': 'idle',
    'pending_cards': cards.length,
    'created_at': _now,
    'updated_at': _now,
  };

  /// what the AI says to a question: why; to anything else a card to send the Bot back
  void _asked(Map<Object?, Object?> body) {
    final text = body['text']! as String;
    final why = text.endsWith('？');
    Map<String, Object?> item(String kind, String text, [Object? refs]) => {
      'id': topic.length + 1,
      'seq': topic.length + 1,
      'kind': kind,
      'text': text,
      'at': _now,
      'refs': ?refs,
    };
    topic
      ..add(item('user', text, body['refs']))
      ..add(item('assistant', why ? '改成可取消的请求，旧的晚返回时直接丢掉。' : '会把这段话交给 Bot，等你确认。'));
    if (!why) {
      cards.add({
        'id': 'c1',
        'description': '把 M-5 打回重修：$text',
        'risk_level': 'L1',
        'expires_at': DateTime.now().add(const Duration(minutes: 10)).toUtc().toIso8601String(),
        'mobile_allowed': true,
        'tool_name': 'x',
        'tier': 'workspace',
        'fields': <Object>[],
        'rationale': null,
        'created_at': DateTime.now().toUtc().toIso8601String(),
        'strong_auth': false,
        'taint_sources': <Object>[],
        'can_remember': false,
        'review_failed': false,
        'unexamined': false,
        'items': <Object>[],
        'total': null,
      });
    }
  }

  final clients = <Object?>{};

  /// what the AI searched the servers' logs for, by ticket, the newest first; read one a page
  final lookups = <String, List<Map<String, Object?>>>{};

  /// what each found, the newest first
  final entries = <String, List<Map<String, Object?>>>{};
  var rawViewers = 'managers';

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
      case 'GET /v1/workspaces/ws1/projects':
        return _json(200, {
          'items': [
            {
              'id': 'p1',
              'name': '审批',
              'slug': 'sp',
              'rev': 1,
              'needs_you': 0,
              'people': {'names': <String>[], 'total': 0},
              'last_at': '2027-01-01T00:00:00.000Z',
            },
          ],
          'next_cursor': null,
          'has_more': false,
        });
      case 'POST /v1/workspaces/ws1/lessons':
        posts.add(('/lessons', body));
        return _json(200, {
          'id': 'k1',
          'text': body['text'],
          'status': 'pending',
          'used_for': 'fix',
          'project_id': body['project_id'],
          'replaces': null,
          'rev': 1,
          'similar': <Object?>[],
          'deciders': ['王敏'],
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
      final ready = (deliveries['1']!['can']! as Map)['release_prod'] == true;
      return _json(200, {
        'items': [
          if (gate || ready)
            {
              ..._releaseRow(
                '1',
                '分组切换后列表卡住',
                ready ? 'release_ready' : 'approval',
                mine || ready ? 'waiting' : 'running',
              ),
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
    if (route == 'GET /v1/workspaces/ws1/item-page') {
      return _json(200, {
        'layout': pageNo == null ? null : {'version_no': pageNo, 'saved_by': '小刘', 'saved_at': _now},
        'can_edit': true,
        'page': page,
      });
    }
    if (route == 'GET /v1/workspaces/ws1/layouts/item_page/view') {
      return _json(200, {
        'layout': {'version_no': 3, 'saved_by': '小刘', 'saved_at': _now},
        'can_edit': true,
        'resolved_at': _now,
        'spec': {
          'root': 'p',
          'elements': {
            'p': {
              'type': 'page',
              'props': <String, Object?>{},
              'children': ['c'],
            },
            'c': {
              'type': 'card',
              'props': {'title': '这位客户'},
              'children': ['t'],
            },
            't': {
              'type': 'longtext',
              'props': {'text': '一行\n' * 12},
            },
          },
        },
      });
    }
    if (route == 'POST /v1/workspaces/ws1/modules/lines/views/tab/render') {
      return _json(200, {
        'content': {
          'text': '${body['ticket_id']} 一切正常',
          'fields': [
            {'label': '环境', 'value': '测试'},
          ],
          'actions': [
            {'label': '查看状态', 'tool': 'status', 'primary': true},
          ],
        },
      });
    }
    if (route == 'POST /v1/workspaces/ws1/modules/lines/tools/status/call') {
      posts.add(('/call', body));
      return _json(200, {
        'content': [
          {'type': 'text', 'text': '状态正常'},
        ],
      });
    }
    if (route == 'GET /v1/workspaces/ws1/views') {
      return _json(200, {
        'items': [
          if (linesPlugin)
            {
              'module_id': 'lines',
              'module_name': '测试插件',
              'module_version': '1.0.0',
              'icon': null,
              'view_id': 'tab',
              'slot': 'ticket.tabs',
              'title': '测试状态',
              'has_settings': false,
              'glyph': null,
              'ui': null,
              'app_url': null,
              'mobile': true,
              'host_scopes': const <String>[],
            },
          if (tabPlugin)
            {
              'module_id': 'fee',
              'module_name': '费用',
              'module_version': '1.0.0',
              'icon': null,
              'view_id': 'tab',
              'slot': 'ticket.tabs',
              'title': '费用',
              'has_settings': false,
              'glyph': null,
              'ui': 'ui://fee/tab',
              'app_url': null,
              'mobile': false,
              'host_scopes': const <String>[],
            },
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
      return _json(200, {
        'items': const <Object>[],
        'next_cursor': null,
        'has_more': false,
        'total': 0,
        'groups': const <Object>[],
        'counts': {'all': 0, 'installed': 0, 'mine': 0},
        'manage': {'visible': true, 'allowed': true, 'reason_code': null},
      });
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
    if (o.method == 'GET' && m?[2] == '/log-lookups') {
      final all = lookups[m![1]] ?? const [];
      final from = int.parse(o.queryParameters['cursor'] as String? ?? '0');
      final more = from + 1 < all.length;
      return _json(200, {
        'items': all.skip(from).take(1).toList(),
        'next_cursor': more ? '${from + 1}' : null,
        'has_more': more,
      });
    }
    if (RegExp(r'^GET /v1/workspaces/ws1/log-lookups/(\w+)/entries$').firstMatch(route) case final x?) {
      return entries[x[1]] == null
          ? _json(404, {'code': 'log_lookup.not_found', 'message': '这条查日志的记录已经不在了'})
          : _json(200, {'items': entries[x[1]], 'truncated': false});
    }
    if (route == 'GET /v1/workspaces/ws1/projects/p1/log-sources') {
      return _json(200, {
        'items': [
          {
            'id': 'ls1',
            'name': '考勤接口',
            'environment_id': 'e1',
            'environment_name': '测试环境',
            'env_tier': 'test',
            'kind': 'files',
            'enabled': true,
            'timezone': null,
            'place': {'name': 'Windows 笔记本', 'online': true, 'paths': 1},
            'location': {
              'kind': 'files',
              'runner_id': 'r1',
              'paths': ['/data/logs/a.log'],
            },
            'last_check': {'at': '2026-12-25T06:00:00.000Z', 'timed': true, 'line': 'x'},
            'last_lookup': null,
            'rev': 1,
          },
        ],
        'settings': {'raw_viewers': rawViewers, 'mask_fields': <Object>[]},
        'rev': 1,
        'can_manage': false,
        'managers': <Object>[],
        'runners': <Object>[],
        'services': <Object>[],
        'recent_lookups': 0,
      });
    }
    if (route == 'GET /v1/workspaces/ws1/ai/sessions') {
      return _json(200, {
        'items': [if (topic.isNotEmpty) _session()],
        'next_cursor': null,
        'has_more': false,
      });
    }
    if (route == 'POST /v1/workspaces/ws1/ai/projects/p1/session') return _json(200, {'id': 's5'});
    if (route == 'POST /v1/workspaces/ws1/ai/commands') {
      posts.add(('/ai/commands', body));
      if (body['type'] == 'send') _asked(body);
      return _json(200, {'client_msg_id': body['client_msg_id'], 'status': 'accepted', 'reason': null});
    }
    if (route == 'GET /v1/workspaces/ws1/ai/sessions/s5') {
      return _json(200, {
        'session': _session(),
        'turn': null,
        'last_end': null,
        'queued': <Object>[],
        'approvals': cards,
        'items': topic,
        'has_more': false,
        'head_seq': topic.length,
      });
    }
    if (route == 'POST /v1/workspaces/ws1/ai-guard/blocked/b1/release') {
      posts.add(('/ai-guard/blocked/b1/release', body));
      (((tickets['8']!['rounds']! as List).first as Map)['later']! as List).first['state'] = 'done';
      return _json(200, {'ok': true});
    }
    if (route == 'POST /v1/workspaces/ws1/ai/approvals/c1/decision') {
      posts.add(('/ai/approvals/c1/decision', body));
      cards.clear();
      return _json(200, {'status': 'done', 'decided_by_name': null});
    }
    if (m != null) {
      final d = tickets[m.group(1)]!;
      final rest = m.group(2) ?? '';
      if (o.method == 'GET' && rest.isEmpty) return _json(200, d);
      if (o.method == 'GET' && rest == '/rounds/1') {
        return _json(200, {..._record(d, seen, evidence: evidence, stopped: d['id'] == '6'), ...?records[d['id']]});
      }
      if (o.method == 'PUT' && rest == '/rounds/1/marks') {
        posts.add((rest, body));
        final key = '${body['kind']}:${body['key']}';
        body['seen'] == true ? seen.add(key) : seen.remove(key);
        return _json(200, {'seen': body['seen']});
      }
      if (o.method == 'GET' && rest == '/delivery') return _json(200, deliveries[d['id']]!);
      if (o.method == 'POST' && rest == '/attachments') {
        // the file itself is the body
        final bytes = [await for (final x in requestStream!) ...x];
        posts.add((rest, {'type': o.contentType, 'bytes': bytes, ...o.queryParameters}));
        uploads++;
        return _json(200, {'id': 'att$uploads', 'name': o.queryParameters['name']});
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
          ((d['actions']! as List).single as Map)['can'] = false;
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
          SessionConfig(baseUrl: 'http://cc.test', keychain: MemoryTokenStore(), adapter: WithWork(server)),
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

Future<void> _open(WidgetTester tester, String title) => openWorkNamed(tester, title);

/// 右上角「打开」里的一项
Future<void> _pick(WidgetTester tester, String label) async {
  await tester.tap(find.byType(OpenPill));
  await _settle(tester);
  await tester.tap(find.descendant(of: find.byType(CcSheet), matching: find.text(label)));
  await _settle(tester);
}

/// 「打开」里有哪几项
Future<List<String>> _openList(WidgetTester tester) async {
  await tester.tap(find.byType(OpenPill));
  await _settle(tester);
  final names = [for (final x in tester.widgetList<DataLine>(find.byType(DataLine))) x.title];
  await tester.tapAt(const Offset(200, 60));
  await _settle(tester);
  return names;
}

/// 任务信息里的一个操作
Future<void> _act(WidgetTester tester, L l, String label) async {
  await _pick(tester, l.mAicTaskInfo);
  final row = find.text(label);
  for (var i = 0; i < 20 && row.evaluate().isEmpty; i++) {
    await tester.drag(find.byType(CustomScrollView).last, const Offset(0, -300));
    await tester.pump();
  }
  await _see(tester, row.first);
  await tester.tap(row.first);
  await _settle(tester);
}

/// 一页右上角的「…」
Future<void> _pageMenu(WidgetTester tester, String label) async {
  await tester.tap(find.byIcon(CupertinoIcons.ellipsis));
  await _settle(tester);
  await tester.tap(find.text(label));
  await _settle(tester);
}

Future<void> _see(WidgetTester tester, Finder f) async {
  await tester.ensureVisible(f);
  await tester.pump();
}

Future<void> _back(WidgetTester tester) async {
  await tester.tap(find.byIcon(CupertinoIcons.chevron_left));
  await _settle(tester);
}

String _ago(int minutes) => DateTime.now().subtract(Duration(minutes: minutes)).toUtc().toIso8601String();

Map<String, Object?> _lookup(
  String id,
  String query,
  String outcome, {
  int ago = 5,
  int found = 0,
  bool truncated = false,
  bool raw = false,
}) => {
  'id': id,
  'at': _ago(ago),
  'ticket_id': '20',
  'ticket_no': 'M-20',
  'source_name': '考勤接口',
  'environment_name': '测试环境',
  'env_tier': 'test_gate',
  'place_name': 'Windows 笔记本',
  'query': query,
  'time_from': _ago(60),
  'time_to': null,
  'first_at': null,
  'found': found,
  'truncated': truncated,
  'outcome': outcome,
  'can_see_raw': raw,
};

void main() {
  testWidgets('what the AI looked up in the logs (SE10c): in its round, 看原文 for who may, never 没找到 for not read', (
    tester,
  ) async {
    final server = TicketServer();
    server.put({
      ..._detail('20', '补卡提交后一直转圈', 'fixing', _round(status: 'fixing')),
      'current_round': 2,
      'rounds': [
        {
          ..._round(
            status: 'delivered',
            delivery: {..._delivery('L1', const []), 'delivered_at': _ago(80)},
            review: {
              'result': 'rejected',
              'reviewer_id': 'u1',
              'reject_category': null,
              'location': null,
              'comment': '还是转',
              'at': _ago(70),
              'attachments': <Object>[],
            },
          ),
          'started_at': _ago(120),
        },
        {..._round(status: 'fixing'), 'round_no': 2, 'cause': 'code_rejected', 'started_at': _ago(65)},
      ],
    });
    server.lookups['20'] = [
      _lookup('d', 'calendar-service', 'offline', ago: 4),
      _lookup('c', '补卡失败', 'none', ago: 5, truncated: true),
      _lookup('b', '没有这句', 'none', ago: 6),
      _lookup('a', '/attendance/patch', 'found', ago: 7, found: 2, raw: true),
      _lookup('z', '上一轮搜的', 'found', ago: 100, found: 100, truncated: true, raw: true),
    ];
    server.entries['a'] = [
      {'at': null, 'text': 'WARN POST /attendance/patch 4980ms'},
      {'at': _ago(9), 'text': '2026-12-25 14:01:07,120 ERROR 补卡失败\nTimeoutException: 5000ms\n\tat PatchService.submit'},
    ];
    final l = await _start(tester, server);
    tester.view.physicalSize = const Size(402 * 3, 1600 * 3);
    await _settle(tester);
    await _open(tester, '补卡提交后一直转圈');

    double top(Finder f) => tester.getTopLeft(f).dy;
    // every page read, those of this round only, the first one first
    expect(find.text(l.logsSearched('上一轮搜的')), findsNothing);
    expect(top(find.text('还是转')), lessThan(top(find.text(l.logsSearched('/attendance/patch')))));
    expect(top(find.text(l.logsSearched('/attendance/patch'))), lessThan(top(find.text(l.logsSearched('没有这句')))));
    final offline = find.text(l.logsNotLookedWhy(l.logsWhyOffline('Windows 笔记本')));
    expect(find.text(l.logsGoOn), findsOneWidget);
    // read to the end, stopped before the end, only the latest: three different things
    expect(find.textContaining('\n${l.logsNone}'), findsOneWidget);
    expect(find.textContaining('\n${l.logsNoneUnfinished}'), findsOneWidget);
    expect(find.text(l.logsRawOpen), findsOneWidget);
    expect(find.text(l.mLogsHidden), findsNothing);

    await tester.tap(find.text(l.logsRawOpen).last);
    await _settle(tester);
    expect(find.text(l.logsFound(2)), findsOneWidget);
    expect(find.text('${l.mLogsMasked}${l.mLogsManagers}'), findsOneWidget);
    // the earliest first, its own stamp not said twice, the stack without its indent
    final error = find.textContaining('ERROR 补卡失败', findRichText: true);
    expect(top(error), lessThan(top(find.textContaining('WARN POST', findRichText: true))));
    final said = tester.widget<RichText>(error.last).text.toPlainText();
    expect(
      said,
      matches(RegExp(r'^(\d\d-\d\d )?\d\d:\d\d:\d\d ERROR 补卡失败\nTimeoutException: 5000ms\nat PatchService')),
    );
    await tester.tapAt(const Offset(200, 60));
    await _settle(tester);

    // 任务信息: every one, in one line each
    await _pick(tester, l.mAicTaskInfo);
    expect(find.text(l.logsRailWords), findsOneWidget);
    expect(find.text(l.logsN(2)), findsOneWidget);
    expect(find.text(l.logsNone), findsOneWidget);
    expect(offline, findsOneWidget);
    // 经过: each round's look in its own round
    await tester.tap(find.text(l.mTkRounds(2)));
    await _settle(tester);
    expect(top(find.text(l.logsSearched('上一轮搜的'))), lessThan(top(find.text(l.wbStepFix).first)));
    expect(top(find.text(l.logsSearched('上一轮搜的'))), lessThan(top(find.text('还是转'))));
    await _back(tester);
    await _back(tester);

    // someone who may not read it: no way in, said once under those in a row
    server.lookups['20'] = [_lookup('b', 'b', 'found', ago: 6, found: 1), _lookup('a', 'a', 'found', ago: 7, found: 2)];
    ProviderScope.containerOf(tester.element(find.byType(CcApp))).invalidate(ticketLookupsProvider('20'));
    await _settle(tester);
    expect(find.text(l.logsSearched('a')), findsOneWidget);
    expect(find.text(l.logsRawOpen), findsNothing);
    expect(find.text(l.mLogsHidden), findsOneWidget);
  });

  testWidgets('the result says so when no log could be read, and only then; a topic\'s own look is said there', (
    tester,
  ) async {
    final server = TicketServer();
    final started = {'started_at': _ago(30)};
    Map<String, Object?> done(String id, String title) => {
      ..._detail(id, title, 'in_review', {
        ..._round(status: 'delivered', delivery: _delivery('L1', const [])),
        ...started,
      }),
    };
    server
      ..put(done('20', '两次都没连上'))
      ..put(done('21', '第二次读到了'))
      ..put({
        ..._detail('5', '切换分组时取消旧请求', 'fixing', {..._round(status: 'fixing'), ...started}),
      });
    server.lookups['20'] = [_lookup('b', 'b', 'timeout', ago: 5), _lookup('a', 'a', 'offline', ago: 6)];
    server.lookups['21'] = [_lookup('d', 'd', 'none', ago: 5), _lookup('c', 'c', 'offline', ago: 6)];
    final own = _lookup('e', '话题里搜的', 'found', found: 3, raw: true);
    server.lookups['5'] = [own];
    const refs = [
      {'kind': 'work_item', 'id': '5', 'no': 'M-5', 'title': '切换分组时取消旧请求'},
    ];
    server.topic.addAll([
      {'id': 1, 'seq': 1, 'kind': 'user', 'text': '服务器报了什么？', 'at': _now, 'refs': refs},
      {'id': 2, 'seq': 2, 'kind': 'assistant', 'text': '先看看日志。', 'at': _now},
      {
        'id': 3,
        'seq': 3,
        'kind': 'tool',
        'text': '',
        'at': _now,
        'tool': {'name': 'search_logs', 'outcome': 'done'},
        'log_lookup': own,
      },
      {'id': 4, 'seq': 4, 'kind': 'assistant', 'text': '日历服务没回应。', 'at': _now},
    ]);
    final l = await _start(tester, server);
    tester.view.physicalSize = const Size(402 * 3, 1600 * 3);
    await _settle(tester);
    final unseen = find.textContaining(l.logsNeverLooked(''));

    await _open(tester, '两次都没连上');
    expect(find.text(l.logsNeverLooked(l.logsWhyTimeout('Windows 笔记本'))), findsOneWidget);
    await _back(tester);
    await _open(tester, '第二次读到了');
    expect(find.text(l.logsSearched('d')), findsOneWidget);
    expect(unseen, findsNothing);
    await _back(tester);

    await _open(tester, '切换分组时取消旧请求');
    // said once, where it was looked up: after the words before it, before those after
    final look = find.text(l.logsSearched('话题里搜的'));
    expect(look, findsOneWidget);
    expect(tester.getTopLeft(find.text('先看看日志。')).dy, lessThan(tester.getTopLeft(look).dy));
    expect(tester.getTopLeft(look).dy, lessThan(tester.getTopLeft(find.text('日历服务没回应。')).dy));
  });

  testWidgets('reviewing and answering on the phone', (tester) async {
    final server = TicketServer();
    final l = await _start(tester, server);

    // L1, every check passed: one tap
    await _open(tester, '分组切换后列表卡住');
    // what it came to is all there, before the conversation; nothing was settled for them, so nothing says so
    expect(find.text(l.mTkResult), findsOneWidget);
    expect(find.text(l.mTkWhy), findsOneWidget);
    expect(find.text(l.mTkDid), findsOneWidget);
    expect(find.text('切换分组时旧请求晚返回，覆盖新数据'), findsOneWidget);
    expect(find.text(l.wbResultChecked), findsOneWidget);
    expect(find.text(l.wbResultDecided(0)), findsNothing);
    await tester.tap(find.text(l.workDoItemApprove));
    await _settle(tester);
    expect(server.posts.last.$1, '/review');
    expect(server.posts.last.$2, containsPair('decision', 'approve'));
    expect(server.posts.last.$2, containsPair('delivery_digest', 'digest-1'));
    expect(server.posts.last.$2, containsPair('review_rev', 3));
    // its test release went through by itself: the next step is the caller's, said where the status stands
    expect(find.widgetWithText(CcPrimaryButton, l.workDoReleaseRetest), findsOneWidget);
    await tester.tap(find.text(l.workDoReleaseRetest));
    await _settle(tester);
    expect(server.posts.last.$1, '/delivery/retest');
    expect(server.posts.last.$2, containsPair('release_task_id', 'rt1'));
    await _back(tester);

    // L1 with a check that did not hold: the card says so and leads to the log, the send-back takes it along, and the
    // box comes before the approval
    await _open(tester, '管理员切到销售部会卡');
    expect(find.text(l.wbCheckFailedTypecheck), findsOneWidget);
    expect(find.text(l.wbCheckFailedWhy), findsOneWidget);
    await tester.tap(find.text(l.workDoItemApprove));
    await _settle(tester);
    await tester.tap(find.text(l.wbApproveSendBack));
    await _settle(tester);
    expect(
      tester.widget<CupertinoTextField>(find.byType(CupertinoTextField).last).controller!.text,
      contains('${l.wbCheckFailedTypecheck} · ${l.wbCheckFailedRepo('demo-web')} · src/money.ts(18,9): error TS2322'),
    );
    await tester.tap(find.text(l.obCancel));
    await _settle(tester);
    await tester.tap(find.text(l.workDoItemApprove));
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
    expect(find.text(l.workDoItemApprove), findsNothing);
    await _back(tester);

    // L2: approved on a computer; sent back from here with a reason
    await _open(tester, '改了登录鉴权');
    expect(find.text(l.mTkL2Locked), findsOneWidget);
    expect(find.text(l.workDoItemApprove), findsNothing);
    await _act(tester, l, l.mTkReject);
    await tester.tap(find.text(l.wbRejectCatStillBroken));
    await tester.enterText(find.byType(CupertinoTextField).last, '管理员切到销售部还是会卡');
    await tester.pump();
    await tester.tap(find.text(l.wbRejectSubmit));
    await _settle(tester);
    expect(server.posts.last.$2, containsPair('decision', 'reject'));
    expect(server.posts.last.$2, containsPair('comment', '管理员切到销售部还是会卡'));
    expect(server.posts.last.$2, containsPair('reject_category', 'still_broken'));
    await _back(tester);
    expect(find.textContaining('管理员切到销售部还是会卡'), findsNothing);
    await _back(tester);

    // every call to the workspace said it came from the phone
    expect(server.clients, {'mobile'});
  });

  testWidgets('sent back with 以后都这样 (SE8): greyed until words are there, remembered after the send-back', (
    tester,
  ) async {
    final server = TicketServer();
    ((server.tickets['3']!['rounds']! as List).first as Map)['lessons'] = [
      {
        'text': '撤回后要清掉草稿缓存',
        'by': {'name': '周宁', 'me': false, 'left': true},
      },
      {'text': '新代码用 /v2/flow', 'by': null},
    ];
    final l = await _start(tester, server);
    await _open(tester, '改了登录鉴权');
    await tester.scrollUntilVisible(find.text(l.mTeachRound(2)), -200, scrollable: find.byType(Scrollable).last);
    await tester.tap(find.text(l.mTeachRound(2)));
    await _settle(tester);
    expect(find.text('撤回后要清掉草稿缓存'), findsOneWidget);
    expect(find.text(l.rememberedByLeft('周宁')), findsOneWidget);

    await _act(tester, l, l.mTkReject);
    final box = find.widgetWithText(CcCheckbox, l.wbRejectAlways('审批'));
    expect(tester.widget<CcCheckbox>(box).onChanged, isNull);
    await tester.enterText(find.byType(CupertinoTextField).last, '用组件库里现成的日期选择');
    await tester.pump();
    expect(tester.widget<CcCheckbox>(box).value, isFalse);
    await tester.tap(box);
    await tester.pump();
    await tester.tap(find.text(l.wbRejectSubmit));
    await _settle(tester);
    expect(server.posts[server.posts.length - 2].$1, '/review');
    expect(server.posts.last.$1, '/lessons');
    expect(server.posts.last.$2, {
      'text': '用组件库里现成的日期选择',
      'project_id': 'p1',
      'source_ticket_id': '3',
      'source': 'review',
    });
    expect(find.text(l.rememberedAsked('王敏')), findsOneWidget);
    await tester.pump(const Duration(seconds: 7));
    expect(find.text(l.rememberedAsked('王敏')), findsNothing);
  });

  testWidgets('the change on the phone: a line with the send-back, files marked seen, L2 approved with a tick, 发到 PC', (
    tester,
  ) async {
    final server = TicketServer();
    final l = await _start(tester, server);

    // the project lets the phone approve L2: files marked seen are not counted, 审核通过 is there
    await _open(tester, '切换分组时取消旧请求');
    expect(find.text(l.workDoItemApprove), findsOneWidget);
    await tester.tap(find.text(l.mTkFilesSee(2)));
    await _settle(tester);
    expect(find.text(l.mTkPageCode), findsOneWidget);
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
    await tester.drag(find.byType(ListView).last, const Offset(0, -600));
    await _settle(tester);
    await tester.tap(find.text(l.mCodeSeenFile));
    await _settle(tester);
    expect(server.posts.last.$1, '/rounds/1/marks');
    expect(server.posts.last.$2, {'kind': 'file', 'key': 'demo-web/src/GroupPicker.tsx', 'seen': true});
    expect(find.text(l.mCodeSeenCount(2, 1)), findsOneWidget);
    await tester.drag(find.byType(ListView).last, const Offset(0, 900));
    await _settle(tester);
    await tester.tap(find.text('1 / 2'));
    await _settle(tester);
    await tester.tap(find.text('src/list.ts'));
    await _settle(tester);
    expect(find.text(l.rvCodeFileMissingTooLarge), findsOneWidget);
    await tester.tap(find.text(l.mCodeSeenFile));
    await _settle(tester);
    expect(find.text(l.mCodeSeenCount(2, 2)), findsOneWidget);

    // 审核通过 asks to confirm the L2 change once more
    await tester.tap(find.text(l.workDoItemApprove));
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
    expect(find.text('GroupPicker.tsx:45–47'), findsWidgets);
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

  testWidgets('the ticket\'s AI on the phone: picked lines asked about and the Bot told how to change them', (
    tester,
  ) async {
    final server = TicketServer();
    final l = await _start(tester, server);
    Map<Object?, Object?> sent() => server.posts.last.$2;

    // a picked line asked why: the caller's topic of the ticket is made and the words go in with the line as a
    // reference, not pasted in (06 §16.1); the answer shows under it
    await _open(tester, '切换分组时取消旧请求');
    await tester.tap(find.text(l.mTkFilesSee(2)));
    await _settle(tester);
    await tester.tap(find.textContaining('reqRef.current?.abort()', findRichText: true));
    await _settle(tester);
    expect(find.text(l.rvCodeAskPh), findsOneWidget);
    await tester.tap(find.text(l.rvCodeWhyLine));
    await _settle(tester);
    expect(server.posts.last.$1, '/ai/commands');
    expect(sent()['text'], l.rvCodeWhyLine);
    final ref = (sent()['refs']! as List).single as Map;
    expect((ref['kind'], ref['work_item_id'], ref['round_no']), ('code', '5', 1));
    expect((ref['location']! as Map)['line'], 45);
    await _settle(tester);
    expect(find.text('改成可取消的请求，旧的晚返回时直接丢掉。'), findsOneWidget);
    expect(find.text(l.rvCodeWhyLine), findsOneWidget);
    expect(find.text(l.rvCodeAskPhMore), findsOneWidget);

    // the same input says how the Bot should change it: the topic's card to confirm comes under the line
    await tester.enterText(find.widgetWithText(CupertinoTextField, l.rvCodeAskPhMore), '加载失败时也要收起加载态');
    await tester.testTextInput.receiveAction(TextInputAction.send);
    await _settle(tester);
    expect(server.posts.last.$1, '/ai/commands');
    expect((sent()['session_id'], sent()['text']), ('s5', '加载失败时也要收起加载态'));
    expect(sent()['refs'], [ref]);
    // what the session says next comes on the change stream's socket: read again here
    ProviderScope.containerOf(tester.element(find.byType(CupertinoTextField).last)).invalidate(aiSessionProvider('s5'));
    await _settle(tester);
    expect(find.text('加载失败时也要收起加载态'), findsOneWidget);
    expect(find.text('把 M-5 打回重修：加载失败时也要收起加载态'), findsOneWidget);
    await tester.ensureVisible(find.text(l.aicCardApprove));
    await tester.pump();
    await tester.tap(find.text(l.aicCardApprove));
    await _settle(tester);
    expect((server.posts.last.$1, server.posts.last.$2['decision']), ('/ai/approvals/c1/decision', 'approved'));
    // the ticket itself changes on the change stream's socket, as on the computer
    await _back(tester);
    await _back(tester);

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
    await _pick(tester, l.mTkPageLog);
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
    await _back(tester);

    // the evidence: a shot marked seen on its card, then the one after the fix in the large view, sent back with it
    await _open(tester, '切换分组时取消旧请求');
    await _pick(tester, l.mTkPageEvidence);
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
    await _back(tester);

    // the whole file from a picked line, the line taken along with the send-back from there
    await _open(tester, '分组切换后列表卡住');
    await tester.tap(find.text(l.mTkFilesSee(2)));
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
    await _pick(tester, l.mTkPageRelease);
    expect(find.text(l.relEnvTagRetestPassed), findsWidgets);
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

  testWidgets('retest passed: one button releases to production, and says it merges to main too', (tester) async {
    final server = TicketServer();
    server.deliveries['1'] = {
      ..._approvalDelivery(),
      'nodes': [
        for (final k in _testKeys) _node(k, 'test', 'done'),
        _node('retest', 'retest', 'done'),
        _node('prod_request', 'production', 'waiting_human'),
        for (final k in _prodKeys) _node(k, 'production', 'pending'),
      ],
      'approval_records': <Object>[],
      'can': {..._retestDelivery()['can']! as Map<String, Object?>, 'retest': false, 'release_prod': true},
    };
    final l = await _start(tester, server);
    final app = ProviderScope.containerOf(tester.element(find.byType(CcApp)));
    app.read(shellTabProvider.notifier).select(CcTab.release);
    await _settle(tester);
    await _open(tester, l.relListRow('正式环境', 'M-1'));
    expect(find.widgetWithText(CcPrimaryButton, l.relMainRequest), findsNothing);
    expect(find.textContaining(l.mRelGatesOk), findsOneWidget);
    // on one line, not cut: who may click gives way
    expect(find.text('${l.mRelGatesOk} · ${l.relGateMainWithProd}'), findsOneWidget);
    expect(find.text(l.relSubWithProd), findsOneWidget);
    await tester.tap(find.text(l.relGateTitle).last);
    await _settle(tester);
    expect(server.posts.last.$1, '/delivery/production');
  });

  for (final (goes, who, says, button) in [
    ('test', '周岚', lookupL(const Locale('zh')).wbResultAutoTest('周岚'), lookupL(const Locale('zh')).workDoItemApprove),
    (
      'test_review',
      '周岚',
      lookupL(const Locale('zh')).wbResultAutoTestReview,
      lookupL(const Locale('zh')).workDoItemApprove,
    ),
    ('main', null, lookupL(const Locale('zh')).wbResultAutoMain, lookupL(const Locale('zh')).wbResultApproveMain),
  ]) {
    testWidgets('what passing leads to stands under the button: $goes', (tester) async {
      final server = TicketServer()
        ..put({
          ..._detail(
            '7',
            '导出按钮没反应',
            'in_review',
            _round(status: 'delivered', delivery: _delivery('L1', [('tests', true)])),
          ),
          'after_approve': {'goes': goes, 'tester_name': who, 'releases': true},
        });
      await _start(tester, server);
      await _open(tester, '导出按钮没反应');
      expect(find.text(says), findsOneWidget);
      expect(find.text(button), findsOneWidget);
    });
  }

  testWidgets('the task doing the AI step asks: the ticket says so, the answer is given in the task', (tester) async {
    final server = TicketServer()
      ..put({
        ..._detail('7', '导出按钮没反应', 'fixing', _round(status: 'fixing')),
        'no_credit': false,
        'round_task': {'session_id': 's1', 'state': 'asking', 'steps': <Object>[], 'plan': null, 'asked': null},
      });
    final l = await _start(tester, server);
    await _open(tester, '导出按钮没反应');
    expect(find.text(l.workGroupNeedsYou), findsWidgets);
    expect(find.byType(CupertinoTextField), findsOneWidget);
  });

  testWidgets('a plan waits for the nod (PJ5): the ticket says so, who answers for it gets a way to the plan', (
    tester,
  ) async {
    final server = TicketServer();
    Map<String, Object?> ticket(bool mine) => {
      ..._detail('7', '导出按钮没反应', 'fixing', _round(status: 'fixing')),
      'no_credit': false,
      'is_assignee': mine,
      'round_task': {'session_id': 's1', 'state': 'asking', 'steps': <Object>[], 'plan': 'waiting', 'asked': null},
    };
    server.put(ticket(true));
    final l = await _start(tester, server);
    await _open(tester, '导出按钮没反应');
    expect(find.text(l.wbPlanWaiting), findsOneWidget);
    expect(find.text(l.workNotePlan), findsOneWidget);
    expect(find.widgetWithText(CcPrimaryButton, l.workDoTaskAgreePlan), findsOneWidget);
  });

  testWidgets('a result on the phone: changed twice is one new round, a thing left alone is done on its own', (
    tester,
  ) async {
    final delivery = _delivery('L1', [('tests', true)])
      ..['decisions'] = [
        {
          'question': '人名太长怎么办',
          'chose': '人名最多显示一行',
          'why': '和列表页一样',
          'options': ['人名最多显示一行', '换行'],
        },
        {'question': '空着时写什么', 'chose': '写「未填」', 'why': null, 'options': <Object>[]},
      ];
    final round = _round(status: 'delivered', delivery: delivery)
      ..['later'] = [
        {'id': 'b1', 'action': '在 Jira 上回一句', 'detail': '', 'state': 'todo', 'strong_auth': false, 'pc_only': false},
      ];
    final server = TicketServer()..put(_detail('8', '工资页人名换行', 'in_review', round));
    final l = await _start(tester, server);
    await _open(tester, '工资页人名换行');
    expect(find.text(l.wbResultDecided(2)), findsOneWidget);
    expect(find.text(l.wbResultLater(1)), findsOneWidget);

    await tester.tap(find.text(l.wbResultDo));
    await _settle(tester);
    expect(server.posts.last.$1, '/ai-guard/blocked/b1/release');
    expect(find.text(l.wbResultLaterDone), findsOneWidget);

    await tester.tap(find.text(l.wbResultChange).first);
    await _settle(tester);
    await tester.tap(find.text('换行'));
    await _settle(tester);
    await tester.tap(find.text(l.wbResultChange));
    await _settle(tester);
    await tester.enterText(find.widgetWithText(CupertinoTextField, l.wbResultChangePh), '什么都不写');
    await tester.pump();
    await tester.testTextInput.receiveAction(TextInputAction.done);
    await _settle(tester);
    expect(find.text(l.workDoItemApprove), findsNothing);
    final sent = server.posts.length;
    await tester.tap(find.text(l.wbResultRedo));
    await _settle(tester);
    expect(server.posts.length, sent + 1);
    expect(server.posts.last.$1, '/review');
    expect(server.posts.last.$2, containsPair('decision', 'reject'));
    final said = server.posts.last.$2['comment']! as String;
    expect(said, contains('换行'));
    expect(said, contains('什么都不写'));
  });

  testWidgets(
    'not shown on a page: the reason stands with the checks and in the evidence, asked for only where it helps',
    (tester) async {
      const why = '错在接口里，页面上看不出来';
      Map<String, Object?> round(Map<String, Object?> noPage) => _round(
        status: 'delivered',
        delivery: _delivery('L1', [('tests', true)])
          ..['repro'] = {'tests': <Object>[], 'browser': false, 'no_page': noPage},
      );
      const skipped = {'code': 'ai_skipped', 'note': why};
      const notBefore = {'code': 'not_before', 'note': null};
      const env = {'code': 'env', 'note': null};
      final server = TicketServer()
        ..put(_detail('10', '导出缺一列', 'in_review', round(skipped)))
        ..put(_detail('11', '列表多一行', 'in_review', round(notBefore)))
        ..put(_detail('12', '弹窗关不掉', 'in_review', round(env)))
        ..evidence = true;
      server.records['10'] = {'retest_planned': false, 'browser': null, 'images': <Object>[], 'no_page': skipped};
      server.records['11'] = {
        'no_page': notBefore,
        'tests': [
          {'path': 'demo-web/a.test.ts', 'before': 1, 'after': 0},
        ],
        'videos': [
          for (final (side, id) in [('before', 'vid1'), ('after', null)])
            {
              'side': side,
              'video_id': id,
              'replay_id': null,
              'trace_id': null,
              'duration_ms': 8000,
              'no_video': id == null ? 'encode_failed' : null,
              'purged': false,
              'trace_purged': false,
            },
        ],
      };
      server.records['12'] = {'browser': null, 'images': <Object>[], 'no_page': env};
      final l = await _start(tester, server);

      // the AI left it out and nothing else proved the fix: no test is claimed, its words are said, it can be asked for
      await _open(tester, '导出缺一列');
      expect(find.text(l.wbNoPageAiSkipped(why)), findsOneWidget);
      await _pick(tester, l.mTkPageEvidence);
      expect(find.text(l.rvEvTestedNone), findsWidgets);
      expect(find.text(l.rvEvTestedTitle), findsNothing);
      expect(find.text(why), findsOneWidget);
      expect(find.text(l.mEvAskGo), findsOneWidget);
      expect(find.text(l.wbNoPagePlan), findsNothing);
      expect(find.text(l.rvEvVerdictUntested), findsOneWidget);
      await _back(tester);
      await _back(tester);

      // it ran and showed nothing: the pictures stay, a gray row says so, a recording that was not made says why
      await _open(tester, '列表多一行');
      expect(find.text(l.wbNoPageLine(l.wbNoPageNotBefore)), findsOneWidget);
      await _pick(tester, l.mTkPageEvidence);
      expect(find.text(l.rvEvTestedTitle), findsOneWidget);
      expect(find.text(l.rvPvNoVideoEncodeFailed), findsOneWidget);
      expect(find.text(l.rvEvVideoTag(l.rvEvTagBefore, '0:08')), findsOneWidget);
      // the shot before the fix and the cover of its recording
      expect(find.byWidgetPredicate((w) => w is EvidenceImage && w.evidenceId == 'img1'), findsNWidgets(2));
      expect(find.text(l.wbNoPagePlan), findsOneWidget);
      expect(find.text(l.rvEvVerdictUnproven), findsOneWidget);
      await tester.ensureVisible(find.text(l.mEvAskGo));
      await _settle(tester);
      await tester.tap(find.text(l.mEvAskGo));
      await _settle(tester);
      expect(
        tester.widget<CupertinoTextField>(find.byType(CupertinoTextField).last).controller!.text,
        l.rvEvTestedAskDraft,
      );
      await tester.tapAt(const Offset(20, 20));
      await _settle(tester);
      await _back(tester);
      await _back(tester);

      // the environment did not open: sending the round back would not help
      await _open(tester, '弹窗关不掉');
      await _pick(tester, l.mTkPageEvidence);
      expect(find.text(l.wbNoPageEnv), findsNWidgets(2));
      expect(find.text(l.mEvAskGo), findsNothing);
    },
  );

  testWidgets('a stop on the phone: what is missing is said once, and the round goes on from there', (tester) async {
    final server = TicketServer()
      ..put(
        _detail('9', '工资页导不出来', 'needs_help', _round(status: 'needs_help')..['reason'] = 'stopped: missing 工资页的测试账号'),
      );
    final l = await _start(tester, server);
    await _open(tester, '工资页导不出来');
    expect(find.text(l.mHaltNeed('工资页的测试账号')), findsOneWidget);
    expect(find.textContaining('stopped'), findsNothing);
    await tester.tap(find.text(l.wbHaltSkip));
    await _settle(tester);
    expect(server.posts.last.$1, '/retry');
    expect(server.posts.last.$2.values, contains(l.wbHaltSkipSay));
  });

  testWidgets('last night on the phone: said in one line, gone through with a swipe', (tester) async {
    final server = TicketServer();
    final l = await _start(tester, server);
    final now = DateTime.now();
    Map<String, Object?> row(String id, int hour, {int decided = 0, int back = 0}) => {
      ..._summary(server.tickets[id]!),
      'finished': {
        'at': DateTime(now.year, now.month, now.day - back, hour).toUtc().toIso8601String(),
        'started_at': DateTime(now.year, now.month, now.day - back, hour - 1).toUtc().toIso8601String(),
        'project_id': 'p1',
        'files': 1,
        'decided': decided,
      },
    };
    final items = [
      for (final x in [row('1', 2, decided: 2), row('2', 23, back: 1), row('3', 12, back: 1), row('4', 7), row('5', 9)])
        TicketSummary.fromJson(jsonDecode(jsonEncode(x)) as Map<String, Object?>),
    ];
    final night = lastNight(items, now)!;
    expect([for (final x in night.fixed) x.id], ['1', '2']);
    expect(night.stopped, isEmpty);

    unawaited(
      Navigator.of(tester.element(find.byType(CcFloatingTabBar))).push(
        CupertinoPageRoute<void>(
          builder: (_) => CupertinoPageScaffold(
            child: SafeArea(child: AicNightBlock(night, onUnbuilt: () {})),
          ),
        ),
      ),
    );
    await _settle(tester);
    expect(find.textContaining(l.mNightFixed(2)), findsOneWidget);
    expect(find.textContaining(l.mNightDecided(2)), findsOneWidget);
    await tester.tap(find.text(l.mNightGo));
    await _settle(tester);
    expect(find.text('1 / 2'), findsOneWidget);
    await tester.drag(find.byType(PageView), const Offset(-380, 0));
    await _settle(tester);
    expect(find.text('2 / 2'), findsOneWidget);
    expect(find.text('管理员切到销售部会卡'), findsOneWidget);
  });

  testWidgets('pictures on the phone: a photo with the send-back', (tester) async {
    final server = TicketServer();
    final l = await _start(tester, server);

    // 打回 with a photo: uploaded as soon as it is taken, then sent back by its id
    await _open(tester, '改了登录鉴权');
    await _act(tester, l, l.mTkReject);
    expect(find.text(l.mAttTitle(attachmentsPerMessage)), findsOneWidget);
    await tester.tap(find.text(l.mAttCamera));
    await _settle(tester);
    expect(server.posts.last.$1, '/attachments');
    expect(server.posts.last.$2, {'type': 'image/png', 'bytes': _png, 'name': 'IMG_0001.png'});
    expect(find.bySemanticsLabel(l.mAttRemove), findsOneWidget);
    await tester.enterText(find.byType(CupertinoTextField).last, '登录后还是白屏，见照片');
    await tester.pump();
    await tester.tap(find.text(l.wbRejectSubmit));
    await _settle(tester);
    expect(server.posts.last.$1, '/review');
    expect(server.posts.last.$2, containsPair('attachment_ids', ['att1']));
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
    await _pick(tester, l.mTkPageRelease);
    expect(find.text(l.relRbTitle('正式环境', 'v1.4.2')), findsOneWidget);
    expect(detail, findsNothing);
    await _back(tester);
    await _back(tester);

    // a plugin that rolls back is on: 「看回滚详情」 opens its page in the extension slot on this rollback
    server.rollbackPlugin = true;
    app.invalidate(pluginViewsProvider);
    await _settle(tester);
    await _open(tester, '改了登录鉴权');
    await _pick(tester, l.mTkPageRelease);
    expect(detail, findsOneWidget);
    await tester.tap(detail);
    await _settle(tester);
    expect(app.read(shellTabProvider), CcTab.plugin);
    expect(app.read(pluginTabProvider), (key: 'rollback/main', focus: 'rb1'));
    expect(app.read(pluginFocusProvider), 'rb1');
    expect(find.text(l.mPluginDesktopBody('回滚')), findsOneWidget);
  });

  testWidgets('the page as the team arranged it: names, a tab they built, a plugin’s; one taken off while open', (
    tester,
  ) async {
    final server = TicketServer()
      ..tabPlugin = true
      ..pageNo = 3
      ..page = {
        ...defaultItemPage,
        'tabs': [
          {'id': 'chat'},
          {'id': 'my.a', 'name': '客户信息'},
          {'id': 'log', 'name': '过程'},
          {'id': 'fee.tab'},
        ],
      };
    final l = await _start(tester, server);
    final app = ProviderScope.containerOf(tester.element(find.byType(CcApp)));
    await _open(tester, '分组切换后列表卡住');
    expect(await _openList(tester), ['过程', l.mAicTaskInfo, '客户信息', '费用']);
    await _pick(tester, '费用');
    expect(find.text(l.mPluginDesktopBody('费用')), findsOneWidget);
    await _back(tester);

    await _pick(tester, '客户信息');
    expect(find.text('这位客户'), findsOneWidget);
    await tester.tap(find.text(l.uisAll));
    await _settle(tester);
    expect(find.text(l.uisLess), findsOneWidget);

    server
      ..pageNo = 4
      ..page = {
        ...server.page,
        'tabs': [
          {'id': 'chat'},
          {'id': 'log', 'name': '过程'},
        ],
      };
    app.invalidate(itemPageViewProvider);
    await _settle(tester);
    expect(find.text('这位客户'), findsNothing);
    expect(find.text(l.ipTabGone('客户信息', 4)), findsOneWidget);
    await _back(tester);
    expect(await _openList(tester), ['过程', l.mAicTaskInfo]);
  });

  testWidgets('a tab the team took off: not listed, still there when something leads to it', (tester) async {
    final server = TicketServer()
      ..page = {
        ...defaultItemPage,
        'tabs': [
          {'id': 'chat'},
          {'id': 'evidence'},
          {'id': 'log', 'name': '过程', 'off': true},
        ],
      };
    final l = await _start(tester, server);
    final app = ProviderScope.containerOf(tester.element(find.byType(CcApp)));
    await _open(tester, '分组切换后列表卡住');
    expect(await _openList(tester), [l.mTkPageEvidence, l.mAicTaskInfo]);
    unawaited(
      Navigator.of(tester.element(find.byType(TicketPage))).push(
        CupertinoPageRoute<void>(
          builder: (_) => TicketPage(id: '1', tab: 'log', onUnbuilt: () {}),
        ),
      ),
    );
    await _settle(tester);
    expect(find.text('过程'), findsOneWidget);
    // 页面配置又读了一次，也不赶走
    app.invalidate(itemPageViewProvider);
    await _settle(tester);
    expect(find.text('过程'), findsOneWidget);
    await _back(tester);
    await _back(tester);
    await _back(tester);

    // Bot 停下来等人，要在里面接着做：去掉了也列出来
    await _open(tester, '筛选条件保存后丢失');
    expect(await _openList(tester), ['过程', l.mAicTaskInfo]);
  });

  testWidgets('a plugin tab without a page of its own: its lines and buttons, on this ticket', (tester) async {
    final server = TicketServer()..linesPlugin = true;
    await _start(tester, server);
    await _open(tester, '分组切换后列表卡住');
    await _pick(tester, '测试状态');
    expect(find.text('1 一切正常'), findsOneWidget);
    expect(find.text('环境'), findsOneWidget);
    await tester.tap(find.text('查看状态'));
    await _settle(tester);
    expect(find.text('状态正常'), findsOneWidget);
    expect(server.posts.last.$1, '/call');
    expect(server.posts.last.$2, {'ticket_id': '1'});
  });

  testWidgets('指着这一页问 AI: the page goes with the question, only by its number', (tester) async {
    final server = TicketServer();
    final l = await _start(tester, server);
    await _open(tester, '分组切换后列表卡住');
    await _pick(tester, l.mTkPageLog);
    await _pageMenu(tester, l.ipPointHint);
    expect(find.textContaining('M-1 · ${l.mTkPageLog}'), findsOneWidget);
    await tester.enterText(find.byType(CupertinoTextField).last, '这里为什么失败');
    await tester.pump();
    await tester.tap(find.byIcon(CupertinoIcons.arrow_up).last);
    await _settle(tester);
    final asked = server.posts.last;
    expect(asked.$1, '/ai/commands');
    final refs = jsonEncode(asked.$2);
    expect(refs, contains('"kind":"page"'));
    expect(refs, contains('"tab":"log"'));
  });
}
