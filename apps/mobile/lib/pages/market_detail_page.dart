// 插件详情 (定稿图 `移动端-插件市场-按来源` screen 2, `移动端-插件状态与部署说明` screen 2): the plugin's name and
// where it comes from; that a newer version is out or what it newly asks for waits for approval (both done on the
// computer, 02 手机端和 PC 端的一致口径); that its data goes to the author's servers, with its deploy notes; 谁能用上
// (screen 3 of `移动端-插件推荐发布与安装策略`); what is filled after installing, what it can do, and its source.
// Installing is the sheet of screen 3: whose service, what the workspace fills, 谁能用上 — as the computer's install
// drawer (packages/workbench-ui/src/plugin-install.tsx). The deploy notes are screen 3 of `移动端-插件状态与部署说明`.
// A service the workspace's executor runs (M3t, 定稿图 `移动端-插件跑在执行器上`): picked with its start-up values when
// installing, and how it is doing on the detail page; changing those values or the executor is done on the computer.

import 'package:cupertino_ui/cupertino_ui.dart' hide Visibility;
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../api/export.dart';
import '../core/e2e.dart';
import '../core/market.dart';
import '../core/session.dart' show ApiFailure, apiProvider, authProvider;
import '../core/theme.dart';
import '../gen/tokens.dart';
import '../l10n/app_localizations.dart';
import '../ui/page_parts.dart';
import '../ui/tab_bar.dart';
import '../ui/widgets.dart';
import 'install_policy_page.dart';
import 'market_page.dart' show sourceTag;

String failText(Object e, L l) {
  final f = ApiFailure.from(e);
  if (f.offline) return l.mLoginServerDown;
  return f.message.isNotEmpty ? f.message : l.mMkFailed;
}

class MarketDetailPage extends ConsumerStatefulWidget {
  const MarketDetailPage({super.key, required this.id, this.installNow = false});
  final String id;

  /// opened from a row's 安装: the install sheet comes up at once
  final bool installNow;

  @override
  ConsumerState<MarketDetailPage> createState() => _MarketDetailPageState();
}

class _MarketDetailPageState extends ConsumerState<MarketDetailPage> {
  var _busy = false;
  String? _error;

  @override
  void initState() {
    super.initState();
    if (widget.installNow) WidgetsBinding.instance.addPostFrameCallback((_) => _install());
  }

  Future<void> _install() async {
    final ModuleRow m;
    try {
      m = await ref.read(marketRowProvider(widget.id).future);
    } on Object {
      return; // the page says so
    }
    if (!mounted) return;
    showCupertinoModalPopup<void>(
      context: context,
      builder: (_) => InstallSheet(m: m),
    );
  }

  Future<void> _mine(ModuleRow m, bool on) async {
    setState(() {
      _busy = true;
      _error = null;
    });
    try {
      await ref.read(marketRowProvider(widget.id).notifier).selfInstall(on);
    } on Object catch (e) {
      if (mounted) setState(() => _error = failText(e, L.of(context)));
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final l = L.of(context);
    final c = context.cc;
    final row = ref.watch(marketRowProvider(widget.id));
    final m = row.value;
    final audience = ref.watch(audienceProvider).value;
    if (m == null) {
      return CcPushedPage(
        child: Column(
          children: [
            CcNavBar(back: l.mkTitle, title: l.mMkDetail),
            Expanded(
              child: Center(
                child: row.hasError
                    ? Column(
                        mainAxisSize: MainAxisSize.min,
                        children: [
                          Text(failText(row.error!, l), style: TextStyle(color: c.text2, fontSize: 15)),
                          CupertinoButton(
                            onPressed: () => ref.invalidate(marketRowProvider(widget.id)),
                            child: Text(l.mkPageRetry, style: TextStyle(color: c.inkBlue)),
                          ),
                        ],
                      )
                    : const CupertinoActivityIndicator(),
              ),
            ),
          ],
        ),
      );
    }
    final s = m.service;
    // data goes through the author's servers only when their service is used
    final warn = s != null && s.hosted && s.runBy != ModuleServiceRunBy.self && s.runBy != ModuleServiceRunBy.executor;
    final canInstall = !isInstalled(m) && m.manage.allowed;
    final policy = m.installPolicy;
    final self = policy?.mode == InstallPolicyMode.self;
    final wait = waitingOf(m);
    final fields = fieldsOf(m);
    final caps = capsOf(m);
    final visibility = switch (m.package?.visibility) {
      Visibility.self => l.pubLevelSelf,
      Visibility.people => l.pubLevelPeople,
      Visibility.workspace => l.pubLevelWorkspace,
      Visibility.public => l.pubLevelPublic,
      _ => null,
    };
    final exec = executorOf(m);
    // 数据加密 on and it needs a secret but doesn't run on an executor: not called (encryption.plugin_paused)
    final paused =
        ref.watch(sealedProvider) &&
        (ref.watch(encryptionProvider).value?.pausedPlugins.any((x) => x.moduleId == m.id) ?? false);
    final runsOn = s == null || exec != null
        ? null
        : isInstalled(m)
        ? (s.runBy == ModuleServiceRunBy.self ? l.mkSrcRunSelf : l.mkSrcRunAuthor)
        : (s.hosted ? l.mkSrcRunAuthor : l.mkSrcRunDeploy);
    return CcPushedPage(
      child: Stack(
        children: [
          Column(
            children: [
              CcNavBar(back: l.mkTitle, title: l.mMkDetail),
              Expanded(
                child: ListView(
                  padding: EdgeInsets.fromLTRB(16, 4, 16, canInstall ? ccDockRoom + 20 : 40),
                  children: [
                    Row(
                      crossAxisAlignment: CrossAxisAlignment.start,
                      children: [
                        CcPluginMark(moduleId: m.id, name: m.name, svg: m.icon, size: 52),
                        const SizedBox(width: 12),
                        Expanded(
                          child: Column(
                            crossAxisAlignment: CrossAxisAlignment.start,
                            children: [
                              Text(
                                m.name,
                                maxLines: 1,
                                overflow: TextOverflow.ellipsis,
                                style: TextStyle(fontSize: 18, fontWeight: FontWeight.w700, color: c.text),
                              ),
                              const SizedBox(height: 5),
                              Wrap(
                                spacing: 6,
                                runSpacing: 4,
                                crossAxisAlignment: WrapCrossAlignment.center,
                                children: [
                                  ?sourceTag(m, l),
                                  CcTag('v${m.installedVersion ?? m.version}'),
                                  if (m.undeclared) CcTag(l.mkBadgeUndeclared, tone: CcTagTone.orange),
                                  Text(
                                    _stateText(m, l),
                                    style: TextStyle(
                                      fontSize: 12,
                                      color: m.state == ModuleRowState.enabled ? c.inkGreen : c.text3,
                                    ),
                                  ),
                                ],
                              ),
                            ],
                          ),
                        ),
                      ],
                    ),
                    if (isInstalled(m) && m.upgradable && (m.review?.isEmpty ?? true))
                      CcNotice(
                        blue: true,
                        icon: CupertinoIcons.arrow_down_to_line,
                        title: l.mMkUpgradeTitle(m.version),
                        sub: l.mMkUpgradeSub,
                      ),
                    if (m.review?.isNotEmpty ?? false)
                      CcNotice(
                        blue: true,
                        icon: CupertinoIcons.arrow_2_circlepath,
                        title: l.mMkReviewTitle(m.version),
                        sub: l.mMkReviewSub(m.review!.length, m.installedVersion ?? ''),
                      ),
                    if (wait.scopes + wait.keys > 0)
                      CcNotice(
                        icon: CupertinoIcons.shield,
                        title: l.mMkWaitTitle(wait.scopes + wait.keys),
                        sub: l.mMkWaitSub(
                          [
                            if (wait.scopes > 0) l.mMkWaitScopes(wait.scopes),
                            if (wait.keys > 0) l.mMkWaitKeys(wait.keys),
                          ].join(l.obListSep),
                        ),
                      ),
                    if (paused)
                      CcNotice(
                        icon: CupertinoIcons.exclamationmark_triangle,
                        title: l.mE2ePaused,
                        sub: l.mE2ePausedSub,
                      ),
                    if (warn && !paused)
                      CcNotice(
                        icon: CupertinoIcons.exclamationmark_triangle,
                        title: l.mkSvcWarn,
                        sub: s.deploy != null ? l.mkSvcWarnSub : l.mkSvcWarnSubOnly,
                        link: s.deploy != null ? (l.mkSvcNotes, () => showDeploy(context, m.name, s.deploy!)) : null,
                      ),
                    // what to do about it is the computer's (定稿图 `移动端-插件跑在执行器上` screen 3)
                    if (exec != null)
                      switch (exec.state) {
                        ModuleServiceExecutorState.offline => CcNotice(
                          icon: CupertinoIcons.desktopcomputer,
                          title: l.mMkExecOffline(exec.name),
                          sub: l.mMkExecOfflineSub,
                        ),
                        ModuleServiceExecutorState.failed => CcNotice(
                          red: true,
                          icon: CupertinoIcons.exclamationmark_triangle,
                          title: l.mkExecFailed,
                          sub: l.mMkExecFailedSub(exec.name),
                        ),
                        ModuleServiceExecutorState.starting => CcNotice(
                          blue: true,
                          icon: CupertinoIcons.clock,
                          title: l.mkExecStarting,
                          sub: l.mkExecStartingSub(exec.name),
                        ),
                        _ => const SizedBox.shrink(),
                      },
                    if (exec != null) ...[
                      CcSection(l.mkSrcRun),
                      CcCard(
                        children: [
                          _Pair(name: l.mMkSrcExecutor, value: exec.name),
                          _Pair(
                            name: l.mkSrcState,
                            value: switch (exec.state) {
                              ModuleServiceExecutorState.failed => l.mkSrcStateFailed,
                              ModuleServiceExecutorState.offline => l.mkSrcStateOffline,
                              ModuleServiceExecutorState.starting => l.mkSrcStateStarting,
                              _ => l.mkSrcStateRunning,
                            },
                          ),
                          if (exec.lastSeenAt != null) _Pair(name: l.mMkSrcSeen, value: seenAt(exec.lastSeenAt!, l)),
                        ],
                      ),
                    ],
                    if (isInstalled(m) && policy != null) ...[
                      CcSection(l.mkPolicyTitle),
                      CcCard(
                        children: [
                          _Kv(
                            title: policyLine(policy, audience, l),
                            onTap: m.manage.allowed
                                ? () =>
                                      Navigator.of(context)
                                          .push(CupertinoPageRoute<void>(builder: (_) => InstallPolicyPage(id: m.id)))
                                : null,
                          ),
                          _Kv(
                            title: switch (m.forMe) {
                              ModuleRowForMe.valueOn => l.mkPolicyForMeOn,
                              ModuleRowForMe.available => l.mkPolicyForMeAvailable,
                              _ => l.mkPolicyForMeOff,
                            },
                            tone: m.forMe == ModuleRowForMe.valueOn ? c.inkGreen : c.text3,
                            action: self && m.forMe == ModuleRowForMe.available
                                ? (l.mkPolicyMineOn, () => _mine(m, true))
                                : self && m.forMe == ModuleRowForMe.valueOn
                                ? (l.mkPolicyMineOff, () => _mine(m, false))
                                : null,
                            busy: _busy,
                          ),
                        ],
                      ),
                      if (_error != null) CcErrorText(_error!),
                    ],
                    if (fields.isNotEmpty) ...[
                      CcSection(l.mkCfgTitle),
                      CcCard(
                        children: [
                          for (final f in fields)
                            _Pair(
                              name: f.title,
                              tag: f.secret ? CcTag(l.mkCfgSecret, icon: CupertinoIcons.lock) : null,
                              value: switch (f.scope) {
                                'user' => l.mMkCfgMine,
                                'project' => l.mMkCfgProject,
                                _ => l.mkInstOurs,
                              },
                            ),
                        ],
                      ),
                    ],
                    if (caps.isNotEmpty) ...[
                      CcSection(l.mMkCaps, note: l.mMkCapsSub),
                      CcCard(
                        children: [
                          for (final x in caps)
                            _Pair(
                              name: x.title ?? x.name,
                              sub: x.description,
                              trailing: (x.readOnly ?? false)
                                  ? CcTag(l.ownMcpRead, tone: CcTagTone.green)
                                  : CcTag(l.mkCapsWrite, tone: CcTagTone.orange),
                            ),
                        ],
                      ),
                    ],
                    CcSection(l.mkSrcTitle),
                    CcCard(
                      children: [
                        if (visibility != null) _Pair(name: l.pubWho, value: visibility),
                        _Pair(name: l.mkGroupOfficial, value: m.official ? l.mkSrcYes : l.mkSrcNo),
                        if (runsOn != null) _Pair(name: l.mkSrcRun, value: runsOn),
                      ],
                    ),
                  ],
                ),
              ),
            ],
          ),
          if (canInstall)
            Positioned(
              left: 0,
              right: 0,
              bottom: 0,
              child: CcDock(
                note: l.mMkInstallFoot,
                child: CcPrimaryButton(
                  icon: CupertinoIcons.arrow_down_to_line,
                  label: m.state == ModuleRowState.uninstalled ? l.mkReinstall : l.mMkInstallHere,
                  onPressed: _install,
                ),
              ),
            ),
        ],
      ),
    );
  }
}

String _stateText(ModuleRow m, L l) => switch (m.state) {
  ModuleRowState.enabled => l.mkStateEnabled,
  ModuleRowState.disabled => l.mkStateDisabled,
  ModuleRowState.uninstalled => l.mkStateUninstalled,
  _ => l.mkStateNotInstalled,
};

/// `.minfo` (blue) or `.mwarn` (orange): a notice over the page, with a link at the end of its words.
/// `.mkv` with a name and what it holds: a tag after the name, a line under it, a tag at the right.
class _Pair extends StatelessWidget {
  const _Pair({
    required this.name,
    this.value,
    this.tag,
    this.sub,
    this.trailing,
    this.mono = false,
    this.wrap = false,
  });
  final String name;

  /// the name is a key to type in (an environment variable)
  final bool mono;

  /// the line under the name wraps instead of being cut
  final bool wrap;
  final String? value;
  final Widget? tag;
  final String? sub;
  final Widget? trailing;

  @override
  Widget build(BuildContext context) {
    final c = context.cc;
    return ConstrainedBox(
      constraints: const BoxConstraints(minHeight: CcSize.mRowH),
      child: Padding(
        padding: const EdgeInsets.symmetric(vertical: 8),
        child: Row(
          children: [
            Expanded(
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                mainAxisSize: MainAxisSize.min,
                children: [
                  Row(
                    children: [
                      Flexible(
                        child: Text(
                          name,
                          style: TextStyle(
                            fontSize: mono ? 12 : 13,
                            fontWeight: FontWeight.w600,
                            fontFamily: mono ? 'Menlo' : null,
                            color: c.text,
                          ),
                        ),
                      ),
                      if (tag != null) ...[const SizedBox(width: 6), tag!],
                    ],
                  ),
                  if (sub != null && sub!.isNotEmpty) ...[
                    const SizedBox(height: 1),
                    Text(
                      sub!,
                      maxLines: wrap ? null : 1,
                      overflow: wrap ? null : TextOverflow.ellipsis,
                      style: TextStyle(fontSize: 11, color: c.text3),
                    ),
                  ],
                ],
              ),
            ),
            if (value != null) ...[
              const SizedBox(width: 10),
              Text(value!, style: TextStyle(fontSize: 12, color: c.text3)),
            ],
            if (trailing != null) ...[const SizedBox(width: 10), trailing!],
          ],
        ),
      ),
    );
  }
}

/// `.mkv`: one line of a card, with a chevron when it opens something or a small button at its right.
class _Kv extends StatelessWidget {
  const _Kv({required this.title, this.onTap, this.tone, this.action, this.busy = false});
  final String title;
  final VoidCallback? onTap;
  final Color? tone;
  final (String, VoidCallback)? action;
  final bool busy;

  @override
  Widget build(BuildContext context) {
    final c = context.cc;
    return GestureDetector(
      behavior: HitTestBehavior.opaque,
      onTap: onTap,
      child: ConstrainedBox(
        constraints: const BoxConstraints(minHeight: CcSize.mRowH),
        child: Row(
          children: [
            Expanded(
              child: Text(
                title,
                style: TextStyle(fontSize: 13, fontWeight: FontWeight.w600, color: tone ?? c.text),
              ),
            ),
            if (action != null)
              GestureDetector(
                behavior: HitTestBehavior.opaque,
                onTap: busy ? null : action!.$2,
                child: SizedBox(
                  height: CcSize.mTouch,
                  child: Center(
                    child: Container(
                      height: 30,
                      padding: const EdgeInsets.symmetric(horizontal: 13),
                      alignment: Alignment.center,
                      decoration: BoxDecoration(color: tint(c.blue, .13), borderRadius: BorderRadius.circular(15)),
                      child: Text(
                        action!.$1,
                        style: TextStyle(fontSize: 13, fontWeight: FontWeight.w700, color: c.inkBlue),
                      ),
                    ),
                  ),
                ),
              ),
            if (onTap != null) Icon(CupertinoIcons.chevron_right, size: 15, color: c.text3),
          ],
        ),
      ),
    );
  }
}

/// 安装「X」 (screen 3 of `移动端-插件市场-按来源`): whose service, what the workspace fills, who fills the rest,
/// 谁能用上, what it asks for. The Host API scopes it asks for are all approved, as the computer's drawer starts.
class InstallSheet extends ConsumerStatefulWidget {
  const InstallSheet({super.key, required this.m});
  final ModuleRow m;

  @override
  ConsumerState<InstallSheet> createState() => _InstallSheetState();
}

class _InstallSheetState extends ConsumerState<InstallSheet> {
  late final _fields = fieldsOf(widget.m);
  late final _ours = _fields.where((f) => f.scope == 'workspace').toList();
  late final _theirs = _fields.where((f) => f.scope == 'user').toList();

  /// secrets whose handing to the service the admin agrees to one by one — done on the computer (06 §12.7 第 7 条)
  late final _consent = _fields.where((f) => f.secret && f.purpose.isNotEmpty).toList();
  late final _text = {for (final f in _ours) f.key: TextEditingController()};
  final _url = TextEditingController();
  final _flags = <String, bool>{};
  late var _policy = widget.m.installPolicy ?? everybody;
  late var _runBy = widget.m.service != null && !widget.m.service!.hosted ? 'self' : 'author';

  /// 数据加密 on and it needs secrets: only 跑在我们的执行器上 can be picked
  bool get _only => executorOnly(widget.m, ref.read(sealedProvider));

  /// what the service is started with on an executor: every name the deploy notes list
  late final _env = {for (final e in widget.m.service?.deploy?.env ?? const <Env>[]) e.name: TextEditingController()};
  String? _runner;

  /// 服务要连外面的: the addresses added here to the author's hosts (AC4d-3c)
  final _hosts = <String>[];
  var _busy = false;
  String? _error;

  @override
  void dispose() {
    for (final t in [..._text.values, ..._env.values]) {
      t.dispose();
    }
    _url.dispose();
    super.dispose();
  }

  /// the executor picked, else a connected one, as the computer's drawer starts
  String? _picked(List<ModuleExecutor>? list) =>
      _runner ?? (list?.where((r) => r.online).firstOrNull ?? list?.firstOrNull)?.id;

  Object? _value(SettingField f) {
    if (f.type == 'boolean') return _flags[f.key] ?? false;
    final t = _text[f.key]!.text.trim();
    return f.type == 'number' && t.isNotEmpty ? num.tryParse(t) : t;
  }

  Future<void> _submit() async {
    final l = L.of(context);
    final m = widget.m;
    final missing = [
      for (final f in _ours)
        if (f.required && !settingFilled(_value(f))) f.title,
    ];
    if (missing.isNotEmpty) return setState(() => _error = l.mkInstMissing(missing.join(l.obListSep)));
    if (m.service != null && _only && _runBy != 'executor') return setState(() => _error = l.e2eSvcNote);
    if (m.service != null && _runBy == 'self' && _url.text.trim().isEmpty) {
      return setState(() => _error = l.mkSvcUrlMissing);
    }
    final exec = m.service != null && _runBy == 'executor';
    final runner = exec ? _picked(ref.read(moduleExecutorsProvider).value) : null;
    if (exec) {
      if (runner == null) return setState(() => _error = l.mkSvcExecMissing);
      final blank = [
        for (final e in _env.entries)
          if (e.value.text.trim().isEmpty) e.key,
      ];
      if (blank.isNotEmpty) return setState(() => _error = l.mkSvcEnvMissing(blank.join(l.obListSep)));
    }
    final filled = {
      for (final f in _ours)
        if (settingFilled(_value(f))) f.key: _value(f),
    };
    setState(() {
      _busy = true;
      _error = null;
    });
    try {
      final ws = ref.read(authProvider).workspaceId!;
      final env = exec ? {for (final e in _env.entries) e.key: e.value.text} : null;
      // 数据加密: the secrets are sealed on this phone, the deploy environment to the workspace key
      final key = await sealingKey(ref.read(apiProvider), ws);
      final settings = key == null
          ? filled
          : await sealedSettings(key, ws, m.id, filled, {
              for (final f in _ours)
                if (f.secret) f.key,
            });
      await ref
          .read(marketRowProvider(m.id).notifier)
          .install(
            InstallModuleRequest(
              hostScopes: [for (final x in m.hostScopes) x.scope],
              policy: _policy,
              settings: settings.isEmpty ? null : settings,
              runBy: m.service == null ? null : InstallModuleRequestRunBy.fromJson(_runBy),
              serviceUrl: m.service != null && _runBy == 'self' ? _url.text.trim() : null,
              runnerId: runner,
              deployEnv: key == null ? env : null,
              deployHosts: exec && _hosts.isNotEmpty ? _hosts : null,
              sealedDeployEnv: key != null && env != null ? await sealedDeployEnv(key, ws, m.id, env) : null,
            ),
          );
      if (mounted) Navigator.of(context).pop();
    } on Object catch (e) {
      if (mounted) setState(() => _error = failText(e, l));
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  /// 加一个: host or host:port, as the executor's egress takes them (packages/workbench-ui/src/plugin-install.tsx)
  Future<void> _addHost() async {
    final l = L.of(context);
    final text = TextEditingController();
    final re = RegExp(r'^[a-z0-9]([a-z0-9.-]*[a-z0-9])?(:[0-9]{1,5})?$');
    final author = widget.m.service?.deploy?.hosts ?? const <String>[];
    var bad = false;
    final typed = await showCupertinoDialog<String>(
      context: context,
      barrierDismissible: true,
      builder: (ctx) => StatefulBuilder(
        builder: (ctx, set) => CupertinoAlertDialog(
          title: Text(l.mkSvcHostsAdd),
          content: Padding(
            padding: const EdgeInsets.only(top: 10),
            child: Column(
              children: [
                CupertinoTextField(
                  controller: text,
                  autofocus: true,
                  placeholder: l.mkSvcHostsPh,
                  autocorrect: false,
                  keyboardType: TextInputType.url,
                  style: const TextStyle(fontSize: 14),
                ),
                if (bad) ...[
                  const SizedBox(height: 6),
                  Text(l.mMkHostsBad, style: TextStyle(fontSize: 12, color: ctx.cc.inkRed)),
                ],
              ],
            ),
          ),
          actions: [
            CupertinoDialogAction(onPressed: () => Navigator.of(ctx).pop(), child: Text(l.plActionCancel)),
            CupertinoDialogAction(
              isDefaultAction: true,
              onPressed: () {
                final h = text.text
                    .trim()
                    .toLowerCase()
                    .replaceFirst(RegExp(r'^https?://'), '')
                    .replaceFirst(RegExp(r'/.*$'), '');
                if (!re.hasMatch(h)) return set(() => bad = true);
                Navigator.of(ctx).pop(h);
              },
              child: Text(l.mMkHostsAdd),
            ),
          ],
        ),
      ),
    );
    text.dispose();
    if (typed == null || author.contains(typed) || _hosts.contains(typed)) return;
    setState(() => _hosts.add(typed));
  }

  @override
  Widget build(BuildContext context) {
    final l = L.of(context);
    final c = context.cc;
    final m = widget.m;
    final s = m.service;
    final audience = ref.watch(audienceProvider).value;
    final perms = [for (final p in m.permissions) p.name];
    final onExec = s != null && executorDeployable(s.deploy);
    final executors = onExec ? ref.watch(moduleExecutorsProvider) : null;
    final env = s?.deploy?.env ?? const <Env>[];
    final sealed = ref.watch(sealedProvider);
    final only = executorOnly(m, sealed) && onExec;
    // the executor is the only way while it needs secrets and 数据加密 is on
    if (only && _runBy != 'executor') {
      WidgetsBinding.instance.addPostFrameCallback((_) => mounted ? setState(() => _runBy = 'executor') : null);
    }
    Widget off(Widget w) => only ? Opacity(opacity: .55, child: IgnorePointer(child: w)) : w;
    return CcSheet(
      children: [
        Row(
          children: [
            Expanded(
              child: Text(
                l.mkAskInstall(m.name),
                maxLines: 1,
                overflow: TextOverflow.ellipsis,
                style: TextStyle(fontSize: 16, fontWeight: FontWeight.w700, color: c.text),
              ),
            ),
            GestureDetector(
              onTap: () => Navigator.of(context).pop(),
              child: SizedBox(
                height: CcSize.mTouch,
                child: Center(
                  child: Text(l.mkCancel, style: TextStyle(fontSize: 13, color: c.text3)),
                ),
              ),
            ),
          ],
        ),
        if (s != null && (s.hosted || s.deploy != null)) ...[
          _Label(l.mkSvcTitle),
          if (s.hosted)
            off(
              CcOption(
                on: _runBy == 'author',
                title: l.mkSvcAuthor,
                sub: only ? l.e2eSvcOff : l.mkSvcAuthorSub,
                onTap: () => setState(() => _runBy = 'author'),
              ),
            ),
          if (s.hosted && s.deploy != null) const SizedBox(height: 8),
          if (s.deploy != null)
            off(
              CcOption(
                on: _runBy == 'self',
                title: l.mkSvcSelf,
                sub: only ? l.e2eSvcOff : l.mkSvcSelfSub,
                onTap: () => setState(() => _runBy = 'self'),
                child: _runBy == 'self' && !only
                    ? Padding(
                        padding: const EdgeInsets.only(top: 8),
                        child: _Field(controller: _url, placeholder: l.mkSvcUrl, mono: true),
                      )
                    : null,
              ),
            ),
          if (onExec) ...[
            const SizedBox(height: 8),
            CcOption(
              on: _runBy == 'executor',
              title: l.mkSvcExecutor,
              sub: only ? l.e2eSvcExecSub : l.mMkExecSub,
              onTap: () => setState(() => _runBy = 'executor'),
              child: _runBy == 'executor'
                  ? Padding(
                      padding: const EdgeInsets.only(top: 8),
                      child: _ExecutorPicker(
                        list: executors?.value,
                        failed: executors?.hasError ?? false,
                        picked: _picked(executors?.value),
                        onPick: (id) => setState(() => _runner = id),
                      ),
                    )
                  : null,
            ),
          ],
          if (only) _Note(icon: CupertinoIcons.lock_shield, text: l.e2eSvcNote, orange: true),
        ],
        if (_runBy == 'executor' && s != null) ...[
          for (final e in env) ...[
            _EnvLabel(e),
            _Field(controller: _env[e.name]!, secret: e.secret ?? false, mono: true),
          ],
          _Label(l.mkSvcHostsTitle),
          Wrap(
            spacing: 6,
            runSpacing: 6,
            children: [
              for (final h in s.deploy?.hosts ?? const <String>[]) CcChip(label: h, icon: CupertinoIcons.lock_fill),
              for (final h in _hosts) CcChip(label: h, on: true, onTap: () => setState(() => _hosts.remove(h))),
              CcChip(label: l.mMkHostsAdd, icon: CupertinoIcons.plus, onTap: _addHost),
            ],
          ),
          _Note(icon: CupertinoIcons.lock, text: env.isNotEmpty ? l.mMkHostsNote : l.mkSvcHostsSub),
        ],
        for (final f in _ours) ...[
          _Label(f.title, required: f.required, note: l.mMkOursSub),
          if (f.type == 'boolean')
            Align(
              alignment: Alignment.centerLeft,
              child: CupertinoSwitch(
                value: _flags[f.key] ?? false,
                activeTrackColor: c.switchOn,
                onChanged: (v) => setState(() => _flags[f.key] = v),
              ),
            )
          else
            _Field(
              controller: _text[f.key]!,
              secret: f.secret,
              number: f.type == 'number',
              choices: f.choices,
              mono: !f.secret,
            ),
          if (f.secret && sealed) const _SealedLine(),
        ],
        if (_theirs.isNotEmpty)
          _Note(
            icon: CupertinoIcons.lock,
            text: l.mkInstTheirs(_theirs.map((f) => f.title).join(l.obListSep)) + l.mkInstTheirsSub,
          ),
        _Label(l.mkPolicyTitle),
        GestureDetector(
          behavior: HitTestBehavior.opaque,
          onTap: () async {
            final v = await Navigator.of(context).push<InstallPolicy>(
              CupertinoPageRoute(
                builder: (_) => InstallPolicyPage(id: m.id, pick: _policy, back: l.mkAskInstall(m.name)),
              ),
            );
            if (v != null) setState(() => _policy = v);
          },
          child: Container(
            height: CcSize.mInputH,
            padding: const EdgeInsets.symmetric(horizontal: 13),
            decoration: BoxDecoration(
              color: c.glass2,
              borderRadius: BorderRadius.circular(CcSize.rLg),
              border: Border.all(color: c.borderCtl),
            ),
            child: Row(
              children: [
                Expanded(
                  child: Text(
                    policyLine(_policy, audience, l),
                    maxLines: 1,
                    overflow: TextOverflow.ellipsis,
                    style: TextStyle(fontSize: 15, fontWeight: FontWeight.w600, color: c.text),
                  ),
                ),
                Icon(CupertinoIcons.chevron_down, size: 14, color: c.text3),
              ],
            ),
          ),
        ),
        if (perms.isNotEmpty)
          Padding(
            padding: const EdgeInsets.fromLTRB(2, 7, 2, 0),
            child: Text(
              l.mMkPermsLine(perms.join(l.obListSep)),
              style: TextStyle(fontSize: 11, color: c.text3, height: 1.5),
            ),
          ),
        if (_consent.isNotEmpty)
          CcNotice(
            icon: CupertinoIcons.lock,
            title: l.mMkSecretsPcTitle,
            sub: l.mMkSecretsPcSub(_consent.map((f) => f.purpose).join(l.obListSep)),
          ),
        if (_error != null) CcErrorText(_error!),
        const SizedBox(height: 14),
        CcPrimaryButton(
          icon: CupertinoIcons.arrow_down_to_line,
          label: l.mkInstall,
          busy: _busy,
          onPressed: _consent.isEmpty ? _submit : null,
        ),
      ],
    );
  }
}

/// 部署说明, read only (定稿图 `移动端-插件状态与部署说明` screen 3): what to run, on which port, with what environment,
/// the author's notes — as the computer's DeployDialog (packages/workbench-ui/src/plugin-install.tsx).
void showDeploy(BuildContext context, String name, McpDeploy d) => showCupertinoModalPopup<void>(
  context: context,
  builder: (_) => _DeploySheet(name: name, d: d),
);

class _DeploySheet extends StatelessWidget {
  const _DeploySheet({required this.name, required this.d});
  final String name;
  final McpDeploy d;

  @override
  Widget build(BuildContext context) {
    final l = L.of(context);
    final c = context.cc;
    final mono = TextStyle(fontSize: 12, fontFamily: 'Menlo', color: c.text);
    return CcSheet(
      children: [
        Padding(
          padding: const EdgeInsets.only(bottom: 4),
          child: Text(
            l.mkDepTitle(name),
            style: TextStyle(fontSize: 16, fontWeight: FontWeight.w700, color: c.text),
          ),
        ),
        CcCard(
          children: [
            _Pair(
              name: l.mkDepRun,
              trailing: Expanded(
                flex: 3,
                child: Text(
                  d.run,
                  maxLines: 2,
                  overflow: TextOverflow.ellipsis,
                  textAlign: TextAlign.right,
                  style: mono,
                ),
              ),
            ),
            if (d.port != null)
              _Pair(
                name: l.mkDepPort,
                trailing: Text('${d.port}', style: mono),
              ),
          ],
        ),
        _Label(l.mkDepEnv),
        if (d.env.isEmpty)
          Padding(
            padding: const EdgeInsets.symmetric(horizontal: 2),
            child: Text(l.mkDepNoEnv, style: TextStyle(fontSize: 12, color: c.text3)),
          )
        else
          CcCard(
            children: [
              for (final e in d.env)
                _Pair(
                  name: e.name,
                  mono: true,
                  sub: e.description,
                  wrap: true,
                  tag: (e.secret ?? false) ? CcTag(l.mkCfgSecret, icon: CupertinoIcons.lock) : null,
                ),
            ],
          ),
        if (d.notes != null && d.notes!.isNotEmpty)
          Padding(
            padding: const EdgeInsets.fromLTRB(2, 10, 2, 0),
            child: Text(d.notes!, style: TextStyle(fontSize: 12, color: c.text2, height: 1.55)),
          ),
        Padding(
          padding: const EdgeInsets.fromLTRB(2, 8, 2, 0),
          child: Text(l.mkDepAfter, style: TextStyle(fontSize: 12, color: c.text3, height: 1.55)),
        ),
        const SizedBox(height: 14),
        GestureDetector(
          onTap: () => Navigator.of(context).pop(),
          child: Container(
            height: CcSize.mBtnH,
            alignment: Alignment.center,
            decoration: BoxDecoration(color: c.fill, borderRadius: BorderRadius.circular(CcSize.mBtnH / 2)),
            child: Text(
              l.mkDepClose,
              style: TextStyle(fontSize: 16, fontWeight: FontWeight.w600, color: c.text),
            ),
          ),
        ),
      ],
    );
  }
}

/// A blue line with a lock under a form: who gets what is filled in.
class _Note extends StatelessWidget {
  const _Note({required this.icon, required this.text, this.orange = false});
  final IconData icon;
  final String text;
  final bool orange;

  @override
  Widget build(BuildContext context) {
    final c = context.cc;
    final tone = orange ? c.orange : c.blue;
    return Container(
      margin: const EdgeInsets.only(top: 12),
      padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 10),
      decoration: BoxDecoration(
        color: tint(tone, .09),
        borderRadius: BorderRadius.circular(14),
        border: Border.all(color: tint(tone, orange ? .28 : .22)),
      ),
      child: Row(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Padding(
            padding: const EdgeInsets.only(top: 2),
            child: Icon(icon, size: 14, color: orange ? c.inkOrange : c.inkBlue),
          ),
          const SizedBox(width: 8),
          Expanded(
            child: Text(text, style: TextStyle(fontSize: 12, color: c.text2, height: 1.55)),
          ),
        ],
      ),
    );
  }
}

/// One value the service starts with: what it is, a red * (every one is filled), the name to set, 密文.
class _EnvLabel extends StatelessWidget {
  const _EnvLabel(this.e);
  final Env e;

  @override
  Widget build(BuildContext context) {
    final l = L.of(context);
    final c = context.cc;
    return Padding(
      padding: const EdgeInsets.fromLTRB(2, 12, 2, 6),
      child: Row(
        children: [
          Flexible(
            child: Text.rich(
              TextSpan(
                style: TextStyle(fontSize: 12, fontWeight: FontWeight.w600, color: c.text2),
                children: [
                  TextSpan(text: e.description.isNotEmpty ? e.description : e.name),
                  TextSpan(
                    text: ' * ',
                    style: TextStyle(color: c.inkRed),
                  ),
                  if (e.description.isNotEmpty)
                    TextSpan(
                      text: e.name,
                      style: TextStyle(fontSize: 11, fontWeight: FontWeight.w400, fontFamily: 'Menlo', color: c.text3),
                    ),
                ],
              ),
              maxLines: 1,
              overflow: TextOverflow.ellipsis,
            ),
          ),
          if (e.secret ?? false) ...[const SizedBox(width: 6), CcTag(l.mkCfgSecret, icon: CupertinoIcons.lock)],
        ],
      ),
    );
  }
}

/// Which executor runs it: a green dot when connected, its name, 在线 or 离线; tapping lists the others.
class _ExecutorPicker extends StatelessWidget {
  const _ExecutorPicker({required this.list, required this.failed, required this.picked, required this.onPick});
  final List<ModuleExecutor>? list;
  final bool failed;
  final String? picked;
  final ValueChanged<String> onPick;

  @override
  Widget build(BuildContext context) {
    final l = L.of(context);
    final c = context.cc;
    final r = list?.where((x) => x.id == picked).firstOrNull;
    Widget dot(bool on) => Container(
      width: 7,
      height: 7,
      decoration: BoxDecoration(color: on ? c.green : c.text3, shape: BoxShape.circle),
    );
    final note = list == null && !failed
        ? l.mkSvcExecLoading
        : (list?.isEmpty ?? true)
        ? l.mkSvcExecNone
        : null;
    return GestureDetector(
      behavior: HitTestBehavior.opaque,
      onTap: list == null || list!.isEmpty
          ? null
          : () => showCupertinoModalPopup<void>(
              context: context,
              builder: (sheet) => CupertinoActionSheet(
                title: Text(l.mkSvcExecPick),
                actions: [
                  for (final x in list!)
                    CupertinoActionSheetAction(
                      onPressed: () {
                        onPick(x.id);
                        Navigator.of(sheet).pop();
                      },
                      child: Row(
                        mainAxisAlignment: MainAxisAlignment.center,
                        children: [
                          dot(x.online),
                          const SizedBox(width: 8),
                          Flexible(child: Text(x.name, overflow: TextOverflow.ellipsis)),
                          const SizedBox(width: 6),
                          Text(x.online ? l.mMkExecOn : l.mMkExecOff, style: TextStyle(fontSize: 14, color: c.text3)),
                        ],
                      ),
                    ),
                ],
                cancelButton: CupertinoActionSheetAction(
                  onPressed: () => Navigator.of(sheet).pop(),
                  child: Text(l.mkCancel),
                ),
              ),
            ),
      child: Container(
        constraints: const BoxConstraints(minHeight: CcSize.mInputH),
        padding: const EdgeInsets.symmetric(horizontal: 13, vertical: 8),
        decoration: BoxDecoration(
          color: c.glass2,
          borderRadius: BorderRadius.circular(CcSize.rLg),
          border: Border.all(color: c.borderCtl),
        ),
        child: Row(
          children: [
            if (note != null)
              Expanded(
                child: Text(note, style: TextStyle(fontSize: 13, color: c.text3, height: 1.45)),
              )
            else ...[
              dot(r?.online ?? false),
              const SizedBox(width: 8),
              Flexible(
                child: Text(
                  r?.name ?? '',
                  maxLines: 1,
                  overflow: TextOverflow.ellipsis,
                  style: TextStyle(fontSize: 15, fontWeight: FontWeight.w600, color: c.text),
                ),
              ),
              const SizedBox(width: 8),
              Text((r?.online ?? false) ? l.mMkExecOn : l.mMkExecOff, style: TextStyle(fontSize: 13, color: c.text3)),
              const Spacer(),
              Icon(CupertinoIcons.chevron_down, size: 14, color: c.text3),
            ],
          ],
        ),
      ),
    );
  }
}

/// `.flb`: a field's name, a red * when it must be filled, and who fills it.
class _Label extends StatelessWidget {
  const _Label(this.text, {this.required = false, this.note});
  final String text;
  final bool required;
  final String? note;

  @override
  Widget build(BuildContext context) {
    final c = context.cc;
    return Padding(
      padding: const EdgeInsets.fromLTRB(2, 12, 2, 6),
      child: Text.rich(
        TextSpan(
          style: TextStyle(fontSize: 12, fontWeight: FontWeight.w600, color: c.text2),
          children: [
            TextSpan(text: text),
            if (required)
              TextSpan(
                text: ' *',
                style: TextStyle(color: c.inkRed),
              ),
            if (note != null)
              TextSpan(
                text: '  $note',
                style: TextStyle(fontWeight: FontWeight.w400, color: c.text3),
              ),
          ],
        ),
      ),
    );
  }
}

/// `.cc-m-input` for a setting: text, a number, a sealed value, or one of its choices.
class _Field extends StatefulWidget {
  const _Field({
    required this.controller,
    this.placeholder,
    this.secret = false,
    this.number = false,
    this.choices,
    this.mono = false,
  });
  final TextEditingController controller;
  final String? placeholder;
  final bool secret;
  final bool number;
  final List<String>? choices;
  final bool mono;

  @override
  State<_Field> createState() => _FieldState();
}

class _FieldState extends State<_Field> {
  final _focus = FocusNode();

  @override
  void initState() {
    super.initState();
    _focus.addListener(() => setState(() {}));
  }

  @override
  void dispose() {
    _focus.dispose();
    super.dispose();
  }

  Future<void> _choose() async {
    final l = L.of(context);
    final v = await showCupertinoModalPopup<String>(
      context: context,
      builder: (context) => CupertinoActionSheet(
        actions: [
          for (final x in widget.choices!)
            CupertinoActionSheetAction(onPressed: () => Navigator.of(context).pop(x), child: Text(x)),
        ],
        cancelButton: CupertinoActionSheetAction(onPressed: () => Navigator.of(context).pop(), child: Text(l.mkCancel)),
      ),
    );
    if (v != null) setState(() => widget.controller.text = v);
  }

  @override
  Widget build(BuildContext context) {
    final c = context.cc;
    final on = _focus.hasFocus;
    return GestureDetector(
      onTap: widget.choices != null ? _choose : null,
      child: AnimatedContainer(
        duration: CcDur.base,
        height: CcSize.mInputH,
        padding: const EdgeInsets.symmetric(horizontal: 13),
        decoration: BoxDecoration(
          color: on ? c.glass2 : c.well,
          borderRadius: BorderRadius.circular(CcSize.rLg),
          border: Border.all(color: on ? c.focusRing : c.hair),
          boxShadow: on ? [BoxShadow(color: c.focusHalo, spreadRadius: 3)] : null,
        ),
        child: Row(
          children: [
            Expanded(
              child: CupertinoTextField.borderless(
                controller: widget.controller,
                focusNode: _focus,
                enabled: widget.choices == null,
                obscureText: widget.secret,
                autocorrect: false,
                keyboardType: widget.number ? const TextInputType.numberWithOptions(decimal: true) : TextInputType.url,
                padding: EdgeInsets.zero,
                placeholder: widget.placeholder,
                placeholderStyle: TextStyle(color: c.text3, fontSize: 14),
                style: TextStyle(color: c.text, fontSize: 14, fontFamily: widget.mono ? 'Menlo' : null),
                cursorColor: c.focusRing,
              ),
            ),
            if (widget.choices != null) Icon(CupertinoIcons.chevron_down, size: 14, color: c.text3),
          ],
        ),
      ),
    );
  }
}

/// under a secret while 数据加密 is on: 在这台手机上加密后才发出，平台看不到原文 (design e2e-m.html)
class _SealedLine extends StatelessWidget {
  const _SealedLine();

  @override
  Widget build(BuildContext context) {
    final c = context.cc;
    return Padding(
      padding: const EdgeInsets.only(top: 8),
      child: Row(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Padding(
            padding: const EdgeInsets.only(top: 2),
            child: Icon(CupertinoIcons.lock_fill, size: 13, color: c.inkGreen),
          ),
          const SizedBox(width: 7),
          Expanded(
            child: Text(
              L.of(context).mE2eSealedHere,
              style: TextStyle(fontSize: 12, fontWeight: FontWeight.w600, color: c.inkGreen, height: 1.5),
            ),
          ),
        ],
      ),
    );
  }
}
