// 测试里的假服务端都只会回单子列表；任务列表（GET …/work）由这里照单子列表回，分组照状态粗分：真的规则在服务端
// （apps/server/src/service/work-service.ts），手机只照着显示。
import 'dart:convert';
import 'dart:typed_data';

import 'package:cloudcraft/l10n/app_localizations.dart';
import 'package:cloudcraft/ui/tab_bar.dart';
import 'package:cupertino_ui/cupertino_ui.dart';
import 'package:dio/dio.dart';
import 'package:flutter_test/flutter_test.dart';

Map<String, Object?> workRow({
  required String id,
  required String title,
  String type = 'ticket',
  String? no,
  String group = 'needs_you',
  String line = 'work.line.review',
  Map<String, Object?> params = const {},
  bool warn = false,
  String? by = '王敏',
  Map<String, Object?>? project = const {'id': 'p1', 'name': '审批'},
  List<Map<String, Object?>>? places,
}) => {
  'ref': {'type': type, 'id': id},
  'no': no,
  'title': title,
  'project': project,
  'by': by,
  'source': null,
  'fixer': null,
  'group': group,
  'line': {'key': line, 'params': params},
  'warn': warn,
  'places': ?places,
  'updated_at': '2027-01-01T08:00:00.000Z',
};

Map<String, Object?> workList(List<Map<String, Object?>> rows, {String? next, Map<String, int> counts = const {}}) => {
  'items': rows,
  'counts': {
    for (final g in ['needs_you', 'going', 'stopped', 'done'])
      g: counts[g] ?? rows.where((x) => x['group'] == g).length,
  },
  'next_cursor': next,
  'has_more': next != null,
};

Map<String, Object?> workProject(
  String id,
  String name, {
  int needsYou = 0,
  List<String> people = const ['林某'],
  int? total,
}) => {
  'id': id,
  'name': name,
  'slug': id,
  'rev': 1,
  'needs_you': needsYou,
  'people': {'names': people, 'total': total ?? people.length},
  'last_at': '2027-01-01T00:00:00.000Z',
};

String _group(Map<String, Object?> t) => switch (t['status']) {
  'done' => 'done',
  'in_review' || 'needs_help' || 'approved' => 'needs_you',
  _ => t['question_open'] == true || t['waiting_on_me'] != null ? 'needs_you' : 'going',
};

class WithWork implements HttpClientAdapter {
  WithWork(this.inner);
  final HttpClientAdapter inner;

  @override
  Future<ResponseBody> fetch(RequestOptions o, Stream<Uint8List>? body, Future<void>? cancel) async {
    if (o.method != 'GET' || !o.path.endsWith('/work')) return inner.fetch(o, body, cancel);
    final r = await inner.fetch(o.copyWith(path: o.path.replaceFirst(RegExp(r'work$'), 'tickets')), body, cancel);
    if (r.statusCode != 200) return r;
    final read = jsonDecode(await utf8.decodeStream(r.stream)) as Map<String, Object?>;
    return ResponseBody.fromString(
      jsonEncode(
        workList([
          for (final t in (read['items']! as List).cast<Map<String, Object?>>())
            // 和我有关的
            if ('${o.queryParameters['scope']}' != 'me' || t['is_assignee'] == true)
              workRow(
                id: t['id']! as String,
                no: t['no'] as String?,
                title: t['title']! as String,
                by: t['reporter_name'] as String?,
                group: _group(t),
                line: _group(t) == 'going' ? 'work.line.doing' : 'work.line.review',
              ),
        ]),
      ),
      200,
      headers: {
        Headers.contentTypeHeader: [Headers.jsonContentType],
      },
    );
  }

  @override
  void close({bool force = false}) => inner.close(force: force);
}

Finder tabOf(String label) => find.byWidgetPredicate((w) => w is Semantics && w.properties.label == label);

Future<void> _wait(WidgetTester tester) async {
  for (var i = 0; i < 20; i++) {
    await tester.pump(const Duration(milliseconds: 50));
  }
}

/// 底部「项目」；没登录进去就没有
Future<void> toProjects(WidgetTester tester) async {
  final tab = find.descendant(of: find.byType(CcFloatingTabBar), matching: tabOf(lookupL(const Locale('zh')).mPjTitle));
  if (tab.evaluate().isEmpty) return;
  await tester.tap(tab);
  await _wait(tester);
}

/// 回到底部那几页，再从全局 AI → 任务 → 全部任务
Future<void> toAllWork(WidgetTester tester) async {
  final l = lookupL(const Locale('zh'));
  final app = find.byType(CupertinoApp);
  if (app.evaluate().isEmpty) return;
  tester.state<NavigatorState>(find.byType(Navigator).first).popUntil((r) => r.isFirst);
  await _wait(tester);
  final bar = find.byType(CcFloatingTabBar);
  if (bar.evaluate().isEmpty) return;
  await tester.tap(find.descendant(of: bar, matching: tabOf(l.mGlTitle)));
  await _wait(tester);
  await tester.tap(find.text(l.mWorkTasks));
  await _wait(tester);
  await tester.tap(find.text(l.mWorkAll));
  await _wait(tester);
}

/// 点开一件任务：这一页上没有就去全部任务里找
Future<void> openWorkNamed(WidgetTester tester, String title) async {
  if (find.text(title).evaluate().isEmpty) await toAllWork(tester);
  await tester.ensureVisible(find.text(title));
  await tester.tap(find.text(title));
  await _wait(tester);
}
