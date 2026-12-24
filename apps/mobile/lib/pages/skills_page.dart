// Skills (定稿图 `移动端-Skills与设置` screens 1–2, 07 M3f): the tab lists the caller's own rules and the
// built-in ones; a rule opens its draft (picked up where the PC left it), saved here and enabled to projects.
// With none of their own yet, the empty card of `移动端-空状态-2` offers 在线新建 / 导入 / 复制内置的改.
import 'package:cupertino_ui/cupertino_ui.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:intl/intl.dart';

import '../api/export.dart';
import '../core/ai_colleague.dart';
import '../core/session.dart';
import '../core/skills.dart';
import '../core/theme.dart';
import '../gen/tokens.dart';
import '../l10n/app_localizations.dart';
import '../ui/page_parts.dart';
import '../ui/widgets.dart';
import 'ai_parts.dart' show AiMark;
import 'skill_import_page.dart';

enum _Filter { all, coding, verify, card }

String _hm(String iso) => DateFormat.Hm().format(DateTime.parse(iso).toLocal());

class SkillsPage extends ConsumerStatefulWidget {
  const SkillsPage({super.key});

  @override
  ConsumerState<SkillsPage> createState() => _SkillsPageState();
}

class _SkillsPageState extends ConsumerState<SkillsPage> {
  var _filter = _Filter.all;

  void _open(String? id) => Navigator.of(context).push(CupertinoPageRoute<void>(builder: (_) => SkillEditPage(id: id)));

  void _import() => Navigator.of(context).push(CupertinoPageRoute<void>(builder: (_) => const SkillImportPage()));

  @override
  Widget build(BuildContext context) {
    final l = L.of(context);
    final c = context.cc;
    final async = ref.watch(skillsProvider);
    final list = async.value;
    bool keep(SkillListItem s) => switch (_filter) {
      _Filter.all => true,
      _Filter.coding => s.kind == SkillListItemKind.coding,
      _Filter.verify => s.kind == SkillListItemKind.verify,
      _Filter.card => (s.kind == SkillListItemKind.card || s.kind == SkillListItemKind.layout),
    };
    final mine = list?.items.where((s) => !isBuiltin(s) && keep(s)).toList() ?? const [];
    final builtin = list?.items.where((s) => isBuiltin(s) && keep(s)).toList() ?? const [];
    final noneOfMine = list != null && !list.items.any((s) => !isBuiltin(s));
    return CustomScrollView(
      physics: const BouncingScrollPhysics(parent: AlwaysScrollableScrollPhysics()),
      slivers: [
        CupertinoSliverRefreshControl(onRefresh: () => ref.refresh(skillsProvider.future)),
        SliverPadding(
          padding: const EdgeInsets.fromLTRB(18, 12, 18, 24 + CcSize.mTabbarH + 30),
          sliver: SliverList.list(
            children: [
              Row(
                crossAxisAlignment: CrossAxisAlignment.end,
                children: [
                  Expanded(
                    child: Column(
                      crossAxisAlignment: CrossAxisAlignment.start,
                      children: [
                        Text(
                          l.mSkSub,
                          style: TextStyle(fontSize: 13, fontWeight: FontWeight.w600, color: c.text2),
                        ),
                        Text(
                          l.skTitle,
                          style: TextStyle(fontSize: 34, fontWeight: FontWeight.w800, color: c.text, height: 1.15),
                        ),
                      ],
                    ),
                  ),
                  _RoundButton(icon: CupertinoIcons.arrow_down_to_line, onTap: _import),
                  const SizedBox(width: 10),
                  _RoundButton(icon: CupertinoIcons.add, blue: true, onTap: () => _open(null)),
                ],
              ),
              const SizedBox(height: 12),
              CcSegmented<_Filter>(
                items: [
                  (_Filter.all, Text(l.mSkAll)),
                  (_Filter.coding, Text(l.skKindCoding)),
                  (_Filter.verify, Text(l.skKindVerify)),
                  (_Filter.card, Text(l.skKindCard)),
                ],
                value: _filter,
                onChanged: (f) => setState(() => _filter = f),
              ),
              if (list == null)
                Padding(
                  padding: const EdgeInsets.only(top: 40),
                  child: async.hasError
                      ? Column(
                          children: [
                            Text(l.mHomeLoadFailed, style: TextStyle(fontSize: 15, color: c.text2)),
                            CupertinoButton(onPressed: () => ref.invalidate(skillsProvider), child: Text(l.mHomeRetry)),
                          ],
                        )
                      : const CupertinoActivityIndicator(),
                )
              else ...[
                if (!noneOfMine) _Group(title: l.skGroupMine, n: mine.length),
                if (noneOfMine)
                  _Empty(
                    builtin: list.items.where(isBuiltin).length,
                    onNew: () => _open(null),
                    onImport: _import,
                    onCopy: list.items.where(isBuiltin).isEmpty
                        ? null
                        : () => _open(list.items.firstWhere(isBuiltin).id),
                  )
                else if (mine.isNotEmpty)
                  CcGroup(
                    rows: [for (final s in mine) _SkillRow(s, people: list.people, onTap: () => _open(s.id))],
                  ),
                if (builtin.isNotEmpty) ...[
                  _Group(title: l.skGroupBuiltin, n: builtin.length),
                  CcGroup(
                    rows: [for (final s in builtin) _SkillRow(s, people: list.people, onTap: () => _open(s.id))],
                  ),
                ],
              ],
            ],
          ),
        ),
      ],
    );
  }
}

class _RoundButton extends StatelessWidget {
  const _RoundButton({required this.icon, required this.onTap, this.blue = false});
  final IconData icon;
  final VoidCallback onTap;
  final bool blue;

  @override
  Widget build(BuildContext context) {
    final c = context.cc;
    return GestureDetector(
      onTap: onTap,
      child: Container(
        width: 44,
        height: 44,
        decoration: BoxDecoration(
          color: blue ? c.btnPriBg : c.glass2,
          shape: BoxShape.circle,
          border: blue ? null : Border.all(color: c.stroke),
        ),
        child: Icon(icon, size: 20, color: blue ? const Color(0xFFFFFFFF) : c.text2),
      ),
    );
  }
}

class _Group extends StatelessWidget {
  const _Group({required this.title, required this.n});
  final String title;
  final int n;

  @override
  Widget build(BuildContext context) {
    final c = context.cc;
    return Padding(
      padding: const EdgeInsets.fromLTRB(6, 16, 4, 8),
      child: Row(
        children: [
          Text(
            title,
            style: TextStyle(fontSize: 15, fontWeight: FontWeight.w600, color: c.text2),
          ),
          const SizedBox(width: 8),
          Container(
            padding: const EdgeInsets.symmetric(horizontal: 7, vertical: 1),
            decoration: BoxDecoration(color: c.fill, borderRadius: BorderRadius.circular(9)),
            child: Text(
              '$n',
              style: TextStyle(fontSize: 12, fontWeight: FontWeight.w600, color: c.text2),
            ),
          ),
        ],
      ),
    );
  }
}

/// The kind's mark: an eye for 验证, code brackets for 编码.
/// 改代码蓝、验证绿、出卡紫（skills-page.tsx KindIcon）
class _KindMark extends StatelessWidget {
  const _KindMark(this.kind);
  final SkillListItemKind kind;

  @override
  Widget build(BuildContext context) {
    final c = context.cc;
    final (bg, icon) = switch (kind) {
      SkillListItemKind.verify => (c.green, CupertinoIcons.eye),
      SkillListItemKind.card || SkillListItemKind.layout => (c.purple, CupertinoIcons.square_stack_3d_up),
      // 团队同事的青绿色 (skills.css `.sk-ic.is-triage`)
      SkillListItemKind.triage => (c.teal, CupertinoIcons.square_stack_3d_up),
      _ => (c.blue, CupertinoIcons.chevron_left_slash_chevron_right),
    };
    return Container(
      width: 40,
      height: 40,
      decoration: BoxDecoration(color: bg, borderRadius: BorderRadius.circular(CcSize.rMd)),
      child: Icon(icon, size: 20, color: const Color(0xFFFFFFFF)),
    );
  }
}

class _SkillRow extends StatelessWidget {
  const _SkillRow(this.s, {required this.people, required this.onTap});
  final SkillListItem s;
  final Map<String, String> people;
  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) {
    final l = L.of(context);
    final c = context.cc;
    final d = s.draft;
    final using = s.usage.map((u) => u.projectName).toList();
    final sub = d != null
        ? '${l.skUseDraft(s.latest.versionNo + 1)} · ${l.mSkSaved(_hm(d.savedAt))}'
        // a new, imported or copied one not enabled anywhere yet (skills-page.tsx useText)
        : s.status == SkillListItemStatus.draft
        ? l.skUseDraft(s.latest.versionNo)
        : s.everywhere
        ? l.skUseEverywhere
        // 出卡的不按项目启用，发布了就能在建定时的时候点名 (skills-page.tsx useText)
        : (s.kind == SkillListItemKind.card || s.kind == SkillListItemKind.layout)
        ? l.skUseCard(s.latest.versionNo)
        : s.kind == SkillListItemKind.triage
        ? l.skUseTriage(s.latest.versionNo)
        : using.isEmpty
        ? l.skUseNone
        : l.mSkUsing(using.join(' · '));
    return GestureDetector(
      behavior: HitTestBehavior.opaque,
      onTap: onTap,
      child: Padding(
        padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 10),
        child: Row(
          children: [
            _KindMark(s.kind),
            const SizedBox(width: 12),
            Expanded(
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Text(
                    d?.name ?? s.name,
                    maxLines: 1,
                    overflow: TextOverflow.ellipsis,
                    style: TextStyle(fontSize: 16, fontWeight: FontWeight.w700, color: c.text),
                  ),
                  const SizedBox(height: 3),
                  Text(
                    sub,
                    maxLines: 1,
                    overflow: TextOverflow.ellipsis,
                    style: TextStyle(fontSize: 13, color: c.text3),
                  ),
                ],
              ),
            ),
            if (d != null || s.status == SkillListItemStatus.draft)
              CcTag(l.skDraft, tone: CcTagTone.orange)
            else if (isBuiltin(s))
              CcTag(l.skSrcOfficial),
          ],
        ),
      ),
    );
  }
}

/// 还没有自己的 Skill (`移动端-空状态-2` screen 2): the mark, how many built-in rules Bot uses, and three ways in.
class _Empty extends StatelessWidget {
  const _Empty({required this.builtin, required this.onNew, required this.onImport, required this.onCopy});
  final int builtin;
  final VoidCallback onNew;
  final VoidCallback onImport;

  /// null when there is no built-in rule to copy
  final VoidCallback? onCopy;

  @override
  Widget build(BuildContext context) {
    final l = L.of(context);
    final c = context.cc;
    return Padding(
      padding: const EdgeInsets.only(top: 14, bottom: 4),
      child: Column(
        children: [
          Container(
            width: 60,
            height: 60,
            decoration: BoxDecoration(
              gradient: LinearGradient(
                begin: Alignment.topCenter,
                end: Alignment.bottomCenter,
                colors: [c.purple.withValues(alpha: 0.75), c.purple],
              ),
              borderRadius: BorderRadius.circular(CcSize.rLg),
            ),
            child: const Icon(CupertinoIcons.layers_alt_fill, size: 30, color: Color(0xFFFFFFFF)),
          ),
          const SizedBox(height: 14),
          Text(
            l.skEmptyTitle,
            style: TextStyle(fontSize: 20, fontWeight: FontWeight.w700, color: c.text),
          ),
          const SizedBox(height: 4),
          Text(l.skEmptySub(builtin), style: TextStyle(fontSize: 13, color: c.text2)),
          const SizedBox(height: 14),
          IntrinsicHeight(
            child: Row(
              crossAxisAlignment: CrossAxisAlignment.stretch,
              children: [
                _Way(CupertinoIcons.add, c.blue, l.skEmptyNew, l.mSkEmptyNewSub, onNew, first: true),
                const SizedBox(width: 8),
                _Way(CupertinoIcons.arrow_down_to_line, c.text3, l.skEmptyImport, l.mSkEmptyImportSub, onImport),
                const SizedBox(width: 8),
                _Way(CupertinoIcons.doc_on_doc, c.green, l.mSkEmptyCopy, l.mSkEmptyCopySub, onCopy),
              ],
            ),
          ),
        ],
      ),
    );
  }
}

/// One way to a first Skill; the first is outlined as the suggested one.
class _Way extends StatelessWidget {
  const _Way(this.icon, this.color, this.title, this.sub, this.onTap, {this.first = false});
  final IconData icon;
  final Color color;
  final String title;
  final String sub;
  final VoidCallback? onTap;
  final bool first;

  @override
  Widget build(BuildContext context) {
    final c = context.cc;
    return Expanded(
      child: GestureDetector(
        behavior: HitTestBehavior.opaque,
        onTap: onTap,
        child: Container(
          padding: const EdgeInsets.fromLTRB(10, 10, 8, 10),
          decoration: BoxDecoration(
            color: first ? c.blue.withValues(alpha: 0.1) : c.fill,
            borderRadius: BorderRadius.circular(CcSize.rMd),
            border: Border.all(color: first ? c.blue.withValues(alpha: 0.55) : c.fill, width: 1.5),
          ),
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Container(
                width: 24,
                height: 24,
                decoration: BoxDecoration(color: color, borderRadius: BorderRadius.circular(CcSize.rSm)),
                child: Icon(icon, size: 15, color: const Color(0xFFFFFFFF)),
              ),
              const SizedBox(height: 8),
              Text(
                title,
                style: TextStyle(fontSize: 14, fontWeight: FontWeight.w700, color: c.text),
              ),
              const SizedBox(height: 3),
              Text(sub, style: TextStyle(fontSize: 11, height: 1.35, color: c.text2)),
            ],
          ),
        ),
      ),
    );
  }
}

/// 编辑草稿 (screen 2): a new Skill when [id] is null; a built-in one reads only, with 复制一份来改.
class SkillEditPage extends ConsumerStatefulWidget {
  const SkillEditPage({super.key, required this.id});
  final String? id;

  @override
  ConsumerState<SkillEditPage> createState() => _SkillEditPageState();
}

class _SkillEditPageState extends ConsumerState<SkillEditPage> {
  late String? _id = widget.id;
  final _name = TextEditingController();
  final _desc = TextEditingController();
  final _body = TextEditingController();
  var _kind = SaveSkillDraftRequestKind.coding;
  bool _filled = false;
  bool _busy = false;

  /// suggestions put aside while the page is open (skills-page.tsx dropped)
  final _dropped = <int>{};
  String? _error;
  String? _savedAt;

  @override
  void initState() {
    super.initState();
    for (final t in [_name, _desc, _body]) {
      t.addListener(() => setState(() {}));
    }
  }

  @override
  void dispose() {
    _name.dispose();
    _desc.dispose();
    _body.dispose();
    super.dispose();
  }

  void _fill(SkillDetail d) {
    final f = d.draft;
    _name.text = f?.name ?? d.name;
    _desc.text = f?.description ?? d.description;
    _body.text = f?.body ?? d.latest.body;
    _kind = switch (f?.kind.json ?? d.kind.json) {
      'verify' => SaveSkillDraftRequestKind.verify,
      'layout' => SaveSkillDraftRequestKind.layout,
      'triage' => SaveSkillDraftRequestKind.triage,
      'card' => SaveSkillDraftRequestKind.card,
      _ => SaveSkillDraftRequestKind.coding,
    };
    _savedAt = f?.savedAt;
    _filled = true;
  }

  /// 用这一版: the text, and the name and description where still empty (skills-page.tsx apply)
  void _take(AiSuggestion a) => setState(() {
    if (_name.text.trim().isEmpty && a.name != null) _name.text = a.name!;
    if (_desc.text.trim().isEmpty && a.description != null) _desc.text = a.description!;
    _body.text = a.body;
  });

  bool _dirty(SkillDetail? d) {
    if (d == null) return _name.text.trim().isNotEmpty || _body.text.trim().isNotEmpty;
    final f = d.draft;
    return _name.text != (f?.name ?? d.name) ||
        _desc.text != (f?.description ?? d.description) ||
        _body.text != (f?.body ?? d.latest.body);
  }

  Future<SkillDetail?> _save() async {
    final l = L.of(context);
    setState(() {
      _busy = true;
      _error = null;
    });
    try {
      final d = await ref
          .read(skillProvider(_id).notifier)
          .save(name: _name.text, kind: _kind, description: _desc.text, body: _body.text);
      if (_id == null) {
        // the new Skill's own page from now on
        ref.invalidate(skillProvider(d.id));
        setState(() => _id = d.id);
      }
      setState(() {
        _busy = false;
        _filled = false;
      });
      return d;
    } on ApiFailure catch (e) {
      setState(() {
        _busy = false;
        _error = e.offline || e.message.isEmpty ? l.mLoginServerDown : e.message;
      });
      return null;
    }
  }

  Future<void> _copy(String sid) async {
    final l = L.of(context);
    setState(() => _busy = true);
    try {
      final d = await ref.read(skillProvider(_id).notifier).copy(sid);
      if (!mounted) return;
      await Navigator.of(context).pushReplacement(CupertinoPageRoute<void>(builder: (_) => SkillEditPage(id: d.id)));
    } on ApiFailure catch (e) {
      setState(() {
        _busy = false;
        _error = e.offline || e.message.isEmpty ? l.mLoginServerDown : e.message;
      });
    }
  }

  /// 出卡、搭界面、分诊的 Skill 不按项目启用，发布了就能选用 (skills-page.tsx `card`; the server refuses projects)
  static bool _publishOnly(SkillDetailKind? k) =>
      k == SkillDetailKind.card || k == SkillDetailKind.layout || k == SkillDetailKind.triage;

  Future<void> _publish(SkillDetail d) async {
    final l = L.of(context);
    if (_dirty(d) && await _save() == null) return;
    setState(() {
      _busy = true;
      _error = null;
    });
    try {
      final done = await ref.read(skillProvider(d.id).notifier).publish();
      if (mounted) setState(() => _fill(done));
    } on ApiFailure catch (e) {
      if (mounted) setState(() => _error = e.offline || e.message.isEmpty ? l.mLoginServerDown : e.message);
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  Future<void> _enable(SkillDetail d) async {
    var cur = d;
    if (_dirty(d)) {
      final saved = await _save();
      if (saved == null) return;
      cur = saved;
    }
    if (!mounted) return;
    await showCupertinoModalPopup<void>(
      context: context,
      builder: (_) => _EnableSheet(id: cur.id),
    );
  }

  /// the last thing asked about this Skill, when it came back with a suggestion not put aside
  ({int id, AiSuggestion card})? _suggestion(String sid) {
    final topic = ref.watch(aboutTopicProvider(AiAbout.skill(sid)));
    if (topic == null) return null;
    final last = askedAbout(
      ref.watch(aiSessionProvider(topic)),
      (r) => r.kind == AiRefKind.skill && r.skillId == sid,
    ).lastOrNull?.suggestion;
    return last == null || _dropped.contains(last.id) ? null : last;
  }

  @override
  Widget build(BuildContext context) {
    final l = L.of(context);
    final c = context.cc;
    final async = ref.watch(skillProvider(_id));
    final d = async.value;
    if (d != null && !_filled) _fill(d);
    final readOnly = d != null && !d.editable;
    final loading = _id != null && d == null;
    final next = (d?.latest.versionNo ?? 0) + (d?.draft != null ? 1 : 0);
    final ready = _name.text.trim().isNotEmpty && _body.text.trim().isNotEmpty;
    return CcPushedPage(
      child: Stack(
        children: [
          Column(
            children: [
              CcNavBar(
                back: l.skTitle,
                title: readOnly ? (d.name) : (_id == null ? l.skHeadNew : l.mSkEdit),
                trailing: readOnly || loading
                    ? null
                    : GestureDetector(
                        behavior: HitTestBehavior.opaque,
                        onTap: !_busy && ready ? _save : null,
                        child: Text(
                          l.mSkSave,
                          style: TextStyle(
                            fontSize: 16,
                            fontWeight: FontWeight.w600,
                            color: ready ? c.inkBlue : c.text3,
                          ),
                        ),
                      ),
              ),
              Expanded(
                child: loading
                    ? Center(
                        child: async.hasError
                            ? CupertinoButton(
                                onPressed: () => ref.invalidate(skillProvider(_id)),
                                child: Text(l.mHomeRetry),
                              )
                            : const CupertinoActivityIndicator(),
                      )
                    : ListView(
                        padding: const EdgeInsets.fromLTRB(16, 4, 16, ccDockRoom),
                        children: [
                          if (readOnly)
                            _Banner(icon: CupertinoIcons.lock, text: l.skHeadBuiltin(d.latest.versionNo))
                          else if (_savedAt != null)
                            _Banner(icon: CupertinoIcons.desktopcomputer, text: l.mSkResume(_hm(_savedAt!))),
                          if (_id == null) ...[
                            CcSection(l.skFKind),
                            CcSegmented<SaveSkillDraftRequestKind>(
                              items: [
                                (SaveSkillDraftRequestKind.coding, Text(l.skKindCoding)),
                                (SaveSkillDraftRequestKind.verify, Text(l.skKindVerify)),
                                (SaveSkillDraftRequestKind.card, Text(l.skKindCard)),
                              ],
                              value: _kind,
                              onChanged: (k) => setState(() => _kind = k),
                            ),
                          ],
                          CcSection(l.skFName),
                          SkillField(controller: _name, placeholder: l.skFNamePh, readOnly: readOnly),
                          CcSection(l.mSkDesc),
                          SkillField(controller: _desc, placeholder: l.skFDescPh, readOnly: readOnly, lines: 2),
                          CcSection(l.skFBody, note: 'Markdown'),
                          SkillField(
                            controller: _body,
                            placeholder: l.skFBodyPh,
                            readOnly: readOnly,
                            lines: 10,
                            code: true,
                          ),
                          // AI 帮你改 asked on the computer or in AI 同事: its last suggestion, under the text
                          if (!readOnly && d != null)
                            if (_suggestion(d.id) case final x?) ...[
                              const SizedBox(height: 10),
                              _SuggestionCard(
                                card: x.card,
                                body: _body.text,
                                rev: d.rev,
                                onTake: () => _take(x.card),
                                onDrop: () => setState(() => _dropped.add(x.id)),
                              ),
                            ],
                          if (_error != null) CcErrorText(_error!),
                        ],
                      ),
              ),
            ],
          ),
          if (!loading)
            Positioned(
              left: 0,
              right: 0,
              bottom: 0,
              child: readOnly
                  ? CcDock(
                      child: CcPrimaryButton(label: l.skCopy, busy: _busy, onPressed: () => _copy(d.id)),
                    )
                  : _publishOnly(d?.kind)
                  ? Builder(
                      builder: (_) {
                        // a draft or unsaved text goes out as the next version; a copy not yet published
                        // goes out as it is (skills-page.tsx `publish`)
                        final changed = d!.draft != null || _dirty(d);
                        final publish = changed || d.status == SkillDetailStatus.draft;
                        return CcDock(
                          // where each kind is used (skills-page.tsx EditorRail)
                          note: switch (d.kind) {
                            SkillDetailKind.layout => l.skRailLayoutHow,
                            SkillDetailKind.triage => l.skRailTriageHow,
                            _ => l.skRailCardHow(d.name),
                          },
                          child: CcPrimaryButton(
                            label: publish
                                ? l.skRailPublish(d.latest.versionNo + (changed ? 1 : 0))
                                : l.skRailPublished(d.latest.versionNo),
                            busy: _busy,
                            onPressed: !ready || !publish ? null : () => _publish(d),
                          ),
                        );
                      },
                    )
                  : CcDock(
                      note: d == null ? l.skEmptyNote : l.mSkNext(d.latest.versionNo),
                      child: CcPrimaryButton(
                        label: l.mSkEnable,
                        busy: _busy,
                        onPressed: d == null || !ready || next == 0 ? null : () => _enable(d),
                      ),
                    ),
            ),
        ],
      ),
    );
  }
}

/// 建议稿 (定稿图 `移动端-Skills与设置` screen 2; ai-refs.tsx SuggestionCard): where it changes, the changed lines,
/// 不用 / 用这一版. One already in the text says so; one written against an older draft is not taken as it is.
class _SuggestionCard extends StatelessWidget {
  const _SuggestionCard({
    required this.card,
    required this.body,
    required this.rev,
    required this.onTake,
    required this.onDrop,
  });
  final AiSuggestion card;
  final String body;
  final int rev;
  final VoidCallback onTake;
  final VoidCallback onDrop;

  /// 「加在第 7 行」「加 2 行、删 1 行」 (ai-refs.tsx suggestionNote)
  static String note(L l, String before, String after) {
    final d = lineDiff(before, after);
    if (before.trim().isEmpty) return l.aiSugDrafted(after.split('\n').length);
    final adds = [
      for (final x in d)
        if (x.kind == 'add') x.no,
    ];
    final dels = d.where((x) => x.kind == 'del').length;
    if (adds.isEmpty && dels == 0) return l.aiSugSame;
    if (dels > 0) return l.aiSugChanged(adds.length, dels);
    final from = adds.first;
    if (adds.length == 1) return l.aiSugAddedOne(from);
    return adds.last - from == adds.length - 1 ? l.aiSugAddedRange(from, adds.last) : l.aiSugAdded(adds.length);
  }

  @override
  Widget build(BuildContext context) {
    final l = L.of(context);
    final c = context.cc;
    final same = body == card.body;
    final stale = !same && rev != card.rev;
    final changed = [
      for (final x in lineDiff(body, card.body))
        if (x.kind != 'same') x,
    ];
    Widget button(String label, bool take) => Expanded(
      flex: take ? 14 : 10,
      child: GestureDetector(
        behavior: HitTestBehavior.opaque,
        onTap: take ? onTake : onDrop,
        child: Container(
          height: 40,
          alignment: Alignment.center,
          decoration: BoxDecoration(borderRadius: BorderRadius.circular(12), color: take ? c.btnPriBg : c.fill),
          child: Text(
            label,
            style: TextStyle(fontSize: 14, fontWeight: FontWeight.w600, color: take ? const Color(0xFFFFFFFF) : c.text),
          ),
        ),
      ),
    );
    return Container(
      padding: const EdgeInsets.all(12),
      decoration: BoxDecoration(
        color: c.glass2,
        borderRadius: BorderRadius.circular(CcSize.rXl),
        border: Border.all(color: c.stroke),
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          Row(
            children: [
              const AiMark(size: 22),
              const SizedBox(width: 8),
              Expanded(
                child: Text(
                  l.aiSugTitle(note(l, body, card.body)),
                  maxLines: 1,
                  overflow: TextOverflow.ellipsis,
                  style: TextStyle(fontSize: 14, fontWeight: FontWeight.w700, color: c.text),
                ),
              ),
              if (!same && !stale) Text(l.mAiSugNote, style: TextStyle(fontSize: 12, color: c.text3)),
            ],
          ),
          if (changed.isNotEmpty) ...[
            const SizedBox(height: 10),
            for (final x in changed)
              Container(
                margin: const EdgeInsets.only(bottom: 2),
                padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 6),
                decoration: BoxDecoration(
                  color: tint(x.kind == 'add' ? c.green : c.red, .12),
                  borderRadius: BorderRadius.circular(8),
                ),
                child: Text(
                  '${x.kind == 'add' ? '+' : '−'} ${x.text}',
                  style: TextStyle(
                    fontSize: 13,
                    height: 1.45,
                    color: x.kind == 'add' ? c.inkGreen : c.inkRed,
                    decoration: x.kind == 'del' ? TextDecoration.lineThrough : null,
                  ),
                ),
              ),
          ],
          const SizedBox(height: 10),
          if (same)
            Text(l.aiSugTaken, style: TextStyle(fontSize: 12.5, color: c.text3))
          else if (stale)
            Text(l.aiSugStale, style: TextStyle(fontSize: 12.5, color: c.inkOrange))
          else
            Row(children: [button(l.skAiDrop, false), const SizedBox(width: 10), button(l.skAiTake, true)]),
        ],
      ),
    );
  }
}

class _Banner extends StatelessWidget {
  const _Banner({required this.icon, required this.text});
  final IconData icon;
  final String text;

  @override
  Widget build(BuildContext context) {
    final c = context.cc;
    return Container(
      margin: const EdgeInsets.only(top: 4),
      padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 11),
      decoration: BoxDecoration(
        color: tint(c.blue, .09),
        borderRadius: BorderRadius.circular(CcSize.rXl),
        border: Border.all(color: tint(c.blue, .22)),
      ),
      child: Row(
        children: [
          Icon(icon, size: 16, color: c.inkBlue),
          const SizedBox(width: 8),
          Expanded(
            child: Text(text, style: TextStyle(fontSize: 13, color: c.text2)),
          ),
        ],
      ),
    );
  }
}

/// `.fld`: a field of a Skill's form; the import page's too.
class SkillField extends StatelessWidget {
  const SkillField({
    super.key,
    required this.controller,
    required this.placeholder,
    this.readOnly = false,
    this.lines = 1,
    this.maxLines,
    this.maxLength,
    this.code = false,
    this.error = false,
    this.keyboardType,
    this.onSubmitted,
  });
  final TextEditingController controller;
  final String placeholder;
  final bool readOnly;
  final int lines;

  /// where a field of several lines stops growing and scrolls; null: never
  final int? maxLines;
  final int? maxLength;
  final bool code;

  /// red ring: what the server refused is this field
  final bool error;
  final TextInputType? keyboardType;
  final ValueChanged<String>? onSubmitted;

  @override
  Widget build(BuildContext context) {
    final c = context.cc;
    return Container(
      padding: const EdgeInsets.symmetric(horizontal: 13, vertical: 11),
      decoration: BoxDecoration(
        color: code ? c.glass2 : c.well,
        borderRadius: BorderRadius.circular(CcSize.rLg),
        border: Border.all(color: error ? c.red : c.hair),
        boxShadow: error ? [BoxShadow(color: c.errorHalo, spreadRadius: 3)] : null,
      ),
      child: CupertinoTextField.borderless(
        controller: controller,
        readOnly: readOnly,
        minLines: lines,
        maxLines: lines == 1 ? 1 : maxLines,
        maxLength: maxLength,
        keyboardType: keyboardType,
        onSubmitted: onSubmitted,
        padding: EdgeInsets.zero,
        placeholder: placeholder,
        placeholderStyle: TextStyle(color: c.text3, fontSize: code ? 14 : 16),
        style: TextStyle(color: c.text, fontSize: code ? 14 : 16, height: code ? 1.6 : 1.4),
        cursorColor: c.focusRing,
      ),
    );
  }
}

/// 启用到项目: the projects, each on or off; confirming publishes the draft as the next version.
class _EnableSheet extends ConsumerStatefulWidget {
  const _EnableSheet({required this.id});
  final String id;

  @override
  ConsumerState<_EnableSheet> createState() => _EnableSheetState();
}

class _EnableSheetState extends ConsumerState<_EnableSheet> {
  Map<String, bool>? _checked;
  bool _busy = false;
  String? _error;

  @override
  Widget build(BuildContext context) {
    final l = L.of(context);
    final c = context.cc;
    final d = ref.watch(skillProvider(widget.id)).value;
    if (d == null) return const SizedBox.shrink();
    final checked = _checked ??= {for (final p in d.projects) p.projectId: p.applies};
    final on = [
      for (final p in d.projects)
        if (p.canManage && checked[p.projectId]! && !p.applies) p,
    ];
    final off = [
      for (final p in d.projects)
        if (p.canManage && !checked[p.projectId]! && p.applies) p,
    ];
    // a draft goes out as the next version; else the latest is what gets turned on
    final n = d.latest.versionNo + (d.draft != null && on.isNotEmpty ? 1 : 0);
    String names(List<SkillProjectUse> ps) => ps.map((p) => '「${p.name}」').join(l.orgSep);
    final label = on.isNotEmpty && off.isNotEmpty
        ? l.skRailConfirmBoth(n, names(off), names(on))
        : on.isNotEmpty
        ? l.skRailConfirm(n, names(on))
        : off.isNotEmpty
        ? l.skRailConfirmOff(names(off))
        : l.skRailConfirmNone(n);
    return CcSheet(
      children: [
        Text(
          l.skRailEnable,
          style: TextStyle(fontSize: 17, fontWeight: FontWeight.w700, color: c.text),
        ),
        const SizedBox(height: 10),
        if (d.projects.isEmpty)
          Text(l.skRailNoProjects, style: TextStyle(fontSize: 13, color: c.text2))
        else
          CcCard(
            children: [
              for (final p in d.projects)
                Padding(
                  padding: const EdgeInsets.symmetric(vertical: 4),
                  child: Row(
                    children: [
                      Expanded(
                        child: Opacity(
                          opacity: p.canManage ? 1 : .5,
                          child: CcCheckbox(
                            value: checked[p.projectId]!,
                            label: p.name,
                            onChanged: (v) {
                              if (p.canManage) setState(() => checked[p.projectId] = v);
                            },
                          ),
                        ),
                      ),
                      Text(
                        !p.canManage
                            ? l.skRailNoPerm
                            : p.applies
                            ? l.skRailOn(p.versionNo ?? 0)
                            : l.skRailOff,
                        style: TextStyle(fontSize: 12, color: p.applies ? c.inkGreen : c.text3),
                      ),
                    ],
                  ),
                ),
            ],
          ),
        const SizedBox(height: 10),
        Text(l.skRailRunningNone, style: TextStyle(fontSize: 12, color: c.text3, height: 1.5)),
        if (_error != null) CcErrorText(_error!),
        const SizedBox(height: 14),
        CcPrimaryButton(
          label: label,
          busy: _busy,
          onPressed: on.isEmpty && off.isEmpty
              ? null
              : () async {
                  setState(() {
                    _busy = true;
                    _error = null;
                  });
                  try {
                    await ref
                        .read(skillProvider(widget.id).notifier)
                        .rollout(on: [for (final p in on) p.projectId], off: [for (final p in off) p.projectId]);
                    if (context.mounted) Navigator.of(context).pop();
                  } on ApiFailure catch (e) {
                    setState(() {
                      _busy = false;
                      _error = e.offline || e.message.isEmpty ? l.mLoginServerDown : e.message;
                    });
                  }
                },
        ),
      ],
    );
  }
}
