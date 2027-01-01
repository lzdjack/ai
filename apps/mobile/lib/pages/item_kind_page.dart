// 加一种、改一种事项（定稿图 `移动端-事项的种类`，packages/workbench-ui/src/item-kinds.tsx）：从筛选里进来，只有能管理
// 空间的人进得来。做完回到筛选，页面上边说一句，能撤回。
import 'dart:async';

import 'package:cupertino_ui/cupertino_ui.dart';
import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../api/export.dart';
import '../core/item_kinds.dart';
import '../core/lessons.dart';
import '../core/session.dart';
import '../core/theme.dart';
import '../core/ticket_filter.dart';
import '../core/tickets.dart' show shortTime;
import '../gen/tokens.dart';
import '../l10n/app_localizations.dart';
import '../ui/page_parts.dart';
import '../ui/widgets.dart';

/// 页面和弹层做成了，回到筛选，上边说一句
void _said(WidgetRef ref, BuildContext context, {required String text, required String run}) {
  ref.read(saidProvider.notifier).did(text, run: run);
  Navigator.of(context).popUntil((r) => r is! PageRoute || r.isFirst);
}

String _why(L l, ApiFailure f) => f.offline
    ? l.mLoginServerDown
    : f.message.isEmpty
    ? f.code
    : f.message;

class ItemKindPage extends ConsumerStatefulWidget {
  const ItemKindPage({super.key, required this.list, this.kind});
  final ItemKindList list;

  /// 空的是加一种。打开时的那一份：后面别人又改了，存的时候才比得出来
  final ItemKind? kind;

  @override
  ConsumerState<ItemKindPage> createState() => _ItemKindPageState();
}

class _ItemKindPageState extends ConsumerState<ItemKindPage> {
  late final ItemKind? _k = widget.kind;
  late KindSpec _was = _k == null ? emptyKind : specOf(_k);
  late int _base = _k?.versionNo ?? 0;
  late final _name = TextEditingController(text: _was.name);
  late final _prefix = TextEditingController(text: _was.prefix);
  late final _hint = TextEditingController(text: _was.hint);
  late List<String> _creates = _was.createRoles;
  late List<String> _edits = _was.editRoles;
  var _busy = false;
  String? _error;

  @override
  void initState() {
    super.initState();
    for (final x in [_name, _prefix, _hint]) {
      x.addListener(() => setState(() {}));
    }
  }

  @override
  void dispose() {
    _name.dispose();
    _prefix.dispose();
    _hint.dispose();
    super.dispose();
  }

  KindSpec get _now => (
    name: _name.text.trim(),
    prefix: _prefix.text.trim().toUpperCase(),
    hint: _hint.text.trim(),
    createRoles: _creates,
    editRoles: _edits,
  );

  Future<void> _run(Future<String> Function() act, String said) async {
    final l = L.of(context);
    setState(() {
      _busy = true;
      _error = null;
    });
    try {
      final run = await act();
      if (mounted) _said(ref, context, text: said, run: run);
    } on ApiFailure catch (e) {
      if (!mounted) return;
      if (e.code == 'item_kind.stale' && e.data is Map) {
        unawaited(_stale(KindStale(e.data! as Map)));
      } else if (e.code == 'item_kind.has_open' && e.data is Map) {
        unawaited(_hasOpen(ItemKindOpen.fromJson((e.data! as Map).cast())));
      } else {
        _error = _why(l, e);
      }
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  Future<void> _save(KindSpec s, int base) {
    final l = L.of(context);
    final acts = ref.read(itemKindActs);
    return _k == null
        ? _run(() => acts.add(s), l.kindsAdded(s.name))
        : _run(() => acts.save(_k.kind, s, base), l.kindsSaved(s.name));
  }

  Future<void> _turn({required bool on}) {
    final l = L.of(context);
    final k = _k!;
    return _run(
      () => ref.read(itemKindActs).turn(k.kind, on: on),
      on
          ? l.kindsStarted(k.name)
          : (k.open ?? 0) > 0
          ? l.kindsStoppedOpen(k.open!, k.name)
          : l.kindsStopped(k.name),
    );
  }

  /// 有没做完的先说是哪几张；没有的问一句再删
  Future<void> _askDelete() async {
    final l = L.of(context);
    final k = _k!;
    setState(() {
      _busy = true;
      _error = null;
    });
    ItemKindOpen? open;
    try {
      open = await ref.read(itemKindActs).open(k.kind);
    } on ApiFailure catch (e) {
      _error = _why(l, e);
    }
    if (!mounted) return;
    setState(() => _busy = false);
    if (open == null) return;
    if (open.n > 0 || open.binned > 0) return _hasOpen(open);
    final yes = await _sheet<bool>(
      title: l.kindsDelTitle(k.name),
      text: (k.used ?? 0) > 0 ? l.kindsDelText(k.used!) : l.kindsDelUnused,
      buttons: (pop) => [
        CcPrimaryButton(label: l.kindsDelete, danger: true, tinted: true, onPressed: () => pop(true)),
        CcPrimaryButton(label: l.kindsCancel, secondary: true, onPressed: () => pop(false)),
      ],
    );
    if (yes == true && mounted) await _run(() => ref.read(itemKindActs).remove(k.kind), l.kindsDeleted(k.name));
  }

  Future<void> _hasOpen(ItemKindOpen open) async {
    final l = L.of(context);
    final k = _k!;
    final see = await _sheet<bool>(
      title: l.kindsNodelTitle(k.name),
      text: [l.kindsNodelText(open.text), if (open.binned > 0) l.kindsNodelBinned].join('\n'),
      buttons: (pop) => [
        if (open.n > 0)
          CcPrimaryButton(label: l.kindsNodelSee(open.n), secondary: k.off != true, onPressed: () => pop(true)),
        if (!k.off) CcPrimaryButton(label: l.kindsNodelStop, onPressed: () => pop(false)),
      ],
    );
    if (see == null || !mounted) return;
    if (!see) return _turn(on: false);
    ref.read(ticketFilterProvider.notifier).set(const TicketFilter().withKind(k.kind));
    Navigator.of(context).popUntil((r) => r.isFirst);
  }

  /// 别人刚改过：看两边再选
  Future<void> _stale(KindStale s) async {
    final l = L.of(context);
    final mine = _now;
    final theirs = changedOf(_was, s.now);
    final pick = await showCupertinoModalPopup<bool>(
      context: context,
      builder: (context) => CcSheet(
        footer: _buttons([
          CcPrimaryButton(
            label: l.kindsStaleUseTheirs,
            secondary: true,
            onPressed: () => Navigator.of(context).pop(false),
          ),
          CcPrimaryButton(label: l.kindsStaleUseMine, onPressed: () => Navigator.of(context).pop(true)),
        ]),
        children: [
          _SheetTitle(l.kindsEditOne(_was.name)),
          _SheetText(l.kindsStale(s.by, _was.name)),
          const SizedBox(height: 12),
          _SheetName(l.kindsStaleTheirs),
          for (final f in theirs)
            _SheetText(
              l.kindsStaleChange(
                kindFieldText(l, f),
                kindValueText(l, widget.list, f, _was),
                kindValueText(l, widget.list, f, s.now),
              ),
            ),
          const SizedBox(height: 12),
          _SheetName(l.kindsStaleMine),
          _SheetText(kindFieldsText(l, changedOf(_was, mine))),
        ],
      ),
    );
    if (pick == null || !mounted) return;
    if (pick) return _save(laidOn(s.now, _was, mine), s.versionNo);
    setState(() {
      _was = s.now;
      _base = s.versionNo;
      _name.text = s.now.name;
      _prefix.text = s.now.prefix;
      _hint.text = s.now.hint;
      _creates = s.now.createRoles;
      _edits = s.now.editRoles;
    });
  }

  Future<T?> _sheet<T>({
    required String title,
    required String text,
    required List<Widget> Function(void Function(T)) buttons,
  }) => showCupertinoModalPopup<T>(
    context: context,
    builder: (context) => CcSheet(
      footer: _buttons(buttons((v) => Navigator.of(context).pop(v))),
      children: [_SheetTitle(title), _SheetText(text)],
    ),
  );

  Widget _buttons(List<Widget> all) => Padding(
    padding: const EdgeInsets.only(top: 16),
    child: Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        for (final (i, b) in all.indexed) ...[if (i > 0) const SizedBox(height: 10), b],
      ],
    ),
  );

  Future<void> _pickRoles(Fields f) => showCupertinoModalPopup<void>(
    context: context,
    builder: (_) => _RolesSheet(
      list: widget.list,
      field: f,
      value: f == Fields.createRoles ? _creates : _edits,
      was: f == Fields.createRoles ? _was.createRoles : _was.editRoles,
      onChanged: (v) => setState(() => f == Fields.createRoles ? _creates = v : _edits = v),
    ),
  );

  @override
  Widget build(BuildContext context) {
    final l = L.of(context);
    final c = context.cc;
    final k = _k;
    final list = widget.list;
    final now = _now;
    final others = list.items.where((x) => !x.deleted && x.kind != k?.kind).toList();
    final nameTaken = others.any((x) => x.name.toLowerCase() == now.name.toLowerCase());
    final taken = others.where((x) => x.prefix == now.prefix).firstOrNull;
    final fixed = k?.builtin ?? false;
    final letterError = fixed || now.prefix.isEmpty
        ? null
        : !kindLetters.hasMatch(now.prefix)
        ? l.kindsPrefixBad
        : (taken?.builtin ?? false) || reservedLetters.contains(now.prefix)
        ? l.kindsPrefixReserved
        : taken != null
        ? l.kindsPrefixTaken(taken.name, now.prefix)
        : null;
    final gone = [
      if (onlyGone(list, _creates)) l.kindsGoneCreateRoles,
      if (onlyGone(list, _edits)) l.kindsGoneEditRoles,
    ];
    final full = k == null && list.items.where((x) => !x.deleted).length >= list.max;
    final ok =
        now.name.isNotEmpty &&
        now.prefix.isNotEmpty &&
        now.hint.isNotEmpty &&
        !nameTaken &&
        letterError == null &&
        !full &&
        (k == null || changedOf(_was, now).isNotEmpty);
    final wrong = nameTaken ? l.kindsNameTaken : letterError;
    final send = ok && !_busy ? () => unawaited(_save(now, _base)) : null;

    return CcPushedPage(
      child: Column(
        children: [
          CcNavBar(
            back: l.wbFilter,
            title: k == null ? l.kindsNewTitle : l.kindsEditOne(k.name),
            trailing: CupertinoButton(
              padding: const EdgeInsets.symmetric(horizontal: 4),
              minimumSize: const Size(CcSize.mTouch, CcSize.mTouch),
              onPressed: send,
              child: _busy
                  ? const CupertinoActivityIndicator()
                  : Text(
                      k == null ? l.kindsNewOk : l.kindsSave,
                      style: TextStyle(
                        fontSize: 15,
                        fontWeight: FontWeight.w600,
                        color: send == null ? tint(c.inkBlue, .45) : c.inkBlue,
                      ),
                    ),
            ),
          ),
          Expanded(
            child: ListView(
              padding: const EdgeInsets.fromLTRB(16, 4, 16, 40),
              children: [
                if (_error != null) CcErrorText(_error!),
                if (full) CcErrorText(l.errorItemKindFull(list.max)),
                _Group(
                  name: l.kindsBaseGroup,
                  note:
                      wrong ??
                      (fixed
                          ? l.kindsPrefixFixed
                          : k != null
                          ? l.kindsPrefixEdit
                          : now.prefix.isEmpty
                          ? l.kindsPrefixNextNone
                          : l.kindsPrefixNext('${now.prefix}-${list.nextNo}')),
                  bad: wrong != null,
                  rows: [
                    _TypeRow(name: l.itemKindFName, input: _name, ph: l.kindsNamePh, max: kindNameMax),
                    _TypeRow(
                      name: l.itemKindFPrefix,
                      input: _prefix,
                      ph: l.kindsPrefixPh,
                      max: 4,
                      letters: true,
                      enabled: !fixed,
                    ),
                  ],
                ),
                _Group(
                  name: l.itemKindFHint,
                  note: l.kindsHintHelp,
                  rows: [
                    Semantics(
                      label: l.itemKindFHint,
                      child: CupertinoTextField.borderless(
                        controller: _hint,
                        minLines: 2,
                        maxLines: 6,
                        padding: const EdgeInsets.symmetric(vertical: 12),
                        placeholder: l.kindsHintPh,
                        placeholderStyle: TextStyle(fontSize: 15, height: 1.6, color: c.text3),
                        style: TextStyle(fontSize: 15, height: 1.6, color: c.text),
                        inputFormatters: [LengthLimitingTextInputFormatter(kindHintMax)],
                      ),
                    ),
                  ],
                ),
                _Group(
                  name: l.kindsRolesGroup,
                  note: gone.isEmpty ? l.kindsRolesHelp : gone.join('\n'),
                  bad: gone.isNotEmpty,
                  rows: [
                    _Row(
                      name: l.itemKindFCreateRoles,
                      value: kindRolesText(l, list, Fields.createRoles, _creates),
                      onTap: () => unawaited(_pickRoles(Fields.createRoles)),
                    ),
                    _Row(
                      name: l.itemKindFEditRoles,
                      value: kindRolesText(l, list, Fields.editRoles, _edits),
                      onTap: () => unawaited(_pickRoles(Fields.editRoles)),
                    ),
                  ],
                ),
                if (k != null)
                  _Group(
                    name: l.kindsUsedN(k.open ?? 0, k.used ?? 0),
                    note: k.changed == null
                        ? null
                        : k.changed!.fields.isEmpty
                        ? l.kindsAddedBy(shortTime(k.changed!.at.toIso8601String(), l, DateTime.now()), k.changed!.by)
                        : l.kindsChangedBy(
                            shortTime(k.changed!.at.toIso8601String(), l, DateTime.now()),
                            k.changed!.by,
                            kindFieldsText(l, k.changed!.fields),
                          ),
                    rows: [
                      if (k.versionNo > 0)
                        _Row(
                          name: l.kindsVersions,
                          value: l.kindsVersionsN(k.versionNo),
                          onTap: () => unawaited(
                            Navigator.of(context)
                                .push(CupertinoPageRoute<void>(builder: (_) => ItemKindVersionsPage(kind: k))),
                          ),
                        ),
                      _Row(
                        name: k.off ? l.kindsStart : l.kindsStop,
                        onTap: _busy ? null : () => unawaited(_turn(on: k.off)),
                      ),
                      if (!k.builtin)
                        _Row(name: l.kindsDelete, danger: true, onTap: _busy ? null : () => unawaited(_askDelete()))
                      else if (k.versionNo > 0)
                        _Row(
                          name: l.kindsDefault,
                          onTap: _busy
                              ? null
                              : () => unawaited(
                                  _run(() => ref.read(itemKindActs).revert(k.kind, 0), l.kindsSaved(k.name)),
                                ),
                        ),
                    ],
                  ),
              ],
            ),
          ),
        ],
      ),
    );
  }
}

class _SheetTitle extends StatelessWidget {
  const _SheetTitle(this.text);
  final String text;
  @override
  Widget build(BuildContext context) => Text(
    text,
    style: TextStyle(fontSize: 18, fontWeight: FontWeight.w700, color: context.cc.text),
  );
}

class _SheetName extends StatelessWidget {
  const _SheetName(this.text);
  final String text;
  @override
  Widget build(BuildContext context) => Text(
    text,
    style: TextStyle(fontSize: 14.5, fontWeight: FontWeight.w600, color: context.cc.text),
  );
}

class _SheetText extends StatelessWidget {
  const _SheetText(this.text);
  final String text;
  @override
  Widget build(BuildContext context) => Padding(
    padding: const EdgeInsets.only(top: 6),
    child: Text(text, style: TextStyle(fontSize: 15, height: 1.6, color: context.cc.text2)),
  );
}

/// 一组：上边是名字，下边是一句说明
class _Group extends StatelessWidget {
  const _Group({required this.name, required this.rows, this.note, this.bad = false});
  final String name;
  final String? note;
  final bool bad;
  final List<Widget> rows;

  @override
  Widget build(BuildContext context) {
    final c = context.cc;
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        Padding(
          padding: const EdgeInsets.fromLTRB(4, 16, 4, 8),
          child: Text(name, style: TextStyle(fontSize: 13, color: c.text2)),
        ),
        CcCard(children: rows),
        if (note != null)
          Padding(
            padding: const EdgeInsets.fromLTRB(4, 8, 4, 0),
            child: Semantics(
              liveRegion: bad,
              child: Text(note!, style: TextStyle(fontSize: 12, height: 1.5, color: bad ? c.inkRed : c.text3)),
            ),
          ),
      ],
    );
  }
}

/// 名字在左，字在右边直接写
class _TypeRow extends StatelessWidget {
  const _TypeRow({
    required this.name,
    required this.input,
    required this.ph,
    required this.max,
    this.letters = false,
    this.enabled = true,
  });
  final String name;
  final TextEditingController input;
  final String ph;
  final int max;

  /// 编号开头的字母：不改字，大写键盘
  final bool letters;
  final bool enabled;

  @override
  Widget build(BuildContext context) {
    final c = context.cc;
    return ConstrainedBox(
      constraints: const BoxConstraints(minHeight: CcSize.mRowH),
      child: Row(
        children: [
          Text(name, style: TextStyle(fontSize: 15, color: c.text)),
          const SizedBox(width: 12),
          Expanded(
            child: Semantics(
              label: name,
              child: CupertinoTextField.borderless(
                controller: input,
                enabled: enabled,
                decoration: const BoxDecoration(),
                textAlign: TextAlign.right,
                autocorrect: !letters,
                enableSuggestions: !letters,
                textCapitalization: letters ? TextCapitalization.characters : TextCapitalization.none,
                keyboardType: letters ? TextInputType.visiblePassword : null,
                inputFormatters: [LengthLimitingTextInputFormatter(max)],
                padding: const EdgeInsets.symmetric(vertical: 10),
                placeholder: ph,
                placeholderStyle: TextStyle(fontSize: 15, color: c.text3),
                style: TextStyle(fontSize: 15, color: enabled ? c.text : c.text3),
              ),
            ),
          ),
        ],
      ),
    );
  }
}

/// 点了去别处，或者就是一件事（没有 [value] 的）
class _Row extends StatelessWidget {
  const _Row({required this.name, this.value, this.danger = false, required this.onTap});
  final String name;
  final String? value;
  final bool danger;
  final VoidCallback? onTap;

  @override
  Widget build(BuildContext context) {
    final c = context.cc;
    return Semantics(
      button: true,
      enabled: onTap != null,
      child: GestureDetector(
        behavior: HitTestBehavior.opaque,
        onTap: onTap,
        child: ConstrainedBox(
          constraints: const BoxConstraints(minHeight: CcSize.mRowH),
          child: Row(
            children: [
              Text(name, style: TextStyle(fontSize: 15, color: danger ? c.inkRed : c.text)),
              const SizedBox(width: 12),
              Expanded(
                child: Text(
                  value ?? '',
                  textAlign: TextAlign.right,
                  maxLines: 1,
                  overflow: TextOverflow.ellipsis,
                  style: TextStyle(fontSize: 15, color: c.text2),
                ),
              ),
              if (value != null) ...[
                const SizedBox(width: 4),
                Icon(CupertinoIcons.chevron_right, size: 13, color: c.text2),
              ],
            ],
          ),
        ),
      ),
    );
  }
}

/// 谁能建、谁能改：一个都不选是不另外限制
class _RolesSheet extends StatefulWidget {
  const _RolesSheet({
    required this.list,
    required this.field,
    required this.value,
    required this.was,
    required this.onChanged,
  });
  final ItemKindList list;
  final Fields field;
  final List<String> value;

  /// 原来选着的：角色后来删掉了也列出来，能去掉
  final List<String> was;
  final ValueChanged<List<String>> onChanged;

  @override
  State<_RolesSheet> createState() => _RolesSheetState();
}

class _RolesSheetState extends State<_RolesSheet> {
  late List<String> _on = widget.value;

  void _set(List<String> v) {
    setState(() => _on = v);
    widget.onChanged(v);
  }

  @override
  Widget build(BuildContext context) {
    final l = L.of(context);
    final gone = widget.was.where((id) => !widget.list.roles.any((r) => r.id == id));
    return CcSheet(
      footer: Padding(
        padding: const EdgeInsets.only(top: 12),
        child: CcPrimaryButton(label: l.uisPickDone, onPressed: () => Navigator.of(context).pop()),
      ),
      children: [
        _SheetTitle(kindFieldText(l, widget.field)),
        const SizedBox(height: 10),
        CcValueRow(
          name: kindRolesText(l, widget.list, widget.field, const []),
          on: _on.isEmpty,
          onTap: () => _set(const []),
        ),
        for (final (id, name) in [
          for (final r in widget.list.roles) (r.id, r.name),
          for (final id in gone) (id, l.itemKindRoleGone),
        ])
          CcValueRow(
            name: name,
            on: _on.contains(id),
            onTap: () => _set([
              for (final x in _on)
                if (x != id) x,
              if (!_on.contains(id)) id,
            ]),
          ),
      ],
    );
  }
}

/// 以前的版本：换回哪一版都存成新的一版
class ItemKindVersionsPage extends ConsumerStatefulWidget {
  const ItemKindVersionsPage({super.key, required this.kind});
  final ItemKind kind;

  @override
  ConsumerState<ItemKindVersionsPage> createState() => _ItemKindVersionsPageState();
}

class _ItemKindVersionsPageState extends ConsumerState<ItemKindVersionsPage> {
  List<ItemKindVersion>? _items;
  String? _next;
  var _busy = false;
  String? _error;

  @override
  void initState() {
    super.initState();
    unawaited(_read());
  }

  Future<void> _read() async {
    try {
      final x = await ref.read(itemKindActs).versions(widget.kind.kind, _next);
      if (!mounted) return;
      setState(() {
        _items = [...?_items, ...x.items];
        _next = x.nextCursor;
        _error = null;
      });
    } on ApiFailure catch (e) {
      if (mounted) setState(() => _error = _why(L.of(context), e));
    }
  }

  Future<void> _use(int no) async {
    final l = L.of(context);
    setState(() => _busy = true);
    try {
      final run = await ref.read(itemKindActs).revert(widget.kind.kind, no);
      if (mounted) _said(ref, context, text: l.kindsSaved(widget.kind.name), run: run);
    } on ApiFailure catch (e) {
      if (mounted) setState(() => _error = _why(l, e));
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  String _what(L l, ItemKindVersion v) => switch (v.origin) {
    ItemKindVersionOrigin.valueDefault => l.kindsVersionDefault,
    ItemKindVersionOrigin.revert => l.kindsVersionRevert,
    _ =>
      v.fields.isEmpty
          ? l.kindsVersionFirst
          : l.kindsVersionEdit(kindFieldsText(l, v.fields.map((f) => Fields.fromJson(f.json!)))),
  };

  @override
  Widget build(BuildContext context) {
    final l = L.of(context);
    final c = context.cc;
    final items = _items;
    return CcPushedPage(
      child: Column(
        children: [
          CcNavBar(back: l.kindsBack, title: l.kindsVersions),
          Expanded(
            child: ListView(
              padding: const EdgeInsets.fromLTRB(16, 12, 16, 40),
              children: [
                if (_error != null) CcErrorText(_error!),
                if (items == null && _error == null)
                  const Padding(padding: EdgeInsets.only(top: 40), child: CupertinoActivityIndicator()),
                if (items != null && items.isNotEmpty)
                  CcCard(
                    children: [
                      for (final v in items)
                        CcTwoLines(
                          title: '${l.kindsVersion(v.versionNo)} · ${_what(l, v)}',
                          sub: '${v.by} ${shortTime(v.at.toIso8601String(), l, DateTime.now())}',
                          trailing: v.versionNo == widget.kind.versionNo
                              ? CcTag(l.kindsVersionNow)
                              : CupertinoButton(
                                  padding: EdgeInsets.zero,
                                  minimumSize: const Size(CcSize.mTouch, CcSize.mTouch),
                                  onPressed: _busy ? null : () => unawaited(_use(v.versionNo)),
                                  child: Text(l.kindsVersionUse, style: TextStyle(fontSize: 14, color: c.inkBlue)),
                                ),
                        ),
                    ],
                  ),
                if (_next != null)
                  CupertinoButton(
                    onPressed: () => unawaited(_read()),
                    child: Text(l.kindsVersionMore, style: TextStyle(fontSize: 14, color: c.inkBlue)),
                  ),
              ],
            ),
          ),
        ],
      ),
    );
  }
}
