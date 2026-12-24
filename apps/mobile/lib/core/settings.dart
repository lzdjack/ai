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

/// The connector plugins. The answer carries each plugin's form schemas, so the contract leaves it untyped.
final _pluginsProvider = FutureProvider.autoDispose<List<Map<String, dynamic>>>((ref) async {
  final ws = ref.watch(authProvider.select((a) => a.workspaceId));
  if (ws == null) return const [];
  final r = await ref.read(authProvider.notifier).dio.get<Map<String, dynamic>>('/v1/workspaces/$ws/plugins');
  return [for (final Map<String, dynamic> x in r.data!['items'] as List) x];
});

/// What the platform of a connector is called (公司 Jira → Jira), by plugin id: PC's `platformOf`.
final platformNamesProvider = FutureProvider.autoDispose<Map<String, String>>(
  (ref) async => {for (final x in await ref.watch(_pluginsProvider.future)) x['id'] as String: x['name'] as String},
);

final runnersProvider = FutureProvider.autoDispose<List<RunnerSummary>>(
  (ref) async => (await _get(ref, (api, ws) => api.runners.getWorkspacesRunners(ws: ws))).items,
);

/// One project's rule on a ticket platform, in the words of 「各项目收哪些单」 (packages/workbench-ui/src
/// intake-sources.tsx `ruleLine`).
class IntakeRule {
  const IntakeRule({required this.lists, required this.fields});

  /// the condition in the plugin's own field order: chosen projects, and states a report must enter
  final List<(bool quoted, List<String> values)> lists;
  final List<(String name, List<Values> values)> fields;

  String text(L l) => [
    lists.map((x) => x.$1 ? l.ikQuote(x.$2.first) : x.$2.join(l.ikSep)).join(),
    for (final (name, values) in fields) l.ikRulesField(name, values.map((v) => _valueText(l, v)).join(l.ikSep)),
  ].where((x) => x.isNotEmpty).join(' · ');
}

/// packages/workbench-ui/src/source-fields.tsx `valueText`
String _valueText(L l, Values v) => v.id.isEmpty ? l.sfNotFilled : (v.text.isEmpty ? v.id : v.text);

/// packages/workbench-ui/src/intake-parts.tsx `triggerFields`, `conditionSummary`
List<(bool, List<String>)> conditionParts(Object? schema, Map<String, Object?> condition) {
  final s = schema is Map ? schema : const {};
  final required = s['required'] is List ? s['required'] as List : const [];
  final props = s['properties'] is Map ? s['properties'] as Map : const {};
  final out = <(bool, List<String>)>[];
  for (final MapEntry(:key, value: f) in props.entries) {
    if (f is! Map) continue;
    final v = condition[key];
    final widget = f['x-cc-widget'];
    if (widget == 'remote-projects') {
      if (v is List && v.isNotEmpty) out.add((false, [for (final x in v) '$x']));
    } else if (widget != 'query' &&
        !(f['anyOf'] is List && (f['anyOf'] as List).any((x) => x is Map && x['const'] is String)) &&
        required.contains(key) &&
        '${v ?? ''}'.trim().isNotEmpty) {
      out.add((true, ['$v']));
    }
  }
  return out;
}

/// 收单条件 by connector, for who may manage projects (the server refuses the others: only the state shows then).
final intakeRulesProvider = FutureProvider.autoDispose<Map<String, List<IntakeRule>>>((ref) async {
  final sources = await ref.watch(intakeSourcesProvider.future);
  if (sources.isEmpty) return const {};
  final connectors = {for (final c in await ref.watch(connectorsProvider.future)) c.id: c};
  final plugins = await ref.watch(_pluginsProvider.future);
  return _get(ref, (api, ws) async {
    final lists = await sources
        .map((s) => api.connectors.getWorkspacesConnectorsByIdTriggers(ws: ws, id: s.connectorId))
        .wait;
    return {
      for (final (i, s) in sources.indexed)
        s.connectorId: [
          for (final t in lists[i].items)
            IntakeRule(
              lists: conditionParts(
                plugins.where((p) => p['id'] == s.pluginId).firstOrNull?['trigger_schema'],
                t.condition,
              ),
              fields: [
                for (final f in t.fieldConditions)
                  (
                    connectors[s.connectorId]?.ticketFields.where((x) => x.key == f.key).firstOrNull?.name ?? f.key,
                    f.values,
                  ),
              ],
            ),
        ],
    };
  });
});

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
