// 首次使用步骤器 on the phone (定稿图 `移动端-首次使用步骤器`, `移动端-步骤器-2-授权项目与代码`,
// `移动端-步骤器-3-环境与账号补充`, 07 M3g; PC: packages/workbench-ui/src/onboarding.tsx, onboarding-env.tsx).
// It opens for someone who may add connectors, in a workspace without a repository yet, until they pick 稍后再填
// or finish. What is filled in lives on the server, so the PC and the phone carry on from each other. Step 1
// (connectors) is filled on the PC; the phone does steps 2–4.
import 'dart:async';

import 'package:dio/dio.dart' show Options;
import 'package:flutter/foundation.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_secure_storage/flutter_secure_storage.dart';

import '../api/export.dart';
import 'e2e.dart';
import 'session.dart';
import 'settings.dart' show mayManageConnectors;

@immutable
class OnboardingView {
  const OnboardingView({required this.connectors, required this.repos, required this.projects, required this.envs});
  final List<ConnectorRow> connectors;
  final List<RepoRow> repos;
  final List<ProjectRow> projects;

  /// environments of the projects a repository Bot can edit belongs to
  final int envs;

  List<ConnectorRow> get code => connectors.where((c) => c.category == 'code_source').toList();

  /// the projects step 3 fills in: those with a repository Bot can edit (PC onboarding.tsx `envProjects`)
  List<ProjectRow> get writable => writableProjects(projects, repos);

  /// which of the four steps are done, as the PC counts them (step 4 runs here)
  List<bool> get done => [code.isNotEmpty, repos.isNotEmpty, envs > 0, false];

  /// the first step not done
  int get current => done.indexOf(false);

  OnboardingView withRepos(List<RepoRow> r) =>
      OnboardingView(connectors: connectors, repos: r, projects: projects, envs: envs);
}

List<ProjectRow> writableProjects(List<ProjectRow> projects, List<RepoRow> repos) => projects
    .where((p) => repos.any((r) => r.projectId == p.id && r.accessMode == RepoRowAccessMode.readWrite))
    .toList();

final onboardingProvider = AsyncNotifierProvider.autoDispose<OnboardingNotifier, OnboardingView>(
  OnboardingNotifier.new,
);

/// Steps 1–2. Each change throws an [ApiFailure] the page shows where it was asked for.
class OnboardingNotifier extends AsyncNotifier<OnboardingView> {
  String get _ws => ref.read(authProvider).workspaceId!;
  CcApi get _api => ref.read(apiProvider);

  @override
  Future<OnboardingView> build() async {
    final ws = ref.watch(authProvider.select((a) => a.workspaceId))!;
    final api = ref.read(apiProvider);
    try {
      final (c, r, p) = await (
        api.connectors.getWorkspacesConnectors(ws: ws),
        api.repos.getWorkspacesRepos(ws: ws),
        api.projects.getWorkspacesProjects(ws: ws),
      ).wait;
      final envs = await [
        for (final x in writableProjects(p.items, r.items))
          api.projects.getWorkspacesProjectsByIdEnvironments(ws: ws, id: x.id),
      ].wait;
      return OnboardingView(
        connectors: c.items,
        repos: r.items,
        projects: p.items,
        envs: envs.fold(0, (s, e) => s + e.items.length),
      );
    } on Object catch (e) {
      throw ApiFailure.from(e);
    }
  }

  /// Reads everything again; what is shown stays meanwhile, and a failure is told by the state.
  Future<void> reload() async {
    ref.invalidateSelf();
    try {
      await future;
    } on Object {
      // in [state]
    }
  }

  Future<T> _do<T>(Future<T> Function() fn) async {
    try {
      return await fn();
    } on Object catch (e) {
      throw ApiFailure.from(e);
    }
  }

  void _put(RepoRow r) {
    final v = state.value;
    if (!ref.mounted || v == null) return;
    state = AsyncData(v.withRepos([for (final x in v.repos) x.id == r.id ? r : x]));
  }

  /// 仅查看 / 可修改. The project of a repository made editable comes with it, so all is read again.
  Future<void> setMode(RepoRow r, UpdateRepoRequestAccessMode mode) => _do(() async {
    _put(
      await _api.repos.patchWorkspacesReposById(
        ws: _ws,
        id: r.id,
        body: UpdateRepoRequest(accessMode: mode, rev: r.rev),
      ),
    );
    if (ref.mounted) ref.invalidateSelf();
  });

  /// 移出; answers the event that [undo] restores.
  Future<String> remove(RepoRow r) => _do(() async {
    final res = await _api.repos.deleteWorkspacesReposById(ws: _ws, id: r.id);
    final v = state.value;
    if (ref.mounted && v != null) {
      state = AsyncData(v.withRepos(v.repos.where((x) => x.id != r.id).toList()));
      ref.invalidateSelf();
    }
    return res.eventId;
  });

  /// 撤销: through the same preview and restore as 操作记录 (oplog.tsx UndoBar).
  Future<void> undo(String event) => _do(() async {
    final dio = ref.read(authProvider.notifier).dio;
    final path = '/v1/workspaces/$_ws/operation-logs/$event';
    final p = await dio.get<Map<String, dynamic>>('$path/restore-preview');
    await dio.post<void>(
      '$path/restore',
      data: {'state_digest': p.data!['state_digest']},
      options: Options(headers: {'Idempotency-Key': '$event-${DateTime.now().microsecondsSinceEpoch}'}),
    );
    if (ref.mounted) await reload();
  });

  /// One page of what a connector can reach; [page] is the server's next_cursor.
  Future<RemoteRepoList> remote(String connector, String q, {int page = 1}) => _do(
    () => _api.connectors.getWorkspacesConnectorsByIdRemoteRepos(
      ws: _ws,
      id: connector,
      q: q.isEmpty ? null : q,
      page: page,
    ),
  );

  /// Adds what was ticked, connector by connector (onboarding-drawers.tsx RepoPickerDrawer).
  Future<void> attach(Map<String, List<String>> picked) => _do(() async {
    try {
      for (final e in picked.entries) {
        await _api.repos.postWorkspacesReposBatchAttach(
          ws: _ws,
          body: AttachReposRequest(connectorId: e.key, remoteIds: e.value),
        );
      }
    } finally {
      // of several connectors the first ones may be in already
      if (ref.mounted) await reload();
    }
  });

  /// The default branch first, then protected ones, then the rest by name.
  Future<List<String>> branches(String repo) => _do(() async {
    final b = [...(await _api.repos.getWorkspacesReposByIdBranches(ws: _ws, id: repo)).items];
    int rank(RemoteBranch x) => x.defaultValue
        ? 0
        : x.protected
        ? 1
        : 2;
    b.sort((x, y) => rank(x) != rank(y) ? rank(x) - rank(y) : x.name.compareTo(y.name));
    return [for (final x in b) x.name];
  });

  /// 微调: only what changed. Sent as a plain map: an emptied command goes out as null, which the generated
  /// request leaves out.
  Future<RepoRow> tune(RepoRow r, {Map<String, String?> settings = const {}, List<String> reset = const []}) =>
      _do(() async {
        final res = await ref
            .read(authProvider.notifier)
            .dio
            .patch<Map<String, dynamic>>(
              '/v1/workspaces/$_ws/repos/${r.id}',
              data: {
                if (settings.isNotEmpty) 'settings': settings,
                if (reset.isNotEmpty) 'reset_overrides': reset,
                'rev': r.rev,
              },
            );
        final row = RepoRow.fromJson(res.data!);
        _put(row);
        return row;
      });
}

/// Step 3 of one project: its environments and the accounts Bot signs in with.
@immutable
class EnvsView {
  const EnvsView({required this.envs, required this.accounts, this.trying = const {}});
  final List<EnvironmentRow> envs;
  final List<EnvAccountRow> accounts;

  /// accounts Bot is signing in with right now
  final Set<String> trying;

  List<EnvAccountRow> of(String env) => accounts.where((a) => a.environmentId == env).toList();

  EnvsView copyWith({List<EnvironmentRow>? envs, List<EnvAccountRow>? accounts, Set<String>? trying}) =>
      EnvsView(envs: envs ?? this.envs, accounts: accounts ?? this.accounts, trying: trying ?? this.trying);
}

/// What an account form holds; [secret] goes to the server only (sealed while 数据加密 is on), never to the phone's
/// storage.
@immutable
class AccountDraft {
  const AccountDraft({
    required this.role,
    required this.cookie,
    required this.name,
    required this.secret,
    required this.canEdit,
  });
  final String role;
  final bool cookie;
  final String name;
  final String secret;
  final bool canEdit;
}

/// How a sign-in went (core-protocol EnvLoginResult).
typedef LoginTry = ({String state, bool opened, String? identity, String? error});

final envsProvider = AsyncNotifierProvider.autoDispose.family<EnvsNotifier, EnvsView, String>(EnvsNotifier.new);

class EnvsNotifier extends AsyncNotifier<EnvsView> {
  EnvsNotifier(this.project);
  final String project;

  String get _ws => ref.read(authProvider).workspaceId!;
  CcApi get _api => ref.read(apiProvider);

  @override
  Future<EnvsView> build() async {
    final ws = ref.watch(authProvider.select((a) => a.workspaceId))!;
    final api = ref.read(apiProvider).projects;
    try {
      final (e, a) = await (
        api.getWorkspacesProjectsByIdEnvironments(ws: ws, id: project),
        api.getWorkspacesProjectsByIdEnvAccounts(ws: ws, id: project),
      ).wait;
      return EnvsView(envs: e.items, accounts: a.items);
    } on Object catch (e) {
      throw ApiFailure.from(e);
    }
  }

  Future<void> reload() async {
    ref.invalidateSelf();
    try {
      await future;
    } on Object {
      // in [state]
    }
  }

  void _set(EnvsView Function(EnvsView v) fn) {
    final v = ref.mounted ? state.value : null;
    if (v != null) state = AsyncData(fn(v));
  }

  Future<EnvironmentRow> addEnv(CreateEnvironmentRequestEnvTier tier, String name, String url) async {
    try {
      final now = state.value?.envs ?? const <EnvironmentRow>[];
      // the PC's codes: test, dev, prod, numbered when the tier is there already
      final code = switch (tier) {
        CreateEnvironmentRequestEnvTier.testGate => 'test',
        CreateEnvironmentRequestEnvTier.production => 'prod',
        _ => 'dev',
      };
      final again = now.any((e) => e.envTier == tier.json);
      final row = await _api.projects.postWorkspacesProjectsByIdEnvironments(
        ws: _ws,
        id: project,
        body: CreateEnvironmentRequest(
          envCode: again ? '$code-${now.length + 1}' : code,
          name: name,
          envTier: tier,
          entryUrl: url,
        ),
      );
      _set((v) => v.copyWith(envs: [...v.envs, row]));
      if (ref.mounted) ref.invalidate(onboardingProvider);
      return row;
    } on Object catch (e) {
      throw ApiFailure.from(e);
    }
  }

  /// The secret as it goes out: sealed for the runner while 数据加密 is on, otherwise as it is.
  Future<({String? plain, CredentialEnvelope? sealed})> _secret(String s) async {
    if (s.isEmpty) return (plain: null, sealed: null);
    final key = await sealingKey(_api, _ws);
    return key == null ? (plain: s, sealed: null) : (plain: null, sealed: await sealedEnvSecret(key, _ws, s));
  }

  Future<CreateEnvAccountRequest> _create(AccountDraft d) async {
    final s = await _secret(d.secret);
    return CreateEnvAccountRequest(
      roleName: d.role,
      credentialType: d.cookie
          ? CreateEnvAccountRequestCredentialType.cookie
          : CreateEnvAccountRequestCredentialType.password,
      accountName: d.cookie ? null : d.name,
      secret: s.plain,
      sealedSecret: s.sealed,
      dataPermission: d.canEdit
          ? CreateEnvAccountRequestDataPermission.readWrite
          : CreateEnvAccountRequestDataPermission.readOnly,
    );
  }

  /// Saves the account, then follows Bot's sign-in: its row spins until that ends.
  /// [key]: the run a form card in the conversation is waiting for; the card counts as done once it is saved.
  /// A change without a new secret is not what that card asks for, and goes without it. False when nothing changed.
  Future<bool> save(String env, AccountDraft d, {EnvAccountRow? old, String? key}) async {
    try {
      final EnvAccountSaved r;
      if (old == null) {
        r = await _api.projects.postWorkspacesProjectsByIdEnvironmentsByEnvAccounts(
          ws: _ws,
          id: project,
          env: env,
          idempotencyKey: key,
          body: await _create(d),
        );
      } else {
        final s = await _secret(d.secret);
        final wasCookie = old.credentialType == EnvAccountRowCredentialType.cookie;
        final couldEdit = old.dataPermission == EnvAccountRowDataPermission.readWrite;
        final name = d.cookie || d.name == (old.accountName ?? '') ? null : d.name;
        final same = d.role == old.roleName && d.canEdit == couldEdit && d.cookie == wasCookie && name == null;
        if (same && d.secret.isEmpty) return false;
        // only what changed: a new name or secret makes Bot sign in again
        r = await _api.projects.patchWorkspacesProjectsByIdEnvAccountsByAccount(
          ws: _ws,
          id: project,
          account: old.id,
          idempotencyKey: d.secret.isEmpty ? null : key,
          body: UpdateEnvAccountRequest(
            roleName: d.role == old.roleName ? null : d.role,
            dataPermission: d.canEdit == couldEdit
                ? null
                : d.canEdit
                ? UpdateEnvAccountRequestDataPermission.readWrite
                : UpdateEnvAccountRequestDataPermission.readOnly,
            credentialType: d.cookie == wasCookie
                ? null
                : d.cookie
                ? UpdateEnvAccountRequestCredentialType.cookie
                : UpdateEnvAccountRequestCredentialType.password,
            accountName: name,
            secret: s.plain,
            sealedSecret: s.sealed,
          ),
        );
      }
      _set(
        (v) => v.copyWith(
          accounts: v.accounts.any((a) => a.id == r.account.id)
              ? [for (final a in v.accounts) a.id == r.account.id ? r.account : a]
              : [...v.accounts, r.account],
        ),
      );
      final flow = r.flowId;
      if (flow != null) unawaited(_watch(r.account.id, flow));
      return true;
    } on Object catch (e) {
      throw ApiFailure.from(e);
    }
  }

  Future<void> _watch(String account, String flow) async {
    _set((v) => v.copyWith(trying: {...v.trying, account}));
    List<EnvAccountRow>? now;
    try {
      await _ended(flow);
      if (!ref.mounted) return;
      now = (await _api.projects.getWorkspacesProjectsByIdEnvAccounts(ws: _ws, id: project)).items;
    } on Object {
      // read again when the page is refreshed
    }
    _set((v) => v.copyWith(accounts: now, trying: {...v.trying}..remove(account)));
  }

  /// onboarding-parts.tsx waitFlow: asked every 2 s until it ends; null when the page is gone.
  Future<FlowStatus?> _ended(String flow) async {
    var missed = 0;
    while (ref.mounted) {
      try {
        final s = await _api.flows.getWorkspacesFlowsById(ws: _ws, id: flow);
        if (s.status != 'running' && s.status != 'pending') return s;
        missed = 0;
      } on Object {
        // a short loss of network is waited out, a long one is told
        if (++missed >= 5) rethrow;
      }
      await Future<void>.delayed(const Duration(seconds: 2));
    }
    return null;
  }

  /// 保存前试登录: Bot signs in with what is typed, nothing is saved. Null when it ended without a result.
  Future<LoginTry?> tryLogin(String env, AccountDraft d) async {
    try {
      final r = await _api.projects.postWorkspacesProjectsByIdEnvironmentsByEnvAccountsTry(
        ws: _ws,
        id: project,
        env: env,
        body: await _create(d),
      );
      final f = await _ended(r.flowId);
      for (final n in f?.nodes ?? const <Nodes>[]) {
        final results = n.output is Map ? (n.output as Map)['results'] : null;
        if (results is List && results.firstOrNull is Map) {
          final m = results.first as Map;
          return (
            state: '${m['state']}',
            opened: m['opened'] == true,
            identity: m['identity'] as String?,
            error: m['error'] as String?,
          );
        }
      }
      final why = f?.nodes.lastOrNull?.error;
      if (why != null) throw ApiFailure('env.login_failed', why);
      return null;
    } on Object catch (e) {
      throw ApiFailure.from(e);
    }
  }

  Future<void> removeAccount(String id) async {
    try {
      await _api.projects.deleteWorkspacesProjectsByIdEnvAccountsByAccount(ws: _ws, id: project, account: id);
      _set((v) => v.copyWith(accounts: v.accounts.where((a) => a.id != id).toList()));
    } on Object catch (e) {
      throw ApiFailure.from(e);
    }
  }
}

const _laterKey = 'cc.onboarding.later.';

/// marks that the wizard was opened here and not left: it opens again although there are repositories by now
const _startedKey = 'cc.onboarding.started.';

/// Whether the wizard opens in this workspace (apps/desktop/src/renderer/root.tsx).
Future<bool> onboardingNeeded(Ref ref, String ws) async {
  final api = ref.read(apiProvider);
  var started = false;
  try {
    if (await const FlutterSecureStorage().read(key: '$_laterKey$ws') != null) return false;
    started = await const FlutterSecureStorage().read(key: '$_startedKey$ws') != null;
  } on Object {
    // no keychain: asks again next launch
  }
  try {
    final (d, r) = await (api.workspaces.getWorkspaces(ws: ws), api.repos.getWorkspacesRepos(ws: ws)).wait;
    if (!mayManageConnectors(d.permissions) || (!started && r.items.isNotEmpty)) return false;
    if (!started) await _mark('$_startedKey$ws');
    return true;
  } on Object {
    return false;
  }
}

final onboardingNeededProvider = FutureProvider.autoDispose<bool>((ref) async {
  final ws = ref.watch(authProvider.select((a) => a.workspaceId));
  return ws != null && await onboardingNeeded(ref, ws);
});

/// 稍后再填, or done: not asked again in this workspace.
Future<void> leaveOnboardingForLater(String ws) => _mark('$_laterKey$ws');

Future<void> _mark(String key) async {
  try {
    await const FlutterSecureStorage().write(key: key, value: '1');
  } on Object {
    // no keychain: asks again next launch
  }
}

/// AI 体检 (step 4): what the server found, then each project's flow (env sign-in, trial build) as it ends.
@immutable
class HealthState {
  const HealthState({this.res, this.flows = const {}, this.error, this.elapsed});
  final HealthCheckResponse? res;
  final Map<String, FlowStatus> flows;
  final ApiFailure? error;
  final Duration? elapsed;

  bool get running => error == null && (res == null || res!.flows.any((f) => !flows.containsKey(f.flowId)));

  List<Nodes> nodes(String key) => [
    for (final f in flows.values)
      for (final n in f.nodes)
        if (n.key == key) n,
  ];
}

final healthCheckProvider = NotifierProvider.autoDispose<HealthCheckNotifier, HealthState>(HealthCheckNotifier.new);

class HealthCheckNotifier extends Notifier<HealthState> {
  bool _gone = false;

  @override
  HealthState build() {
    ref.onDispose(() => _gone = true);
    Future.microtask(_run);
    return const HealthState();
  }

  Future<void> _run() async {
    final ws = ref.read(authProvider).workspaceId!;
    final api = ref.read(apiProvider);
    final t0 = DateTime.now();
    try {
      final r = await api.onboarding.postWorkspacesOnboardingHealthCheck(ws: ws);
      if (_gone) return;
      state = HealthState(res: r);
      await Future.wait(
        r.flows.map((f) async {
          // packages/workbench-ui/src/onboarding-parts.tsx waitFlow: every 2 s until it ends
          while (!_gone) {
            try {
              final s = await api.flows.getWorkspacesFlowsById(ws: ws, id: f.flowId);
              if (s.status != 'running' && s.status != 'pending') {
                if (!_gone) state = HealthState(res: state.res, flows: {...state.flows, f.flowId: s});
                return;
              }
            } on Object {
              // tried again on the next tick
            }
            await Future<void>.delayed(const Duration(seconds: 2));
          }
        }),
      );
      if (!_gone) {
        state = HealthState(res: state.res, flows: state.flows, elapsed: DateTime.now().difference(t0));
      }
    } on Object catch (e) {
      if (!_gone) state = HealthState(res: state.res, flows: state.flows, error: ApiFailure.from(e));
    }
  }
}
