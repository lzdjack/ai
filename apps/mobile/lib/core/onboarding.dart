// 首次使用步骤器 on the phone (定稿图 `移动端-首次使用步骤器`, 07 M3g; PC: packages/workbench-ui/src/onboarding.tsx).
// It opens for someone who may add connectors, in a workspace without a code connector yet, until they
// pick 稍后再填. Steps 1–3 (connectors, projects and code, environments and accounts) are filled on the
// PC; the phone shows how far they are and runs step 4, AI 体检, as the PC does.
import 'dart:async';

import 'package:flutter/foundation.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_secure_storage/flutter_secure_storage.dart';

import '../api/export.dart';
import 'session.dart';

@immutable
class OnboardingView {
  const OnboardingView({required this.connectors, required this.projects});
  final List<ConnectorRow> connectors;
  final List<ProjectRow> projects;

  List<ConnectorRow> get code => connectors.where((c) => c.category == 'code_source').toList();

  /// which of the four steps are done (step 3 is known only to the PC, step 4 runs here)
  List<bool> get done => [code.isNotEmpty, projects.isNotEmpty, false, false];

  /// the first step not done
  int get current => done.indexOf(false);
}

final onboardingProvider = FutureProvider.autoDispose<OnboardingView>((ref) async {
  final ws = ref.watch(authProvider.select((a) => a.workspaceId))!;
  final api = ref.read(apiProvider);
  try {
    final (c, p) = await (
      api.connectors.getWorkspacesConnectors(ws: ws),
      api.projects.getWorkspacesProjects(ws: ws),
    ).wait;
    return OnboardingView(connectors: c.items, projects: p.items);
  } on ParallelWaitError<dynamic, dynamic> catch (e) {
    throw ApiFailure.from((e.errors as List).whereType<AsyncError>().firstOrNull?.error ?? e);
  }
});

const _laterKey = 'cc.onboarding.later.';

/// Whether the wizard opens in this workspace (apps/desktop/src/renderer/root.tsx).
Future<bool> onboardingNeeded(Ref ref, String ws) async {
  final api = ref.read(apiProvider);
  try {
    if (await const FlutterSecureStorage().read(key: '$_laterKey$ws') != null) return false;
  } on Object {
    // no keychain: asks again next launch
  }
  try {
    final (d, c) = await (api.workspaces.getWorkspaces(ws: ws), api.connectors.getWorkspacesConnectors(ws: ws)).wait;
    // an owner holds core:* (the same rule as grants() in packages/core-protocol/src/permissions.ts)
    final may = d.permissions.contains('core:connectors:manage') || d.permissions.contains('core:*');
    return may && !c.items.any((x) => x.category == 'code_source');
  } on Object {
    return false;
  }
}

final onboardingNeededProvider = FutureProvider.autoDispose<bool>((ref) async {
  final ws = ref.watch(authProvider.select((a) => a.workspaceId));
  return ws != null && await onboardingNeeded(ref, ws);
});

/// 稍后再填: not asked again in this workspace.
Future<void> leaveOnboardingForLater(String ws) async {
  try {
    await const FlutterSecureStorage().write(key: '$_laterKey$ws', value: '1');
  } on Object {
    // as above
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
