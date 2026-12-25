// Skills (定稿图 `移动端-Skills与设置` screens 1–2, 07 M3f): the tab lists the caller's own rules and the
// built-in ones; a rule opens its draft (picked up where the PC left it), saved here and enabled to projects.
// With none of their own yet, the empty card of `移动端-空状态-2` offers 在线新建 / 导入 / 复制内置的改.
import 'package:cupertino_ui/cupertino_ui.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_svg/flutter_svg.dart';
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

String _hm(String iso) => DateFormat.Hm().format(DateTime.parse(iso).toLocal());

class SkillsPage extends ConsumerStatefulWidget {
  const SkillsPage({super.key});

  @override
  ConsumerState<SkillsPage> createState() => _SkillsPageState();
}

class _SkillsPageState extends ConsumerState<SkillsPage> {
  void _open(String? id) => Navigator.of(context).push(CupertinoPageRoute<void>(builder: (_) => SkillEditPage(id: id)));

  void _import() => Navigator.of(context).push(CupertinoPageRoute<void>(builder: (_) => const SkillImportPage()));

  @override
  Widget build(BuildContext context) {
    final l = L.of(context);
    final c = context.cc;
    final async = ref.watch(skillsProvider);
    final list = async.value;
    final mine = list?.items.where((s) => !isBuiltin(s)).toList() ?? const [];
    final builtin = list?.items.where(isBuiltin).toList() ?? const [];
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
                    rows: [for (final s in mine) _SkillRow(s, staleDays: list.staleDays, onTap: () => _open(s.id))],
                  ),
                if (builtin.isNotEmpty) ...[
                  _Group(title: l.skGroupBuiltin, n: builtin.length),
                  CcGroup(
                    rows: [for (final s in builtin) _SkillRow(s, staleDays: list.staleDays, onTap: () => _open(s.id))],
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

/// The layers icon of the component library (ui-kit `LayersIcon`), at the design's stroke
const _layersSvg =
    '<svg viewBox="0 0 24 24" fill="none" stroke="#fff" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">'
    '<path d="M12 2l10 5-10 5L2 7z"/><path d="M2 17l10 5 10-5M2 12l10 5 10-5"/></svg>';

/// A Skill's mark (定稿图 `移动端-Skills与设置`)
class _SkillMark extends StatelessWidget {
  const _SkillMark();

  @override
  Widget build(BuildContext context) {
    return Container(
      width: 40,
      height: 40,
      alignment: Alignment.center,
      decoration: BoxDecoration(
        // linear-gradient(160deg, …)
        gradient: const LinearGradient(
          begin: Alignment(-.44, -1.2),
          end: Alignment(.44, 1.2),
          colors: [Color(0xFFC58BFF), Color(0xFF6A3DF0)],
        ),
        borderRadius: BorderRadius.circular(CcSize.rMd),
      ),
      child: SvgPicture.string(_layersSvg, width: 19, height: 19),
    );
  }
}

class _SkillRow extends StatelessWidget {
  const _SkillRow(this.s, {required this.staleDays, required this.onTap});
  final SkillListItem s;
  final int staleDays;
  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) {
    final l = L.of(context);
    final c = context.cc;
    final d = s.draft;
    final sub = [skillPlaces(s, l), if (d != null) l.mSkSaved(_hm(d.savedAt))].join(' · ');
    final tag = d != null || s.status == SkillListItemStatus.draft
        ? CcTag(l.skDraft, tone: CcTagTone.orange)
        : s.stale
        ? CcTag(l.skStale(staleDays))
        : isBuiltin(s)
        ? CcTag(l.skSrcOfficial)
        : null;
    return GestureDetector(
      behavior: HitTestBehavior.opaque,
      onTap: onTap,
      child: Padding(
        padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 10),
        child: Row(
          children: [
            const _SkillMark(),
            const SizedBox(width: 12),
            Expanded(
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Row(
                    children: [
                      Expanded(
                        child: Text(
                          d?.name ?? s.name,
                          maxLines: 1,
                          overflow: TextOverflow.ellipsis,
                          style: TextStyle(fontSize: 16, fontWeight: FontWeight.w700, color: c.text),
                        ),
                      ),
                      ?tag,
                    ],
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
              gradient: const LinearGradient(
                begin: Alignment(-.44, -1.2),
                end: Alignment(.44, 1.2),
                colors: [Color(0xFFC08BFF), Color(0xFF8A4DFF)],
              ),
              borderRadius: BorderRadius.circular(CcSize.rLg),
            ),
            alignment: Alignment.center,
            child: SvgPicture.string(_layersSvg, width: 28, height: 28),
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
  final _body = _MarkdownController();
  bool _filled = false;
  bool _busy = false;

  /// AI 写进这一版的那几条，跟着草稿存（skills-page.tsx lessons）
  List<String>? _lessons;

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
    _savedAt = f?.savedAt;
    _filled = true;
  }

  /// 用这一版: the text, and the name and description where still empty (skills-page.tsx apply)
  void _take(AiSuggestion a) => setState(() {
    if (_name.text.trim().isEmpty && a.name != null) _name.text = a.name!;
    if (_desc.text.trim().isEmpty && a.description != null) _desc.text = a.description!;
    _body.text = a.body;
    // 只改措辞的一版不带，还是原来那几条
    if (a.lessonIds.isNotEmpty) _lessons = a.lessonIds;
  });

  bool _dirty(SkillDetail? d) {
    if (d == null) return [_name, _desc, _body].any((t) => t.text.trim().isNotEmpty);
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
          .save(name: _name.text, description: _desc.text, body: _body.text, lessons: _lessons);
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

  /// Going back with something not saved: save it first, let it go, or stay.
  Future<void> _leave(bool ready) async {
    final l = L.of(context);
    final save = await showCupertinoDialog<bool>(
      context: context,
      builder: (ctx) => CupertinoAlertDialog(
        title: Text(l.mSkLeaveTitle),
        content: Text(l.mSkLeaveSub),
        actions: [
          // without a name and a text there is nothing to save yet
          if (ready)
            CupertinoDialogAction(
              isDefaultAction: true,
              onPressed: () => Navigator.of(ctx).pop(true),
              child: Text(l.mSkLeaveSave),
            ),
          CupertinoDialogAction(
            isDestructiveAction: true,
            onPressed: () => Navigator.of(ctx).pop(false),
            child: Text(l.mSkLeaveDrop),
          ),
          CupertinoDialogAction(onPressed: () => Navigator.of(ctx).pop(), child: Text(l.mSkLeaveStay)),
        ],
      ),
    );
    if (save == null || !mounted) return;
    if (save && await _save() == null) return;
    if (mounted) Navigator.of(context).pop();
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
    // someone else's to change is not a built-in one: there is nothing to copy it for
    final builtin = d?.provenance == SkillDetailProvenance.official;
    final loading = _id != null && d == null;
    final next = (d?.latest.versionNo ?? 0) + (d?.draft != null ? 1 : 0);
    final ready = _name.text.trim().isNotEmpty && _body.text.trim().isNotEmpty;
    return PopScope(
      canPop: loading || readOnly || !_dirty(d),
      onPopInvokedWithResult: (left, _) {
        if (!left) _leave(ready);
      },
      child: CcPushedPage(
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
                              _Banner(
                                icon: CupertinoIcons.lock,
                                text: builtin ? l.skHeadBuiltin(d.latest.versionNo) : l.mSkReadonly(d.latest.versionNo),
                              )
                            else if (_savedAt != null)
                              _Banner(icon: CupertinoIcons.desktopcomputer, text: l.mSkResume(_hm(_savedAt!))),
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
            if (!loading && (!readOnly || builtin))
              Positioned(
                left: 0,
                right: 0,
                bottom: 0,
                child: readOnly
                    ? CcDock(
                        child: CcPrimaryButton(label: l.skCopy, busy: _busy, onPressed: () => _copy(d.id)),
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
      ),
    );
  }
}

/// The text of a Skill as it is written: its headings stand out (定稿图 `移动端-Skills与设置` screen 2).
class _MarkdownController extends TextEditingController {
  static final _heading = RegExp(r'^#{1,6} .*$', multiLine: true);

  @override
  TextSpan buildTextSpan({required BuildContext context, TextStyle? style, required bool withComposing}) {
    final marked = TextStyle(color: context.cc.inkPurple, fontWeight: FontWeight.w600);
    final typing = withComposing && value.isComposingRangeValid ? value.composing : TextRange.empty;
    final headings = [for (final m in _heading.allMatches(text)) TextRange(start: m.start, end: m.end)];
    final cuts = {
      0,
      text.length,
      if (typing.isValid) ...[typing.start, typing.end],
      for (final h in headings) ...[h.start, h.end],
    }.toList()..sort();
    return TextSpan(
      style: style,
      children: [
        for (var i = 0; i + 1 < cuts.length; i++)
          TextSpan(
            text: text.substring(cuts[i], cuts[i + 1]),
            style: (headings.any((h) => h.start <= cuts[i] && cuts[i + 1] <= h.end) ? marked : const TextStyle())
                .copyWith(
                  // the letters an input method is still turning into words
                  decoration: typing.isValid && typing.start <= cuts[i] && cuts[i + 1] <= typing.end
                      ? TextDecoration.underline
                      : null,
                ),
          ),
      ],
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
                    color: x.kind == 'add' ? c.text2 : c.inkRed,
                    decoration: x.kind == 'del' ? TextDecoration.lineThrough : null,
                  ),
                ),
              ),
          ],
          const SizedBox(height: 10),
          if (card.lessonIds.isNotEmpty) ...[
            Text(l.skAiLessons(card.lessonIds.length), style: TextStyle(fontSize: 12.5, color: c.text3, height: 1.5)),
            const SizedBox(height: 10),
          ],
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
    // the version that goes out: a draft as the next one; a project still on an older one starts unticked
    // (skills-page.tsx EditorRail)
    final n = d.latest.versionNo + (d.draft != null ? 1 : 0);
    bool uses(SkillProjectUse p) => p.applies && p.versionNo == n;
    final checked = _checked ??= {for (final p in d.projects) p.projectId: uses(p)};
    final on = [
      for (final p in d.projects)
        if (p.canManage && checked[p.projectId]! && !uses(p)) p,
    ];
    final off = [
      for (final p in d.projects)
        if (p.canManage && !checked[p.projectId]! && uses(p)) p,
    ];
    // nothing ticked or unticked: it is only published, for the fixed steps, schedules and workflows to pick
    final only = on.isEmpty && off.isEmpty && (d.draft != null || d.status == SkillDetailStatus.draft);
    String names(List<SkillProjectUse> ps) => ps.map((p) => '「${p.name}」').join(l.orgSep);
    final label = only
        ? l.skRailPublish(n)
        : on.isNotEmpty && off.isNotEmpty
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
          onPressed: !only && on.isEmpty && off.isEmpty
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
