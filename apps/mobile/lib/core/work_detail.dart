// 点开一件任务（docs/10 §17.16 第 23～25 条）：在等谁、底部那个按钮、下面那句话去哪、拆出去的几件、在项目对话里说过的，
// 都由服务端按「看的人是谁」算好，这里照着做。内容还是单子和任务自己的详情。
import 'dart:async';

import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../api/export.dart';
import '../l10n/app_localizations.dart';
import 'ai_colleague.dart';
import 'local_store.dart';
import 'session.dart';
import 'ticket.dart' show ticketProvider;
import 'work.dart';

/// 哪一件：单子的编号，或者没有单子的任务的编号
typedef WorkKey = ({WorkRefType type, String id});

WorkKey ticketWork(String id) => (type: WorkRefType.ticket, id: id);

Future<WorkDetail> _read(CcApi api, String ws, WorkKey at) =>
    api.work.getWorkspacesWorkByTypeById(ws: ws, type: Type.fromJson(at.type.json!), id: at.id);

final workDetailProvider = AsyncNotifierProvider.autoDispose.family<WorkDetailNotifier, WorkDetail, WorkKey>(
  WorkDetailNotifier.new,
);

class WorkDetailNotifier extends AsyncNotifier<WorkDetail> {
  WorkDetailNotifier(this.at);
  final WorkKey at;

  @override
  Future<WorkDetail> build() async {
    final ws = ref.watch(authProvider.select((a) => a.workspaceId));
    if (ws == null) throw ApiFailure('auth.signed_out', '');
    final api = ref.read(apiProvider);
    final kept = ref.read(localStoreProvider);
    final key = 'work/${at.type.json}/${at.id}';
    // 单子一变，该谁做什么也跟着变；第一次读到的不算
    if (at.type == WorkRefType.ticket) {
      ref.listen(ticketProvider(at.id), (was, now) {
        if (was?.value != null && now.hasValue && !now.isLoading && !identical(was!.value, now.value)) {
          ref.invalidateSelf(asReload: true);
        }
      });
    }
    try {
      final d = await _read(api, ws, at);
      await kept.write(ws, key, d);
      return d;
    } on Object catch (e) {
      final f = ApiFailure.from(e);
      if (f.code == 'work.not_found') await kept.remove(ws, key);
      final was = f.offline && !state.hasValue ? await kept.read(ws, key) : null;
      if (was == null) throw f;
      return WorkDetail.fromJson(was.body! as Map<String, Object?>);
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

/// 说这件事时带上的：已经指着它的哪一页、哪几行的，就不再带一次
AiRef? itemRef(WorkRow row) => switch (row.ref.type) {
  WorkRefType.ticket => AiRef(kind: AiRefKind.ticket, ticketNo: row.no, title: [?row.no, row.title].join(' ')),
  WorkRefType.task => AiRef(kind: AiRefKind.task, taskId: row.ref.id, title: row.title),
  _ => null,
};

/// 一条引用说的是不是这件事（服务端 work-detail-service.ts 里同一条规则）
bool refersTo(AiRef r, WorkKey at, [String? no]) =>
    (r.taskId ?? r.workItemId) == at.id || (no != null && r.ticketNo == no);

/// 把一句话送到该去的地方（第 25 条），回它去了哪段对话。[as]：同一个编号再送一次只算一次
Future<String> sayAbout(
  Ref ref,
  WorkKey at,
  String text, {
  WorkDetail? known,
  List<AiRef> refs = const [],
  String? as,
}) async {
  final ws = ref.read(authProvider).workspaceId!;
  final api = ref.read(apiProvider);
  final String session;
  var all = refs;
  try {
    final d = known ?? await _read(api, ws, at);
    final to = d.say?.to;
    if (to?.kind == Kind5.task) {
      session = to!.id;
    } else {
      final project = to?.id ?? d.row.project?.id;
      if (project == null) throw ApiFailure('work.not_found', '');
      session = (await api.ai.postWorkspacesAiProjectsByIdSession(ws: ws, id: project)).id;
      if (!refs.any((r) => refersTo(r, at))) all = [?itemRef(d.row), ...refs];
    }
  } on Object catch (e) {
    throw ApiFailure.from(e);
  }
  await tellSession(ref, session, text, refs: all, as: as);
  return session;
}

/// 这件事在哪段对话里说：修它的那段，或者本人在这个项目里的那段；还没有的是空的，说第一句时才建
final workTalkProvider = NotifierProvider.autoDispose.family<WorkTalkNotifier, String?, WorkKey>(WorkTalkNotifier.new);

class WorkTalkNotifier extends Notifier<String?> {
  WorkTalkNotifier(this.at);
  final WorkKey at;

  @override
  String? build() {
    final d = ref.watch(workDetailProvider(at)).value;
    final to = d?.say?.to;
    final sessions = ref.watch(aiSessionsProvider).value;
    if (d == null) return stateOrNull;
    if (to?.kind == Kind5.task) return to!.id;
    final project = to?.id ?? d.row.project?.id;
    return sessions?.where((s) => s.kind == AiSessionSummaryKind.project && s.project?.id == project).firstOrNull?.id;
  }

  Future<void> ask(String text, {List<AiRef> refs = const [], String? as}) async {
    final known = ref.read(workDetailProvider(at)).value;
    final made = await sayAbout(ref, at, text, known: known, refs: refs, as: as);
    if (!ref.mounted) return;
    state = made;
    ref.invalidate(aiSessionProvider(made));
    ref.invalidate(workDetailProvider(at));
  }
}

/// 项目对话里关于这件事的那几句：指着它说的，到下一次有人开口为止（服务端 saidOf 的同一条规则）
bool Function(AiItem) saidAbout(WorkKey at, String? no) {
  var about = false;
  return (x) {
    if (x.kind == AiItemKind.user) about = (x.refs ?? const []).any((r) => refersTo(r, at, no));
    return about;
  };
}

/// 按钮上面那句：服务端给的，没给的由手机补一句点了会怎样
String? workNoteText(L l, WorkLine? x, DateTime now) => switch (x?.key) {
  null => null,
  'work.note.plan' => l.workNotePlan,
  'work.note.production' => l.workNoteProduction,
  'work.note.releasing' => l.workNoteReleasing,
  // 轮到他发、现在还发不了：差什么
  'error.delivery.no_release_config' => l.errorDeliveryNoReleaseConfig('${x!.params['repo'] ?? ''}'),
  'error.delivery.other_tester' => l.errorDeliveryOtherTester,
  'error.delivery.nothing_changed' => l.errorDeliveryNothingChanged,
  'error.delivery.no_steps' => l.errorDeliveryNoSteps,
  'error.delivery.no_fix_branch' => l.errorDeliveryNoFixBranch,
  'error.delivery.main_not_ready' => l.errorDeliveryMainNotReady,
  'error.delivery.package_not_published' => l.errorDeliveryPackageNotPublished,
  final k when k.startsWith('error.') => l.mTkNotYet,
  _ => switch (workLineText(l, x!, now)) {
    '' => null,
    final s => s,
  },
};

/// 输入框里的灰字
String workSayText(L l, WorkLine? hint) => switch (hint?.key) {
  'work.say.plan' => l.workSayPlan,
  'work.say.wrong' => l.workSayWrong,
  'work.say.hold' => l.workSayHold,
  'work.say.resume' => l.workSayResume,
  'work.say.after' => l.workSayAfter,
  'work.say.card' => l.workSayCard,
  'work.say.place' => l.workSayPlace,
  // 电脑上写的是「回答在左边的对话里」
  'work.say.ask' => l.mTkSayAsk,
  _ => l.workSayMore,
};

/// 底部那个按钮写什么；不认识的（新的服务端加的）不显示
String? workDoText(L l, WorkFootAction? a) => switch (a?.json) {
  'task.agree_plan' => l.workDoTaskAgreePlan,
  'item.change' => l.workDoItemChange,
  'item.approve' => l.workDoItemApprove,
  'release.to_test' => l.workDoReleaseToTest,
  'release.approve_merge' => l.workDoReleaseApproveMerge,
  'release.retest' => l.workDoReleaseRetest,
  'release.approve' => l.workDoReleaseApprove,
  'release.merge_main' => l.workDoReleaseMergeMain,
  'release.to_production' => l.workDoReleaseToProduction,
  'release.retry' => l.workDoReleaseRetry,
  'item.platform_done' => l.workDoItemPlatformDone,
  'item.hand_in' => l.workDoItemHandIn,
  'item.stop' => l.workDoItemStop,
  'task.stop' => l.workDoTaskStop,
  _ => null,
};
