// 任务页的提问卡和停止卡 (07 AC6-7d, 移动端-AI同事-任务页): the question asks with its options and sends the one
// tapped; voided after a stop, it says nothing will come of it; answered, it folds into one line. The stop card
// sorts what got done, what never started and what may have half-run from the record, not from the AI's words.
import 'package:cloudcraft/api/models/ai_item.dart';
import 'package:cloudcraft/api/models/ai_report.dart';
import 'package:cloudcraft/api/models/ai_session_detail.dart';
import 'package:cloudcraft/api/models/ai_task_summary.dart';
import 'package:cloudcraft/core/ai_colleague.dart';
import 'package:cloudcraft/core/theme.dart';
import 'package:cloudcraft/l10n/app_localizations.dart';
import 'package:cloudcraft/pages/ai_colleague_parts.dart' show AicReportCard;
import 'package:cloudcraft/pages/ai_task_parts.dart';
import 'package:cupertino_ui/cupertino_ui.dart';
import 'package:flutter_localizations/flutter_localizations.dart' show GlobalWidgetsLocalizations;
import 'package:flutter_test/flutter_test.dart';

final _at = DateTime.now().toUtc().toIso8601String();

AiItem _item(int seq, String kind, [Map<String, Object?> more = const {}]) =>
    AiItem.fromJson({'id': seq, 'seq': seq, 'kind': kind, 'text': '', 'at': _at, ...more});

final _question = _item(3, 'tool', {
  'tool': {'name': 'ask_user', 'outcome': 'done'},
  'question': {
    'text': '金额用哪种分隔？',
    'why': '单据里两种写法都有',
    'options': ['按千分位', '按万分位'],
  },
});

final _taskJson = <String, Object?>{
  'id': 't1',
  'state': 'stopped',
  'step': 'code',
  'owner_name': '本机目录验收',
  'work_item_id': null,
  'parent_task_id': null,
  'children': 0,
  'started_at': _at,
  'last_activity_at': _at,
  'stopped_at': _at,
};
final _task = AiTaskSummary.fromJson(_taskJson);

Future<L> _pump(WidgetTester tester, Widget child, {bool dark = false}) async {
  tester.view.physicalSize = const Size(1179, 2556);
  tester.view.devicePixelRatio = 3;
  addTearDown(tester.view.reset);
  await tester.pumpWidget(
    CupertinoApp(
      locale: const Locale('zh'),
      localizationsDelegates: const [
        L.delegate,
        GlobalCupertinoLocalizations.delegate,
        GlobalWidgetsLocalizations.delegate,
      ],
      supportedLocales: L.supportedLocales,
      builder: (context, child) => CcTheme(dark: dark, child: child!),
      home: CupertinoPageScaffold(child: SingleChildScrollView(child: child)),
    ),
  );
  await tester.pump();
  return lookupL(const Locale('zh'));
}

void main() {
  testWidgets('the question asks with its options; voided and answered say what became of it', (tester) async {
    final said = <String>[];
    var l = await _pump(
      tester,
      AicTaskQuestion(item: _question, state: AicQuestionState.live, busy: false, onAnswer: said.add),
    );
    expect(find.text('金额用哪种分隔？'), findsOneWidget);
    expect(find.text('单据里两种写法都有'), findsOneWidget);
    await tester.tap(find.text('按万分位'));
    expect(said, ['按万分位']);

    l = await _pump(
      tester,
      AicTaskQuestion(item: _question, state: AicQuestionState.voided, busy: false, onAnswer: said.add),
      dark: true,
    );
    expect(find.text(l.aicTaskQVoided), findsOneWidget);
    expect(find.text(l.aicTaskQVoidedSub), findsOneWidget);
    expect(find.text('按千分位'), findsNothing);

    await _pump(
      tester,
      AicTaskQuestion(item: _question, state: AicQuestionState.answered, busy: false, onAnswer: said.add),
    );
    expect(find.text(l.aicTaskQAsked('金额用哪种分隔？')), findsOneWidget);
    expect(said, hasLength(1));
  });

  testWidgets('the stop card sorts done, never started and maybe half-run from the record', (tester) async {
    final items = [
      _item(1, 'tool', {
        'tool': {'name': 'computer_read_file', 'outcome': 'done'},
      }),
      _item(2, 'tool', {
        'tool': {'name': 'computer_edit_file', 'outcome': 'done'},
        'change': {'path': 'src/money.ts', 'added': 3, 'removed': 1},
      }),
    ];
    final end = _item(4, 'turn_end', {
      'end': {
        'reason': 'stopped',
        'calls': [
          {'tool': 'bash', 'outcome': 'in_doubt'},
          {'tool': 'write', 'outcome': 'not_run'},
        ],
      },
    });
    for (final dark in [false, true]) {
      final l = await _pump(
        tester,
        AicTaskStopped(item: end, items: items, task: _task),
        dark: dark,
      );
      expect(find.text(l.aicTaskDidRead(1)), findsOneWidget);
      expect(find.text(l.aicTaskStopUncommitted), findsOneWidget);
      expect(find.text(l.aicTaskStopNotStarted), findsOneWidget);
      expect(find.text(l.aicTaskStopInFlight), findsOneWidget);
      // stopped while coding: self test and the system's checks never ran
      expect(find.text(l.aicTaskStepSelfTest), findsOneWidget);
      expect(find.text(l.aicTaskStepCheck), findsOneWidget);
      expect(tester.takeException(), isNull);
    }
  });

  testWidgets('merged into another (PJ1c): the head says where, leads there, and has nothing to stop', (tester) async {
    const into = {'no': 'M-12', 'title': '导出报表慢', 'ticket_id': 'k1', 'session_id': null};
    AiTaskSummary task(String state, [String? left]) => AiTaskSummary.fromJson({
      ..._taskJson,
      'state': state,
      'stopped_at': null,
      'merged': into,
      'merge_left': left,
    });
    var opened = 0;
    Widget head(AiTaskSummary x) => AicTaskHead(
      title: '按钮点不动',
      task: x,
      detail: null,
      busy: false,
      onView: null,
      onStop: () {},
      onGoOn: () {},
      onInfo: () {},
      onInto: () => opened++,
    );
    final l = await _pump(tester, head(task('running')));
    expect(find.text(l.aicTaskMerging('M-12')), findsOneWidget);
    expect(find.text(l.aicTaskStopBtn), findsNothing);
    await _pump(tester, head(task('cancelled', 'own')));
    expect(find.text(l.aicTaskMerged('M-12')), findsOneWidget);
    expect(find.text(l.mergeLeftOwn), findsOneWidget);
    await tester.tap(find.text(l.aicTaskMergedOpen('M-12')));
    expect(opened, 1);
  });

  testWidgets('the report says where it was merged, or why it was not (PJ1c)', (tester) async {
    Map<String, Object?> item(String id, String state, Map<String, Object?> more) => {
      'ref': {'type': 'task', 'id': id},
      'no': null,
      'title': '任务 $id',
      'state': state,
      'ticket_id': null,
      'session_id': null,
      ...more,
    };
    final l = await _pump(
      tester,
      AicReportCard(
        AiReport.fromJson({
          'items': [
            item('a', 'dropped', {
              'merged': {'no': null, 'title': '导出报表', 'ticket_id': null, 'session_id': 's1'},
              'left': 'task',
            }),
            item('b', 'working', {'not_merged': 'task.merge_closed'}),
          ],
          'wait': null,
        }),
        onUnbuilt: () {},
      ),
    );
    expect(find.text('${l.aiReportMerged('导出报表')} · ${l.aiReportLeftTask}'), findsOneWidget);
    expect(find.text(l.aiReportNotMerged(l.errorTaskMergeClosed)), findsOneWidget);
    expect(find.text(l.aiReportDropped), findsNothing);
  });

  test('mobile topicFlow ignores workflow material items (DP11c)', () {
    final l = lookupL(const Locale('zh'));
    final detail = AiSessionDetail.fromJson({
      'session': {
        'id': 's1',
        'kind': 'task',
        'title': '修单任务',
        'work_item_id': 't1',
        'parent_session_id': null,
        'about': null,
        'turn_state': 'idle',
        'pending_cards': 0,
        'created_at': _at,
        'updated_at': _at,
        'task': null,
      },
      'turn': null,
      'last_end': null,
      'queued': const <Object>[],
      'approvals': const <Object>[],
      'has_more': false,
      'head_seq': 2,
      'items': [
        {
          'id': 1,
          'seq': 1,
          'kind': 'material',
          'text': "This task does round 1 of this ticket's workflow.",
          'at': _at,
          'material': {'round_no': 1},
        },
        {'id': 2, 'seq': 2, 'kind': 'assistant', 'text': '开始排查。', 'at': _at},
      ],
    });
    final entries = topicFlow(AiSessionView(detail: detail), l);
    expect(entries.whereType<TopicAsked>(), isEmpty);
    expect(entries.whereType<TopicAnswer>().map((e) => e.text), ['开始排查。']);
  });
}
