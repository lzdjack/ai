// AI 同事的「动态」收件箱与主动检查（07 AC7d，移动端-AI同事-动态）：
// 从「话题和任务」最上方进入「动态」，展示主动检查结果卡与定时结果卡、筛选分段、单条忽略与标已读、全部已读；
// 右上角齿轮进入「主动检查」设置（默认关、4 项开关、免打扰状态、立即检查一次）。
import 'dart:convert';

import 'package:cloudcraft/app.dart';
import 'package:cloudcraft/core/session.dart';
import 'package:cloudcraft/l10n/app_localizations.dart';
import 'package:cloudcraft/main.dart' show noRetry;
import 'package:cloudcraft/ui/widgets.dart';
import 'package:cupertino_ui/cupertino_ui.dart';
import 'package:dio/dio.dart';
import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';

final _now = DateTime.now().toUtc().toIso8601String();

Map<String, Object?> _proactiveCard() => {
  'root': 'root',
  'elements': {
    'root': {
      'type': 'card',
      'props': {'title': '超时待审核 · 2 张工单超 24 小时未审'},
      'children': ['s1', 't1'],
    },
    's1': {
      'type': 'stats',
      'props': {
        'items': [
          {
            'label': '超 24h 未审',
            'value': 2,
            'tone': 'orange',
            'source': 'stale_reviews',
          },
          {
            'label': 'P0/P1 优先',
            'value': 1,
            'tone': 'red',
            'source': 'stale_reviews',
          },
        ],
      },
    },
    't1': {
      'type': 'text',
      'props': {'text': '你有 2 张工单交付后已等超过 24 小时，建议优先审核。'},
    },
  },
};

class FeedServer implements HttpClientAdapter {
  final calls = <(String, Map<Object?, Object?>)>[];
  var enabled = false;
  var checks = ['stale_reviews', 'stuck_tasks', 'pending_releases'];
  var intervalKind = '2h';
  var staleHours = 24;
  var readF1 = false;
  var dismissedF1 = false;
  var readF2 = false;
  String? lastCheckedAt;

  Map<String, Object?> _proactiveJson() => {
    'enabled': enabled,
    'checks': checks,
    'can_ops_health': true,
    'interval_kind': intervalKind,
    'daily_time': '10:00',
    'stale_hours': staleHours,
    'pause_reason': null,
    'unseen_count': readF1 ? 0 : 1,
    'unseen_pause_limit': 5,
    'stuck_idle_hours': 2,
    'next_check_at': null,
    'last_checked_at': lastCheckedAt,
    'last_summary': lastCheckedAt == null
        ? null
        : {'ok': true, 'findings': 0, 'checked_at': lastCheckedAt},
    'dnd': {
      'enabled': true,
      'start': '22:00',
      'end': '08:00',
      'timezone': 'Asia/Shanghai',
    },
  };

  List<Map<String, Object?>> _items(String filter) {
    final all = [
      {
        'id': 'f1',
        'kind': 'proactive',
        'source_key': 'stale_reviews',
        'schedule_id': null,
        'schedule_fire_id': null,
        'title': '超时待审核 · 2 张工单超 24 小时未审',
        'summary': '你有 2 张工单交付后已等超过 24 小时。',
        'tone': 'orange',
        'card': _proactiveCard(),
        'skill': null,
        'read_at': readF1 ? _now : null,
        'dismissed_until': dismissedF1
            ? DateTime.now()
                  .toUtc()
                  .add(const Duration(hours: 24))
                  .toIso8601String()
            : null,
        'created_at': _now,
      },
      {
        'id': 'f2',
        'kind': 'routine',
        'source_key': 'routine:r1',
        'schedule_id': 'r1',
        'schedule_fire_id': 'rf1',
        'title': '每天 09:00 早报',
        'summary': '今天新进 3 张单，1 张等你审核。',
        'tone': 'normal',
        'card': null,
        'skill': null,
        'read_at': readF2 ? _now : null,
        'dismissed_until': null,
        'created_at': _now,
      },
    ];
    if (filter == 'unread') {
      return [
        for (final x in all)
          if (x['read_at'] == null) x,
      ];
    }
    if (filter == 'proactive') {
      return [
        for (final x in all)
          if (x['kind'] == 'proactive') x,
      ];
    }
    if (filter == 'routine') {
      return [
        for (final x in all)
          if (x['kind'] == 'routine') x,
      ];
    }
    return all;
  }

  int get _unread => (readF1 ? 0 : 1) + (readF2 ? 0 : 1);

  @override
  Future<ResponseBody> fetch(
    RequestOptions o,
    Stream<Uint8List>? requestStream,
    Future<void>? cancelFuture,
  ) async {
    final route = '${o.method} ${o.path}';
    final body = o.data is Map
        ? jsonDecode(jsonEncode(o.data)) as Map
        : const {};
    calls.add((route, body));
    if (o.method == 'PUT' && o.path.startsWith('/v1/me/devices/')) {
      return _json(200, {'ok': true});
    }
    const b = '/v1/workspaces/ws1/ai';
    switch (route) {
      case 'POST /v1/auth/login':
        return _json(200, {
          'access_token': 'a1',
          'expires_in': 900,
          'refresh_token': 'r1',
        });
      case 'GET /v1/bootstrap':
        return _json(200, {
          'deploy_mode': 'saas',
          'register_mode': 'open',
          'smtp_enabled': true,
        });
      case 'GET /v1/me':
        return _json(200, {
          'id': 'u1',
          'email': 'me@demo.test',
          'display_name': '小刘',
          'locale': 'zh-CN',
          'theme_id': null,
          'workspaces': [
            {
              'id': 'ws1',
              'kind': 'organization',
              'name': '演示团队',
              'slug': 'ws1',
              'unread_notifications': 0,
            },
          ],
        });
      case 'GET /v1/workspaces/ws1/tickets':
        return _list(const []);
      case 'GET $b/sessions':
        return _list([_session]);
      case 'GET $b/sessions/s1':
        return _json(200, {
          'session': _session,
          'turn': null,
          'last_end': null,
          'queued': const [],
          'approvals': const [],
          'items': const [],
          'has_more': false,
          'head_seq': 1,
        });
      case 'GET $b/sessions/s1/guard':
        return _json(200, {
          'today': {'direct': 0, 'auto_review': 0, 'people': 0, 'blocked': 0},
          'settled': const [],
        });
      case 'GET $b/routines':
      case 'GET $b/routine-results':
      case 'GET $b/constraints':
        return _list(const []);
      case 'GET /v1/workspaces/ws1/remembered':
        return _json(200, {
          'items': const [],
          'next_cursor': null,
          'has_more': false,
          'total': 0,
          'to_decide': 0,
          'taught': 0,
        });
      case 'GET /v1/workspaces/ws1/computers':
        return _json(200, {'items': const [], 'limit': 2, 'active': 0});
      case 'GET $b/feed':
        final filter = (o.queryParameters['filter'] ?? 'all').toString();
        return _json(200, {
          'items': _items(filter),
          'unread_count': _unread,
          'proactive': _proactiveJson(),
        });
      case 'POST $b/feed/f1/dismiss':
        dismissedF1 = true;
        readF1 = true;
        return _json(200, _items('all').first);
      case 'POST $b/feed/read-all':
        readF1 = true;
        readF2 = true;
        return _json(200, {'ok': true});
      case 'PATCH $b/proactive':
        if (body.containsKey('enabled')) enabled = body['enabled'] as bool;
        if (body.containsKey('checks')) {
          checks = [for (final x in body['checks'] as List) x.toString()];
        }
        if (body.containsKey('interval_kind')) {
          intervalKind = body['interval_kind'].toString();
        }
        if (body.containsKey('stale_hours')) {
          staleHours = body['stale_hours'] as int;
        }
        return _json(200, _proactiveJson());
      case 'POST $b/proactive/run':
        lastCheckedAt = _now;
        return _json(200, {
          'checked_at': _now,
          'findings': 0,
          'created': 0,
          'config': _proactiveJson(),
        });
      default:
        return _json(404, {'code': 'not_found'});
    }
  }

  @override
  void close({bool force = false}) {}
}

final _session = {
  'id': 's1',
  'kind': 'main',
  'title': null,
  'work_item_id': null,
  'about': null,
  'turn_state': 'idle',
  'pending_cards': 0,
  'updated_at': _now,
};

ResponseBody _list(List<Object?> items) =>
    _json(200, {'items': items, 'next_cursor': null});
ResponseBody _json(int code, Object body) => ResponseBody.fromString(
  jsonEncode(body),
  code,
  headers: {
    Headers.contentTypeHeader: ['application/json'],
  },
);

Future<void> _settle(WidgetTester tester) async {
  for (var i = 0; i < 20; i++) {
    await tester.pump(const Duration(milliseconds: 50));
  }
}

void main() {
  testWidgets('AC7d 动态收件箱：话题列表进入、筛选、暂时忽略、全部已读，并进主动检查设置开启与立即检查', (t) async {
    final srv = FeedServer();
    const keychain = MethodChannel(
      'plugins.it_nomads.com/flutter_secure_storage',
    );
    t.binding.defaultBinaryMessenger.setMockMethodCallHandler(
      keychain,
      (_) async => null,
    );
    addTearDown(
      () => t.binding.defaultBinaryMessenger.setMockMethodCallHandler(
        keychain,
        null,
      ),
    );
    t.view.physicalSize = const Size(402 * 3, 1800 * 3);
    t.view.devicePixelRatio = 3;
    t.platformDispatcher.localesTestValue = const [Locale('zh', 'CN')];
    addTearDown(t.view.reset);
    addTearDown(t.platformDispatcher.clearLocalesTestValue);

    await t.pumpWidget(
      ProviderScope(
        retry: noRetry,
        overrides: [
          sessionConfigProvider.overrideWithValue(
            SessionConfig(
              baseUrl: 'http://cc.test',
              keychain: MemoryTokenStore(),
              adapter: srv,
            ),
          ),
        ],
        child: const CcApp(),
      ),
    );
    await t.pump();
    await t.pump();
    final l = lookupL(const Locale('zh'));
    final fields = find.byType(EditableText);
    await t.enterText(fields.at(0), 'me@demo.test');
    await t.enterText(fields.at(1), 'right');
    await t.pump();
    await t.tap(find.widgetWithText(CcPrimaryButton, l.authLogin));
    await _settle(t);

    // 打开「话题和任务」，最上方看到「动态」卡片与未读数字 2
    await t.tap(find.byIcon(CupertinoIcons.chat_bubble_2));
    await _settle(t);
    expect(find.text(l.aicFeedTitle), findsOneWidget);
    expect(find.text('2'), findsOneWidget);

    // 点进「动态」，看到主动检查发现卡和定时早报卡
    await t.tap(find.text(l.aicFeedTitle));
    await _settle(t);
    expect(find.text('超时待审核 · 2 张工单超 24 小时未审'), findsOneWidget);
    expect(find.text('每天 09:00 早报'), findsOneWidget);

    // 点「暂时忽略（24h）」调用 dismiss 接口
    await t.tap(find.text(l.mAicFeedDismiss));
    await _settle(t);
    expect(srv.dismissedF1, isTrue);

    // 点「全部已读」清零剩余未读
    await t.tap(find.text(l.mAicFeedReadAll));
    await _settle(t);
    expect(srv.readF2, isTrue);

    // 点右上角齿轮进入「主动检查」设置：看到免打扰时段 22:00 – 08:00、管理员标记
    await t.tap(find.byIcon(CupertinoIcons.settings));
    await _settle(t);
    expect(find.text(l.mAicFeedSettingsTitle), findsAtLeastNWidgets(2));
    expect(find.text('22:00 – 08:00'), findsOneWidget);
    expect(find.text(l.aicProactiveCheckAdminOnly), findsOneWidget);

    // 打开总开关
    final sw = find.byType(CupertinoSwitch).first;
    await t.tap(sw);
    await _settle(t);
    expect(srv.enabled, isTrue);

    // 点击「立即检查一次」
    await t.tap(find.text(l.aicProactiveRunNow));
    await _settle(t);
    expect(srv.lastCheckedAt, isNotNull);
    expect(find.text(l.aicProactiveRunDoneOk), findsOneWidget);
  });
}
