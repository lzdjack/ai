// The plugin market on the phone (06 §12.6 第 2、3 条; 定稿图 `移动端-插件市场-按来源`, `移动端-插件推荐发布与安装策略`
// screen 3): the plugins by where they come from, installing one, and 谁能用上. The same calls and the same
// grouping as the computer's market (packages/workbench-ui/src/plugin-market.tsx, plugin-install.tsx).
import 'package:flutter/foundation.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../api/export.dart';
import '../l10n/app_localizations.dart';
import 'plugins.dart';
import 'session.dart';

/// The market's groups, in order; the external markets come last, one group each.
const marketOrigins = [
  ModuleRowOrigin.official,
  ModuleRowOrigin.here,
  ModuleRowOrigin.shared,
  ModuleRowOrigin.community,
];

bool isInstalled(ModuleRow m) => m.state == ModuleRowState.enabled || m.state == ModuleRowState.disabled;

/// Nobody named: on for everybody, as a workspace that set nothing.
const everybody = InstallPolicy(mode: InstallPolicyMode.auto, roleIds: [], departmentIds: []);

@immutable
class MarketGroup {
  const MarketGroup({required this.key, required this.label, required this.items});
  final String key;
  final String label;
  final List<ModuleRow> items;
}

/// The installed ones stay together by what they are: extensions, connectors, engines, themes.
int _rank(ModuleRow m) {
  final c = m.contributes;
  if ((c.views?.isNotEmpty ?? false) || (c.capabilities?.isNotEmpty ?? false)) return 0;
  if (c.connectors?.isNotEmpty ?? false) return 1;
  return (c.runtimes?.isNotEmpty ?? false) ? 2 : 3;
}

/// 跑在我们的执行器上 is on offer when the deploy notes give the port the service listens on (core-protocol
/// `executorDeployable`, M3t).
bool executorDeployable(McpDeploy? d) => (d?.port ?? 0) > 0;

/// The executor an installed plugin's service runs on, and how it is doing; null for any other way.
ModuleServiceExecutor? executorOf(ModuleRow m) =>
    isInstalled(m) && m.service?.runBy == ModuleServiceRunBy.executor ? m.service!.executor : null;

/// The market's groups; with `byExecutor` (已安装) the plugins running on the workspace's executors come first, in a
/// group of their own (定稿图 `移动端-插件跑在执行器上` screen 2).
List<MarketGroup> groupMarket(List<ModuleRow> all, L l, {bool byExecutor = false}) {
  final onExec = byExecutor ? all.where((m) => executorOf(m) != null).toList() : const <ModuleRow>[];
  final shown = byExecutor ? all.where((m) => executorOf(m) == null).toList() : all;
  final markets = <String, String>{};
  for (final m in shown) {
    final mk = m.market;
    if (mk != null) markets.putIfAbsent(mk.id, () => mk.name);
  }
  String label(ModuleRowOrigin o) => switch (o) {
    ModuleRowOrigin.official => l.mkGroupOfficial,
    ModuleRowOrigin.here => l.mkGroupHere,
    ModuleRowOrigin.shared => l.mkGroupShared,
    _ => l.mkGroupCommunity,
  };
  return [
    MarketGroup(key: 'executor', label: l.mkSvcExecutor, items: onExec),
    for (final o in marketOrigins)
      MarketGroup(key: o.json!, label: label(o), items: shown.where((m) => m.origin == o).toList()),
    for (final e in markets.entries)
      MarketGroup(
        key: 'market:${e.key}',
        label: l.mkGroupMarket(e.value),
        items: shown.where((m) => m.origin == ModuleRowOrigin.market && m.market?.id == e.key).toList(),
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

/// Every plugin the caller may see, as the computer's market reads them.
final marketProvider = AsyncNotifierProvider<MarketNotifier, List<ModuleRow>>(MarketNotifier.new);

class MarketNotifier extends AsyncNotifier<List<ModuleRow>> {
  String get _ws => ref.read(authProvider).workspaceId!;

  @override
  Future<List<ModuleRow>> build() async {
    final ws = ref.watch(authProvider.select((a) => a.workspaceId));
    if (ws == null) return const [];
    try {
      final r = await ref.read(apiProvider).modules.getWorkspacesModules(ws: ws);
      return [...r.items]..sort((a, b) {
        final d = _rank(a) - _rank(b);
        return d != 0 ? d : a.name.compareTo(b.name);
      });
    } on Object catch (e) {
      throw ApiFailure.from(e);
    }
  }

  Future<void> reload() async {
    ref.invalidateSelf();
    await future;
  }

  /// What came back takes the row's place; the tab bar's plugin pages are read again.
  ModuleRow _took(ModuleRow m) {
    state = AsyncData([for (final x in state.value ?? const <ModuleRow>[]) x.id == m.id ? m : x]);
    ref.invalidate(pluginPagesProvider);
    return m;
  }

  Future<ModuleRow> _do(Future<ModuleRow> Function(CcApi api) call) async {
    try {
      return _took(await call(ref.read(apiProvider)));
    } on Object catch (e) {
      throw ApiFailure.from(e);
    }
  }

  Future<ModuleRow> install(ModuleRow m, InstallModuleRequest body) =>
      _do((api) => api.modules.postWorkspacesModulesByIdInstall(ws: _ws, id: m.id, body: body));

  Future<ModuleRow> setPolicy(ModuleRow m, InstallPolicy policy) => _do(
    (api) => api.modules.putWorkspacesModulesByIdInstallPolicy(
      ws: _ws,
      id: m.id,
      body: SetInstallPolicyRequest(policy: policy, rev: m.rev),
    ),
  );

  /// 可安装: the caller installs it for themselves, or takes it off.
  Future<ModuleRow> selfInstall(ModuleRow m, bool on) => _do(
    (api) => on
        ? api.modules.postWorkspacesModulesByIdSelfInstall(ws: _ws, id: m.id)
        : api.modules.deleteWorkspacesModulesByIdSelfInstall(ws: _ws, id: m.id),
  );
}

/// One plugin of the market, kept current as it changes.
final marketRowProvider = Provider.autoDispose.family<ModuleRow?, String>(
  (ref, id) => ref.watch(marketProvider).value?.where((m) => m.id == id).firstOrNull,
);
