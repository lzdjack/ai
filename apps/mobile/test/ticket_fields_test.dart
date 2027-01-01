// 工单自定义字段 on the phone (CF1d, 06 §4.8 items 7 and 11, 01 §10.19), against a stand-in server: the list asked for
// with what is chosen (and with nothing when nothing is), what 没填 and a field's own characters look like in the
// request, the badge and the whole list left alone; 工单信息 with the fields of the report, and without the group for
// a ticket that has none. And the fields a team gave a kind of its own (docs/10 §8.5): filtered by once the kind is
// chosen, filled in from 工单信息, added, taken off and brought back on the kind's page.
import 'dart:async';
import 'dart:convert';
import 'dart:typed_data';

import 'package:cloudcraft/app.dart';
import 'package:cloudcraft/api/export.dart' show ItemField, ItemFieldOption, ItemFieldType;
import 'package:cloudcraft/core/item_fields.dart' hide isChoice;
import 'package:cloudcraft/core/session.dart';
import 'package:cloudcraft/core/ticket.dart' show ticketProvider;
import 'package:cloudcraft/core/ticket_filter.dart';
import 'package:cloudcraft/core/tickets.dart';
import 'package:cloudcraft/gen/item_page.dart' show defaultItemPage;
import 'package:cloudcraft/l10n/app_localizations.dart';
import 'package:cloudcraft/main.dart' show noRetry;
import 'package:cloudcraft/pages/item_kind_page.dart';
import 'package:cloudcraft/pages/ticket_filter_sheet.dart';
import 'package:cloudcraft/ui/widgets.dart';
import 'package:cupertino_ui/cupertino_ui.dart';
import 'package:dio/dio.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';

final _now = DateTime.now().toUtc().toIso8601String();
const _conn = 'c0000000-0000-4000-8000-000000000001';

Map<String, Object?> _summary(String id, String key, String title, {bool mine = true, bool report = true}) => {
  'id': id,
  'no': 'M-$id',
  'title': title,
  'status': 'in_review',
  'phase': 'waiting',
  'close_reason': null,
  'priority': 'P1',
  'kind': 'bug',
  'labels': <Object>[],
  'item_fields': <Object>[],
  'current_round': 1,
  'executor': 'bot',
  'reporter_name': '周某',
  'people': 1,
  'said_by_me': false,
  'help_reason': null,
  'question_open': false,
  'no_credit': false,
  'missing': null,
  'finished': null,
  'is_assignee': mine,
  'waiting_on_me': null,
  'source': report ? {'connector_id': _conn, 'external_key': key, 'url': 'https://jira.example.test/$key'} : null,
  'missing_fixer': false,
  'platform_pending': false,
  'prod_rolled_back': false,
  'updated_at': _now,
};

Map<String, Object?> _detail(Map<String, Object?> s, {Map<String, Object?>? fields}) => {
  for (final k in [
    'id',
    'no',
    'title',
    'priority',
    'kind',
    'labels',
    'status',
    'phase',
    'close_reason',
    'source',
    'missing_fixer',
  ])
    k: s[k],
  'body': '',
  'project_id': 'p1',
  'current_round': 1,
  'rev': 1,
  'is_assignee': true,
  'mobile_l2_approve': false,
  'actions': [
    {'id': 'item.send_back', 'can': s['status'] == 'in_review', 'why': null},
  ],
  'attachments': <Object>[],
  'created_by_name': s['source'] == null ? '周某' : null,
  'item_fields': <Object>[],
  'assignees': [
    {'user_id': 'u1', 'display_name': '林某'},
  ],
  'restart': null,
  'completion': null,
  'platform_confirms': <Object>[],
  'maybe_same': <Object>[],
  'late_reports': <Object>[],
  'cancelled': null,
  'can': {'merge': true},
  'source_recall': null,
  'source_fields': ?fields,
  'no_credit': false,
  'round_task': null,
  'plugin_cards': <Object>[],
  'plugin_badges': <Object>[],
  'plugin_data': <Object>[],
  'owner_likely': false,
  'stages': null,
  'rounds': <Object>[],
};

Map<String, Object?> _kind(
  String kind,
  String name,
  String prefix, {
  bool off = false,
  List<Map<String, Object?>> itemFields = const [],
}) => {
  'kind': kind,
  'builtin': kind == 'bug' || kind == 'requirement',
  'name': name,
  'prefix': prefix,
  'hint': name,
  'create_roles': <Object>[],
  'edit_roles': <Object>[],
  'item_fields': itemFields,
  'off': off,
  'deleted': false,
  'version_no': 0,
  'changed': null,
  'used': 0,
  'open': 0,
  'can_create': !off,
};

/// 付款 (支付), 退款 (退款), 导出 (没填, someone else's) from the platform, 手动 made by hand.
class _Server implements HttpClientAdapter {
  final asked = <Map<String, List<String>>>[];
  var down = false;
  var canManage = false;
  Map<String, Object?>? added;
  final kinds = [_kind('bug', 'Bug', 'M'), _kind('requirement', '需求', 'M'), _kind('k1', '文案调整', 'W', off: true)];
  final pay = _summary('1', 'SHOP-3320', '付款后订单一直显示未付');
  final refund = _summary('2', 'SHOP-3307', '退款成功后余额没更新');
  final export = _summary('3', 'SHOP-3301', '导出对账单少一行', mine: false);
  final manual = _summary('4', '', '手动建的单', report: false);

  /// 一种有自己字段的，和它的一张单
  final slow = {
    ..._summary('5', '', '工单列表滚动一卡一卡的', report: false),
    'no': 'P-129',
    'kind': 'perf',
    'item_fields': [
      {'key': 'f_page', 'name': '影响页面', 'text': '工单列表'},
      {'key': 'f_sec', 'name': '现在几秒', 'text': '6'},
    ],
  };
  List<Map<String, Object?>> filled = [];
  String? fillWhy;
  final set = <(String, Object?)>[];
  Object? saved;

  /// 下一次填被拒的原因
  (int, Map<String, Object?>)? refuse;

  @override
  Future<ResponseBody> fetch(RequestOptions o, Stream<Uint8List>? requestStream, Future<void>? cancelFuture) async {
    if (down) throw DioException.connectionError(requestOptions: o, reason: 'down');
    switch ('${o.method} ${o.path}') {
      case 'POST /v1/auth/login':
        return _json({'access_token': 'a1', 'expires_in': 900, 'refresh_token': 'r1'});
      case 'GET /v1/me':
        return _json({
          'id': 'u1',
          'email': 'me@demo.test',
          'display_name': '林某',
          'locale': 'zh-CN',
          'theme_id': null,
          'workspaces': [
            {'id': 'ws1', 'kind': 'personal', 'name': '我的空间', 'slug': 'me', 'unread_notifications': 0},
          ],
        });
      case 'GET /v1/workspaces/ws1/tickets':
        final q = o.uri.queryParametersAll;
        asked.add(q);
        final all = [pay, refund, export, manual, if (kinds.any((k) => k['kind'] == 'perf')) slow];
        final by = {'$_conn:mod%3A1:pay%2F1': pay, '$_conn:mod%3A1:refund': refund, '$_conn:mod%3A1:': export};
        final fields = q['field'];
        return _list([
          for (final x in all)
            if ((q['kind'] == null || q['kind']!.single == x['kind']) &&
                (fields == null || fields.any((f) => by[f] == x)))
              x,
        ]);
      case 'GET /v1/workspaces/ws1/tickets/field-filters':
        return _list([
          {
            'connector_id': _conn,
            'connector_name': '公司 Jira',
            'key': 'mod:1',
            'name': '所属模块',
            'options': [
              {'id': 'pay/1', 'text': '支付', 'count': 1},
              {'id': 'refund', 'text': '退款', 'count': 1},
              {'id': '', 'text': '', 'count': 1},
            ],
          },
        ]);
      case 'GET /v1/workspaces/ws1/item-kinds':
        return _json({
          'items': kinds,
          'next_cursor': null,
          'has_more': false,
          'can_manage': canManage,
          'max': 20,
          'next_no': 130,
          'max_fields': 30,
          'max_options': 50,
          'roles': [
            {'id': 'r1', 'name': '测试'},
          ],
        });
      case 'POST /v1/workspaces/ws1/item-kinds':
        final body = (o.data! as Map).cast<String, Object?>();
        kinds.add(_kind('k9', body['name']! as String, body['prefix']! as String));
        added = body;
        return _json({'kind': 'k9', 'run_id': 'run1'});
      case 'POST /v1/workspaces/ws1/action-runs/undo':
        kinds.removeLast();
        return _list([
          {'id': 'run1', 'title': '加一种事项', 'text': '', 'at': _now, 'state': 'undone', 'why': null},
        ]);
      case 'GET /v1/workspaces/ws1/connectors':
        return _list([
          {
            'id': _conn,
            'plugin_id': 'reports',
            'name': '公司 Jira',
            'category': 'ticket_source',
            'config': <String, Object>{},
            'credential_hint': '',
            'status': 'active',
            'rev': 1,
            'ticket_fields': <Object>[],
            'field_unmatched': 'queue',
          },
        ]);
      case 'GET /v1/workspaces/ws1/plugins':
        return _json({
          'items': [
            {'id': 'reports', 'name': 'Jira', 'config_schema': <String, Object>{}},
          ],
        });
      case 'GET /v1/workspaces/ws1/tickets/1':
        return _json(
          _detail(
            pay,
            fields: {
              'updated_at': _now,
              'items': [
                {
                  'key': 'mod:1',
                  'name': '所属模块',
                  'values': [
                    {'id': 'pay/1', 'text': '支付'},
                    {'id': 'refund', 'text': '退款'},
                  ],
                },
                {'key': 'from', 'name': '需求来源', 'values': <Object>[]},
              ],
            },
          ),
        );
      case 'GET /v1/workspaces/ws1/item-page':
        final page = defaultItemPage;
        return _json({
          'layout': null,
          'can_edit': false,
          'page': page,
          'kinds': [
            {
              'kind': 'perf',
              'layout': null,
              'page': {
                ...page,
                'list': {
                  ...page['list']! as Map,
                  'fields': [
                    {'id': 'f_page'},
                    {'id': 'f_sec'},
                  ],
                },
              },
            },
          ],
        });
      case 'GET /v1/workspaces/ws1/item-kinds/perf/filters':
        return _list([
          {
            'key': 'f_page',
            'name': '影响页面',
            'type': 'one',
            'options': [
              {'id': 'o_list', 'text': '工单列表', 'count': 6},
              {'id': 'o_home', 'text': '首页', 'count': 2},
            ],
            'none': 3,
          },
          {'key': 'f_sec', 'name': '现在几秒', 'type': 'number', 'options': <Object>[], 'none': 4},
        ]);
      case 'GET /v1/workspaces/ws1/item-kinds/perf/fields':
        return _list([
          {'key': 'f_page', 'used': 8},
          {'key': 'f_sec', 'used': 7},
          {'key': 'f_old', 'used': 23},
        ]);
      case 'PUT /v1/workspaces/ws1/item-kinds/perf':
        saved = jsonDecode(jsonEncode(o.data));
        return _json({'kind': 'perf', 'run_id': 'run2'});
      case 'GET /v1/workspaces/ws1/tickets/5':
        return _json({..._detail(slow), 'item_fields': filled, 'item_fields_why': fillWhy});
      case 'GET /v1/workspaces/ws1/tickets/5/item-fields/people':
        return _list([
          {'id': 'u1', 'name': '林某'},
          {'id': 'u2', 'name': '赵磊'},
        ]);
      case 'POST /v1/workspaces/ws1/tickets/5/item-fields/f_page' ||
          'POST /v1/workspaces/ws1/tickets/5/item-fields/f_sec' ||
          'POST /v1/workspaces/ws1/tickets/5/item-fields/f_who':
        set.add((o.path.split('/').last, jsonDecode(jsonEncode(o.data))));
        if (refuse case (final status, final body)) {
          refuse = null;
          return ResponseBody.fromString(
            jsonEncode(body),
            status,
            headers: {
              Headers.contentTypeHeader: [Headers.jsonContentType],
            },
          );
        }
        return _json({'run_id': 'run3'});
      case 'GET /v1/workspaces/ws1/tickets/4':
        return _json(_detail(manual));
    }
    return ResponseBody.fromString(
      jsonEncode({'code': 'http.not_found', 'message': o.path}),
      404,
      headers: {
        Headers.contentTypeHeader: [Headers.jsonContentType],
      },
    );
  }

  ResponseBody _list(List<Object> items) => _json({'items': items, 'next_cursor': null, 'has_more': false});

  ResponseBody _json(Object body) => ResponseBody.fromString(
    jsonEncode(body),
    200,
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

Future<(ProviderContainer, L)> _start(WidgetTester tester, _Server server) async {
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
      ],
      child: const CcApp(),
    ),
  );
  await tester.pump();
  await tester.pump();
  final l = lookupL(const Locale('zh'));
  await tester.enterText(find.byType(EditableText).at(0), 'me@demo.test');
  await tester.enterText(find.byType(EditableText).at(1), 'right');
  await tester.pump();
  await tester.tap(find.widgetWithText(CcPrimaryButton, l.authLogin));
  await _settle(tester);
  await tester.tap(find.byWidgetPredicate((w) => w is Semantics && w.properties.label == l.shellDockChat));
  await _settle(tester);
  return (ProviderScope.containerOf(tester.element(find.byType(CcApp))), l);
}

void main() {
  testWidgets('the list by a field: several values, 没填, what is left said on the button, taken off by its chip', (
    tester,
  ) async {
    final server = _Server();
    final (app, l) = await _start(tester, server);
    Future<void> tap(Finder f) async {
      await tester.tap(f);
      await _settle(tester);
    }

    // nothing chosen: nothing asked for
    expect(server.asked.last, isEmpty);
    expect(find.text('退款成功后余额没更新'), findsOneWidget);
    final badge = app.read(waitingCountProvider);
    expect(badge, 3);

    await tap(find.byType(FilterButton));
    // the first field stands open, with whose it is
    expect(find.text('公司 Jira'), findsOneWidget);
    await tap(find.text('支付'));
    expect(server.asked.last, {
      'field': ['$_conn:mod%3A1:pay%2F1'],
    });
    expect(find.text(l.mFltSee(1)), findsOneWidget);
    await tap(find.text('退款'));
    expect(server.asked.last['field'], ['$_conn:mod%3A1:pay%2F1', '$_conn:mod%3A1:refund']);
    // the kinds stand open; only those who manage the workspace may change them
    expect(find.text(l.kindsOff), findsOneWidget);
    expect(find.text(l.kindsAdd), findsNothing);
    await tap(find.text('Bug'));
    expect(server.asked.last['kind'], ['bug']);
    expect(app.read(ticketFilterProvider).count, 2);

    await tap(find.text(l.mFltSee(2)));
    expect(find.byType(CcPrimaryButton), findsNothing);
    expect(find.text('手动建的单'), findsNothing);
    expect(find.text('付款后订单一直显示未付'), findsOneWidget);
    expect(find.text(l.wbFilterChip('所属模块', '支付、退款')), findsOneWidget);
    // the badge is of the whole list
    expect(app.read(waitingCountProvider), badge);

    await tap(find.text(l.wbFilterChip(l.wbFilterKind, 'Bug')));
    expect(server.asked.last.containsKey('kind'), isFalse);

    // 没填: the ticket there is someone else's, and the list says so instead of looking empty
    await tap(find.byType(FilterButton));
    await tap(find.text('支付'));
    await tap(find.text('退款'));
    await tap(find.text(l.sfNotFilled));
    expect(server.asked.last['field'], ['$_conn:mod%3A1:']);
    await tap(find.text(l.mFltSee(0)));
    expect(find.text(l.mFltNoneMine(1)), findsOneWidget);
    await tap(find.text(l.wbFilterClear));
    expect(find.text('手动建的单'), findsOneWidget);

    // without network the button waits; the list stays
    server.down = true;
    unawaited(app.read(ticketsProvider.notifier).reload());
    await _settle(tester);
    expect(app.read(onlineProvider), isFalse);
    expect(tester.widget<FilterButton>(find.byType(FilterButton)).onTap, isNull);
  });

  testWidgets('工单信息: the fields of the report; a ticket without any has no such group', (tester) async {
    final server = _Server();
    final (_, l) = await _start(tester, server);
    Future<void> open(String title) async {
      await tester.tap(find.text(title));
      await _settle(tester);
      await tester.tap(find.text(title).last);
      await _settle(tester);
      expect(find.text(l.mTiTitle), findsOneWidget);
    }

    await open('付款后订单一直显示未付');
    expect(find.text('SHOP-3320 · P1'), findsOneWidget);
    expect(find.text('林某'), findsOneWidget);
    expect(find.text(l.wbRailSourceFields), findsOneWidget);
    expect(find.text('支付、退款'), findsOneWidget);
    expect(find.text('需求来源'), findsOneWidget);
    expect(find.text(l.sfNotFilled), findsOneWidget);
    // whose fields they are by the connector's name; where to change them by its platform's
    expect(find.text(l.wbRailSourceFrom('公司 Jira')), findsOneWidget);
    expect(find.text(l.mTiOpen('Jira')), findsOneWidget);

    for (var i = 0; i < 2; i++) {
      await tester.tap(find.byIcon(CupertinoIcons.chevron_left).last);
      await _settle(tester);
    }
    await open('手动建的单');
    expect(find.text(l.wbRailSourceFields), findsNothing);
    expect(find.text(l.mTiReporter), findsOneWidget);
  });

  testWidgets(
    'a kind added from the filter: letters checked as they are typed, then it can be chosen, and taken back',
    (tester) async {
      final server = _Server()..canManage = true;
      final (_, l) = await _start(tester, server);
      await tester.tap(find.byType(FilterButton));
      await _settle(tester);
      expect(find.bySemanticsLabel(l.kindsEditOne('Bug')), findsOneWidget);
      await tester.tap(find.text(l.kindsAdd));
      await _settle(tester);

      final fields = find.descendant(of: find.byType(ItemKindPage), matching: find.byType(EditableText));
      await tester.enterText(fields.at(0), '性能优化');
      await tester.enterText(fields.at(1), 'w');
      await tester.enterText(fields.at(2), '页面慢');
      await _settle(tester);
      expect(find.text(l.kindsPrefixTaken('文案调整', 'W')), findsOneWidget);
      await tester.tap(find.text(l.kindsNewOk));
      await _settle(tester);
      expect(server.added, isNull);

      await tester.enterText(fields.at(1), 'p');
      await _settle(tester);
      expect(find.text(l.kindsPrefixNext('P-130')), findsOneWidget);
      await tester.tap(find.text(l.itemKindFCreateRoles));
      await _settle(tester);
      await tester.tap(find.text('测试'));
      await _settle(tester);
      await tester.tap(find.text(l.uisPickDone));
      await _settle(tester);
      await tester.tap(find.text(l.kindsNewOk));
      await _settle(tester);
      expect(server.added, {
        'name': '性能优化',
        'prefix': 'P',
        'hint': '页面慢',
        'create_roles': ['r1'],
        'edit_roles': <String>[],
        'item_fields': <Object>[],
      });
      // back at the filter, with the new one there
      expect(find.byType(ItemKindPage), findsNothing);
      expect(find.text(l.kindsAdded('性能优化')), findsOneWidget);
      expect(find.text('性能优化'), findsOneWidget);

      await tester.tap(find.text(l.kindsUndo));
      await _settle(tester);
      expect(find.text(l.kindsUndone), findsOneWidget);
      expect(find.text('性能优化'), findsNothing);
      await tester.pump(const Duration(seconds: 7));
    },
  );

  Map<String, Object?> field(
    String key,
    String name,
    String type, {
    bool must = false,
    List<(String, String)>? options,
    bool off = false,
  }) => {
    'key': key,
    'name': name,
    'type': type,
    'required': must,
    if (options != null)
      'options': [
        for (final (id, text) in options) {'id': id, 'text': text},
      ],
    if (off) 'off': true,
  };
  const pages = [('o_list', '工单列表'), ('o_home', '首页')];
  Map<String, Object?> perf() => _kind(
    'perf',
    '性能优化',
    'P',
    itemFields: [
      field('f_page', '影响页面', 'one', must: true, options: pages),
      field('f_sec', '现在几秒', 'number'),
      field('f_old', '复现步骤', 'text', off: true),
    ],
  );
  Map<String, Object?> shown(String key, String name, String type, Object? value, String text, {bool must = false}) => {
    'key': key,
    'name': name,
    'type': type,
    'required': must,
    'value': value,
    'text': text,
  };

  testWidgets('by a kind’s own fields: there once it is chosen, by value and by range, gone with the kind', (
    tester,
  ) async {
    final server = _Server()..kinds.add(perf());
    final (app, l) = await _start(tester, server);
    Future<void> tap(Finder f) async {
      await tester.tap(f);
      await _settle(tester);
    }

    // 每行写着这一种的页面放着的字段；没放备注就补上单号，光看不懂的数字带名字
    expect(find.text('P-129 · 工单列表 · 现在几秒 6', findRichText: true), findsOneWidget);

    await tap(find.byType(FilterButton));
    expect(find.text('影响页面'), findsNothing);
    await tap(find.text('性能优化'));
    expect(find.text('影响页面'), findsOneWidget);
    await tap(find.text('影响页面'));
    await tap(find.text('工单列表'));
    expect(server.asked.last['item_field'], ['f_page:is:o_list']);

    await tap(find.text('现在几秒'));
    final ends = find.descendant(of: find.byType(CupertinoPopupSurface), matching: find.byType(EditableText));
    final inputs = ends.evaluate().isEmpty ? find.byType(EditableText) : ends;
    final n = inputs.evaluate().length;
    await tester.enterText(inputs.at(n - 2), '慢');
    await _settle(tester);
    expect(find.text(l.ifdNumber), findsOneWidget);
    await tester.enterText(inputs.at(n - 2), '3');
    await _settle(tester);
    await tap(find.text(l.mKindsFieldDone));
    expect(server.asked.last['item_field'], ['f_page:is:o_list', 'f_sec:from:3']);
    expect(app.read(ticketFilterProvider).count, 3);
    expect(find.text(l.itemFieldRangeFrom('3')), findsOneWidget);

    app.read(ticketFilterProvider.notifier).set(app.read(ticketFilterProvider).withKind('bug'));
    await _settle(tester);
    expect(server.asked.last.containsKey('item_field'), isFalse);
  });

  testWidgets('填的内容: picked and saved with what was seen; a wrong number says why; someone else was first', (
    tester,
  ) async {
    final server = _Server()
      ..kinds.add(perf())
      ..filled = [
        shown('f_page', '影响页面', 'one', null, '', must: true),
        shown('f_sec', '现在几秒', 'number', 6, '6'),
        shown('f_who', '谁反馈的', 'person', null, ''),
      ];
    final (app, l) = await _start(tester, server);
    Future<void> tap(Finder f) async {
      await tester.tap(f);
      await _settle(tester);
    }

    await tap(find.text('工单列表滚动一卡一卡的'));
    await tap(find.text('工单列表滚动一卡一卡的').last);
    expect(find.text(l.ifdTitle), findsOneWidget);
    expect(find.text(l.ifdNotFilled), findsNWidgets(2));

    await tap(find.text('影响页面'));
    // 必填的没有「没填」可选
    expect(find.text(l.itemFieldNotFilled), findsNothing);
    await tap(find.text('首页'));
    await tap(find.text(l.kindsSave));
    expect(server.set.single.$1, 'f_page');
    expect(server.set.single.$2, {'value': 'o_home', 'was': null});
    expect(find.text(l.kindsSave), findsNothing);

    await tap(find.text('谁反馈的'));
    await tap(find.text('赵磊'));
    await tap(find.text(l.kindsSave));
    expect(server.set.last.$1, 'f_who');
    expect(server.set.last.$2, {'value': 'u2', 'was': null});

    server.refuse = (422, {'code': 'item_field.bad', 'message': '要填数字，比如 6 或 6.5'});
    await tap(find.text('现在几秒'));
    await tester.enterText(find.byType(EditableText).last, '六秒');
    await tap(find.text(l.kindsSave));
    expect(find.text('要填数字，比如 6 或 6.5'), findsOneWidget);

    server.refuse = (
      409,
      {
        'code': 'item_field.changed',
        'message': '刚被改过',
        'data': {'by': '赵磊', 'name': '现在几秒', 'value': 4, 'text': '4'},
      },
    );
    await tester.enterText(find.byType(EditableText).last, '5');
    await tap(find.text(l.kindsSave));
    expect(find.text(l.ifdChanged('赵磊', '现在几秒', '4')), findsOneWidget);
    await tap(find.text(l.kindsStaleUseMine));
    expect(server.set.last.$1, 'f_sec');
    expect(server.set.last.$2, {'value': '5', 'was': 4});

    // 没有资格：看得到，点了不动，写着为什么
    server.fillWhy = '只有测试能改这一种';
    app.invalidate(ticketProvider);
    await _settle(tester);
    expect(find.text('只有测试能改这一种'), findsOneWidget);
    await tap(find.text('现在几秒'));
    expect(find.text(l.kindsSave), findsNothing);
  });

  testWidgets('a kind’s fields: one added, one taken off and brought back is the same one; saved as a whole', (
    tester,
  ) async {
    final server = _Server()
      ..canManage = true
      ..kinds.add(perf());
    final (_, l) = await _start(tester, server);
    Future<void> tap(Finder f) async {
      await tester.ensureVisible(f);
      await tester.tap(f);
      await _settle(tester);
    }

    await tap(find.byType(FilterButton));
    await tap(find.bySemanticsLabel(l.kindsEditOne('性能优化')));
    expect(find.text(l.mKindsFieldKept(23)), findsOneWidget);

    // 类型定了就不能改；去掉以后到「去掉的字段」里
    await tap(find.text('现在几秒'));
    expect(find.text(l.kindsFieldTypeNote), findsOneWidget);
    await tap(find.text(l.itemFieldTypeNumber));
    expect(find.text(l.itemFieldTypeDate), findsNothing);
    expect(find.textContaining('「现在几秒」'), findsOneWidget);
    expect(find.text(l.kindsFieldAfterDrop(7, '现在几秒')), findsOneWidget);
    await tap(find.text(l.kindsFieldDrop));
    expect(find.textContaining(l.mKindsFieldKeptOf(7, '现在几秒')), findsOneWidget);

    // 写了去掉过的名字：用回原来的那个
    await tap(find.text(l.kindsFieldAdd));
    await tester.enterText(find.byType(EditableText).last, '复现步骤');
    await _settle(tester);
    expect(find.text(l.kindsFieldNameDropped), findsOneWidget);
    await tap(find.text(l.kindsFieldBringOld));

    // 新加一个选一个的
    await tap(find.text(l.kindsFieldAdd));
    await tester.enterText(find.byType(EditableText).last, '影响的端');
    await _settle(tester);
    await tap(find.text(l.itemFieldTypeText));
    await tap(find.text(l.itemFieldTypeMany));
    await tester.enterText(find.byType(EditableText).last, '手机');
    await _settle(tester);
    await tap(find.text(l.mKindsFieldDone));

    await tap(find.text(l.kindsSave));
    final said = (server.saved! as Map)['item_fields'] as List;
    expect(
      [for (final f in said) (f['key'], f['name'], f['type'], f['off'] ?? false)],
      [
        ('f_page', '影响页面', 'one', false),
        ('f_sec', '现在几秒', 'number', true),
        ('f_old', '复现步骤', 'text', false),
        (null, '影响的端', 'many', false),
      ],
    );
    expect((said.last as Map)['options'].single['text'], '手机');
  });

  test('two people changed the fields: mine on top of theirs, and what they added stays', () {
    ItemField f(String key, String name, {List<String>? options}) => ItemField(
      key: key,
      name: name,
      type: options == null ? ItemFieldType.text : ItemFieldType.one,
      requiredValue: false,
      options: options?.map((x) => ItemFieldOption(id: x, text: x)).toList(),
    );
    final was = [
      f('f_a', '甲'),
      f('f_b', '乙', options: ['x']),
    ];
    final theirs = [
      f('f_a', '甲二'),
      f('f_b', '乙', options: ['x', 'y']),
      f('f_c', '丙'),
    ];
    final mine = [
      f('f_a', '甲'),
      f('f_b', '乙二', options: ['x', 'z']),
    ];
    final now = mergedFields(theirs, was, mine);
    expect(now.map((x) => x.name), ['甲二', '乙二', '丙']);
    expect(now[1].options!.map((o) => o.id), ['x', 'z', 'y']);
  });
}
