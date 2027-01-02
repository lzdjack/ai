// 测试里的假服务端都只会回单子；任务列表（GET …/work）和点开一件任务（GET …/work/:type/:id）由这里照单子回，分组和主按钮
// 照状态粗分：真的规则在服务端（apps/server/src/service/work-service.ts、work-detail-service.ts），手机只照着显示。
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

typedef Foot = ({String? note, Map<String, Object?> words, String? action, Map<String, Object?> args});

Foot workFoot({
  String? note,
  Map<String, Object?> words = const {},
  String? action,
  Map<String, Object?> args = const {},
}) => (note: note, words: words, action: action, args: args);

Map<String, Object?> workDetail(
  Map<String, Object?> row, {
  Foot? foot,
  Map<String, Object?>? say = const {'kind': 'project', 'id': 'p1'},
  String hint = 'work.say.wrong',
  String? session,
  List<Map<String, Object?>> children = const [],
  List<Map<String, Object?>> said = const [],
}) => {
  'row': row,
  'session_id': session,
  'foot': {
    'note': foot?.note == null ? null : {'key': foot!.note, 'params': foot.words},
    'action': foot?.action,
    'args': foot?.args ?? const <String, Object?>{},
  },
  'say': say == null
      ? null
      : {
          'to': {'ref': null, ...say},
          'hint': {'key': hint, 'params': <String, Object?>{}},
        },
  'children': children,
  'said': said,
};

class WithWork implements HttpClientAdapter {
  WithWork(this.inner, {this.details = const {}});
  final HttpClientAdapter inner;

  /// 点开一件任务时回什么，按 `ticket/1`；没写的照单子回
  final Map<String, Map<String, Object?>> details;

  Future<Map<String, Object?>> _read(RequestOptions o, String path) async {
    final r = await inner.fetch(o.copyWith(path: path), null, null);
    return r.statusCode == 200 ? jsonDecode(await utf8.decodeStream(r.stream)) as Map<String, Object?> : const {};
  }

  /// 照单子回：在等审核的能通过，审过的看发布走到哪，计划写好了的能点头
  Future<Map<String, Object?>> _detail(RequestOptions o, String base, String id, Map<String, Object?> t) async {
    final task = t['round_task'] as Map<String, Object?>?;
    final session = task?['session_id'] as String?;
    final can = [
      for (final a in t['actions']! as List)
        if ((a as Map)['can'] == true) a['id'],
    ];
    final planned = task?['plan'] == 'waiting' && t['is_assignee'] == true;
    final next = t['status'] == 'approved' ? await _read(o, '$base/tickets/$id/delivery') : const <String, Object?>{};
    final may = (next['can'] as Map?) ?? const <String, Object?>{};
    final asked = task?['state'] == 'asking' || t['status'] == 'needs_help';
    return workDetail(
      workRow(
        id: id,
        no: t['no'] as String?,
        title: t['title']! as String,
        by: t['created_by_name'] as String?,
        group: asked ? 'needs_you' : _group(t),
        line: t['status'] == 'fixing' ? 'work.line.doing' : 'work.line.review',
      ),
      session: session,
      foot: planned
          ? workFoot(action: 'task.agree_plan', args: const {'task': 'k1', 'version': 1}, note: 'work.note.plan')
          : t['status'] == 'in_review' && can.contains('item.send_back')
          ? workFoot(action: 'item.approve', args: {'item': id})
          : may['retest'] == true
          ? workFoot(
              action: 'release.retest',
              args: {'item': id, 'release_task_id': ((next['release_tasks']! as List).first as Map)['id']},
            )
          : may['release_prod'] == true
          ? workFoot(action: 'release.to_production', args: {'item': id}, note: 'work.note.production')
          : null,
      say: session != null && t['status'] == 'fixing'
          ? {'kind': 'task', 'id': session}
          : const {'kind': 'project', 'id': 'p1'},
      hint: t['status'] == 'in_review' ? 'work.say.wrong' : 'work.say.more',
    );
  }

  ResponseBody _json(int status, Object body) => ResponseBody.fromString(
    jsonEncode(body),
    status,
    headers: {
      Headers.contentTypeHeader: [Headers.jsonContentType],
    },
  );

  @override
  Future<ResponseBody> fetch(RequestOptions o, Stream<Uint8List>? body, Future<void>? cancel) async {
    if (RegExp(r'^(.*)/work/(ticket|task)/([\w-]+)$').firstMatch(o.path) case final m? when o.method == 'GET') {
      if (details['${m[2]}/${m[3]}'] case final d?) return _json(200, d);
      final t = m[2] == 'task' ? const <String, Object?>{} : await _read(o, '${m[1]}/tickets/${m[3]}');
      return t.isEmpty
          ? _json(404, {'code': 'work.not_found', 'message': '这件任务不在了'})
          : _json(200, await _detail(o, m[1]!, m[3]!, t));
    }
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
