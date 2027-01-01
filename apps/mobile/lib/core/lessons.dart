// 教它的那些话（SE8，docs/06 §16.20.1 第 26 条）：打回时勾了「以后修…都这样」，打回成功以后把意见当一条提交，记没记成
// 在页面上边说一声（always.tsx useAlways）；「从打回里自己学」的开关（settings-team-agent.tsx LearnCard）；
// 「AI 记住的」里刚删的那条先藏着，能撤销（ai-memory.tsx）。
import 'package:flutter/foundation.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../api/export.dart';
import '../l10n/app_localizations.dart';
import 'ai_colleague.dart';
import 'item_kinds.dart';
import 'session.dart';

/// 一句最多多长（core-protocol LESSON_TEXT_MAX、LESSON_MATCH_MAX）；记给自己的见 AiMemoryPage
const lessonTextMax = 300;
const lessonMatchMax = 60;

/// 个性化最多写多长（core-protocol AI_INSTRUCTIONS_MAX）
const aiInstructionsMax = 1500;

/// 意见能不能当一条记下来：写了话，又不太长
bool canAlways(String comment) {
  final said = comment.trim();
  return said.isNotEmpty && said.runes.length <= lessonTextMax;
}

/// 教完一句以后怎么说：记住了、换掉了旧的，或者等谁点头
String taughtText(CreatedLesson x, L l) => switch (x.replaces) {
  _ when x.status == CreatedLessonStatus.pending => l.rememberedAsked(decidersText(x.deciders, l)),
  final old? => l.rememberedReplaced(old.text),
  _ => l.rememberedSaved,
};

enum SaidTone { ok, wait, bad }

@immutable
class Said {
  const Said(this.tone, this.text, {this.run});
  final SaidTone tone;
  final String text;

  /// 做的是哪一次；有的能在这里撤回
  final String? run;
}

/// 打回以后记没记成：弹层已经关了，在页面上边说（SaidToast）
final saidProvider = NotifierProvider<SaidNotifier, Said?>(SaidNotifier.new);

class SaidNotifier extends Notifier<Said?> {
  @override
  Said? build() => null;

  void clear() => state = null;

  /// 做完一件事说一句，能撤回
  void did(String text, {required String run}) => state = Said(SaidTone.ok, text, run: run);

  Future<void> undo(L l, String run) async {
    try {
      final x =
          (await ref
                  .read(apiProvider)
                  .actionRuns
                  .postWorkspacesActionRunsUndo(
                    ws: ref.read(authProvider).workspaceId!,
                    body: UndoRunsRequest(runs: [run]),
                  ))
              .items
              .firstOrNull;
      ref.invalidate(itemKindsOf);
      state = x?.state == DidItemState.undone ? Said(SaidTone.ok, l.kindsUndone) : Said(SaidTone.bad, x?.why ?? '');
    } on Object catch (e) {
      final f = ApiFailure.from(e);
      state = Said(SaidTone.bad, f.offline ? l.mLoginServerDown : f.message);
    }
  }

  /// 没记成不影响打回，只说清楚为什么
  Future<void> always(L l, {required String text, required String projectId, required String ticketId}) async {
    final ws = ref.read(authProvider).workspaceId!;
    try {
      final x = await ref
          .read(apiProvider)
          .lessons
          .postWorkspacesLessons(
            ws: ws,
            body: CreateLessonRequest(
              text: text.trim(),
              projectId: projectId,
              sourceTicketId: ticketId,
              source: CreateLessonRequestSource.review,
            ),
          );
      ref.invalidate(rememberedProvider);
      state = Said(x.status == CreatedLessonStatus.pending ? SaidTone.wait : SaidTone.ok, taughtText(x, l));
    } on Object catch (e) {
      final f = ApiFailure.from(e);
      final why = f.offline
          ? l.mLoginServerDown
          : f.message.isEmpty
          ? l.teachFailed
          : f.message;
      state = Said(SaidTone.bad, l.wbRejectAlwaysFailed(why));
    }
  }
}

/// 以前的那句也留着：明说不换掉谁。生成的模型里空值不发，这里要发出去
class KeepBothRequest extends CreateLessonRequest {
  const KeepBothRequest({required String super.text});

  @override
  Map<String, Object?> toJson() => {...super.toJson(), 'replaces_id': null};
}

/// 刚删的先藏起来，过几秒或离开那一页才真的删，这之间能撤销
final forgottenProvider = NotifierProvider<ForgottenNotifier, RememberedRow?>(ForgottenNotifier.new);

class ForgottenNotifier extends Notifier<RememberedRow?> {
  /// 已经发出去的那条，撤销不了了
  RememberedRow? _sent;

  @override
  RememberedRow? build() => null;

  void put(RememberedRow r) => state = r;

  void undo() {
    if (!identical(state, _sent)) state = null;
  }

  /// 离开「AI 记住的」：刚删的真的删；在那里改过、删过的，主对话里要不要告诉全队的那张卡也跟着变
  Future<void> leave() async {
    try {
      await settle();
    } on Object {
      // 没删成：它还在列表里
    }
    if (ref.mounted) ref.invalidate(aiOffersProvider);
  }

  Future<void> settle() async {
    final r = state;
    if (r == null || identical(r, _sent)) return;
    _sent = r;
    final api = ref.read(apiProvider);
    final ws = ref.read(authProvider).workspaceId!;
    try {
      await switch (r.ref.kind) {
        RememberedRefKind.shared => api.lessons.deleteWorkspacesLessonsById(ws: ws, id: r.ref.id, rev: r.rev),
        RememberedRefKind.rule => api.ai.deleteWorkspacesAiConstraintsById(ws: ws, id: r.ref.id),
        _ => api.ai.deleteWorkspacesAiMemoriesById(ws: ws, id: r.ref.id),
      };
    } on Object catch (e) {
      throw ApiFailure.from(e);
    } finally {
      // 读到没有它的列表再放手，不然它会闪一下
      try {
        ref.invalidate(rememberedProvider);
        await ref.read(rememberedProvider.future);
      } on Object {
        // 列表自己会说没读到
      }
      if (identical(state, r)) state = null;
    }
  }
}

/// 近 30 天同一个问题少修了几遍（06 §16.22）；读不到就不写
final sameStatsProvider = FutureProvider.autoDispose<RequestStats?>((ref) async {
  final ws = ref.watch(authProvider.select((a) => a.workspaceId));
  if (ws == null) return null;
  try {
    return await ref.read(apiProvider).requests.getWorkspacesRequestsStats(ws: ws, days: 30);
  } on Object {
    return null;
  }
});

/// 全局 AI 的设置：手机上能改的只有「从打回里自己学」和「同一个问题合到一起修」，其余只看（设置 → 全局 AI）
final aiSettingsProvider = AsyncNotifierProvider.autoDispose<AiSettingsNotifier, AiSettingsView>(
  AiSettingsNotifier.new,
);

/// 这个月、每天、每个人用了多少（设置 → 全局 AI），只有管理员看得到
final aiUsageProvider = FutureProvider.autoDispose<AiUsageView>((ref) async {
  final ws = ref.watch(authProvider.select((a) => a.workspaceId));
  if (ws == null) throw ApiFailure('auth.signed_out', '');
  try {
    return await ref.read(apiProvider).aiUsage.getWorkspacesAiUsage(ws: ws);
  } on Object catch (e) {
    throw ApiFailure.from(e);
  }
});

/// AI 同事能做什么（设置 → 全局 AI）：手机上只看
final aiGuardProvider = FutureProvider.autoDispose<AiGuardView>((ref) async {
  final ws = ref.watch(authProvider.select((a) => a.workspaceId));
  if (ws == null) throw ApiFailure('auth.signed_out', '');
  try {
    return await ref.read(apiProvider).aiGuard.getWorkspacesAiGuard(ws: ws);
  } on Object catch (e) {
    throw ApiFailure.from(e);
  }
});

class AiSettingsNotifier extends AsyncNotifier<AiSettingsView> {
  @override
  Future<AiSettingsView> build() async {
    final ws = ref.watch(authProvider.select((a) => a.workspaceId));
    if (ws == null) throw ApiFailure('auth.signed_out', '');
    try {
      return await ref.read(apiProvider).aiSettings.getWorkspacesAiSettings(ws: ws);
    } on Object catch (e) {
      throw ApiFailure.from(e);
    }
  }

  /// 别人刚改过：重读一次，不然以后每次都带着旧的版本号
  Future<void> setLearn(bool on) => _save((rev) => UpdateAiSettingsRequest(rev: rev, learnFromFeedback: on));

  Future<void> setJoinSame(bool on) => _save((rev) => UpdateAiSettingsRequest(rev: rev, joinSame: on));

  Future<void> _save(UpdateAiSettingsRequest Function(int rev) body) async {
    try {
      final next = await ref
          .read(apiProvider)
          .aiSettings
          .patchWorkspacesAiSettings(ws: ref.read(authProvider).workspaceId!, body: body(state.requireValue.rev));
      if (ref.mounted) state = AsyncData(next);
    } on Object catch (e) {
      final f = ApiFailure.from(e);
      if (f.code == 'common.rev_conflict' && ref.mounted) ref.invalidateSelf();
      throw f;
    }
  }
}
