// What the phone's 设置 shows of the workspace (定稿图 `移动端-Skills与设置` screen 3, 07 M3f): 收单 (each
// ticket platform's collection), the connectors, and the runners (执行器状态, and the light guide of
// `移动端-插件市场与执行器` screen 3 when a ticket waits with none online).
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../api/export.dart';
import '../l10n/app_localizations.dart';
import 'session.dart';

Future<T> _get<T>(Ref ref, Future<T> Function(CcApi api, String ws) f) async {
  final ws = ref.watch(authProvider.select((a) => a.workspaceId))!;
  try {
    return await f(ref.read(apiProvider), ws);
  } on Object catch (e) {
    throw ApiFailure.from(e);
  }
}

/// 收单: whether each ticket platform's reports are coming in (PC 来源采集).
final intakeSourcesProvider = FutureProvider.autoDispose<List<CollectStatus>>(
  (ref) async => (await _get(ref, (api, ws) => api.intake.getWorkspacesIntakeSources(ws: ws))).items,
);

final connectorsProvider = FutureProvider.autoDispose<List<ConnectorRow>>(
  (ref) async => (await _get(ref, (api, ws) => api.connectors.getWorkspacesConnectors(ws: ws))).items,
);

/// What the platform of a connector is called (公司 Jira → Jira), by plugin id: PC's `platformOf`. The answer
/// carries each plugin's form schemas, so the contract leaves it untyped; the names are all that is read.
final platformNamesProvider = FutureProvider.autoDispose<Map<String, String>>((ref) async {
  final ws = ref.watch(authProvider.select((a) => a.workspaceId));
  if (ws == null) return const {};
  final r = await ref.read(authProvider.notifier).dio.get<Map<String, dynamic>>('/v1/workspaces/$ws/plugins');
  return {for (final Map<String, dynamic> x in r.data!['items'] as List) x['id'] as String: x['name'] as String};
});

final runnersProvider = FutureProvider.autoDispose<List<RunnerSummary>>(
  (ref) async => (await _get(ref, (api, ws) => api.runners.getWorkspacesRunners(ws: ws))).items,
);

enum SourceState { ok, failed, stale, never }

/// packages/workbench-ui/src/intake-sources.tsx `card`
SourceState sourceState(CollectStatus s) => s.authFailed || s.lastRun?.ok == false
    ? SourceState.failed
    : s.stale
    ? SourceState.stale
    : s.lastRun == null
    ? SourceState.never
    : SourceState.ok;

/// 2 分钟前 (packages/workbench-ui/src/intake-parts.tsx `ago`)
String ago(L l, String iso, [DateTime? now]) {
  final min = (now ?? DateTime.now()).difference(DateTime.parse(iso)).inMinutes;
  if (min < 1) return l.ikAgoJust;
  if (min < 60) return l.ikAgoMin(min);
  if (min < 24 * 60) return l.ikAgoHour(min ~/ 60);
  return l.ikAgoDay(min ~/ 1440);
}

/// AI 同事出网 (定稿图 `移动端-AI同事出网`, AC4d-3c): the rules, the upload limit and this week's numbers; the
/// phone only looks, they are changed on the computer.
final aiEgressProvider = FutureProvider.autoDispose<AiEgressView>(
  (ref) => _get(ref, (api, ws) => api.aiEgress.getWorkspacesAiEgress(ws: ws)),
);

/// 出网记录 of the last 30 days, all of them or one kind (null: all).
final aiEgressEventsProvider = FutureProvider.autoDispose.family<AiEgressEventList, AiEgressLogFilter?>(
  (ref, outcome) =>
      _get(ref, (api, ws) => api.aiEgress.getWorkspacesAiEgressEvents(ws: ws, outcome: outcome, limit: 100)),
);
