// 首次使用步骤器 step 2, 授权项目与代码 (定稿图 `移动端-步骤器-2-授权项目与代码`, 07 M3g; PC: onboarding.tsx StepRepos,
// onboarding-drawers.tsx RepoPickerDrawer and RepoTuneDrawer). Folders on a computer are chosen there, and so is
// putting several repositories in one project.
import 'dart:async';

import 'package:cupertino_ui/cupertino_ui.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../api/export.dart';
import '../core/onboarding.dart';
import '../core/theme.dart';
import '../gen/tokens.dart';
import '../l10n/app_localizations.dart';
import '../ui/page_parts.dart';
import '../ui/widgets.dart';
import 'onboarding_envs_page.dart';
import 'onboarding_parts.dart';

String _nameOf(RepoRow r) => r.path.split('/').last;

class OnboardingReposPage extends ConsumerStatefulWidget {
  const OnboardingReposPage({super.key});

  @override
  ConsumerState<OnboardingReposPage> createState() => _OnboardingReposPageState();
}

class _OnboardingReposPageState extends ConsumerState<OnboardingReposPage> {
  /// null: all of them
  RepoRowAccessMode? _filter;
  String? _busy;

  /// said under the repository it is about
  ({String id, String text})? _error;
  ({String event, String name})? _undo;

  OnboardingNotifier get _ob => ref.read(onboardingProvider.notifier);

  Future<void> _change(RepoRow r, Future<void> Function() fn) async {
    if (_busy != null) return;
    setState(() {
      _busy = r.id;
      _error = null;
    });
    try {
      await fn();
    } on Object catch (e) {
      if (mounted) setState(() => _error = (id: r.id, text: obFailText(L.of(context), e)));
    } finally {
      if (mounted) setState(() => _busy = null);
    }
  }

  void _mode(RepoRow r, RepoRowAccessMode mode) {
    if (mode == r.accessMode) return;
    unawaited(
      _change(
        r,
        () => _ob.setMode(
          r,
          mode == RepoRowAccessMode.readWrite
              ? UpdateRepoRequestAccessMode.readWrite
              : UpdateRepoRequestAccessMode.readOnly,
        ),
      ),
    );
  }

  Future<void> _remove(RepoRow r) => _change(r, () async {
    final event = await _ob.remove(r);
    if (mounted) setState(() => _undo = (event: event, name: _nameOf(r)));
  });

  void _sheet(Widget sheet) => unawaited(showCupertinoModalPopup<void>(context: context, builder: (_) => sheet));

  @override
  Widget build(BuildContext context) {
    final l = L.of(context);
    final c = context.cc;
    final s = ref.watch(onboardingProvider);
    final v = s.value;
    void envs() =>
        Navigator.of(context).pushReplacement(CupertinoPageRoute<void>(builder: (_) => const OnboardingEnvsPage()));
    final noSource = v != null && v.code.isEmpty && v.repos.isEmpty;
    final repos = v?.repos ?? const <RepoRow>[];
    final rw = repos.where((r) => r.accessMode == RepoRowAccessMode.readWrite).length;
    final shown = [
      for (final r in repos)
        if (_filter == null || r.accessMode == _filter) r,
    ];
    final known = {for (final x in v?.connectors ?? const <ConnectorRow>[]) x.id};
    final groups = <(String, List<RepoRow>)>[
      for (final x in v?.connectors ?? const <ConnectorRow>[])
        (x.name, repos.where((r) => r.connectorId == x.id).toList()),
      ('', repos.where((r) => !known.contains(r.connectorId)).toList()),
    ];
    return ObStepPage(
      n: 2,
      eyebrow: l.obS2Eyebrow,
      title: l.mObS2Title,
      onRefresh: _ob.reload,
      next: noSource ? l.mObToSteps : l.obS2Next,
      onNext: noSource ? () => Navigator.of(context).pop() : (repos.isEmpty ? null : envs),
      onBack: noSource ? null : () => Navigator.of(context).pop(),
      above: _undo == null
          ? null
          : _UndoBar(
              key: ValueKey(_undo!.event),
              name: _undo!.name,
              undo: () => _ob.undo(_undo!.event),
              onGone: () => setState(() => _undo = null),
            ),
      children: [
        if (s.hasError && !s.isLoading)
          ObBox(obFailText(l, s.error!), link: (l.rsRetry, () => unawaited(_ob.reload()))),
        if (v == null && !s.hasError)
          const Padding(padding: EdgeInsets.only(top: 60), child: CupertinoActivityIndicator()),
        if (noSource)
          ObEmpty(
            icon: CupertinoIcons.desktopcomputer,
            title: l.mObS1PcTitle,
            body: l.mObS1Pc,
            action: _Quiet(label: l.mObS1Refresh, busy: s.isLoading, onTap: () => unawaited(_ob.reload())),
          )
        else if (v != null) ...[
          const SizedBox(height: 14),
          if (v.code.isNotEmpty)
            GestureDetector(
              behavior: HitTestBehavior.opaque,
              onTap: () => _sheet(_PickSheet(code: v.code)),
              child: CustomPaint(
                foregroundPainter: DashedEdge(c.borderCtlHover, 14, width: 1.5),
                child: SizedBox(
                  height: CcSize.mBtnH,
                  child: Row(
                    mainAxisAlignment: MainAxisAlignment.center,
                    children: [
                      Icon(CupertinoIcons.add, size: 16, color: c.inkBlue),
                      const SizedBox(width: 6),
                      Text(
                        l.obS2Pick,
                        style: TextStyle(fontSize: 15, fontWeight: FontWeight.w600, color: c.inkBlue),
                      ),
                    ],
                  ),
                ),
              ),
            ),
          if (repos.isEmpty)
            ObEmpty(icon: CupertinoIcons.chevron_left_slash_chevron_right, title: l.mObS2None, body: l.mObS2NoneB)
          else ...[
            const SizedBox(height: 8),
            ObPills(
              children: [
                for (final (f, label, n) in [
                  (null, l.obS2FAll, repos.length),
                  (RepoRowAccessMode.readWrite, l.obS2FRw, rw),
                  (RepoRowAccessMode.readOnly, l.obS2FRo, repos.length - rw),
                ])
                  ObPill(label: '$label $n', on: _filter == f, onTap: () => setState(() => _filter = f)),
              ],
            ),
            for (final (name, mine) in groups)
              if (mine.any(shown.contains)) ...[
                Padding(
                  padding: const EdgeInsets.fromLTRB(4, 8, 4, 8),
                  child: Row(
                    children: [
                      Flexible(
                        child: Text(
                          name,
                          maxLines: 1,
                          overflow: TextOverflow.ellipsis,
                          style: TextStyle(fontSize: 13, fontWeight: FontWeight.w600, color: c.text2),
                        ),
                      ),
                      const SizedBox(width: 7),
                      CcTag(l.obS2GroupCount(mine.length)),
                    ],
                  ),
                ),
                for (final r in mine.where(shown.contains))
                  Padding(
                    padding: const EdgeInsets.only(bottom: 8),
                    child: _RepoCard(
                      r,
                      busy: _busy == r.id,
                      error: _error?.id == r.id ? _error!.text : null,
                      onMode: (m) => _mode(r, m),
                      onTune: () => _sheet(_TuneSheet(repo: r)),
                      onRemove: () => unawaited(_remove(r)),
                    ),
                  ),
              ],
          ],
        ],
      ],
    );
  }
}

/// A grey button as wide as its words.
class _Quiet extends StatelessWidget {
  const _Quiet({required this.label, required this.onTap, this.busy = false});
  final String label;
  final bool busy;
  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) => Row(
    mainAxisSize: MainAxisSize.min,
    children: [
      SizedBox(
        width: 180,
        child: CcPrimaryButton(label: label, secondary: true, busy: busy, onPressed: onTap),
      ),
    ],
  );
}

class _RepoCard extends StatelessWidget {
  const _RepoCard(
    this.r, {
    required this.busy,
    required this.error,
    required this.onMode,
    required this.onTune,
    required this.onRemove,
  });
  final RepoRow r;
  final bool busy;
  final String? error;
  final ValueChanged<RepoRowAccessMode> onMode;
  final VoidCallback onTune;
  final VoidCallback onRemove;

  @override
  Widget build(BuildContext context) {
    final l = L.of(context);
    final c = context.cc;
    final rw = r.accessMode == RepoRowAccessMode.readWrite;
    final build = r.settings?.buildCommand ?? '';
    // onboarding.tsx RepoLine: probed and a build command known
    final pending = rw && r.probe.state == RepoProbeState.pending;
    final probed = rw && r.probe.state == RepoProbeState.done && build.isNotEmpty;
    Widget word(String s, Color ink, [IconData? icon]) => Row(
      mainAxisSize: MainAxisSize.min,
      children: [
        if (icon != null) ...[Icon(icon, size: 13, color: ink), const SizedBox(width: 3)],
        Text(
          s,
          style: TextStyle(fontSize: 12.5, fontWeight: FontWeight.w600, color: ink),
        ),
      ],
    );
    return CcGlass(
      raised: true,
      padding: const EdgeInsets.fromLTRB(14, 12, 14, 8),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Row(
            children: [
              Expanded(
                child: Text(
                  _nameOf(r),
                  maxLines: 1,
                  overflow: TextOverflow.ellipsis,
                  style: TextStyle(fontSize: 15, fontWeight: FontWeight.w700, color: c.text),
                ),
              ),
              const SizedBox(width: 8),
              if (busy)
                const CupertinoActivityIndicator(radius: 8)
              else if (!rw)
                CcTag(l.obS2RoBadge)
              else if (pending)
                word(l.obS2Probing, c.text2)
              else if (probed)
                word(l.obS2Probed, c.inkGreen, CupertinoIcons.checkmark_alt)
              else
                word(l.mObRepoNeedsTune, c.inkOrange),
            ],
          ),
          const SizedBox(height: 3),
          Text(
            r.path,
            maxLines: 1,
            overflow: TextOverflow.ellipsis,
            style: TextStyle(fontFamily: 'Menlo', fontSize: 12, color: c.text3),
          ),
          if (probed) ...[
            const SizedBox(height: 8),
            Wrap(
              spacing: 6,
              runSpacing: 6,
              children: [
                _Fact(r.settings!.defaultBranch),
                _Fact(build),
                if (r.manualOverrides.isEmpty) _Fact(l.obS2AiGuess, ai: true),
              ],
            ),
          ] else if (rw && !pending) ...[
            const SizedBox(height: 8),
            Text(
              r.probe.state == RepoProbeState.failed ? l.mObRepoProbeFailed : l.mObRepoNoBuild,
              style: TextStyle(fontSize: 12.5, color: c.text2, height: 1.45),
            ),
          ],
          if (error != null) CcErrorText(error!),
          const SizedBox(height: 8),
          Row(
            children: [
              Expanded(
                child: Align(
                  alignment: Alignment.centerLeft,
                  child: ConstrainedBox(
                    constraints: const BoxConstraints(maxWidth: 196),
                    child: IgnorePointer(
                      ignoring: busy,
                      child: CcSegmented<RepoRowAccessMode>(
                        items: [
                          (RepoRowAccessMode.readOnly, obSeg(CupertinoIcons.eye, l.obS2Ro)),
                          (RepoRowAccessMode.readWrite, obSeg(CupertinoIcons.pencil, l.obS2Rw)),
                        ],
                        value: r.accessMode,
                        onChanged: onMode,
                      ),
                    ),
                  ),
                ),
              ),
              const SizedBox(width: 8),
              if (rw) ObLink(l.mObRepoTune, onTap: busy ? null : onTune),
              ObLink(l.mObRepoRemove, color: c.text2, onTap: busy ? null : onRemove),
            ],
          ),
        ],
      ),
    );
  }
}

/// A fact found in the repository: its branch, its build command.
class _Fact extends StatelessWidget {
  const _Fact(this.text, {this.ai = false});
  final String text;
  final bool ai;

  @override
  Widget build(BuildContext context) {
    final c = context.cc;
    return Container(
      padding: const EdgeInsets.symmetric(horizontal: 7, vertical: 3),
      decoration: BoxDecoration(
        color: ai ? tint(c.purple, .14) : c.fill,
        borderRadius: BorderRadius.circular(CcSize.rXs),
      ),
      child: Text(
        text,
        maxLines: 1,
        overflow: TextOverflow.ellipsis,
        style: TextStyle(
          fontFamily: ai ? null : 'Menlo',
          fontSize: 11.5,
          fontWeight: FontWeight.w600,
          color: ai ? c.inkPurple : c.text2,
        ),
      ),
    );
  }
}

/// 已移出 X · 撤销, for five seconds (oplog.tsx UndoBar).
class _UndoBar extends StatefulWidget {
  const _UndoBar({super.key, required this.name, required this.undo, required this.onGone});
  final String name;
  final Future<void> Function() undo;
  final VoidCallback onGone;

  @override
  State<_UndoBar> createState() => _UndoBarState();
}

class _UndoBarState extends State<_UndoBar> with SingleTickerProviderStateMixin {
  late final AnimationController _left = AnimationController(vsync: this, duration: const Duration(seconds: 5));
  bool _busy = false;
  String? _error;

  @override
  void initState() {
    super.initState();
    _left.addStatusListener((s) {
      if (s == AnimationStatus.completed && mounted) widget.onGone();
    });
    unawaited(_left.forward());
  }

  @override
  void dispose() {
    _left.dispose();
    super.dispose();
  }

  Future<void> _undo() async {
    _left.stop();
    setState(() => _busy = true);
    try {
      await widget.undo();
      if (mounted) widget.onGone();
    } on Object catch (e) {
      if (!mounted) return;
      setState(() {
        _busy = false;
        _error = obFailText(L.of(context), e);
      });
      unawaited(_left.forward(from: 0));
    }
  }

  @override
  Widget build(BuildContext context) {
    final l = L.of(context);
    final c = context.cc;
    return CcGlass(
      blur: true,
      shadow: true,
      radius: 14,
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        mainAxisSize: MainAxisSize.min,
        children: [
          Padding(
            padding: const EdgeInsets.fromLTRB(14, 0, 8, 0),
            child: Row(
              children: [
                Expanded(
                  child: Text(
                    _error ?? l.mObRepoRemoved(widget.name),
                    style: TextStyle(fontSize: 14, color: _error == null ? c.text : c.inkRed),
                  ),
                ),
                ObLink(l.mObRepoUndo, onTap: _busy ? null : () => unawaited(_undo())),
              ],
            ),
          ),
          AnimatedBuilder(
            animation: _left,
            builder: (_, _) => FractionallySizedBox(
              widthFactor: 1 - _left.value,
              child: Container(height: 3, color: c.focusRing),
            ),
          ),
        ],
      ),
    );
  }
}

/// 挑选仓库: one source at a time, searched on the server.
class _PickSheet extends ConsumerStatefulWidget {
  const _PickSheet({required this.code});
  final List<ConnectorRow> code;

  @override
  ConsumerState<_PickSheet> createState() => _PickSheetState();
}

class _PickSheetState extends ConsumerState<_PickSheet> {
  final _q = TextEditingController();
  late String _from = widget.code.first.id;
  Timer? _wait;

  /// what is ticked, per source: kept while the search or the source changes
  final _picked = <String, Set<String>>{};
  List<RemoteRepo> _items = const [];
  int? _next;
  int _asked = 0;
  String _said = '';
  bool _loading = true;
  bool _saving = false;
  String? _error;

  OnboardingNotifier get _ob => ref.read(onboardingProvider.notifier);
  int get _n => _picked.values.fold(0, (s, x) => s + x.length);

  @override
  void initState() {
    super.initState();
    _q.addListener(() {
      // the listener also hears the cursor
      if (_q.text.trim() == _said) return;
      _said = _q.text.trim();
      _wait?.cancel();
      _wait = Timer(const Duration(milliseconds: 300), () => unawaited(_load()));
    });
    unawaited(_load());
  }

  @override
  void dispose() {
    _wait?.cancel();
    _q.dispose();
    super.dispose();
  }

  Future<void> _load({int page = 1}) async {
    final asked = ++_asked;
    setState(() {
      _loading = true;
      _error = null;
      if (page == 1) _items = const [];
    });
    try {
      final r = await _ob.remote(_from, _said, page: page);
      if (!mounted || asked != _asked) return;
      setState(() {
        _items = [..._items, ...r.items];
        _next = r.hasMore ? int.tryParse(r.nextCursor ?? '') : null;
        _loading = false;
      });
    } on Object catch (e) {
      if (!mounted || asked != _asked) return;
      setState(() {
        _loading = false;
        _error = obFailText(L.of(context), e);
      });
    }
  }

  Future<void> _add() async {
    setState(() {
      _saving = true;
      _error = null;
    });
    try {
      await _ob.attach({
        for (final e in _picked.entries)
          if (e.value.isNotEmpty) e.key: e.value.toList(),
      });
      if (mounted) Navigator.of(context).pop();
    } on Object catch (e) {
      if (mounted) {
        setState(() {
          _saving = false;
          _error = obFailText(L.of(context), e);
        });
      }
    }
  }

  @override
  Widget build(BuildContext context) {
    final l = L.of(context);
    final c = context.cc;
    final repos = ref.watch(onboardingProvider).value?.repos ?? const <RepoRow>[];
    final joined = {
      for (final r in repos)
        if (r.connectorId == _from) r.remoteRepoId,
    };
    final mine = _picked.putIfAbsent(_from, () => {});
    final groups = <String, List<RemoteRepo>>{};
    for (final r in _items) {
      final cut = r.path.lastIndexOf('/');
      groups.putIfAbsent(cut < 0 ? '' : r.path.substring(0, cut), () => []).add(r);
    }
    return CcSheet(
      footer: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        mainAxisSize: MainAxisSize.min,
        children: [
          if (_error != null && _items.isNotEmpty) ObBox(_error!),
          const SizedBox(height: 12),
          CcPrimaryButton(label: l.mObPkAdd(_n), busy: _saving, onPressed: _n == 0 ? null : () => unawaited(_add())),
        ],
      ),
      children: [
        ObSheetHead(l.mObPkTitle),
        if (widget.code.length > 1)
          ObPills(
            children: [
              for (final x in widget.code)
                ObPill(
                  label: x.name,
                  on: x.id == _from,
                  onTap: () {
                    if (x.id == _from) return;
                    _from = x.id;
                    unawaited(_load());
                  },
                ),
            ],
          ),
        const SizedBox(height: 8),
        CcInput(
          controller: _q,
          icon: CupertinoIcons.search,
          verbatim: true,
          placeholder: l.obPkSearch,
          trailing: _loading || _error != null
              ? null
              : Text(
                  l.obPkHits('${_items.length}${_next == null ? '' : '+'}'),
                  style: TextStyle(fontSize: 12, color: c.text3),
                ),
        ),
        if (_error != null && _items.isEmpty) ObBox(_error!, link: (l.rsRetry, () => unawaited(_load()))),
        if (!_loading && _error == null && _items.isEmpty)
          Padding(
            padding: const EdgeInsets.symmetric(vertical: 24),
            child: Text(
              l.obPkNone,
              textAlign: TextAlign.center,
              style: TextStyle(fontSize: 13, color: c.text3),
            ),
          ),
        for (final g in groups.entries) ...[
          Padding(
            padding: const EdgeInsets.fromLTRB(4, 12, 4, 7),
            child: Text(
              g.key,
              style: TextStyle(fontSize: 13, fontWeight: FontWeight.w600, color: c.text2),
            ),
          ),
          CcCard(
            children: [
              for (final r in g.value)
                _PickRow(
                  r,
                  joined: joined.contains(r.remoteId),
                  on: mine.contains(r.remoteId),
                  onTap: () =>
                      setState(() => mine.contains(r.remoteId) ? mine.remove(r.remoteId) : mine.add(r.remoteId)),
                ),
            ],
          ),
        ],
        if (_loading)
          Padding(
            padding: const EdgeInsets.symmetric(vertical: 20),
            child: Row(
              mainAxisAlignment: MainAxisAlignment.center,
              children: [
                const CupertinoActivityIndicator(radius: 8),
                const SizedBox(width: 8),
                Text(l.obPkLoading, style: TextStyle(fontSize: 13, color: c.text3)),
              ],
            ),
          )
        else if (_next != null)
          Center(
            child: ObLink(l.mObPkMore, onTap: () => unawaited(_load(page: _next!))),
          ),
        ObHint(l.mObPkNote),
      ],
    );
  }
}

class _PickRow extends StatelessWidget {
  const _PickRow(this.r, {required this.joined, required this.on, required this.onTap});
  final RemoteRepo r;
  final bool joined;
  final bool on;
  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) {
    final l = L.of(context);
    final c = context.cc;
    return GestureDetector(
      behavior: HitTestBehavior.opaque,
      onTap: joined ? null : onTap,
      child: Opacity(
        opacity: joined ? .55 : 1,
        child: Padding(
          padding: const EdgeInsets.symmetric(vertical: 11),
          child: Row(
            children: [
              CcCheckMark(on: joined || on),
              const SizedBox(width: 12),
              Expanded(
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Text(
                      r.name,
                      maxLines: 1,
                      overflow: TextOverflow.ellipsis,
                      style: TextStyle(fontSize: 15, fontWeight: FontWeight.w600, color: c.text),
                    ),
                    const SizedBox(height: 2),
                    Text(
                      [if ((r.description ?? '').isNotEmpty) r.description!, l.obPkBranch(r.defaultBranch)].join(' · '),
                      maxLines: 1,
                      overflow: TextOverflow.ellipsis,
                      style: TextStyle(fontSize: 12, color: c.text3),
                    ),
                  ],
                ),
              ),
              if (joined) Text(l.mObPkJoined, style: TextStyle(fontSize: 12, color: c.text3)),
            ],
          ),
        ),
      ),
    );
  }
}

/// 微调: what was guessed from the repository, put right by hand.
class _TuneSheet extends ConsumerStatefulWidget {
  const _TuneSheet({required this.repo});
  final RepoRow repo;

  @override
  ConsumerState<_TuneSheet> createState() => _TuneSheetState();
}

class _TuneSheetState extends ConsumerState<_TuneSheet> {
  late RepoRow _r = widget.repo;
  late String _branch;
  late String? _pm;
  final _build = TextEditingController();
  final _test = TextEditingController();
  bool _busy = false;
  String? _error;

  OnboardingNotifier get _ob => ref.read(onboardingProvider.notifier);

  @override
  void initState() {
    super.initState();
    _fill();
  }

  void _fill() {
    final s = _r.settings;
    _branch = s?.defaultBranch ?? '';
    _pm = s?.packageManager?.json;
    _build.text = s?.buildCommand ?? '';
    _test.text = s?.testCommand ?? '';
  }

  @override
  void dispose() {
    _build.dispose();
    _test.dispose();
    super.dispose();
  }

  Future<void> _run(Future<void> Function() fn) async {
    setState(() {
      _busy = true;
      _error = null;
    });
    try {
      await fn();
    } on Object catch (e) {
      if (mounted) setState(() => _error = obFailText(L.of(context), e));
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  Future<void> _save() => _run(() async {
    final s = _r.settings;
    String? or(TextEditingController t) => t.text.trim().isEmpty ? null : t.text.trim();
    final changed = <String, String?>{
      if (_branch.isNotEmpty && _branch != s?.defaultBranch) 'default_branch': _branch,
      if (_pm != s?.packageManager?.json) 'package_manager': _pm,
      if (or(_build) != s?.buildCommand) 'build_command': or(_build),
      if (or(_test) != s?.testCommand) 'test_command': or(_test),
    };
    if (changed.isNotEmpty) await _ob.tune(_r, settings: changed);
    if (mounted) Navigator.of(context).pop();
  });

  Future<void> _reset() => _run(() async {
    final row = await _ob.tune(_r, reset: _r.manualOverrides);
    if (mounted) {
      setState(() {
        _r = row;
        _fill();
      });
    }
  });

  @override
  Widget build(BuildContext context) {
    final l = L.of(context);
    final c = context.cc;
    return CcSheet(
      footer: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        mainAxisSize: MainAxisSize.min,
        children: [
          if (_error != null) ObBox(_error!),
          const SizedBox(height: 14),
          CcPrimaryButton(label: l.mObSave, busy: _busy, onPressed: () => unawaited(_save())),
        ],
      ),
      children: [
        ObSheetHead(l.mObTnTitle(_nameOf(_r))),
        ObLabel(l.obTnDefaultBranch),
        GestureDetector(
          behavior: HitTestBehavior.opaque,
          onTap: () async {
            final b = await showCupertinoModalPopup<String>(
              context: context,
              builder: (_) => _BranchSheet(repo: _r.id, now: _branch),
            );
            if (b != null && mounted) setState(() => _branch = b);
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
                  child: Row(
                    children: [
                      Flexible(
                        child: Text(
                          _branch,
                          maxLines: 1,
                          overflow: TextOverflow.ellipsis,
                          style: TextStyle(fontSize: 15, fontWeight: FontWeight.w600, color: c.text),
                        ),
                      ),
                      const SizedBox(width: 8),
                      if (_branch.isNotEmpty && _branch == _r.detected?.defaultBranch)
                        Text(l.obTnDefaultBranchGuess, style: TextStyle(fontSize: 13, color: c.text3)),
                    ],
                  ),
                ),
                Icon(CupertinoIcons.chevron_down, size: 14, color: c.text2),
              ],
            ),
          ),
        ),
        ObLabel(l.mObTnPm),
        CcSegmented<String?>(
          items: [for (final x in PackageManager.$valuesDefined) (x.json, Text(x.json!))],
          value: _pm,
          onChanged: (x) => setState(() => _pm = x),
        ),
        ObLabel(l.mObTnBuild),
        CcInput(controller: _build, code: true),
        ObHint(l.mObTnBuildHint),
        ObLabel(l.obTnTestCommand),
        CcInput(controller: _test, code: true),
        if (_r.manualOverrides.isNotEmpty)
          Align(
            alignment: Alignment.centerLeft,
            child: ObLink(l.obTnResetAll, onTap: _busy ? null : () => unawaited(_reset())),
          ),
        ObHint(l.mObTnMergeNote),
      ],
    );
  }
}

/// The branches of the remote repository, to pick 主干分支 from.
class _BranchSheet extends ConsumerStatefulWidget {
  const _BranchSheet({required this.repo, required this.now});
  final String repo;
  final String now;

  @override
  ConsumerState<_BranchSheet> createState() => _BranchSheetState();
}

class _BranchSheetState extends ConsumerState<_BranchSheet> {
  List<String>? _all;
  String? _error;

  @override
  void initState() {
    super.initState();
    unawaited(_load());
  }

  Future<void> _load() async {
    setState(() => _error = null);
    try {
      final b = await ref.read(onboardingProvider.notifier).branches(widget.repo);
      if (mounted) setState(() => _all = b);
    } on Object catch (e) {
      if (mounted) setState(() => _error = obFailText(L.of(context), e));
    }
  }

  @override
  Widget build(BuildContext context) {
    final l = L.of(context);
    final c = context.cc;
    return CcSheet(
      children: [
        ObSheetHead(l.obTnDefaultBranch),
        if (_error != null)
          ObBox(_error!, link: (l.rsRetry, () => unawaited(_load())))
        else if (_all == null)
          Padding(
            padding: const EdgeInsets.symmetric(vertical: 24),
            child: Text(
              l.obTnBranchesLoading,
              textAlign: TextAlign.center,
              style: TextStyle(fontSize: 13, color: c.text3),
            ),
          )
        else
          CcCard(
            children: [
              for (final b in _all!)
                GestureDetector(
                  behavior: HitTestBehavior.opaque,
                  onTap: () => Navigator.of(context).pop(b),
                  child: SizedBox(
                    height: CcSize.mBtnH,
                    child: Row(
                      children: [
                        Expanded(
                          child: Text(
                            b,
                            maxLines: 1,
                            overflow: TextOverflow.ellipsis,
                            style: TextStyle(fontSize: 15, color: b == widget.now ? c.inkBlue : c.text),
                          ),
                        ),
                        if (b == widget.now) Icon(CupertinoIcons.checkmark_alt, size: 18, color: c.inkBlue),
                      ],
                    ),
                  ),
                ),
            ],
          ),
      ],
    );
  }
}
