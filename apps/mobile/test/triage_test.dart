// AC9e 手机端「团队同事收单分诊」widget 测试：
// 1. UiCard（field / missing / 亮暗色早报卡）与 UiFormCard（input / select + allow_other / checkbox / 提交与跳过）
//    以及触控区尺寸校验（卡片按钮 ≥ 44pt，底部面板行 ≥ 48pt）
// 2. 工单页分诊卡：已自动写上标签 + 采纳严重程度 + 选人底部面板（候选/建议标/搜其他成员/顺手提规则）+ 撤销 + 失败卡重新分诊
// 3. 工单页站内补充信息 form 卡提交与跳过
// 4. 设置 → 团队同事（总开关、问提单人开关、只读 5 项生效方式、待批准数徽标）→ 分诊规则（批准、不批、停用）
// 5. 工单列表分组与副标题（waiting_reporter_me 进「我的」且显「等你补充」，missing_fixer 显「建议交给…」）
import 'dart:convert';
import 'dart:typed_data';

import 'package:cloudcraft/api/export.dart' hide Key;
import 'package:cloudcraft/core/session.dart';
import 'package:cloudcraft/core/theme.dart';
import 'package:cloudcraft/core/tickets.dart';
import 'package:cloudcraft/l10n/app_localizations.dart';
import 'package:cloudcraft/pages/settings_page.dart';
import 'package:cloudcraft/pages/ticket_page.dart';
import 'package:cloudcraft/pages/ticket_triage_parts.dart' show AssigneePickerSheet;
import 'package:cloudcraft/ui_spec/ui_card.dart';
import 'package:cupertino_ui/cupertino_ui.dart';
import 'package:dio/dio.dart';
import 'package:flutter_localizations/flutter_localizations.dart' show GlobalWidgetsLocalizations;
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';

final _now = DateTime.now().toUtc().toIso8601String();

ResponseBody _json(int code, Object body) => ResponseBody.fromString(
  jsonEncode(body),
  code,
  headers: {
    Headers.contentTypeHeader: ['application/json; charset=utf-8'],
  },
);

Widget _wrap(Widget child, {bool dark = false, _TriageServer? server}) => ProviderScope(
  overrides: server == null
      ? const []
      : [
          sessionConfigProvider.overrideWithValue(SessionConfig(baseUrl: 'http://triage.test', adapter: server)),
          apiProvider.overrideWithValue(
            CcApi(Dio(BaseOptions(baseUrl: 'http://triage.test'))..httpClientAdapter = server),
          ),
          authProvider.overrideWith(_FakeAuth.new),
        ],
  child: CupertinoApp(
    locale: const Locale('zh', 'CN'),
    supportedLocales: L.supportedLocales,
    localizationsDelegates: const [
      L.delegate,
      GlobalCupertinoLocalizations.delegate,
      GlobalWidgetsLocalizations.delegate,
    ],
    builder: (context, inner) => CcTheme(dark: dark, child: inner!),
    home: child,
  ),
);

Map<String, Object?> _doneTriageCard() => {
  'root': 'root',
  'elements': {
    'root': {
      'type': 'card',
      'props': {'title': '收单分诊'},
      'children': ['f_labels', 'f_severity', 'f_assignee', 'link_sim', 'miss_1'],
    },
    'f_labels': {
      'type': 'field',
      'props': {
        'key': 'labels',
        'label': '标签',
        'value': ['前端', '数据刷新'],
        'reason': '拖完父节点进度不更新',
        'confidence': 'high',
      },
    },
    'f_severity': {
      'type': 'field',
      'props': {
        'key': 'severity',
        'label': '严重程度',
        'current': 'P2',
        'value': 'P1',
        'reason': '影响 OKR 进度汇总',
        'quote': '所有子目标移动后都复现',
        'confidence': 'high',
      },
    },
    'f_assignee': {
      'type': 'field',
      'props': {'key': 'assignee', 'label': '负责人', 'value': '张伟', 'reason': '上月修过相似单 OKR-3188', 'confidence': 'low'},
    },
    'link_sim': {
      'type': 'link',
      'props': {'label': '可能重复：OKR-3188 子目标移动后父目标进度不变', 'href': 'ticket:t-sim'},
    },
    'miss_1': {
      'type': 'missing',
      'props': {
        'items': ['repro_steps', 'account'],
        'note': '缺少具体测试账号与操作顺序',
      },
    },
  },
};

Map<String, Object?> _inAppFormSpec() => {
  'root': 'root',
  'elements': {
    'root': {
      'type': 'card',
      'props': {'title': '需要补充 2 项信息'},
      'children': ['intro', 'i_repro', 's_env', 'c_confirm'],
    },
    'intro': {
      'type': 'text',
      'props': {'text': '补充后团队同事会重新分诊，帮助更快定位。'},
    },
    'i_repro': {
      'type': 'input',
      'props': {
        'name': 'repro_steps',
        'label': '复现步骤',
        'placeholder': '按顺序写 1、2、3 步',
        'multiline': true,
        'required': true,
        'max_length': 2000,
      },
    },
    's_env': {
      'type': 'select',
      'props': {
        'name': 'environment',
        'label': '出现环境',
        'options': [
          {'value': '线上', 'label': '线上'},
          {'value': '测试环境', 'label': '测试环境'},
        ],
        'allow_other': true,
        'required': true,
      },
    },
    'c_confirm': {
      'type': 'checkbox',
      'props': {'name': 'can_repro', 'label': '现在还能稳定复现'},
    },
  },
};

class _TriageServer implements HttpClientAdapter {
  final calls = <(String, Object?)>[];
  var severityAdopted = false;
  String? assigneeChangedTo;
  var failedMode = false;
  var infoAnswered = false;
  var canAssign = true;
  var canManage = true;
  var teamEnabled = true;
  var askMode = 'auto';
  var teamRev = 1;

  final rules = <Map<String, Object?>>[
    {
      'id': 'r-pending',
      'text': 'OKR 树拖拽问题优先分给前端组李明',
      'status': 'pending',
      'proposed_by': 'u2',
      'proposed_by_name': '王芳',
      'from_ticket_id': 't1',
      'from_ticket_no': 'OKR-3201',
      'decided_by': null,
      'decided_by_name': null,
      'decided_at': null,
      'reject_reason': null,
      'used_count': 0,
      'created_at': _now,
      'updated_at': _now,
      'rev': 1,
    },
    {
      'id': 'r-active',
      'text': '权限类报错优先标记 P1',
      'status': 'active',
      'proposed_by': 'u1',
      'proposed_by_name': '林某',
      'from_ticket_id': null,
      'from_ticket_no': null,
      'decided_by': 'u1',
      'decided_by_name': '林某',
      'decided_at': _now,
      'reject_reason': null,
      'used_count': 5,
      'created_at': _now,
      'updated_at': _now,
      'rev': 1,
    },
  ];

  Map<String, Object?> _triageView() {
    final latest = failedMode
        ? {
            'id': 'tr-fail',
            'ticket_id': 't1',
            'run_no': 1,
            'trigger': 'intake',
            'status': 'failed',
            'requested_by': null,
            'requested_by_name': null,
            'note': null,
            'card': null,
            'suggestions': <Object>[],
            'missing_keys': <Object>[],
            'info_requests': <Object>[],
            'skill': null,
            'model': null,
            'error_code': 'model_unavailable',
            'queued_at': _now,
            'started_at': _now,
            'finished_at': _now,
          }
        : {
            'id': 'tr-1',
            'ticket_id': 't1',
            'run_no': 1,
            'trigger': 'intake',
            'status': 'done',
            'requested_by': null,
            'requested_by_name': null,
            'note': null,
            'card': _doneTriageCard(),
            'suggestions': [
              {
                'key': 'labels',
                'value': ['前端', '数据刷新'],
                'display_value': ['前端', '数据刷新'],
                'current_value': <Object>[],
                'current_display': <Object>[],
                'reason': '拖完父节点进度不更新',
                'quote': null,
                'confidence': 'high',
                'rule_id': null,
                'rule_text': null,
                'same_as_current': false,
                'decision': {
                  'id': 'd-labels',
                  'key': 'labels',
                  'action': 'applied_auto',
                  'value': ['前端', '数据刷新'],
                  'previous': <Object>[],
                  'by_user': null,
                  'by_user_name': null,
                  'created_at': _now,
                },
              },
              {
                'key': 'severity',
                'value': 'P1',
                'display_value': 'P1',
                'current_value': 'P2',
                'current_display': 'P2',
                'reason': '影响 OKR 进度汇总',
                'quote': '所有子目标移动后都复现',
                'confidence': 'high',
                'rule_id': 'r-active',
                'rule_text': '权限类报错优先标记 P1',
                'same_as_current': false,
                'decision': severityAdopted
                    ? {
                        'id': 'd-sev',
                        'key': 'severity',
                        'action': 'adopted',
                        'value': 'P1',
                        'previous': 'P2',
                        'by_user': 'u1',
                        'by_user_name': '林某',
                        'created_at': _now,
                      }
                    : null,
              },
              {
                'key': 'assignee',
                'value': 'u-zw',
                'display_value': '张伟',
                'current_value': null,
                'current_display': null,
                'reason': '上月修过相似单 OKR-3188',
                'quote': null,
                'confidence': 'low',
                'rule_id': null,
                'rule_text': null,
                'same_as_current': false,
                'decision': assigneeChangedTo != null
                    ? {
                        'id': 'd-asg',
                        'key': 'assignee',
                        'action': 'changed',
                        'value': assigneeChangedTo,
                        'previous': null,
                        'by_user': 'u1',
                        'by_user_name': '林某',
                        'created_at': _now,
                      }
                    : null,
              },
            ],
            'missing_keys': ['repro_steps', 'account'],
            'info_requests': <Object>[],
            'skill': {'id': 'sk-1', 'name': '收单分诊', 'version': 1},
            'model': null,
            'error_code': null,
            'queued_at': _now,
            'started_at': _now,
            'finished_at': _now,
          };

    final infoReq = {
      'id': 'ir-1',
      'triage_result_id': 'tr-1',
      'keys': ['repro_steps', 'environment'],
      'channel': 'in_app',
      'status': infoAnswered ? 'answered' : 'sent',
      'body': '',
      'external_comment_id': null,
      'error_code': null,
      'confirmed_by': null,
      'confirmed_by_name': null,
      'sent_at': _now,
      'answered_at': infoAnswered ? _now : null,
      'answer': infoAnswered ? {'repro_steps': '1. 打开列表 2. 拖动节点', 'environment': '测试环境'} : null,
      'reply_author': infoAnswered ? '林某' : null,
      'form': infoAnswered ? null : _inAppFormSpec(),
      'can_answer': true,
      'created_at': _now,
    };

    return {
      'latest': latest,
      'history': <Object>[],
      'info_requests': failedMode ? <Object>[] : [infoReq],
      'queue': null,
      'assignee_candidates': [
        {'user_id': 'u-zw', 'name': '张伟', 'reason_code': 'similar_ticket', 'open_tickets': 2},
        {'user_id': 'u-lm', 'name': '李明', 'reason_code': 'project_lead', 'open_tickets': 1},
      ],
      'labels_catalog': ['前端', '后端', '数据刷新', '权限'],
      'can_assign': canAssign,
      'can_triage': true,
      'can_change_project': true,
      'team_agent': {
        'name': '团队同事',
        'avatar': null,
        'enabled': teamEnabled,
        'wait_before_fix_min': 2,
        'hourly_limit': 60,
        'hourly_remaining': 58,
      },
    };
  }

  Map<String, Object?> _teamAgentView() => {
    'id': 'ta-1',
    'rev': teamRev,
    'can_manage': canManage,
    'can_triage': true,
    'settings': {
      'enabled': teamEnabled,
      'name': '团队同事',
      'avatar': null,
      'apply': {
        'labels': 'auto',
        'kind': 'suggest',
        'severity': 'suggest',
        'project': 'suggest',
        'assignee': 'suggest',
      },
      'wait_before_fix_min': 2,
      'hourly_limit': 60,
      'model': null,
      'skill': null,
      'labels': ['前端', '后端'],
      'ask': {
        'mode': askMode,
        'max_per_ticket': 1,
        'keys': {
          'repro_steps': {'on': true, 'wording': null},
          'account': {'on': true, 'wording': null},
          'environment': {'on': true, 'wording': null},
          'expected': {'on': true, 'wording': null},
          'frequency': {'on': true, 'wording': null},
          'screenshot': {'on': true, 'wording': null},
          'error_text': {'on': true, 'wording': null},
        },
      },
    },
    'resolved_skill': {'id': 'sk-1', 'name': '收单分诊', 'version': 1},
    'updated_at': _now,
  };

  @override
  Future<ResponseBody> fetch(RequestOptions o, Stream<Uint8List>? stream, Future<void>? cancel) async {
    final route = '${o.method} ${o.path}';
    final body = o.data is Map ? jsonDecode(jsonEncode(o.data)) : o.data;
    calls.add((route, body));

    switch (route) {
      case 'GET /v1/workspaces/ws1/tickets/t1':
        return _json(200, {
          'id': 't1',
          'no': 'OKR-3201',
          'title': '拖拽子目标后父目标进度不更新',
          'body': '复现步骤省略',
          'priority': severityAdopted ? 'P1' : 'P2',
          'kind': 'bug',
          'labels': ['前端', '数据刷新'],
          'status': 'pending',
          'close_reason': null,
          'project_id': 'p1',
          'current_round': 1,
          'rev': 1,
          'is_assignee': false,
          'mobile_l2_approve': false,
          'source': null,
          'missing_fixer': !failedMode && assigneeChangedTo == null,
          'attachments': <Object>[],
          'created_by_name': '林某',
          'assignees': <Object>[],
          'restart': null,
          'completion': null,
          'platform_confirm': null,
          'source_recall': null,
          'round_task': null,
          'plugin_cards': <Object>[],
          'plugin_badges': <Object>[],
          'owner_likely': false,
          'stages': null,
          'rounds': <Object>[],
        });
      case 'GET /v1/workspaces/ws1/tickets/t1/triage':
        return _json(200, _triageView());
      case 'POST /v1/workspaces/ws1/tickets/t1/triage/tr-1/fields/severity/adopt':
        severityAdopted = true;
        return _json(200, _triageView());
      case 'POST /v1/workspaces/ws1/tickets/t1/triage/tr-1/fields/severity/undo':
        severityAdopted = false;
        return _json(200, _triageView());
      case 'POST /v1/workspaces/ws1/tickets/t1/triage/tr-1/fields/assignee/change':
        assigneeChangedTo = (body as Map)['value'] as String?;
        return _json(200, _triageView());
      case 'POST /v1/workspaces/ws1/tickets/t1/triage/retriage':
        failedMode = false;
        return _json(200, _triageView());
      case 'POST /v1/workspaces/ws1/tickets/t1/info-requests/ir-1/answer':
        infoAnswered = true;
        return _json(200, _triageView());
      case 'POST /v1/workspaces/ws1/tickets/t1/info-requests/ir-1/skip':
        infoAnswered = true;
        return _json(200, _triageView());
      case 'GET /v1/workspaces/ws1/members':
        return _json(200, {
          'items': [
            {
              'user_id': 'u-zw',
              'display_name': '张伟',
              'email': 'zw@demo.test',
              'roles': ['member'],
              'status': 'active',
              'org_units': <Object>[],
              'joined_at': _now,
            },
            {
              'user_id': 'u-chen',
              'display_name': '陈晓',
              'email': 'chen@demo.test',
              'roles': ['member'],
              'status': 'active',
              'org_units': <Object>[],
              'joined_at': _now,
            },
          ],
          'next_cursor': null,
          'has_more': false,
        });
      case 'GET /v1/workspaces/ws1/team-agent':
        return _json(200, _teamAgentView());
      case 'PATCH /v1/workspaces/ws1/team-agent':
        final map = body as Map;
        if (map['rev'] != teamRev) {
          return _json(409, {
            'code': 'common.rev_conflict',
            'message': '刚被别人改过',
            'data': {'rev': teamRev},
          });
        }
        if (map['enabled'] is bool) teamEnabled = map['enabled'] as bool;
        if (map['ask'] is Map && (map['ask'] as Map)['mode'] is String) {
          askMode = (map['ask'] as Map)['mode'] as String;
        }
        teamRev++;
        return _json(200, _teamAgentView());
      case 'GET /v1/workspaces/ws1/team-agent/stats':
        return _json(200, {
          'days': 7,
          'triaged': 12,
          'adopted': 9,
          'changed': 2,
          'auto_applied': 8,
          'asked': 3,
          'answered': 2,
          'failed': 1,
          'rules_pending': rules.where((r) => r['status'] == 'pending').length,
          'rules_active': rules.where((r) => r['status'] == 'active').length,
          'recent': <Object>[],
        });
      case 'GET /v1/workspaces/ws1/team-agent/rules':
        return _json(200, {
          'items': rules,
          'active_count': rules.where((r) => r['status'] == 'active').length,
          'active_limit': 50,
          'my_pending_count': rules.where((r) => r['status'] == 'pending').length,
          'pending_limit': 30,
          'next_cursor': null,
          'has_more': false,
        });
      case 'POST /v1/workspaces/ws1/team-agent/rules':
        final r = {
          'id': 'r-new',
          'text': (body as Map)['text'],
          'status': 'pending',
          'proposed_by': 'u1',
          'proposed_by_name': '林某',
          'from_ticket_id': body['from_ticket_id'],
          'from_ticket_no': 'OKR-3201',
          'decided_by': null,
          'decided_by_name': null,
          'decided_at': null,
          'reject_reason': null,
          'used_count': 0,
          'created_at': _now,
          'updated_at': _now,
          'rev': 1,
        };
        rules.insert(0, r);
        return _json(201, r);
      case 'POST /v1/workspaces/ws1/team-agent/rules/r-pending/approve':
        for (final r in rules) {
          if (r['id'] == 'r-pending') {
            r['status'] = 'active';
            r['decided_by_name'] = '林某';
          }
        }
        return _json(200, rules.firstWhere((r) => r['id'] == 'r-pending'));
      case 'POST /v1/workspaces/ws1/team-agent/rules/r-active/disable':
        for (final r in rules) {
          if (r['id'] == 'r-active') r['status'] = 'disabled';
        }
        return _json(200, rules.firstWhere((r) => r['id'] == 'r-active'));
      case 'GET /v1/workspaces/ws1/tickets':
      case 'GET /v1/workspaces/ws1/ai/sessions':
      case 'GET /v1/workspaces/ws1/plugins/market':
      case 'GET /v1/workspaces/ws1/intake/sources':
      case 'GET /v1/workspaces/ws1/connectors':
      case 'GET /v1/workspaces/ws1/runners':
        return _json(200, {'items': <Object>[], 'next_cursor': null, 'has_more': false});
      case 'GET /v1/workspaces/ws1/notifications/settings':
        return _json(200, {
          'dnd_enabled': false,
          'dnd_start': '22:00',
          'dnd_end': '08:00',
          'digest_hour': 9,
          'kinds': <Object>[],
        });
      case 'GET /v1/workspaces/ws1/org':
        return _json(200, {'units': <Object>[], 'roles': <Object>[], 'issues': <Object>[]});
      default:
        return _json(404, {'code': 'not_found', 'message': route});
    }
  }

  @override
  void close({bool force = false}) {}
}

class _FakeAuth extends AuthNotifier {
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
  testWidgets('工单分诊卡：渲染 field/missing、触控区≥44pt、采纳与撤销、选人底部面板含搜索与顺手提规则', (t) async {
    t.view.physicalSize = const Size(1170, 2532);
    t.view.devicePixelRatio = 3;
    addTearDown(t.view.reset);

    final server = _TriageServer();
    await t.pumpWidget(
      _wrap(
        TicketPage(id: 't1', onUnbuilt: () {}),
        server: server,
      ),
    );
    await t.pumpAndSettle();

    // 1. 分诊卡内容：自动写上标签、P2→P1 建议、低把握标、缺失项
    expect(find.text('已写上'), findsOneWidget);
    expect(find.text('没把握'), findsOneWidget);
    expect(find.text('还缺 2 项信息'), findsOneWidget);

    // 2. 触控区校验：所有 UiCardPill 高度 ≥ 44pt
    final pills = t.widgetList<UiCardPill>(find.byType(UiCardPill));
    expect(pills.length, greaterThanOrEqualTo(2));
    for (final el in find.byType(UiCardPill).evaluate()) {
      final box = el.renderObject! as RenderBox;
      expect(box.size.height, greaterThanOrEqualTo(44));
      expect(box.size.width, greaterThanOrEqualTo(44));
    }

    // 3. 采纳严重程度 → 显示「林某采纳」并可撤销
    await t.tap(find.text('采纳').first);
    await t.pumpAndSettle();
    expect(
      server.calls.any((c) => c.$1 == 'POST /v1/workspaces/ws1/tickets/t1/triage/tr-1/fields/severity/adopt'),
      isTrue,
    );
    expect(find.textContaining('林某采纳'), findsOneWidget);

    // 撤销严重程度采纳
    await t.tap(find.text('撤销').last);
    await t.pumpAndSettle();
    expect(
      server.calls.any((c) => c.$1 == 'POST /v1/workspaces/ws1/tickets/t1/triage/tr-1/fields/severity/undo'),
      isTrue,
    );

    // 4. 点负责人「改」→ 选人底部面板，搜索其他成员陈晓 + 勾选提规则 + 提交
    await t.tap(find.text('改').last);
    await t.pumpAndSettle();
    final sheet = find.byType(AssigneePickerSheet);
    expect(sheet, findsOneWidget);
    expect(find.descendant(of: sheet, matching: find.text('换一个负责人')), findsOneWidget);
    expect(find.descendant(of: sheet, matching: find.text('建议')), findsOneWidget);

    // 搜索空间其他成员「陈晓」
    await t.enterText(find.descendant(of: sheet, matching: find.byType(CupertinoTextField)).first, '陈晓');
    await t.pumpAndSettle();
    final chen = find.descendant(of: sheet, matching: find.text('陈晓')).last;
    expect(chen, findsOneWidget);
    await t.tap(chen);
    await t.pumpAndSettle();

    // 勾选顺手提一条规则
    await t.tap(find.descendant(of: sheet, matching: find.text('这类单以后都这样分，提一条分诊规则')));
    await t.pumpAndSettle();

    // 主按钮「交给陈晓」
    await t.tap(find.descendant(of: sheet, matching: find.text('交给陈晓')));
    await t.pumpAndSettle();
    expect(
      server.calls.any(
        (c) =>
            c.$1 == 'POST /v1/workspaces/ws1/tickets/t1/triage/tr-1/fields/assignee/change' &&
            (c.$2 as Map)['value'] == 'u-chen',
      ),
      isTrue,
    );
    expect(server.calls.any((c) => c.$1 == 'POST /v1/workspaces/ws1/team-agent/rules'), isTrue);
  });

  testWidgets('无分配权限时负责人按钮禁用并提示原因', (t) async {
    final server = _TriageServer()..canAssign = false;
    await t.pumpWidget(
      _wrap(
        TicketPage(id: 't1', onUnbuilt: () {}),
        server: server,
      ),
    );
    await t.pumpAndSettle();
    expect(find.text('要有分派工单的权限'), findsOneWidget);
  });

  testWidgets('分诊失败卡显示不卡单说明并支持重新分诊', (t) async {
    final server = _TriageServer()..failedMode = true;
    await t.pumpWidget(
      _wrap(
        TicketPage(id: 't1', onUnbuilt: () {}),
        server: server,
      ),
    );
    await t.pumpAndSettle();

    expect(find.text('团队同事 · 没分诊成'), findsOneWidget);
    expect(find.text('单子照常走收单流程，第 1 轮没有等它'), findsOneWidget);
    expect(find.text('第 1 轮 · 没等分诊，照常收单'), findsOneWidget);

    await t.tap(find.text('重新分诊'));
    await t.pumpAndSettle();
    await t.tap(find.text('重新分诊').last);
    await t.pumpAndSettle();
    expect(server.calls.any((c) => c.$1 == 'POST /v1/workspaces/ws1/tickets/t1/triage/retriage'), isTrue);
    expect(find.text('还缺 2 项信息'), findsOneWidget);
  });

  testWidgets('站内补充信息 form 卡（input + select 含 allow_other + checkbox）校验并提交', (t) async {
    Map<String, Object?>? submitted;
    var skipped = false;
    final spec = UiSpec.fromJson(_inAppFormSpec());

    await t.pumpWidget(
      _wrap(
        CupertinoPageScaffold(
          child: SingleChildScrollView(
            padding: const EdgeInsets.all(16),
            child: UiFormCard(
              spec: spec,
              title: '团队同事 · 需要补充 2 项信息',
              note: '问你的 · 10:02',
              onSubmit: (v) async => submitted = v,
              onSkip: () async => skipped = true,
            ),
          ),
        ),
      ),
    );
    await t.pumpAndSettle();

    // 必填为空时拦住不提交
    await t.tap(find.text('提交'));
    await t.pumpAndSettle();
    expect(submitted, isNull);
    expect(find.text('请先填写必答项'), findsWidgets);

    // 填写复现步骤
    await t.enterText(find.byType(CupertinoTextField).first, '1. 拖动子目标 2. 父目标进度没变');
    // 选择「其他」环境并填自定义值
    await t.tap(find.text('请选择'));
    await t.pumpAndSettle();
    await t.tap(find.text('写别的'));
    await t.pumpAndSettle();
    await t.enterText(find.byType(CupertinoTextField).last, '灰度环境 v2.4');
    // 勾选 checkbox
    await t.tap(find.text('现在还能稳定复现'));
    await t.pumpAndSettle();

    await t.tap(find.text('提交'));
    await t.pumpAndSettle();
    expect(submitted, {'repro_steps': '1. 拖动子目标 2. 父目标进度没变', 'environment': '灰度环境 v2.4', 'can_repro': true});

    await t.tap(find.text('跳过'));
    await t.pumpAndSettle();
    expect(skipped, isTrue);
  });

  testWidgets('设置 → 团队同事（总开关与问提单人开关）→ 分诊规则（批准与停用）', (t) async {
    t.view.physicalSize = const Size(1170, 2532);
    t.view.devicePixelRatio = 3;
    addTearDown(t.view.reset);

    final server = _TriageServer();
    await t.pumpWidget(_wrap(SettingsPage(onUnbuilt: () {}), server: server));
    await t.pumpAndSettle();

    // 设置页有「团队同事」入口
    expect(find.text('团队同事'), findsOneWidget);
    await t.tap(find.text('团队同事'));
    await t.pumpAndSettle();

    // 团队同事页：总开关 + 待批准规则徽标 + 只读 5 项生效方式 + 电脑改页脚
    expect(find.text('1 条等批准'), findsOneWidget);
    expect(find.text('直接生效'), findsOneWidget);
    expect(find.text('只出建议'), findsNWidgets(4));
    await t.scrollUntilVisible(find.text('问法、限额、模型和 Skill 到电脑上改。'), 120);
    expect(find.text('问法、限额、模型和 Skill 到电脑上改。'), findsOneWidget);

    // 滚回顶部切换「问提单人」开关 → PATCH /team-agent
    await t.drag(find.byType(ListView), const Offset(0, 300));
    await t.pumpAndSettle();
    await t.tap(find.byType(CupertinoSwitch).last);
    await t.pumpAndSettle();
    expect(
      server.calls.any(
        (c) => c.$1 == 'PATCH /v1/workspaces/ws1/team-agent' && ((c.$2 as Map)['ask'] as Map)['mode'] == 'off',
      ),
      isTrue,
    );

    // 进入「分诊规则」批准页
    await t.tap(find.text('分诊规则'));
    await t.pumpAndSettle();
    expect(find.text('等你批准'), findsOneWidget);
    expect(find.text('OKR 树拖拽问题优先分给前端组李明'), findsOneWidget);
    expect(find.text('权限类报错优先标记 P1'), findsOneWidget);

    // 批准待审规则
    await t.tap(find.text('批准'));
    await t.pumpAndSettle();
    expect(server.calls.any((c) => c.$1 == 'POST /v1/workspaces/ws1/team-agent/rules/r-pending/approve'), isTrue);

    // 停用一条在用规则
    await t.tap(find.text('停用').last);
    await t.pumpAndSettle();
    expect(server.calls.any((c) => c.$1 == 'POST /v1/workspaces/ws1/team-agent/rules/r-active/disable'), isTrue);
  });

  testWidgets('团队同事刚被别人改过：显示服务端的说明并重新读取，再点一次就能保存', (t) async {
    t.view.physicalSize = const Size(1170, 2532);
    t.view.devicePixelRatio = 3;
    addTearDown(t.view.reset);

    final server = _TriageServer();
    await t.pumpWidget(_wrap(SettingsPage(onUnbuilt: () {}), server: server));
    await t.pumpAndSettle();
    await t.tap(find.text('团队同事'));
    await t.pumpAndSettle();

    server.teamRev = 5;
    await t.tap(find.byType(CupertinoSwitch).last);
    await t.pumpAndSettle();
    expect(find.text('刚被别人改过'), findsOneWidget);
    expect(server.askMode, 'auto');

    await t.tap(find.byType(CupertinoSwitch).last);
    await t.pumpAndSettle();
    expect(find.text('刚被别人改过'), findsNothing);
    expect(server.askMode, 'off');
  });

  testWidgets('早报卡含分诊计数在亮色与暗色主题下渲染正常', (t) async {
    final briefing = UiSpec.fromJson({
      'root': 'root',
      'elements': {
        'root': {
          'type': 'card',
          'props': {'title': '今日早报'},
          'children': ['s', 'l'],
        },
        's': {
          'type': 'stats',
          'props': {
            'items': [
              {'label': '昨天进的单', 'value': 12},
              {'label': '分诊了', 'value': 11, 'tone': 'green'},
              {'label': '分诊没把握', 'value': 2, 'tone': 'orange'},
            ],
          },
        },
        'l': {
          'type': 'list',
          'props': {
            'title': '需要关注',
            'items': [
              {'title': 'OKR-3201 拖拽子目标后父目标进度不更新', 'sub': '负责人把握不大 · 建议交给张伟', 'tone': 'orange', 'ref': 'ticket:t1'},
            ],
          },
        },
      },
    });
    for (final dark in [false, true]) {
      await t.pumpWidget(
        _wrap(
          CupertinoPageScaffold(
            child: Padding(
              padding: const EdgeInsets.all(16),
              child: UiCard(spec: briefing, title: '早报', note: '09:00'),
            ),
          ),
          dark: dark,
        ),
      );
      await t.pumpAndSettle();
      expect(find.text('昨天进的单'), findsOneWidget);
      expect(find.text('分诊了'), findsOneWidget);
      expect(find.text('分诊没把握'), findsOneWidget);
      expect(t.takeException(), isNull);
    }
  });

  test('groupTickets：waitingReporterMe 进「我的」且显示等你补充，missingFixer 显示建议交给负责人', () {
    final l = lookupL(const Locale('zh', 'CN'));
    final items = [
      TicketSummary.fromJson({
        'id': 't-rep',
        'no': 'M-10',
        'title': '等待补充信息',
        'status': 'pending',
        'close_reason': null,
        'priority': 'P2',
        'kind': 'bug',
        'labels': <Object>[],
        'current_round': 1,
        'executor': 'bot',
        'reporter_name': '林某',
        'help_reason': null,
        'question_open': false,
        'missing': null,
        'finished': null,
        'is_assignee': false,
        'waiting_on_me': null,
        'source': null,
        'missing_fixer': false,
        'platform_pending': false,
        'prod_rolled_back': false,
        'waiting_reporter': true,
        'waiting_reporter_me': true,
        'updated_at': _now,
      }),
      TicketSummary.fromJson({
        'id': 't-own',
        'no': 'OKR-3201',
        'title': '等负责人',
        'status': 'pending',
        'close_reason': null,
        'priority': 'P1',
        'kind': 'bug',
        'labels': ['前端'],
        'current_round': 1,
        'executor': 'bot',
        'reporter_name': '王芳',
        'help_reason': null,
        'question_open': false,
        'missing': null,
        'finished': null,
        'is_assignee': false,
        'waiting_on_me': null,
        'source': null,
        'missing_fixer': true,
        'platform_pending': false,
        'prod_rolled_back': false,
        'triage_suggested_assignee': '张伟',
        'updated_at': _now,
      }),
    ];
    final grouped = groupTickets(items, l, DateTime.now());
    expect(grouped[TicketGroup.waitingYou]?.single.note, contains('等你补充'));
    expect(grouped[TicketGroup.needAction]?.single.note, contains('建议交给张伟'));
  });
}
