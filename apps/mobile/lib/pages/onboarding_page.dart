// 首次使用步骤器 (定稿图 `移动端-首次使用步骤器`, 07 M3g): the four steps and how far they are, then AI 体检并开工.
// Step 1 is filled on the PC: a token, or a folder of that computer. Steps 2–3 are onboarding_repos_page.dart and
// onboarding_envs_page.dart; the checks of step 4 follow packages/workbench-ui/src/onboarding.tsx StepHealth.
import 'dart:async';

import 'package:cupertino_ui/cupertino_ui.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../api/export.dart';
import '../core/onboarding.dart';
import '../core/session.dart';
import '../core/theme.dart';
import '../gen/tokens.dart';
import '../l10n/app_localizations.dart';
import '../ui/page_parts.dart';
import '../ui/widgets.dart';
import 'onboarding_envs_page.dart';
import 'onboarding_parts.dart';
import 'onboarding_repos_page.dart';

class OnboardingPage extends ConsumerStatefulWidget {
  const OnboardingPage({super.key});

  @override
  ConsumerState<OnboardingPage> createState() => _OnboardingPageState();
}

class _OnboardingPageState extends ConsumerState<OnboardingPage> {
  // the PC may have filled some of it in meanwhile
  late final _life = AppLifecycleListener(onResume: () => ref.invalidate(onboardingProvider));

  @override
  void initState() {
    super.initState();
    _life;
  }

  @override
  void dispose() {
    _life.dispose();
    super.dispose();
  }

  Future<void> _later() async {
    await leaveOnboardingForLater(ref.read(authProvider).workspaceId!);
    if (mounted) Navigator.of(context).pop();
  }

  @override
  Widget build(BuildContext context) {
    final l = L.of(context);
    final c = context.cc;
    final s = ref.watch(onboardingProvider);
    final v = s.value;
    final names = [l.obS1Name, l.obS2Name, l.obS3Name, l.obS4Name];
    final descs = [l.obS1Desc, l.obS2Desc, l.obS3Desc, l.obS4Desc];
    final cur = v?.current ?? 0;
    final doneN = v?.done.where((x) => x).length ?? 0;
    void open(int i) {
      if (i > 0) {
        final page = [const OnboardingReposPage(), const OnboardingEnvsPage(), const HealthCheckPage()][i - 1];
        Navigator.of(context).push(CupertinoPageRoute<void>(builder: (_) => page));
        return;
      }
      showCupertinoDialog<void>(
        context: context,
        barrierDismissible: true,
        builder: (ctx) => CupertinoAlertDialog(
          title: Text(v?.done[0] ?? false ? names[0] : l.mObS1PcTitle),
          content: Text(l.mObS1Pc),
          actions: [
            CupertinoDialogAction(onPressed: () => Navigator.of(ctx).pop(), child: Text(l.plActionOk)),
            if (!(v?.done[0] ?? false))
              CupertinoDialogAction(
                isDefaultAction: true,
                onPressed: () {
                  Navigator.of(ctx).pop();
                  ref.invalidate(onboardingProvider);
                },
                child: Text(l.mObS1Refresh),
              ),
          ],
        ),
      );
    }

    return CcPushedPage(
      child: Stack(
        children: [
          CustomScrollView(
            physics: const BouncingScrollPhysics(parent: AlwaysScrollableScrollPhysics()),
            slivers: [
              CupertinoSliverRefreshControl(onRefresh: ref.read(onboardingProvider.notifier).reload),
              SliverPadding(
                padding: const EdgeInsets.fromLTRB(18, 12, 18, ccDockRoom),
                sliver: SliverList.list(
                  children: [
                    Row(
                      children: [
                        Expanded(
                          child: Text(l.obFirstUse, style: TextStyle(fontSize: 14, color: c.text2)),
                        ),
                        GestureDetector(
                          behavior: HitTestBehavior.opaque,
                          onTap: () => unawaited(_later()),
                          child: Text(l.mObLater, style: TextStyle(fontSize: 14, color: c.text2)),
                        ),
                      ],
                    ),
                    const SizedBox(height: 6),
                    Text(
                      l.obTitle,
                      style: TextStyle(fontSize: 28, fontWeight: FontWeight.w800, color: c.text),
                    ),
                    const SizedBox(height: 8),
                    Text(l.obSubtitle, style: TextStyle(fontSize: 14, color: c.text2, height: 1.55)),
                    const SizedBox(height: 16),
                    Row(
                      children: [
                        Expanded(
                          child: Text(l.obProgress(cur + 1), style: TextStyle(fontSize: 13, color: c.text2)),
                        ),
                        Text(l.obProgressDone(doneN), style: TextStyle(fontSize: 13, color: c.text2)),
                      ],
                    ),
                    const SizedBox(height: 8),
                    ClipRRect(
                      borderRadius: BorderRadius.circular(2),
                      child: Stack(
                        children: [
                          Container(height: 4, color: c.fill),
                          FractionallySizedBox(
                            widthFactor: (cur + .5) / 4,
                            child: Container(
                              height: 4,
                              decoration: BoxDecoration(gradient: LinearGradient(colors: [c.blue, c.purple])),
                            ),
                          ),
                        ],
                      ),
                    ),
                    if (s.hasError && !s.isLoading)
                      ObBox(
                        obFailText(l, s.error!),
                        link: (l.rsRetry, () => unawaited(ref.read(onboardingProvider.notifier).reload())),
                      ),
                    const SizedBox(height: 14),
                    CcGroup(
                      rows: [
                        for (var i = 0; i < 4; i++)
                          _StepRow(
                            n: i + 1,
                            name: names[i],
                            desc: v == null
                                ? descs[i]
                                : switch (i) {
                                    0 when v.code.isNotEmpty => v.code.map((x) => x.name).join(' · '),
                                    // the generated method takes them by name order: ro, rw
                                    1 when v.repos.isNotEmpty => l.obS2Summary(
                                      v.repos.where((r) => r.accessMode == RepoRowAccessMode.readOnly).length,
                                      v.repos.where((r) => r.accessMode == RepoRowAccessMode.readWrite).length,
                                    ),
                                    _ => descs[i],
                                  },
                            done: v?.done[i] ?? false,
                            current: i == cur,
                            // each step works on what the one before it set up (the PC reaches it only through that);
                            // AI 体检 has nothing to check without a repository
                            onTap: i < 2 || (v?.done[1] ?? false) ? () => open(i) : null,
                          ),
                      ],
                    ),
                    const SizedBox(height: 14),
                    Container(
                      padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 12),
                      decoration: BoxDecoration(
                        color: tint(c.purple, .10),
                        borderRadius: BorderRadius.circular(CcSize.mGroupR),
                        border: Border.all(color: tint(c.purple, .22)),
                      ),
                      child: Column(
                        crossAxisAlignment: CrossAxisAlignment.start,
                        children: [
                          Row(
                            children: [
                              Icon(CupertinoIcons.sparkles, size: 14, color: c.purple),
                              const SizedBox(width: 6),
                              Text(
                                l.mObBuiltin,
                                style: TextStyle(fontSize: 13, fontWeight: FontWeight.w700, color: c.text),
                              ),
                            ],
                          ),
                          const SizedBox(height: 4),
                          Text(l.mObBuiltinBody, style: TextStyle(fontSize: 12, color: c.text2, height: 1.55)),
                        ],
                      ),
                    ),
                  ],
                ),
              ),
            ],
          ),
          Positioned(
            left: 0,
            right: 0,
            bottom: 0,
            child: CcDock(
              child: CcPrimaryButton(
                trailing: CupertinoIcons.chevron_right,
                label: l.mObContinue(names[cur.clamp(0, 3)]),
                // nothing read yet: which step comes next is not known
                onPressed: v == null ? null : () => open(cur.clamp(0, 3)),
              ),
            ),
          ),
        ],
      ),
    );
  }
}

class _StepRow extends StatelessWidget {
  const _StepRow({
    required this.n,
    required this.name,
    required this.desc,
    required this.done,
    required this.current,
    this.onTap,
  });
  final int n;
  final String name;
  final String desc;
  final bool done;
  final bool current;

  /// null: not reached yet, no chevron (定稿图 step 4 before the steps it checks)
  final VoidCallback? onTap;

  @override
  Widget build(BuildContext context) {
    final c = context.cc;
    return GestureDetector(
      behavior: HitTestBehavior.opaque,
      onTap: onTap,
      child: Padding(
        padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 12),
        child: Row(
          children: [
            Container(
              width: 30,
              height: 30,
              alignment: Alignment.center,
              decoration: BoxDecoration(
                color: done
                    ? c.btnOkBg
                    : current
                    ? c.btnPriBg
                    : null,
                shape: BoxShape.circle,
                border: done || current ? null : Border.all(color: c.text3, width: 1.5),
              ),
              child: done
                  ? const Icon(CupertinoIcons.checkmark_alt, size: 17, color: Color(0xFFFFFFFF))
                  : Text(
                      '$n',
                      style: TextStyle(
                        fontSize: 13,
                        fontWeight: FontWeight.w700,
                        color: current ? const Color(0xFFFFFFFF) : c.text2,
                      ),
                    ),
            ),
            const SizedBox(width: 12),
            Expanded(
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Text(
                    name,
                    style: TextStyle(fontSize: 16, fontWeight: FontWeight.w700, color: current ? c.inkBlue : c.text),
                  ),
                  const SizedBox(height: 2),
                  Text(
                    desc,
                    maxLines: 1,
                    overflow: TextOverflow.ellipsis,
                    style: TextStyle(fontSize: 13, color: c.text3),
                  ),
                ],
              ),
            ),
            if (onTap != null) Icon(CupertinoIcons.chevron_right, size: 15, color: c.text3),
          ],
        ),
      ),
    );
  }
}

enum _Mark { ok, warn, off, run }

/// 第 4 步 · AI 体检并开工 (screen 4).
class HealthCheckPage extends ConsumerWidget {
  const HealthCheckPage({super.key});

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final l = L.of(context);
    final c = context.cc;
    final h = ref.watch(healthCheckProvider);
    final facts = h.res?.facts;
    final running = h.running;
    final builds = h.nodes('trial_build');
    final buildFailed = builds.where((n) => n.status == 'failed').firstOrNull;
    final loginFailed = h.nodes('env_login').where((n) => n.status == 'failed').firstOrNull;
    final flowFailed = h.flows.values.where((f) => f.status == 'failed').firstOrNull;
    final conns = facts?.connectors ?? const <Connectors>[];
    final rw = facts?.repos.readWrite ?? 0;
    // nothing to run is not a pass (PC `onboarding.tsx` `missing`)
    final missing = running || facts == null
        ? null
        : conns.isEmpty
        ? l.obS4MissingConnectors
        : rw == 0
        ? l.obS4MissingRw
        : null;
    final failure = h.error == null
        ? (missing ??
              buildFailed?.error ??
              loginFailed?.error ??
              (flowFailed == null
                  ? null
                  : (flowFailed.nodes.where((n) => n.error != null).firstOrNull?.error ?? l.obS4BigBad)))
        : (h.error!.offline || h.error!.message.isEmpty ? l.mLoginServerDown : h.error!.message);
    final state = failure != null
        ? _Mark.warn
        : running
        ? _Mark.run
        : _Mark.ok;
    final total = builds.fold<int>(0, (s, n) {
      final b = (n.output is Map ? (n.output as Map)['builds'] : null);
      return s + (b is List ? b.fold<int>(0, (x, y) => x + ((y is Map ? y['ms'] : 0) as num? ?? 0).toInt()) : 0);
    });
    String secs(int ms) => l.obTime(ms ~/ 60000, (ms ~/ 1000) % 60);
    final connOk = conns.isNotEmpty && conns.every((x) => x.enabled);
    final ro = facts?.repos.readOnly ?? 0;
    final notProbed = facts?.repos.notProbed ?? const <String>[];
    final envs = facts?.environments ?? const <Environments2>[];
    final accounts = envs.fold<int>(0, (s, e) => s + e.accounts);
    final rows = <(_Mark, String, String)>[
      (
        connOk ? _Mark.ok : _Mark.warn,
        l.obS4CConnectors(conns.map((x) => x.name).join(l.obListSep)),
        connOk
            ? l.obS4CConnectorsOk
            : conns.isEmpty
            ? l.obS4CConnectorsNone
            : l.obS4CConnectorsBad,
      ),
      (
        rw == 0
            ? _Mark.off
            : buildFailed != null
            ? _Mark.warn
            : running
            ? _Mark.run
            : _Mark.ok,
        l.obS4CRw(rw),
        rw == 0
            ? l.obS4CRwNone
            : buildFailed != null
            ? l.obS4CRwFailed
            : running
            ? l.obS4CRwRunning
            : secs(total),
      ),
      (ro > 0 ? _Mark.ok : _Mark.off, l.obS4CRo(ro), l.obS4CRoSide),
      (
        notProbed.isEmpty ? _Mark.ok : _Mark.warn,
        l.obS4CProbe,
        notProbed.isEmpty ? l.obS4CProbeOk : l.obS4CProbeBad(notProbed.length),
      ),
      if (envs.isEmpty)
        (_Mark.off, l.obS4CEnvsNoneText, l.obS4CEnvsNone)
      else if (accounts == 0)
        (_Mark.off, l.obS4CEnvsNoAccounts(envs.length), l.obS4CEnvsNone)
      else if (running)
        (_Mark.run, l.obS4CEnvsTrying(accounts, envs.length), l.obS4CRwRunning)
      else
        (
          loginFailed == null ? _Mark.ok : _Mark.warn,
          l.obS4CEnvsDone(loginFailed == null ? accounts : 0, envs.length),
          envs.map((e) => obTier(l, e.tier)).toSet().join(' / '),
        ),
      (_Mark.off, l.obS4CPlugins, l.obS4CPluginsSide),
    ];
    return CcPushedPage(
      child: Stack(
        children: [
          Column(
            children: [
              CcNavBar(
                back: l.mObSteps,
                title: '',
                trailing: Text('4 / 4', style: TextStyle(fontSize: 14, color: c.text3)),
              ),
              Expanded(
                child: ListView(
                  padding: const EdgeInsets.fromLTRB(16, 0, 16, ccDockRoom),
                  children: [
                    Text(
                      l.obS4Eyebrow,
                      style: TextStyle(fontSize: 13, fontWeight: FontWeight.w700, color: c.inkBlue),
                    ),
                    const SizedBox(height: 10),
                    Container(
                      padding: const EdgeInsets.all(14),
                      decoration: BoxDecoration(
                        color: tint(
                          state == _Mark.ok
                              ? c.green
                              : state == _Mark.warn
                              ? c.orange
                              : c.blue,
                          .12,
                        ),
                        borderRadius: BorderRadius.circular(CcSize.mGroupR),
                        border: Border.all(
                          color: tint(
                            state == _Mark.ok
                                ? c.green
                                : state == _Mark.warn
                                ? c.orange
                                : c.blue,
                            .30,
                          ),
                        ),
                      ),
                      child: Row(
                        children: [
                          _MarkIcon(state, size: 40),
                          const SizedBox(width: 12),
                          Expanded(
                            child: Column(
                              crossAxisAlignment: CrossAxisAlignment.start,
                              children: [
                                Text(
                                  state == _Mark.ok
                                      ? l.mObReady
                                      : state == _Mark.warn
                                      ? l.obS4BigBad
                                      : l.obS4BigRun,
                                  style: TextStyle(fontSize: 18, fontWeight: FontWeight.w700, color: c.text),
                                ),
                                const SizedBox(height: 3),
                                Text(
                                  failure ??
                                      (state == _Mark.ok && h.elapsed != null
                                          ? l.obS4BigOkSub(h.elapsed!.inMinutes, h.elapsed!.inSeconds % 60)
                                          : l.obS4BigRunSub(h.res?.flows.length ?? 0)),
                                  style: TextStyle(fontSize: 13, color: c.text2, height: 1.45),
                                ),
                              ],
                            ),
                          ),
                        ],
                      ),
                    ),
                    const SizedBox(height: 12),
                    if (h.res != null)
                      CcCard(
                        children: [
                          for (final (m, text, side) in rows)
                            Padding(
                              padding: const EdgeInsets.symmetric(vertical: 11),
                              child: Row(
                                children: [
                                  _MarkIcon(m, size: 22),
                                  const SizedBox(width: 10),
                                  Expanded(
                                    child: Text(text, style: TextStyle(fontSize: 14, color: c.text)),
                                  ),
                                  const SizedBox(width: 8),
                                  Text(
                                    side,
                                    style: TextStyle(fontSize: 12, color: m == _Mark.warn ? c.inkOrange : c.text3),
                                  ),
                                ],
                              ),
                            ),
                        ],
                      ),
                    const SizedBox(height: 10),
                    Text(l.obS4AfterBody, style: TextStyle(fontSize: 12, color: c.text3, height: 1.55)),
                  ],
                ),
              ),
            ],
          ),
          Positioned(
            left: 0,
            right: 0,
            bottom: 0,
            child: CcDock(
              child: CcPrimaryButton(
                label: l.obS4Start,
                onPressed: running
                    ? null
                    : () async {
                        await leaveOnboardingForLater(ref.read(authProvider).workspaceId!);
                        if (context.mounted) Navigator.of(context).popUntil((r) => r.isFirst);
                      },
              ),
            ),
          ),
        ],
      ),
    );
  }
}

class _MarkIcon extends StatelessWidget {
  const _MarkIcon(this.m, {required this.size});
  final _Mark m;
  final double size;

  @override
  Widget build(BuildContext context) {
    final c = context.cc;
    if (m == _Mark.run) return SizedBox(width: size, height: size, child: const CupertinoActivityIndicator());
    final (bg, icon) = switch (m) {
      _Mark.ok => (c.btnOkBg, CupertinoIcons.checkmark_alt),
      _Mark.warn => (c.btnWarnBg, CupertinoIcons.exclamationmark),
      _ => (c.fill, CupertinoIcons.minus),
    };
    return Container(
      width: size,
      height: size,
      decoration: BoxDecoration(color: bg, shape: BoxShape.circle),
      child: Icon(icon, size: size * .6, color: m == _Mark.off ? c.text3 : const Color(0xFFFFFFFF)),
    );
  }
}
