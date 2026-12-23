// The plugin market on the phone (06 §12.6 第 2、3 条; 定稿图 `移动端-插件市场-按来源`, `移动端-插件推荐发布与安装策略`
// screen 3): the plugins by where they come from, a page at a time, installing one, and 谁能用上. The same calls
// as the computer's market (packages/workbench-ui/src/plugin-market.tsx, plugin-install.tsx).
import 'package:flutter/foundation.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../api/export.dart';
import '../l10n/app_localizations.dart';
import 'plugins.dart';
import 'session.dart';

bool isInstalled(ModuleRow m) => m.state == ModuleRowState.enabled || m.state == ModuleRowState.disabled;

/// Nobody named: on for everybody, as a workspace that set nothing.
const everybody = InstallPolicy(mode: InstallPolicyMode.auto, roleIds: [], departmentIds: []);

@immutable
class MarketGroup {
  const MarketGroup({required this.key, required this.label, required this.count, required this.items});
  final String key;
  final String label;

  /// all of it, not only what was read
  final int count;
  final List<ModuleRow> items;
}

/// 跑在我们的执行器上 is on offer when the deploy notes give the port the service listens on (core-protocol
/// `executorDeployable`, M3t).
bool executorDeployable(McpDeploy? d) => (d?.port ?? 0) > 0;

/// The executor an installed plugin's service runs on, and how it is doing; null for any other way.
ModuleServiceExecutor? executorOf(ModuleRow m) =>
    isInstalled(m) && m.service?.runBy == ModuleServiceRunBy.executor ? m.service!.executor : null;

/// A group's name, as the server keys it.
String groupLabel(ModuleGroup g, L l) => switch (g.key) {
  ModuleGroupKey.executor => l.mkSvcExecutor,
  ModuleGroupKey.official => l.mkGroupOfficial,
  ModuleGroupKey.here => l.mkGroupHere,
  ModuleGroupKey.shared => l.mkGroupShared,
  ModuleGroupKey.market => l.mkGroupMarket(g.market?.name ?? ''),
  _ => l.mkGroupCommunity,
};

/// The rows read so far under their groups, with how many each group has in all. The server's order is the groups'
/// order; with `byExecutor` (已安装) the plugins running on the workspace's executors have a group of their own
/// (定稿图 `移动端-插件跑在执行器上` screen 2).
List<MarketGroup> groupMarket(MarketList m, L l, {bool byExecutor = false}) {
  String keyOf(ModuleRow r) => byExecutor && executorOf(r) != null ? 'executor' : r.market?.id ?? r.origin.json!;
  return [
    for (final g in m.last.groups)
      MarketGroup(
        key: g.market?.id ?? g.key.json!,
        label: groupLabel(g, l),
        count: g.count,
        items: m.rows.where((r) => keyOf(r) == (g.market?.id ?? g.key.json!)).toList(),
      ),
  ].where((g) => g.items.isNotEmpty).toList();
}

/// What it adds, as one line: a manifest has no written description.
String kindsOf(ModuleRow m, L l) {
  final c = m.contributes;
  final caps = (c.capabilities ?? const <PluginCapability>[]).where((x) => x.kind != PluginCapabilityKind.event).length;
  return [
    if (m.custom != null) m.custom!.kind.json == 'yaml' ? l.mkOwnKindYaml : l.mkOwnKindMcp,
    for (final x in c.connectors ?? const <Connectors2>[])
      switch (x.category.json) {
        'code_source' => l.mkKindConnectorCodeSource,
        'ticket_source' => l.mkKindConnectorTicketSource,
        'release' => l.mkKindConnectorRelease,
        _ => l.mkKindConnectorNotify,
      },
    if (c.runtimes?.isNotEmpty ?? false) l.mkKindRuntime,
    if (c.themes?.isNotEmpty ?? false) l.mkKindTheme,
    if (c.views?.isNotEmpty ?? false) l.mkKindViews(c.views!.length),
    if (caps > 0) l.mkKindCaps(caps),
  ].join(' · ');
}

/// One field of a plugin's settings (`contributes.configuration`), as core-protocol's `configFields` reads it.
@immutable
class SettingField {
  const SettingField({
    required this.key,
    required this.title,
    required this.type,
    required this.choices,
    required this.secret,
    required this.scope,
    required this.required,
    this.purpose = '',
  });
  final String key;
  final String title;

  /// string, number or boolean
  final String type;
  final List<String>? choices;
  final bool secret;

  /// who fills it (core-protocol PLUGIN_SETTING_SCOPES): workspace on installing, project per project, user each
  /// their own after installing
  final String scope;
  final bool required;

  /// what a secret is for (06 §12.7 第 7 条): one that says it is handed to the plugin's service only with the
  /// admin's consent, given on the computer
  final String purpose;
}

List<SettingField> fieldsOf(ModuleRow m) {
  final c = m.contributes.configuration;
  if (c is! Map) return const [];
  final props = c['properties'];
  final required = c['required'] is List ? c['required'] as List : const [];
  if (props is! Map) return const [];
  return [
    for (final e in props.entries)
      if (e.value is Map && const ['string', 'integer', 'number', 'boolean'].contains((e.value as Map)['type']))
        _field(e.key as String, e.value as Map, required.contains(e.key)),
  ];
}

SettingField _field(String key, Map f, bool required) {
  final t = switch (f['type']) {
    'boolean' => 'boolean',
    'integer' || 'number' => 'number',
    _ => 'string',
  };
  final choices = f['enum'] is List && (f['enum'] as List).every((x) => x is String)
      ? (f['enum'] as List).cast<String>()
      : null;
  return SettingField(
    key: key,
    title: (f['title'] as String?) ?? key,
    type: t,
    choices: t == 'string' ? choices : null,
    secret: t == 'string' && f['format'] == 'secret',
    scope: const ['workspace', 'project', 'user'].contains(f['scope']) ? f['scope'] as String : 'workspace',
    required: required,
    purpose: (f['purpose'] as String?) ?? '',
  );
}

/// A value counts as filled in: a switch always is, a text or number when not empty.
bool settingFilled(Object? v) => v is bool || (v is num && v.isFinite) || (v is String && v.isNotEmpty);

/// What it still waits for (plugin-market.tsx `waiting`): the Host API scopes and permission keys a newer version
/// added, not approved yet; only an enabled one waits.
({int scopes, int keys}) waitingOf(ModuleRow m) => m.state == ModuleRowState.enabled
    ? (scopes: m.hostScopes.where((x) => !x.approved).length, keys: m.permissions.where((x) => x.pending).length)
    : (scopes: 0, keys: 0);

/// 「能做的事」: its tools and commands; events are not something it does.
List<PluginCapability> capsOf(ModuleRow m) => [
  for (final c in m.contributes.capabilities ?? const <PluginCapability>[])
    if (c.kind != PluginCapabilityKind.event) c,
];

/// What one of its permissions lets do: 只读 when every tool behind it only reads.
bool readsOnly(ModuleRow m, ModulePermissionRow p) {
  final tools = [
    for (final c in m.contributes.capabilities ?? const <PluginCapability>[])
      if (c.kind != PluginCapabilityKind.event && c.requiredPermission != null && p.key.endsWith(c.requiredPermission!))
        c,
  ];
  return tools.isNotEmpty && tools.every((c) => c.readOnly ?? false);
}

/// The roles and departments 谁能用上 names (a built-in role is named by its key).
@immutable
class Audience {
  const Audience({required this.roles, required this.departments});
  final List<RoleRow> roles;
  final List<OrgUnitRow> departments;
}

String roleName(RoleRow r, L l) => roleLabel(r.key, r.name, l);

/// A role's name: its own, or a built-in role's (packages/workbench-ui `ik.role.*`).
String roleLabel(String key, String? name, L l) =>
    name ??
    switch (key) {
      'ws_owner' => l.ikRoleWsOwner,
      'ws_admin' => l.ikRoleWsAdmin,
      'proj_lead' => l.ikRoleProjLead,
      'external_collab' => l.ikRoleExternalCollab,
      _ => l.ikRoleMember,
    };

/// 数据加密 on and the plugin is handed secrets (secret settings, or connections of a type it serves): only
/// the workspace's executors can open them, so it runs there or not at all (packages/workbench-ui
/// plugin-install.tsx useExecutorOnly).
bool executorOnly(ModuleRow m, bool sealed) =>
    sealed &&
    (fieldsOf(m).any((f) => f.secret) || (m.contributes.connectors ?? const <Connectors2>[]).any((c) => c.id != null));

final audienceProvider = FutureProvider.autoDispose<Audience>((ref) async {
  final ws = ref.watch(authProvider.select((a) => a.workspaceId))!;
  final api = ref.read(apiProvider);
  try {
    final (roles, units) = await (
      api.roles.getWorkspacesRoles(ws: ws),
      api.orgUnits.getWorkspacesOrgUnits(ws: ws),
    ).wait;
    return Audience(roles: roles.items, departments: units.items);
  } on Object {
    // without them the policy still shows, only without names
    return const Audience(roles: [], departments: []);
  }
});

/// 「替这些人装好：前端组、测试组」: the policy as one line.
String policyLine(InstallPolicy p, Audience? a, L l) {
  final names = [
    for (final id in p.roleIds)
      if (a?.roles.where((r) => r.id == id).firstOrNull case final r?) roleName(r, l),
    for (final id in p.departmentIds)
      if (a?.departments.where((d) => d.id == id).firstOrNull case final d?) d.name,
  ];
  final list = names.join(l.obListSep);
  if (p.mode == InstallPolicyMode.self) return names.isEmpty ? l.mkPolicySelfAll : l.mkPolicySelfSome(list);
  return names.isEmpty ? l.mkPolicyAutoAll : l.mkPolicyAutoSome(list);
}

/// The workspace's executors a plugin's service may run on, for 跑在我们的执行器上 (06 §12.6 第 4 条).
final moduleExecutorsProvider = FutureProvider.autoDispose<List<ModuleExecutor>>((ref) async {
  final ws = ref.watch(authProvider.select((a) => a.workspaceId))!;
  try {
    return (await ref.read(apiProvider).moduleExecutors.getWorkspacesModuleExecutors(ws: ws)).items;
  } on Object catch (e) {
    throw ApiFailure.from(e);
  }
});

/// 「今天 09:42」: when an executor was last seen.
String seenAt(DateTime at, L l) {
  final t = at.toLocal();
  final now = DateTime.now();
  final time = '${t.hour.toString().padLeft(2, '0')}:${t.minute.toString().padLeft(2, '0')}';
  final days = DateTime(now.year, now.month, now.day).difference(DateTime(t.year, t.month, t.day)).inDays;
  if (days == 0) return l.mMkSeenToday(time);
  if (days == 1) return l.mMkSeenYesterday(time);
  return l.mMkSeenDate('${t.month}', '${t.day}', time);
}

/// What the market shows: 全部, 已安装 or 我发布的, and the search.
typedef MarketQuery = ({Filter2 filter, String q});
const MarketQuery wholeMarket = (filter: Filter2.all, q: '');

enum MarketMore { idle, busy, failed }

/// The market as far as it was read.
@immutable
class MarketList {
  const MarketList({required this.rows, required this.last, this.more = MarketMore.idle});
  final List<ModuleRow> rows;

  /// the newest page: its counts, groups and cursor
  final ModuleList last;

  /// how 加载更多 is doing
  final MarketMore more;
}

/// The plugins the caller may see that a search and filter leave, a page at a time (06 §12.6 第 2 条).
final marketProvider = AsyncNotifierProvider.autoDispose.family<MarketNotifier, MarketList, MarketQuery>(
  MarketNotifier.new,
);

class MarketNotifier extends AsyncNotifier<MarketList> {
  MarketNotifier(this.query);
  final MarketQuery query;

  Future<ModuleList> _page(String ws, {String? cursor}) => ref
      .read(apiProvider)
      .modules
      .getWorkspacesModules(
        ws: ws,
        filter: query.filter,
        q: query.q.isEmpty ? null : query.q,
        byExecutor: query.filter == Filter2.installed ? true : null,
        cursor: cursor,
      );

  /// a plugin that moved while the list was read shows once
  static List<ModuleRow> _joined(List<ModuleRow> a, List<ModuleRow> b) {
    final had = {for (final m in a) m.id};
    return [...a, ...b.where((m) => !had.contains(m.id))];
  }

  @override
  Future<MarketList> build() async {
    // read again, it goes as far as it had, so nobody loses their place
    final want = state.value?.rows.length ?? 0;
    final ws = ref.watch(authProvider.select((a) => a.workspaceId))!;
    try {
      var last = await _page(ws);
      var rows = last.items;
      while (last.nextCursor != null && rows.length < want) {
        last = await _page(ws, cursor: last.nextCursor);
        rows = _joined(rows, last.items);
      }
      return MarketList(rows: rows, last: last);
    } on Object catch (e) {
      throw ApiFailure.from(e);
    }
  }

  Future<void> reload() async {
    ref.invalidateSelf();
    await future;
  }

  /// 加载更多, and 重试 after it failed: what was read stays.
  Future<void> more() async {
    final at = state.value;
    if (at == null || at.last.nextCursor == null || at.more == MarketMore.busy) return;
    final busy = MarketList(rows: at.rows, last: at.last, more: MarketMore.busy);
    state = AsyncData(busy);
    MarketList next;
    try {
      final page = await _page(ref.read(authProvider).workspaceId!, cursor: at.last.nextCursor);
      next = MarketList(rows: _joined(at.rows, page.items), last: page);
    } on Object {
      next = MarketList(rows: at.rows, last: at.last, more: MarketMore.failed);
    }
    // read again in between: that answer is the newer one
    if (ref.mounted && identical(state.value, busy)) state = AsyncData(next);
  }
}

/// One plugin, whichever page of the market it is on, kept current as it is changed here.
final marketRowProvider = AsyncNotifierProvider.autoDispose.family<MarketRowNotifier, ModuleRow, String>(
  MarketRowNotifier.new,
);

class MarketRowNotifier extends AsyncNotifier<ModuleRow> {
  MarketRowNotifier(this.id);
  final String id;

  String get _ws => ref.read(authProvider).workspaceId!;

  @override
  Future<ModuleRow> build() async {
    final ws = ref.watch(authProvider.select((a) => a.workspaceId))!;
    try {
      return await ref.read(apiProvider).modules.getWorkspacesModulesById(ws: ws, id: id);
    } on Object catch (e) {
      throw ApiFailure.from(e);
    }
  }

  /// What came back takes the row's place; the lists and the tab bar's plugin pages are read again.
  Future<ModuleRow> _do(Future<ModuleRow> Function(CcApi api) call) async {
    try {
      final m = await call(ref.read(apiProvider));
      if (ref.mounted) {
        state = AsyncData(m);
        ref.invalidate(marketProvider);
        ref.invalidate(pluginPagesProvider);
      }
      return m;
    } on Object catch (e) {
      throw ApiFailure.from(e);
    }
  }

  Future<ModuleRow> install(InstallModuleRequest body) =>
      _do((api) => api.modules.postWorkspacesModulesByIdInstall(ws: _ws, id: id, body: body));

  Future<ModuleRow> setPolicy(ModuleRow m, InstallPolicy policy) => _do(
    (api) => api.modules.putWorkspacesModulesByIdInstallPolicy(
      ws: _ws,
      id: id,
      body: SetInstallPolicyRequest(policy: policy, rev: m.rev),
    ),
  );

  /// 可安装: the caller installs it for themselves, or takes it off.
  Future<ModuleRow> selfInstall(bool on) => _do(
    (api) => on
        ? api.modules.postWorkspacesModulesByIdSelfInstall(ws: _ws, id: id)
        : api.modules.deleteWorkspacesModulesByIdSelfInstall(ws: _ws, id: id),
  );
}
