// 首次使用步骤器 step 3, 环境与账号 (定稿图 `移动端-首次使用步骤器`, `移动端-步骤器-3-环境与账号补充`, 07 M3g; PC:
// packages/workbench-ui/src/onboarding-env.tsx). It may be skipped. A password or cookie typed here goes to the
// server only and is never shown again.
import 'dart:async';

import 'package:cupertino_ui/cupertino_ui.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../api/export.dart';
import '../core/onboarding.dart';
import '../core/session.dart' show ApiFailure;
import '../core/theme.dart';
import '../l10n/app_localizations.dart';
import '../ui/page_parts.dart';
import '../ui/widgets.dart';
import 'onboarding_page.dart';
import 'onboarding_parts.dart';
import 'onboarding_repos_page.dart';

/// onboarding-env.tsx OPENED: the entry page was reached
const _opened = {'ok', 'expired', 'no_login'};

class OnboardingEnvsPage extends ConsumerStatefulWidget {
  const OnboardingEnvsPage({super.key});

  @override
  ConsumerState<OnboardingEnvsPage> createState() => _OnboardingEnvsPageState();
}

class _OnboardingEnvsPageState extends ConsumerState<OnboardingEnvsPage> {
  String? _project;
  String? _env;

  void _to(Widget page) => Navigator.of(context).pushReplacement(CupertinoPageRoute<void>(builder: (_) => page));

  Future<void> _addEnv(String project) async {
    final id = await showCupertinoModalPopup<String>(
      context: context,
      builder: (_) => _EnvSheet(project: project),
    );
    if (id != null && mounted) setState(() => _env = id);
  }

  void _account(String project, EnvironmentRow env, [EnvAccountRow? a]) => unawaited(
    showCupertinoModalPopup<void>(
      context: context,
      builder: (_) => _AccountSheet(project: project, env: env, old: a),
    ),
  );

  @override
  Widget build(BuildContext context) {
    final l = L.of(context);
    final c = context.cc;
    final ob = ref.watch(onboardingProvider);
    final projects = ob.value?.writable ?? const <ProjectRow>[];
    final project = projects.any((p) => p.id == _project) ? _project! : projects.firstOrNull?.id;
    final s = project == null ? null : ref.watch(envsProvider(project));
    final v = s?.value;
    final env = v?.envs.where((e) => e.id == _env).firstOrNull ?? v?.envs.firstOrNull;
    final accounts = env == null ? const <EnvAccountRow>[] : v!.of(env.id);
    void health() => _to(const HealthCheckPage());
    Future<void> reload() async {
      await ref.read(onboardingProvider.notifier).reload();
      if (project != null && mounted) await ref.read(envsProvider(project).notifier).reload();
    }

    final failed = ob.hasError && !ob.isLoading
        ? ob.error
        : (s != null && s.hasError && !s.isLoading)
        ? s.error
        : null;
    final skip = ObLink('${l.mObS3Skip} ›', color: c.text2, onTap: health);
    return ObStepPage(
      n: 3,
      eyebrow: l.obS3Eyebrow,
      title: l.mObS3Title,
      onRefresh: reload,
      next: l.mObS3Next,
      // AI 体检 checks the repositories of step 2
      onNext: (ob.value?.repos.isEmpty ?? true) ? null : health,
      onBack: () => _to(const OnboardingReposPage()),
      children: [
        if (failed != null) ObBox(obFailText(l, failed), link: (l.rsRetry, () => unawaited(reload()))),
        if (failed == null && (ob.value == null || (project != null && v == null)))
          const Padding(padding: EdgeInsets.only(top: 60), child: CupertinoActivityIndicator()),
        if (ob.value != null && project == null)
          ObEmpty(
            icon: CupertinoIcons.pencil,
            title: l.mObS3NoRw,
            body: l.mObS3NoRwB,
            action: SizedBox(
              width: 150,
              child: CcPrimaryButton(
                label: l.mObS3To2,
                secondary: true,
                onPressed: () => _to(const OnboardingReposPage()),
              ),
            ),
          ),
        if (projects.length > 1) ...[
          const SizedBox(height: 10),
          ObPills(
            children: [
              for (final p in projects)
                ObPill(
                  label: p.name,
                  on: p.id == project,
                  onTap: () => setState(() {
                    _project = p.id;
                    _env = null;
                  }),
                ),
            ],
          ),
        ],
        if (v != null && project != null) ...[
          if (env == null) ...[
            ObEmpty(
              icon: CupertinoIcons.globe,
              title: l.mObS3None,
              body: l.mObS3NoneB,
              action: SizedBox(
                width: 170,
                child: CcPrimaryButton(
                  icon: CupertinoIcons.add,
                  label: l.obS3Add,
                  onPressed: () => unawaited(_addEnv(project)),
                ),
              ),
            ),
            Align(alignment: Alignment.centerRight, child: skip),
          ] else ...[
            const SizedBox(height: 10),
            ObPills(
              children: [
                for (final e in v.envs)
                  ObPill(
                    label: '${e.name} · ${v.of(e.id).length}',
                    on: e.id == env.id,
                    onTap: () => setState(() => _env = e.id),
                  ),
                Semantics(
                  label: l.obS3Add,
                  button: true,
                  child: ObPill(icon: CupertinoIcons.add, onTap: () => unawaited(_addEnv(project))),
                ),
              ],
            ),
            const SizedBox(height: 6),
            Row(
              children: [
                Flexible(
                  child: Text(
                    env.entryUrl,
                    maxLines: 1,
                    overflow: TextOverflow.ellipsis,
                    style: TextStyle(fontFamily: 'Menlo', fontSize: 12, color: c.text3),
                  ),
                ),
                if (accounts.any((a) => _opened.contains(a.login.state.json))) ...[
                  const SizedBox(width: 8),
                  Icon(CupertinoIcons.checkmark_alt, size: 13, color: c.inkGreen),
                  const SizedBox(width: 3),
                  Text(
                    l.obS3EnvOpened,
                    style: TextStyle(fontSize: 12, fontWeight: FontWeight.w600, color: c.inkGreen),
                  ),
                ],
              ],
            ),
            const SizedBox(height: 12),
            for (final a in accounts)
              Padding(
                padding: const EdgeInsets.only(bottom: 8),
                child: _AccountCard(a, trying: v.trying.contains(a.id), onTap: () => _account(project, env, a)),
              ),
            Row(
              children: [
                ObLink(l.obS3AccAdd, onTap: () => _account(project, env)),
                const SizedBox(width: 8),
                Expanded(
                  child: Align(alignment: Alignment.centerRight, child: skip),
                ),
              ],
            ),
          ],
        ],
      ],
    );
  }
}

String _day(String iso) {
  final d = DateTime.parse(iso).toLocal();
  String two(int n) => '$n'.padLeft(2, '0');
  return '${two(d.month)}-${two(d.day)}';
}

class _AccountCard extends StatelessWidget {
  const _AccountCard(this.a, {required this.trying, required this.onTap});
  final EnvAccountRow a;
  final bool trying;
  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) {
    final l = L.of(context);
    final c = context.cc;
    final cookie = a.credentialType == EnvAccountRowCredentialType.cookie;
    final canEdit = a.dataPermission == EnvAccountRowDataPermission.readWrite;
    final state = a.login.state.json;
    final (String word, Color ink, IconData? icon) = switch (state) {
      'ok' => (l.obLoginOk, c.inkGreen, CupertinoIcons.checkmark_alt),
      'failed' => (l.obLoginFailed, c.inkRed, CupertinoIcons.exclamationmark_triangle),
      'expired' => (l.obLoginExpired, c.inkOrange, CupertinoIcons.clock),
      'no_login' => (l.obLoginNoLogin, c.text2, null),
      _ => (l.obLoginUnchecked, c.text2, null),
    };
    final until = a.login.expiresAt;
    return GestureDetector(
      behavior: HitTestBehavior.opaque,
      onTap: onTap,
      child: CcGlass(
        raised: true,
        padding: const EdgeInsets.all(14),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Row(
              children: [
                Expanded(
                  child: Text(
                    a.roleName,
                    maxLines: 1,
                    overflow: TextOverflow.ellipsis,
                    style: TextStyle(fontSize: 14, fontWeight: FontWeight.w700, color: c.text),
                  ),
                ),
                const SizedBox(width: 8),
                if (trying) ...[
                  const CupertinoActivityIndicator(radius: 7),
                  const SizedBox(width: 5),
                ] else if (icon != null) ...[
                  Icon(icon, size: 13, color: ink),
                  const SizedBox(width: 4),
                ],
                Text(
                  trying ? l.obLoginTrying : word,
                  style: TextStyle(fontSize: 12.5, fontWeight: FontWeight.w600, color: trying ? c.text2 : ink),
                ),
              ],
            ),
            const SizedBox(height: 5),
            Row(
              children: [
                Flexible(
                  child: Text(
                    a.accountName ??
                        (state == 'ok' || state == 'no_login' ? l.obS3AccCookieUnknown : l.obS3AccCookiePending),
                    maxLines: 1,
                    overflow: TextOverflow.ellipsis,
                    style: TextStyle(fontSize: 13, color: c.text2),
                  ),
                ),
                if (cookie && a.accountName != null) ...[const SizedBox(width: 6), CcTag(l.obS3AccBotId)],
              ],
            ),
            const SizedBox(height: 8),
            Wrap(
              spacing: 6,
              runSpacing: 6,
              children: [
                if (!cookie)
                  CcTag(l.obCredPassword)
                else if (until == null)
                  CcTag(l.obCredCookie)
                else
                  CcTag(l.mObAccCookie(_day(until)), tone: CcTagTone.orange),
                canEdit
                    ? CcTag(l.obPermReadWrite, tone: CcTagTone.green, icon: CupertinoIcons.pencil)
                    : CcTag(l.obPermReadOnly, tone: CcTagTone.blue, icon: CupertinoIcons.eye),
              ],
            ),
            if (state == 'failed' && !trying) CcErrorText(a.login.error ?? l.mObAccFix),
          ],
        ),
      ),
    );
  }
}

/// 添加环境; answers the new one's id.
class _EnvSheet extends ConsumerStatefulWidget {
  const _EnvSheet({required this.project});
  final String project;

  @override
  ConsumerState<_EnvSheet> createState() => _EnvSheetState();
}

class _EnvSheetState extends ConsumerState<_EnvSheet> {
  final _name = TextEditingController();
  final _url = TextEditingController();
  var _tier = CreateEnvironmentRequestEnvTier.testGate;
  bool _busy = false;
  String? _error;

  @override
  void initState() {
    super.initState();
    for (final t in [_name, _url]) {
      t.addListener(() => setState(() {}));
    }
  }

  @override
  void dispose() {
    _name.dispose();
    _url.dispose();
    super.dispose();
  }

  Future<void> _add() async {
    setState(() {
      _busy = true;
      _error = null;
    });
    try {
      final e = await ref
          .read(envsProvider(widget.project).notifier)
          .addEnv(_tier, _name.text.trim(), _url.text.trim());
      if (mounted) Navigator.of(context).pop(e.id);
    } on Object catch (e) {
      if (mounted) {
        setState(() {
          _busy = false;
          _error = obFailText(L.of(context), e);
        });
      }
    }
  }

  @override
  Widget build(BuildContext context) {
    final l = L.of(context);
    // kept alive under the sheet, whose page may be rebuilt meanwhile
    ref.watch(envsProvider(widget.project));
    final url = _url.text.trim();
    final good = RegExp('^https?://.').hasMatch(url);
    // not while the first letters of http:// are being typed
    final bad = !good && url.isNotEmpty && !'https://'.startsWith(url) && !'http://'.startsWith(url);
    return CcSheet(
      footer: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        mainAxisSize: MainAxisSize.min,
        children: [
          if (_error != null) ObBox(_error!),
          const SizedBox(height: 16),
          CcPrimaryButton(
            label: l.obS3FSave,
            busy: _busy,
            onPressed: good && _name.text.trim().isNotEmpty ? () => unawaited(_add()) : null,
          ),
        ],
      ),
      children: [
        ObSheetHead(l.obS3Add),
        ObLabel(l.obS3FTier),
        CcSegmented<CreateEnvironmentRequestEnvTier>(
          items: [
            (CreateEnvironmentRequestEnvTier.testGate, Text(l.obTierTestGate)),
            (CreateEnvironmentRequestEnvTier.dev, Text(l.obTierDev)),
            (CreateEnvironmentRequestEnvTier.production, Text(l.obTierProduction)),
          ],
          value: _tier,
          onChanged: (x) => setState(() => _tier = x),
        ),
        ObLabel(l.obS3FName),
        CcInput(controller: _name, placeholder: l.obS3FNamePlaceholder),
        ObLabel(l.obS3FUrl),
        CcInput(controller: _url, code: true, error: bad, keyboardType: TextInputType.url, placeholder: 'https://'),
        if (bad) ObHint(l.mObEnvBadUrl, red: true),
      ],
    );
  }
}

/// 去加账号 of a ticket that stopped for one (01 §10.22): the same form, on the environment it reproduces in, or the
/// project's first. True once there is one more account.
Future<bool> addTestAccount(BuildContext context, WidgetRef ref, String project, String? envName) async {
  final keep = ref.listenManual(envsProvider(project), (_, _) {});
  try {
    var v = await ref.read(envsProvider(project).future);
    if (v.envs.isEmpty) {
      if (!context.mounted) return false;
      final made = await showCupertinoModalPopup<String>(
        context: context,
        builder: (_) => _EnvSheet(project: project),
      );
      if (made == null) return false;
      v = await ref.read(envsProvider(project).future);
    }
    final env = v.envs.where((e) => e.name == envName).firstOrNull ?? v.envs.first;
    if (!context.mounted) return false;
    await showCupertinoModalPopup<void>(
      context: context,
      builder: (_) => _AccountSheet(project: project, env: env),
    );
    return (ref.read(envsProvider(project)).value?.accounts.length ?? 0) > v.accounts.length;
  } finally {
    keep.close();
  }
}

/// 对话里「差一步，你来填」的卡点开的那张：AI 说好的先填上，密码由本人填。存好了回 true。
Future<bool> openAccountForm(BuildContext context, WidgetRef ref, AiFormCard card) async {
  final project = card.values['project_id'] as String;
  final keep = ref.listenManual(envsProvider(project), (_, _) {});
  try {
    var v = await ref.read(envsProvider(project).future);
    final id = card.values['account_id'];
    final old = v.accounts.where((a) => a.id == id).firstOrNull;
    if (id != null && old == null) {
      if (!context.mounted) return false;
      throw ApiFailure('env_account.not_found', L.of(context).errorEnvAccountNotFound);
    }
    if (v.envs.isEmpty) {
      if (!context.mounted) return false;
      final made = await showCupertinoModalPopup<String>(
        context: context,
        builder: (_) => _EnvSheet(project: project),
      );
      if (made == null) return false;
      v = await ref.read(envsProvider(project).future);
    }
    final at = old?.environmentId ?? card.values['environment_id'];
    final env = v.envs.where((e) => e.id == at).firstOrNull ?? v.envs.first;
    if (!context.mounted) return false;
    final saved = await showCupertinoModalPopup<bool>(
      context: context,
      builder: (_) => _AccountSheet(project: project, env: env, old: old, start: card),
    );
    return saved ?? false;
  } finally {
    keep.close();
  }
}

/// 添加账号 / 编辑账号.
class _AccountSheet extends ConsumerStatefulWidget {
  const _AccountSheet({required this.project, required this.env, this.old, this.start});

  /// 从对话里的表单卡打开的
  final AiFormCard? start;
  final String project;
  final EnvironmentRow env;
  final EnvAccountRow? old;

  @override
  ConsumerState<_AccountSheet> createState() => _AccountSheetState();
}

enum _Doing { trying, saving, deleting }

class _AccountSheetState extends ConsumerState<_AccountSheet> {
  String? _said(String k) => widget.start?.values[k] as String?;
  late final _role = TextEditingController(text: _said('role_name') ?? widget.old?.roleName);
  late final _name = TextEditingController(text: _said('account_name') ?? (_wasCookie ? '' : widget.old?.accountName));
  final _secret = TextEditingController();
  late bool _cookie = _said('credential_type') == null ? _wasCookie : _said('credential_type') == 'cookie';
  // the PC's default: 正式环境 only looks
  late bool _canEdit = _said('data_permission') != null
      ? _said('data_permission') == 'read_write'
      : widget.old == null
      ? widget.env.envTier != 'production'
      : widget.old!.dataPermission == EnvAccountRowDataPermission.readWrite;
  _Doing? _doing;
  (String, CcTagTone)? _tried;
  String? _error;

  bool get _wasCookie => widget.old?.credentialType == EnvAccountRowCredentialType.cookie;
  EnvsNotifier get _envs => ref.read(envsProvider(widget.project).notifier);

  AccountDraft get _draft => AccountDraft(
    role: _role.text.trim(),
    cookie: _cookie,
    name: _name.text.trim(),
    secret: _secret.text.trim(),
    canEdit: _canEdit,
  );

  @override
  void initState() {
    super.initState();
    for (final t in [_role, _name, _secret]) {
      t.addListener(() => setState(() {}));
    }
  }

  @override
  void dispose() {
    _role.dispose();
    _name.dispose();
    _secret.dispose();
    super.dispose();
  }

  Future<void> _run(_Doing what, Future<void> Function() fn) async {
    setState(() {
      _doing = what;
      _error = null;
      _tried = null;
    });
    try {
      await fn();
    } on Object catch (e) {
      if (mounted) setState(() => _error = obFailText(L.of(context), e));
    } finally {
      if (mounted) setState(() => _doing = null);
    }
  }

  Future<void> _try() => _run(_Doing.trying, () async {
    final r = await _envs.tryLogin(widget.env.id, _draft);
    if (!mounted) return;
    final l = L.of(context);
    // onboarding-env.tsx TryResult
    setState(
      () => _tried = switch (r?.state) {
        'ok' => (r!.identity == null ? l.obLoginOk : l.obAdTriedOkAs(r.identity!), CcTagTone.green),
        'no_login' => (l.obLoginNoLogin, CcTagTone.green),
        'expired' => (l.obAdTriedExpired, CcTagTone.orange),
        'failed' when !r!.opened => (
          [l.obAdTriedUnreachable, if ((r.error ?? '').isNotEmpty) r.error!].join('\n'),
          CcTagTone.red,
        ),
        'failed' => (l.obAdTriedRefused, CcTagTone.red),
        _ => (l.obLoginFailed, CcTagTone.red),
      },
    );
  });

  Future<void> _save() => _run(_Doing.saving, () async {
    final secret = _draft.secret.isNotEmpty;
    final saved = await _envs.save(widget.env.id, _draft, old: widget.old, key: widget.start?.id);
    if (mounted) Navigator.of(context).pop(saved && secret);
  });

  Future<void> _delete() async {
    final l = L.of(context);
    final yes = await showCupertinoDialog<bool>(
      context: context,
      builder: (ctx) => CupertinoAlertDialog(
        title: Text(l.mObAccDelAsk(widget.old!.roleName)),
        content: Text(l.mObAccDelBody),
        actions: [
          CupertinoDialogAction(onPressed: () => Navigator.of(ctx).pop(false), child: Text(l.obCancel)),
          CupertinoDialogAction(
            isDestructiveAction: true,
            onPressed: () => Navigator.of(ctx).pop(true),
            child: Text(l.obAdDelete),
          ),
        ],
      ),
    );
    if (yes != true || !mounted) return;
    await _run(_Doing.deleting, () async {
      await _envs.removeAccount(widget.old!.id);
      if (mounted) Navigator.of(context).pop();
    });
  }

  @override
  Widget build(BuildContext context) {
    final l = L.of(context);
    final c = context.cc;
    ref.watch(envsProvider(widget.project));
    final d = _draft;
    // a new secret is needed when adding, or when switching how Bot signs in
    final needSecret = widget.old == null || _cookie != _wasCookie;
    final ready = d.role.isNotEmpty && (_cookie || d.name.isNotEmpty) && (!needSecret || d.secret.isNotEmpty);
    final busy = _doing != null;
    return CcSheet(
      footer: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        mainAxisSize: MainAxisSize.min,
        children: [
          if (_tried != null) ObBox(_tried!.$1, tone: _tried!.$2),
          if (_error != null) ObBox(_error!),
          Row(
            children: [
              ObLink(
                _doing == _Doing.trying ? l.obLoginTrying : l.obAdTry,
                onTap: ready && d.secret.isNotEmpty && !busy ? () => unawaited(_try()) : null,
              ),
              const Spacer(),
              if (widget.old != null)
                ObLink(l.obAdDelete, color: c.inkRed, onTap: busy ? null : () => unawaited(_delete())),
            ],
          ),
          const SizedBox(height: 6),
          CcPrimaryButton(
            label: l.mObAccSave,
            busy: _doing == _Doing.saving,
            onPressed: ready && (!busy || _doing == _Doing.saving) ? () => unawaited(_save()) : null,
          ),
        ],
      ),
      children: [
        ObSheetHead(widget.old == null ? l.mObAccAdd(widget.env.name) : l.mObAccEdit(widget.env.name)),
        ObLabel(l.obS3AccRole),
        CcInput(controller: _role, placeholder: l.obAdRolePlaceholder),
        ObLabel(l.mObAccMethod),
        CcSegmented<bool>(
          items: [(false, Text(l.obCredPassword)), (true, Text(l.obCredCookie))],
          value: _cookie,
          onChanged: (x) => setState(() {
            _cookie = x;
            _secret.clear();
            _tried = null;
          }),
        ),
        if (_cookie) ...[
          ObLabel(l.obAdCookie),
          CcInput(
            key: const ValueKey('cookie'),
            controller: _secret,
            code: true,
            lines: 3,
            placeholder: needSecret ? l.obAdCookieHint : l.obAdKeep,
          ),
          ObHint(l.obAdCookieTip),
        ] else ...[
          ObLabel(l.obAdAccount),
          CcInput(controller: _name, verbatim: true),
          ObLabel(l.obAdPassword),
          CcInput(
            key: const ValueKey('password'),
            controller: _secret,
            obscure: true,
            placeholder: needSecret ? null : l.obAdKeep,
          ),
        ],
        ObLabel(l.obAdPerm),
        CcSegmented<bool>(
          items: [
            (false, obSeg(CupertinoIcons.eye, l.obPermReadOnly)),
            (true, obSeg(CupertinoIcons.pencil, l.obPermReadWrite)),
          ],
          value: _canEdit,
          onChanged: (x) => setState(() => _canEdit = x),
        ),
        ObHint(_canEdit ? l.obPermReadWriteLong : l.obPermReadOnlyLong),
      ],
    );
  }
}
