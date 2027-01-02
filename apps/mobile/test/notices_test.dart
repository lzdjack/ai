// The bell's list and the push of an AI 确认卡 (07 M3e, AC4c; 定稿图 `移动端-通知列表`) as one flow against a
// stand-in server: 全部 and 待我处理, a plugin's confirmation answered in its row, a row opened and marked read,
// 全部已读 takes the dot off the bell, and the AI colleague's push opens the conversation the card is in.
import 'dart:convert';

import 'package:cloudcraft/app.dart';
import 'package:cloudcraft/core/session.dart';
import 'package:cloudcraft/l10n/app_localizations.dart';
import 'package:cloudcraft/main.dart' show noRetry;
import 'package:cloudcraft/pages/ai_colleague_page.dart';
import 'package:cloudcraft/pages/ai_memory_page.dart';
import 'package:cloudcraft/pages/settings_page.dart';
import 'package:cloudcraft/pages/shell_page.dart';
import 'package:cloudcraft/pages/team_agent_page.dart';
import 'package:cloudcraft/pages/ticket_page.dart';
import 'package:cloudcraft/ui/tab_bar.dart';
import 'package:cloudcraft/ui/widgets.dart';
import 'package:cupertino_ui/cupertino_ui.dart';
import 'package:dio/dio.dart';
import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';

import 'app_test.dart' show FakeServer;

const _ws = '/v1/workspaces/ws1';

Map<String, Object?> _notice(
  String id,
  String event,
  String title, {
  String? kind,
  String? ref,
  String? refId,
  bool actionable = false,
  String severity = 'normal',
  int count = 1,
  Map<String, Object?>? confirm,
}) => {
  'id': id,
  'event_type': event,
  'kind': kind,
  'title': title,
  'body': '$title 的说明',
  'link': null,
  'ref_type': ref,
  'ref_id': refId,
  'severity': severity,
  'actionable': actionable,
  'count': count,
  'read_at': null,
  'created_at': DateTime.now().toUtc().subtract(const Duration(minutes: 3)).toIso8601String(),
  'confirm': confirm,
};

Map<String, Object?> _session(String id, String kind) => {
  'id': id,
  'kind': kind,
  'title': '撤回后状态错乱',
  'parent_session_id': null,
  'work_item_id': null,
  'about': null,
  'turn_state': 'idle',
  'pending_cards': 1,
  'created_at': '2026-12-23T01:00:00.000Z',
  'updated_at': '2026-12-23T01:00:00.000Z',
};

class NoticeServer extends FakeServer {
  final items = [
    _notice('n1', 'delivery_failed', '发布失败', kind: 'release_failed', ref: 'ticket', refId: '3', severity: 'critical'),
    _notice('n2', 'ai_card', 'AI 同事等你确认', kind: 'ai_approval', ref: 'ai_session', refId: 's2', actionable: true),
    _notice('n3', 'round_needs_help', 'M-2 停下了', kind: 'bot_asks', ref: 'ticket', refId: '2', count: 3),
    _notice(
      'n4',
      'ext:acme.rollback:confirm',
      '确认回滚',
      actionable: true,
      confirm: {
        'id': 'k1',
        'module_id': 'acme.rollback',
        'state': 'pending',
        'confirm_label': '确认回滚正式环境',
        'decided_by': null,
      },
    ),
  ];

  @override
  Future<ResponseBody> fetch(RequestOptions o, Stream<Uint8List>? requestStream, Future<void>? cancelFuture) async {
    final route = '${o.method} ${o.path}';
    void read(Iterable<Map<String, Object?>> xs) {
      for (final x in xs) {
        x['read_at'] = '2026-12-23T02:00:00.000Z';
      }
    }

    Object? answer;
    if (route == 'GET $_ws/notifications') {
      final unread = items.where((x) => x['read_at'] == null);
      answer = {
        'items': items,
        'next_cursor': null,
        'has_more': false,
        'unread': unread.length,
        'unread_actionable': unread.where((x) => x['actionable'] == true).length,
        'burst_window_sec': 300,
      };
    } else if (route == 'POST $_ws/notifications/read-all') {
      read(items);
      answer = {'ok': true};
    } else if (o.path.startsWith('$_ws/notifications/') && o.path.endsWith('/read')) {
      read(items.where((x) => o.path.contains('/${x['id']}/')));
      answer = {'ok': true};
    } else if (route == 'POST $_ws/confirmations/k1/decide') {
      final approve = (o.data as Map)['approve'] == true;
      items.last['confirm'] = {
        ...items.last['confirm']! as Map<String, Object?>,
        'state': approve ? 'approved' : 'declined',
        'decided_by': '小刘',
      };
      answer = {'state': approve ? 'approved' : 'declined'};
    } else if (route == 'GET $_ws/ai/sessions') {
      answer = {
        'items': [_session('s1', 'main'), _session('s2', 'topic')],
        'next_cursor': null,
        'has_more': false,
      };
    }
    if (answer == null) return super.fetch(o, requestStream, cancelFuture);
    calls.add(route);
    return ResponseBody.fromString(
      jsonEncode(answer),
      200,
      headers: {
        Headers.contentTypeHeader: [Headers.jsonContentType],
      },
    );
  }
}

Future<void> _settle(WidgetTester tester) async {
  for (var i = 0; i < 20; i++) {
    await tester.pump(const Duration(milliseconds: 50));
  }
}

void main() {
  final l = lookupL(const Locale('zh'));

  Future<NoticeServer> start(WidgetTester tester) async {
    final server = NoticeServer();
    tester.view.physicalSize = const Size(390 * 3, 844 * 3);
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
    final fields = find.byType(EditableText);
    await tester.enterText(fields.at(0), 'me@demo.test');
    await tester.enterText(fields.at(1), 'right');
    await tester.pump();
    await tester.tap(find.widgetWithText(CcPrimaryButton, l.authLogin));
    await _settle(tester);
    return server;
  }

  ProviderContainer container(WidgetTester tester) => ProviderScope.containerOf(tester.element(find.byType(CcApp)));

  Future<void> bell(WidgetTester tester) async {
    container(tester).read(shellTabProvider.notifier).select(CcTab.project);
    await _settle(tester);
    await tester.tap(find.byIcon(CupertinoIcons.bell));
    await _settle(tester);
  }

  testWidgets('铃铛: 全部 / 待我处理, a confirmation answered in its row, a row opened, 全部已读', (tester) async {
    final server = await start(tester);
    await bell(tester);
    expect(find.text(l.ntTabAllN(4)), findsOneWidget);
    expect(find.text(l.ntCritical), findsOneWidget);
    expect(find.text(l.mNtlMerged(3)), findsOneWidget);
    expect(find.text(l.ikAgoMin(3)), findsNWidgets(4));

    // 待我处理: only what asks the person to act
    await tester.tap(find.text(l.ntTabMineN(2)));
    await _settle(tester);
    expect(find.text('发布失败'), findsNothing);
    expect(find.text('AI 同事等你确认'), findsOneWidget);
    await tester.tap(find.text('确认回滚正式环境'));
    await _settle(tester);
    expect(server.calls.where((c) => c.endsWith('/confirmations/k1/decide')), hasLength(1));
    expect(find.text(l.ntConfirmApproved('小刘')), findsOneWidget);
    expect(find.text('确认回滚正式环境'), findsNothing);

    // a row: read, the sheet closed, the ticket on its 发布 for a failed release
    await tester.tap(find.text(l.ntTabAllN(4)));
    await _settle(tester);
    await tester.tap(find.text('发布失败'));
    await _settle(tester);
    expect(server.calls, contains('POST $_ws/notifications/n1/read'));
    final page = tester.widget<TicketPage>(find.byType(TicketPage));
    expect((page.id, page.tab), ('3', 'release'));

    // 全部已读: no counts left, 待我处理 is empty
    Navigator.of(tester.element(find.byType(TicketPage))).pop();
    await _settle(tester);
    await bell(tester);
    expect(find.text(l.ntTabAllN(3)), findsOneWidget);
    await tester.tap(find.text(l.ntReadAll));
    await _settle(tester);
    expect(find.text(l.ntReadAll), findsNothing);
    await tester.tap(find.text(l.ntTabMine));
    await _settle(tester);
    expect(find.text(l.ntEmptyMine), findsOneWidget);
  });

  testWidgets('AI 同事的确认卡推送: opens the topic the card is in; the main conversation is its tab', (tester) async {
    final server = await start(tester);
    Future<void> tapped(String session) async {
      await tester.binding.defaultBinaryMessenger.handlePlatformMessage(
        'cc/push',
        const StandardMethodCodec().encodeMethodCall(
          MethodCall('tapped', {
            'ref_type': 'ai_session',
            'ref_id': session,
            'workspace_id': 'ws1',
            'kind': 'ai_approval',
          }),
        ),
        (_) {},
      );
      await _settle(tester);
    }

    container(tester).read(shellTabProvider.notifier).select(CcTab.project);
    await _settle(tester);
    await tapped('s2');
    expect(tester.widget<AiTopicPage>(find.byType(AiTopicPage)).id, 's2');
    expect(server.calls, contains('GET $_ws/ai/sessions/s2'));

    await tapped('s1');
    expect(find.byType(AiTopicPage), findsNothing);
    expect(container(tester).read(shellTabProvider), CcTab.ai);
  });

  testWidgets('你教的那句被换掉了: opens 「AI 记住的」 over the AI tab; 团队同事 opens its settings', (tester) async {
    await start(tester);
    Future<void> tapped(String ref) async {
      await tester.binding.defaultBinaryMessenger.handlePlatformMessage(
        'cc/push',
        const StandardMethodCodec().encodeMethodCall(
          MethodCall('tapped', {'ref_type': ref, 'ref_id': 'x1', 'workspace_id': 'ws1', 'kind': 'team_agent'}),
        ),
        (_) {},
      );
      await _settle(tester);
    }

    await tapped('shared_lesson');
    expect(find.byType(AiMemoryPage), findsOneWidget);
    expect(container(tester).read(shellTabProvider), CcTab.ai);

    await tapped('team_agent');
    expect(find.byType(AiMemoryPage), findsNothing);
    expect(find.byType(TeamAgentPage), findsOneWidget);
    Navigator.of(tester.element(find.byType(TeamAgentPage))).pop();
    await _settle(tester);
    expect(find.byType(SettingsPage), findsOneWidget);
  });
}
