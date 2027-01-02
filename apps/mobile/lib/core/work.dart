// 任务列表（docs/10 §17.16 第 18～23、39 条）：一件事在哪一组、第二行写什么，都由服务端按「看的人是谁」算好，这里照着显示，
// 不自己算分组。全局 AI 读和我有关的，项目读这个项目的，全部任务按筛选读；变了由变更流说一声再读（core/live.dart）。
import 'package:flutter/foundation.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../api/export.dart';
import '../l10n/app_localizations.dart';
import 'local_store.dart';
import 'session.dart';
import 'settings.dart' show projectsProvider;
import 'ticket_filter.dart';
import 'tickets.dart' show shortTime;

/// 「不是收来的」「还没人修」在接口里怎么写（core-protocol work.ts）
const workByHand = 'manual';
const workNoFixer = 'none';

/// 「已完成」最多列这么多件，更早的单独翻（core-protocol `WORK_DONE_SHOWN`）
const workDoneShown = 20;

/// 读哪一份
@immutable
class WorkAsk {
  const WorkAsk({
    this.project,
    this.scope = Scope.all,
    this.source,
    this.group,
    this.fixer,
    this.more = const TicketFilter(),
    this.q = '',
  });

  /// 和我有关的：全局 AI 右上角的列表，底部的角标
  static const mine = WorkAsk(scope: Scope.me);
  final String? project;
  final Scope scope;
  final String? source;
  final WorkRowGroup? group;
  final String? fixer;

  /// 类型、进行到哪、标签、来源字段
  final TicketFilter more;
  final String q;

  /// 没筛过的才留一份在手机上
  String? get key => source == null && group == null && fixer == null && !more.any && q.isEmpty
      ? 'work/${scope.json}/${project ?? ''}'
      : null;

  WorkAsk withMore(TicketFilter f) =>
      WorkAsk(project: project, scope: scope, source: source, group: group, fixer: fixer, more: f, q: q);

  bool get any => project != null || source != null || group != null || fixer != null || more.any;

  @override
  bool operator ==(Object other) =>
      other is WorkAsk &&
      other.project == project &&
      other.scope == scope &&
      other.source == source &&
      other.group == group &&
      other.fixer == fixer &&
      other.more == more &&
      other.q == q;

  @override
  int get hashCode => Object.hash(project, scope, source, group, fixer, more, q);
}

@immutable
class WorkView {
  const WorkView({required this.items, required this.counts, required this.next, required this.at, this.old = false});
  final List<WorkRow> items;
  final Counts4 counts;
  final String? next;

  /// 什么时候读的
  final DateTime at;

  /// 连不上，这是手机上留的那份
  final bool old;

  /// 照列表的次序，空的组不列
  List<(WorkRowGroup, List<WorkRow>)> get groups => [
    for (final g in WorkRowGroup.$valuesDefined)
      if ([
            for (final x in items)
              if (x.group == g) x,
          ]
          case final rows when rows.isNotEmpty)
        (g, rows),
  ];
}

/// 一共几件；只看一组时是那一组的
int workTotal(Counts4 n, WorkRowGroup? group) => switch (group) {
  null => n.needsYou + n.going + n.stopped + n.done,
  WorkRowGroup.needsYou => n.needsYou,
  WorkRowGroup.going => n.going,
  WorkRowGroup.stopped => n.stopped,
  _ => n.done,
};

final workProvider = AsyncNotifierProvider.autoDispose.family<WorkNotifier, WorkView, WorkAsk>(WorkNotifier.new);

class WorkNotifier extends AsyncNotifier<WorkView> {
  WorkNotifier(this.ask);
  final WorkAsk ask;
  var _paging = false;

  Future<WorkList> _page(String ws, String? cursor) {
    final field = ask.more.params;
    return ref
        .read(apiProvider)
        .work
        .getWorkspacesWork(
          ws: ws,
          project: ask.project,
          scope: ask.scope,
          source: ask.source == null ? null : [ask.source!],
          group: Group.$valuesDefined.where((g) => g.json == ask.group?.json).firstOrNull,
          fixer: ask.fixer == null ? null : [ask.fixer!],
          kind: ask.more.kind,
          phase: ask.more.phase,
          label: ask.more.label,
          field: field.isEmpty ? null : field,
          q: ask.q.isEmpty ? null : ask.q,
          cursor: cursor,
          limit: 100,
        );
  }

  @override
  Future<WorkView> build() async {
    final ws = ref.watch(authProvider.select((a) => a.workspaceId));
    if (ws == null) throw ApiFailure('auth.signed_out', '');
    final kept = ref.read(localStoreProvider);
    // 已经翻到第几件，重读以后还是那么多
    final shown = state.value?.items.length ?? 0;
    try {
      var page = await _page(ws, null);
      final first = page;
      final items = [...page.items];
      while (page.nextCursor != null && items.length < shown) {
        page = await _page(ws, page.nextCursor);
        items.addAll(page.items);
      }
      if (ask.key case final key?) await kept.write(ws, key, first);
      return WorkView(items: items, counts: first.counts, next: page.nextCursor, at: DateTime.now());
    } on Object catch (e) {
      final f = ApiFailure.from(e);
      final key = ask.key;
      // 已经显示着的由页面留着，没显示过的才找手机上那份
      final was = f.offline && key != null && !state.hasValue ? await kept.read(ws, key) : null;
      if (was == null) throw f;
      final x = WorkList.fromJson(was.body! as Map<String, Object?>);
      return WorkView(items: x.items, counts: x.counts, next: null, at: was.at, old: true);
    }
  }

  /// 再往下翻一页；翻不动的留着现在的，滚到底再试
  Future<void> more() async {
    final now = state.value;
    final ws = ref.read(authProvider).workspaceId;
    if (_paging || now?.next == null || ws == null) return;
    _paging = true;
    try {
      final page = await _page(ws, now!.next);
      if (!ref.mounted || !identical(state.value, now)) return;
      final have = {for (final x in now.items) x.ref.id};
      state = AsyncData(
        WorkView(
          items: [
            ...now.items,
            for (final x in page.items)
              if (!have.contains(x.ref.id)) x,
          ],
          counts: now.counts,
          next: page.nextCursor,
          at: now.at,
        ),
      );
    } on Object {
      // 下次滚到底再读
    } finally {
      _paging = false;
    }
  }

  Future<void> reload() async {
    ref.invalidateSelf(asReload: true);
    try {
      await future;
    } on Object {
      // 页面照 provider 的错误显示
    }
  }
}

/// 几件等我处理：底部「项目」的角标、全局 AI 右上角的数
final workWaitingProvider = Provider<int>((ref) => ref.watch(workProvider(WorkAsk.mine)).value?.counts.needsYou ?? 0);

/// 点开一件要的：在哪个项目、它的对话是哪段
Future<WorkDetail> readWork(ProviderContainer app, WorkRef at) async {
  try {
    return await app
        .read(apiProvider)
        .work
        .getWorkspacesWorkByTypeById(
          ws: app.read(authProvider).workspaceId!,
          type: Type.fromJson(at.type.json!),
          id: at.id,
        );
  } on Object catch (e) {
    throw ApiFailure.from(e);
  }
}

/// 正看着哪个项目的对话；空的是项目列表。[fromHome]：从全局 AI 点过去的，返回先回全局 AI
typedef OpenProject = ({String? id, bool fromHome, WorkAt? at});

/// 对话要停在说哪件事的地方
typedef WorkAt = ({String? ticketId, String? sessionId});

final openProjectProvider = NotifierProvider<OpenProjectNotifier, OpenProject>(OpenProjectNotifier.new);

class OpenProjectNotifier extends Notifier<OpenProject> {
  static const OpenProject _none = (id: null, fromHome: false, at: null);

  @override
  OpenProject build() {
    ref.watch(authProvider.select((a) => a.workspaceId));
    return _none;
  }

  void open(String id, {bool fromHome = false, WorkAt? at}) => state = (id: id, fromHome: fromHome, at: at);

  /// 已经停到那里了
  void arrived() => state = (id: state.id, fromHome: state.fromHome, at: null);
  void close() => state = _none;
}

/// 本人在这个项目里的那段对话，没有就建；看不到的项目报 404
final projectSessionProvider = FutureProvider.autoDispose.family<String, String>((ref, project) async {
  final ws = ref.watch(authProvider.select((a) => a.workspaceId));
  if (ws == null) throw ApiFailure('auth.signed_out', '');
  try {
    return (await ref.read(apiProvider).ai.postWorkspacesAiProjectsByIdSession(ws: ws, id: project)).id;
  } on Object catch (e) {
    throw ApiFailure.from(e);
  }
});

/// 这个项目叫什么；名单还没读到时为空
final projectNameProvider = Provider.autoDispose.family<String?, String>(
  (ref, id) => ref.watch(projectsProvider).value?.where((p) => p.id == id).firstOrNull?.name,
);

/// 第二行写什么。服务端给的是词条和参数；新的服务端加了手机不认识的，就不写
String workLineText(L l, WorkLine x, DateTime now) {
  String s(String k) => '${x.params[k] ?? ''}';
  num n(String k) => x.params[k] is num ? x.params[k] as num : num.tryParse(s(k)) ?? 0;
  String at() => shortTime(s('at'), l, now);
  return switch (x.key) {
    'work.line.review' => l.workLineReview,
    'work.line.review_decided' => l.workLineReviewDecided(n('n')),
    'work.line.result' => l.workLineResult,
    'work.line.plan' => l.workLinePlan,
    'work.line.asking' => l.workLineAsking,
    'work.line.asked' => l.workLineAsked(s('what')),
    'work.line.stuck' => l.workLineStuck,
    'work.line.child_asking' => l.workLineChildAsking(s('child')),
    'work.line.child_stuck' => l.workLineChildStuck(s('child')),
    'work.line.missing' => l.workLineMissing(s('what')),
    'work.line.help' => l.workLineHelp,
    'work.line.no_credit' => l.workLineNoCredit,
    'work.line.claim' => l.workLineClaim,
    'work.line.reply' => l.workLineReply,
    'work.line.taken' => l.workLineTaken,
    'work.line.may_test' => l.workLineMayTest,
    'work.line.merge_review' => l.workLineMergeReview,
    'work.line.retest' => l.workLineRetest,
    'work.line.may_merge' => l.workLineMayMerge,
    'work.line.may_merge_tested' => l.workLineMayMergeTested(s('who')),
    'work.line.may_merge_tested_any' => l.workLineMayMergeTestedAny,
    'work.line.may_release' => l.workLineMayRelease,
    'work.line.may_release_tested' => l.workLineMayReleaseTested(s('who')),
    'work.line.may_release_tested_any' => l.workLineMayReleaseTestedAny,
    'work.line.approval' => l.workLineApproval,
    'work.line.release_failed' => l.workLineReleaseFailed,
    'work.line.release_halted' => l.workLineReleaseHalted,
    'work.line.recalled' => l.workLineRecalled,
    'work.line.confirm' => l.workLineConfirm,
    'work.line.place' => l.workLinePlace,
    'work.line.connect' => l.workLineConnect,
    'work.line.card' => l.workLineCard,
    'work.line.step' => l.workLineStep(n('n'), s('name'), n('total')),
    'work.line.steps_done' => l.workLineStepsDone(n('total')),
    'work.line.doing' => l.workLineDoing,
    'work.line.queued' => l.workLineQueued,
    'work.line.planning' => l.workLinePlanning,
    'work.line.checking' => l.workLineChecking,
    'work.line.sorting' => l.workLineSorting,
    'work.line.wait_setup' => l.workLineWaitSetup,
    'work.line.wait_computer' => l.workLineWaitComputer,
    'work.line.wait_credit' => l.workLineWaitCredit,
    'work.line.wait_reply' => l.workLineWaitReply,
    'work.line.unclaimed' => l.workLineUnclaimed,
    'work.line.releasing' => l.workLineReleasing,
    'work.line.finding' => l.workLineFinding,
    'work.line.comparing' => l.workLineComparing,
    'work.line.handed_to' => l.workLineHandedTo(s('who')),
    'work.line.handed_to_any' => l.workLineHandedToAny,
    'work.line.taken_by' => l.workLineTakenBy(s('who')),
    'work.line.taken_by_any' => l.workLineTakenByAny,
    'work.line.wait_review' => l.workLineWaitReview(s('who')),
    'work.line.wait_review_any' => l.workLineWaitReviewAny,
    'work.line.wait_help' => l.workLineWaitHelp(s('who')),
    'work.line.wait_help_any' => l.workLineWaitHelpAny,
    'work.line.wait_test_request' => l.workLineWaitTestRequest(s('who')),
    'work.line.wait_test_request_any' => l.workLineWaitTestRequestAny,
    'work.line.wait_merge_review' => l.workLineWaitMergeReview(s('who')),
    'work.line.wait_merge_review_any' => l.workLineWaitMergeReviewAny,
    'work.line.wait_retest' => l.workLineWaitRetest(s('who')),
    'work.line.wait_retest_any' => l.workLineWaitRetestAny,
    'work.line.wait_main_request' => l.workLineWaitMainRequest(s('who')),
    'work.line.wait_main_request_any' => l.workLineWaitMainRequestAny,
    'work.line.wait_approval' => l.workLineWaitApproval(s('who')),
    'work.line.wait_approval_any' => l.workLineWaitApprovalAny,
    'work.line.wait_prod_request' => l.workLineWaitProdRequest(s('who')),
    'work.line.wait_prod_request_any' => l.workLineWaitProdRequestAny,
    'work.line.wait_failed' => l.workLineWaitFailed(s('who')),
    'work.line.wait_failed_any' => l.workLineWaitFailedAny,
    'work.line.wait_halted' => l.workLineWaitHalted(s('who')),
    'work.line.wait_halted_any' => l.workLineWaitHaltedAny,
    'work.line.wait_confirm' => l.workLineWaitConfirm(s('who')),
    'work.line.wait_confirm_any' => l.workLineWaitConfirmAny,
    'work.line.wait_place' => l.workLineWaitPlace(s('who')),
    'work.line.wait_place_any' => l.workLineWaitPlaceAny,
    'work.line.stopped' => l.workLineStopped,
    'work.line.stopped_other' => l.workLineStoppedOther,
    'work.line.released' => l.workLineReleased(at()),
    'work.line.finished' => l.workLineFinished(at()),
    'work.line.finished_sometime' => l.workLineFinishedSometime,
    'work.line.tested' => l.workLineTested,
    'work.line.no_code' => l.workLineNoCode,
    'work.line.rolled_back' => l.workLineRolledBack,
    'work.line.dropped' => l.workLineDropped,
    'work.line.merged' => l.workLineMerged,
    _ => '',
  };
}

String workGroupText(L l, WorkRowGroup g) => switch (g) {
  WorkRowGroup.needsYou => l.workGroupNeedsYou,
  WorkRowGroup.going => l.workGroupGoing,
  WorkRowGroup.stopped => l.workGroupStopped,
  _ => l.workGroupDone,
};
