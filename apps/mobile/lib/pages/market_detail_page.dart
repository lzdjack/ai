// 插件详情, short (定稿图 `移动端-插件市场-按来源` screen 2): the plugin's name and where it comes from, that its data
// goes to the author's servers, whether it is installed, and 谁能用上 (screen 3 of `移动端-插件推荐发布与安装策略`).
// 「装好后要填的配置」「能做的事」「来源」 wait for 07 M3f. Installing is the sheet of screen 3: whose service, what the
// workspace fills, 谁能用上 — as the computer's install drawer (packages/workbench-ui/src/plugin-install.tsx).
import 'dart:ui' show ImageFilter;

import 'package:cupertino_ui/cupertino_ui.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../api/export.dart';
import '../core/market.dart';
import '../core/session.dart' show ApiFailure;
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

  void _install() {
    final m = ref.read(marketRowProvider(widget.id));
    if (m == null) return;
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
      await ref.read(marketProvider.notifier).selfInstall(m, on);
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
    final m = ref.watch(marketRowProvider(widget.id));
    final audience = ref.watch(audienceProvider).value;
    if (m == null) {
      return CcPushedPage(
        child: Column(
          children: [
            CcNavBar(back: l.mkTitle, title: l.mMkDetail),
            const Expanded(child: Center(child: CupertinoActivityIndicator())),
          ],
        ),
      );
    }
    final s = m.service;
    final warn = s != null && s.hosted && s.runBy != ModuleServiceRunBy.self;
    final canInstall = !isInstalled(m) && m.manage.allowed;
    final policy = m.installPolicy;
    final self = policy?.mode == InstallPolicyMode.self;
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
                    if (warn) ...[
                      const SizedBox(height: 12),
                      Container(
                        padding: const EdgeInsets.symmetric(horizontal: 13, vertical: 11),
                        decoration: BoxDecoration(
                          color: tint(c.orange, .12),
                          borderRadius: BorderRadius.circular(CcSize.rXl),
                          border: Border.all(color: tint(c.orange, .30)),
                        ),
                        child: Column(
                          crossAxisAlignment: CrossAxisAlignment.start,
                          children: [
                            Row(
                              children: [
                                Icon(CupertinoIcons.exclamationmark_triangle, size: 14, color: c.inkOrange),
                                const SizedBox(width: 6),
                                Expanded(
                                  child: Text(
                                    l.mkSvcWarn,
                                    style: TextStyle(fontSize: 13, fontWeight: FontWeight.w700, color: c.inkOrange),
                                  ),
                                ),
                              ],
                            ),
                            const SizedBox(height: 4),
                            Text(
                              s.deploy != null ? l.mkSvcWarnSub : l.mkSvcWarnSubOnly,
                              style: TextStyle(fontSize: 12, color: c.text2, height: 1.55),
                            ),
                          ],
                        ),
                      ),
                    ],
                    if (isInstalled(m) && policy != null && !m.projected) ...[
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
  late final _ours = _fields.where((f) => !f.mine).toList();
  late final _theirs = _fields.where((f) => f.mine).toList();
  late final _text = {for (final f in _ours) f.key: TextEditingController()};
  final _url = TextEditingController();
  final _flags = <String, bool>{};
  late var _policy = widget.m.installPolicy ?? everybody;
  late var _runBy = widget.m.service != null && !widget.m.service!.hosted ? 'self' : 'author';
  var _busy = false;
  String? _error;

  @override
  void dispose() {
    for (final t in _text.values) {
      t.dispose();
    }
    _url.dispose();
    super.dispose();
  }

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
    if (m.service != null && _runBy == 'self' && _url.text.trim().isEmpty) {
      return setState(() => _error = l.mkSvcUrlMissing);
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
      await ref
          .read(marketProvider.notifier)
          .install(
            m,
            InstallModuleRequest(
              hostScopes: [for (final x in m.hostScopes) x.scope],
              policy: _policy,
              settings: filled.isEmpty ? null : filled,
              runBy: m.service == null ? null : InstallModuleRequestRunBy.fromJson(_runBy),
              serviceUrl: m.service != null && _runBy == 'self' ? _url.text.trim() : null,
            ),
          );
      if (mounted) Navigator.of(context).pop();
    } on Object catch (e) {
      if (mounted) setState(() => _error = failText(e, l));
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final l = L.of(context);
    final c = context.cc;
    final m = widget.m;
    final s = m.service;
    final audience = ref.watch(audienceProvider).value;
    final perms = [for (final p in m.permissions) p.name];
    return Padding(
      padding: EdgeInsets.only(bottom: MediaQuery.viewInsetsOf(context).bottom),
      child: CcPhoneWidth(
        child: ConstrainedBox(
          constraints: BoxConstraints(maxHeight: MediaQuery.sizeOf(context).height * .88),
          // blurred like every sheet, or the page's dock shows through the nearly opaque glass
          child: ClipRRect(
            borderRadius: const BorderRadius.vertical(top: Radius.circular(CcSize.mSheetR)),
            child: BackdropFilter(
              filter: ImageFilter.blur(sigmaX: CcBlur.panel / 2, sigmaY: CcBlur.panel / 2),
              child: Container(
                decoration: BoxDecoration(
                  color: c.glassOverlay,
                  borderRadius: const BorderRadius.vertical(top: Radius.circular(CcSize.mSheetR)),
                  border: Border(top: BorderSide(color: c.stroke)),
                ),
                child: SingleChildScrollView(
                  padding: const EdgeInsets.fromLTRB(16, 8, 16, CcSize.mSafeB),
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.stretch,
                    mainAxisSize: MainAxisSize.min,
                    children: [
                      Center(
                        child: Container(
                          width: 38,
                          height: 5,
                          margin: const EdgeInsets.only(bottom: 10),
                          decoration: BoxDecoration(color: tint(c.text3, .4), borderRadius: BorderRadius.circular(3)),
                        ),
                      ),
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
                          CcOption(
                            on: _runBy == 'author',
                            title: l.mkSvcAuthor,
                            sub: l.mkSvcAuthorSub,
                            onTap: () => setState(() => _runBy = 'author'),
                          ),
                        if (s.hosted && s.deploy != null) const SizedBox(height: 8),
                        if (s.deploy != null)
                          CcOption(
                            on: _runBy == 'self',
                            title: l.mkSvcSelf,
                            sub: l.mkSvcSelfSub,
                            onTap: () => setState(() => _runBy = 'self'),
                            child: _runBy == 'self'
                                ? Padding(
                                    padding: const EdgeInsets.only(top: 8),
                                    child: _Field(controller: _url, placeholder: l.mkSvcUrl, mono: true),
                                  )
                                : null,
                          ),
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
                      ],
                      if (_theirs.isNotEmpty)
                        Container(
                          margin: const EdgeInsets.only(top: 12),
                          padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 10),
                          decoration: BoxDecoration(
                            color: tint(c.blue, .09),
                            borderRadius: BorderRadius.circular(14),
                            border: Border.all(color: tint(c.blue, .22)),
                          ),
                          child: Row(
                            crossAxisAlignment: CrossAxisAlignment.start,
                            children: [
                              Padding(
                                padding: const EdgeInsets.only(top: 2),
                                child: Icon(CupertinoIcons.lock, size: 14, color: c.inkBlue),
                              ),
                              const SizedBox(width: 8),
                              Expanded(
                                child: Text(
                                  l.mkInstTheirs(_theirs.map((f) => f.title).join(l.obListSep)) + l.mkInstTheirsSub,
                                  style: TextStyle(fontSize: 12, color: c.text2, height: 1.55),
                                ),
                              ),
                            ],
                          ),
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
                      if (_error != null) CcErrorText(_error!),
                      const SizedBox(height: 14),
                      CcPrimaryButton(
                        icon: CupertinoIcons.arrow_down_to_line,
                        label: l.mkInstall,
                        busy: _busy,
                        onPressed: _submit,
                      ),
                    ],
                  ),
                ),
              ),
            ),
          ),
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
