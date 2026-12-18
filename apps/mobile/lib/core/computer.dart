// AI 同事 · 电脑（06 §16.8，AC5-4；定稿图 `移动端-AI同事-电脑与看画面`）。照 packages/workbench-ui/src/ai-computer.tsx 移植，
// 两边不一致时以电脑上的为准。手机上只看：电脑的状态、实时画面和 AI 走到哪一步；接手只在电脑上做。
import 'dart:async';

import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../api/export.dart';
import 'session.dart';

/// 隔多久重读一次电脑的状态
const _listEvery = Duration(seconds: 10);

/// 成员能看到的电脑（没移除的），隔一会儿重读一次
final computersProvider = FutureProvider.autoDispose<List<ComputerSummary>>((ref) async {
  final ws = ref.watch(authProvider.select((a) => a.workspaceId));
  if (ws == null) throw ApiFailure('auth.signed_out', '');
  final timer = Timer(_listEvery, ref.invalidateSelf);
  ref.onDispose(timer.cancel);
  try {
    final r = await ref.read(apiProvider).ai.getWorkspacesAiComputers(ws: ws);
    return r.items.where((c) => c.state != ComputerSummaryState.removed).toList();
  } on Object catch (e) {
    throw ApiFailure.from(e);
  }
});

/// 我的电脑：本人登记的电脑在线时优先，离线或没登记时看团队执行器 / 服务器上的个人电脑（06 §16.2 D4 AC8c）
ComputerSummary? myComputer(List<ComputerSummary> all) {
  final device = all.where((c) => c.kind == ComputerSummaryKind.device).firstOrNull;
  if (device != null && device.state == ComputerSummaryState.online) return device;
  final own = all.where((c) => c.kind == ComputerSummaryKind.personal).toList()
    ..sort((a, b) => (b.lastActiveAt ?? DateTime(0)).compareTo(a.lastActiveAt ?? DateTime(0)));
  return own.firstOrNull ?? device;
}

/// 任务用的电脑：每个任务单独开的那几台
List<ComputerSummary> taskComputers(List<ComputerSummary> all) =>
    all.where((c) => c.kind == ComputerSummaryKind.task || c.kind == ComputerSummaryKind.verify).toList();

/// 一台电脑的实时画面：拿上一帧的序号去问，有新的才回；电脑没开时隔两秒再问
final computerViewProvider = StreamProvider.autoDispose.family<ComputerView, String>((ref, id) async* {
  final ws = ref.watch(authProvider.select((a) => a.workspaceId));
  if (ws == null) throw ApiFailure('auth.signed_out', '');
  final ai = ref.read(apiProvider).ai;
  var live = true;
  ref.onDispose(() => live = false);
  int? after;
  while (live) {
    try {
      final v = await ai.getWorkspacesAiComputersByIdView(ws: ws, id: id, after: after);
      if (!live) return;
      yield v;
      after = v.seq;
      if (v.state != ComputerViewState.online || v.seq == 0) await Future<void>.delayed(const Duration(seconds: 2));
    } on Object catch (e) {
      if (!live) return;
      final f = ApiFailure.from(e);
      if (f.code == 'computer.not_found') throw f;
      await Future<void>.delayed(const Duration(seconds: 2));
    }
  }
});
