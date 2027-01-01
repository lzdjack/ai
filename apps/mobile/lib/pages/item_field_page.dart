// 加一个、改一个字段（docs/10 §8.5；定稿图 `移动端-事项的字段` 第 2 屏，packages/workbench-ui/src/item-kind-fields.tsx）：
// 从改一种事项里进来，「好了」只是改到那一页上，和种类别的设置一起保存。排先后在电脑上做。
import 'dart:async';

import 'package:cupertino_ui/cupertino_ui.dart';
import 'package:flutter/services.dart';

import '../api/export.dart';
import '../core/item_fields.dart';
import '../core/theme.dart';
import '../gen/tokens.dart';
import '../l10n/app_localizations.dart';
import '../ui/page_parts.dart';
import '../ui/widgets.dart';
import 'item_field_sheet.dart' show FieldSheetHead;
import 'item_kind_parts.dart';
import 'notify_page.dart' show CcSwitch;

/// 关掉时交回这一种改过以后的全部字段；没改是空的
class ItemFieldPage extends StatefulWidget {
  const ItemFieldPage({
    super.key,
    required this.all,
    required this.was,
    required this.used,
    required this.max,
    required this.maxOptions,
    this.field,
  });
  final List<ItemField> all;

  /// 打开这一种时的那一份：在里面的是本来就有的
  final List<ItemField> was;
  final Map<String, int> used;
  final int max;
  final int maxOptions;

  /// 空的是加一个
  final ItemField? field;

  @override
  State<ItemFieldPage> createState() => _ItemFieldPageState();
}

class _ItemFieldPageState extends State<ItemFieldPage> {
  late final ItemField _f =
      widget.field ?? ItemField(key: freshId('f'), name: '', type: ItemFieldType.text, requiredValue: false);
  late final ItemField? _old = widget.was.where((x) => x.key == _f.key).firstOrNull;
  late final _name = TextEditingController(text: _f.name);
  late var _type = _f.type;
  late var _must = _f.requiredValue;
  late final List<({ItemFieldOption option, TextEditingController text, FocusNode focus})> _options = [
    for (final o in _f.options ?? const <ItemFieldOption>[]) _typing(o),
  ];

  ({ItemFieldOption option, TextEditingController text, FocusNode focus}) _typing(ItemFieldOption o) =>
      (option: o, text: TextEditingController(text: o.text)..addListener(_turn), focus: FocusNode());

  void _turn() => setState(() {});

  @override
  void initState() {
    super.initState();
    _name.addListener(_turn);
  }

  @override
  void dispose() {
    _name.dispose();
    for (final o in _options) {
      o.text.dispose();
      o.focus.dispose();
    }
    super.dispose();
  }

  ItemField get _now => fieldWith(
    _f,
    name: _name.text.trim(),
    type: _type,
    required: _must,
    options: tidyOptions([
      for (final o in _options) optionWith(o.option, text: o.text.text),
    ], _old?.options ?? const []),
  );

  bool _isOld(ItemFieldOption o) => _old?.options?.any((x) => x.id == o.id) ?? false;

  /// 本来就有的只是标一下，能加回来
  void _drop(int i) => setState(() {
    final o = _options[i];
    if (_isOld(o.option)) {
      _options[i] = (option: optionWith(o.option, off: true), text: o.text, focus: o.focus);
    } else {
      _options.removeAt(i);
      o.focus.unfocus();
      WidgetsBinding.instance.addPostFrameCallback((_) {
        o.text.dispose();
        o.focus.dispose();
      });
    }
  });

  void _bring(int i) => setState(() {
    final o = _options[i];
    _options[i] = (option: optionWith(o.option, off: false), text: o.text, focus: o.focus);
  });

  void _add() {
    final o = _typing(ItemFieldOption(id: freshId('o'), text: ''));
    setState(() => _options.add(o));
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (mounted) o.focus.requestFocus();
    });
  }

  void _done(List<ItemField> all) => Navigator.of(context).pop(all);

  void _save() {
    final f = _now;
    _done([for (final x in widget.all) x.key == f.key ? f : x, if (widget.field == null) f]);
  }

  Future<void> _pickType() async {
    final l = L.of(context);
    final t = await showCupertinoModalPopup<ItemFieldType>(
      context: context,
      builder: (context) => CcSheet(
        children: [
          FieldSheetHead(title: l.kindsFieldType),
          for (final x in ItemFieldType.$valuesDefined)
            CcPickRow(
              name: fieldTypeText(l, x.json),
              note: fieldTypeEg(l, x),
              on: x == _type,
              onTap: () => Navigator.of(context).pop(x),
            ),
        ],
      ),
    );
    if (t == null || !mounted) return;
    setState(() => _type = t);
    if (isChoice(t) && _options.isEmpty) _add();
  }

  @override
  Widget build(BuildContext context) {
    final l = L.of(context);
    final c = context.cc;
    final now = _now;
    final wrong = wrongOf(l, widget.all, now);
    final twice = isChoice(_type) ? optionTwice(now.options ?? const []) : null;
    final said = switch (wrong) {
      FieldWrong.twice => l.kindsFieldNameTwice(now.name),
      FieldWrong.builtin => l.kindsFieldNameBuiltin(now.name),
      FieldWrong.dropped => l.kindsFieldNameDropped,
      _ => null,
    };
    final gone = wrong == FieldWrong.dropped ? sameDropped(widget.all, now) : null;
    final on = widget.all.where((f) => !isOff(f)).length;
    final full = _options.where((o) => !optionOff(o.option)).length >= widget.maxOptions;
    final ok = wrong == null && twice == null;
    return CcPushedPage(
      child: Column(
        children: [
          CcNavBar(
            back: l.kindsBack,
            title: widget.field == null ? l.mKindsFieldNew : l.mKindsFieldEdit,
            trailing: CupertinoButton(
              padding: const EdgeInsets.symmetric(horizontal: 4),
              minimumSize: const Size(CcSize.mTouch, CcSize.mTouch),
              onPressed: ok ? _save : null,
              child: Text(
                l.mKindsFieldDone,
                style: TextStyle(
                  fontSize: 15,
                  fontWeight: FontWeight.w600,
                  color: ok ? c.inkBlue : tint(c.inkBlue, .45),
                ),
              ),
            ),
          ),
          Expanded(
            child: ListView(
              padding: const EdgeInsets.fromLTRB(16, 4, 16, 40),
              children: [
                KindGroup(
                  name: l.itemKindFItemFields,
                  note: said ?? l.kindsFieldTypeNote,
                  bad: said != null,
                  rows: [
                    KindTypeRow(name: l.itemKindFName, input: _name, ph: fieldTypeEg(l, _type), max: fieldNameMax),
                    if (_old == null)
                      KindRow(
                        name: l.kindsFieldType,
                        value: fieldTypeText(l, _type.json),
                        onTap: () => unawaited(_pickType()),
                      )
                    else
                      KindFixedRow(name: l.kindsFieldType, value: fieldTypeText(l, _type.json)),
                  ],
                ),
                if (gone != null) ...[
                  Padding(
                    padding: const EdgeInsets.fromLTRB(4, 6, 4, 10),
                    child: Text(
                      l.kindsFieldSameNote(widget.used[gone.key] ?? 0),
                      style: TextStyle(fontSize: 12, height: 1.5, color: c.text3),
                    ),
                  ),
                  CcPrimaryButton(
                    label: l.kindsFieldBringOld,
                    secondary: true,
                    // 改名字的不多占一个，满了也要先去掉别的
                    onPressed: _old != null && on >= widget.max
                        ? null
                        : () => _done(broughtInstead(widget.all, widget.was, now)),
                  ),
                ],
                if (isChoice(_type))
                  KindGroup(
                    name: l.kindsFieldOptions,
                    note: twice != null
                        ? l.errorItemKindFieldOptionTwice(now.name, twice)
                        : full
                        ? l.kindsFieldOptionsFull(widget.maxOptions)
                        : null,
                    bad: twice != null,
                    rows: [
                      for (final (i, o) in _options.indexed)
                        if (optionOff(o.option))
                          KindRow(
                            key: ValueKey(o.option.id),
                            name: o.text.text,
                            dim: true,
                            action: l.kindsFieldBring,
                            label: l.kindsFieldBringOne(o.text.text),
                            onTap: full ? null : () => _bring(i),
                          )
                        else
                          _OptionRow(
                            key: ValueKey(o.option.id),
                            text: o.text,
                            focus: o.focus,
                            onDrop: () => _drop(i),
                            onNext: full ? null : _add,
                          ),
                      KindAddRow(name: l.kindsFieldOptionAdd, onTap: full ? null : _add),
                    ],
                  ),
                KindGroup(
                  name: l.mKindsFieldWhen,
                  note: l.kindsFieldRequiredNote,
                  rows: [
                    ConstrainedBox(
                      constraints: const BoxConstraints(minHeight: CcSize.mRowH),
                      child: MergeSemantics(
                        child: Row(
                          children: [
                            Expanded(
                              child: Text(l.itemFieldRequired, style: TextStyle(fontSize: 15, color: c.text)),
                            ),
                            CcSwitch(value: _must, onChanged: (v) => setState(() => _must = v)),
                          ],
                        ),
                      ),
                    ),
                  ],
                ),
                if (widget.field != null) ...[
                  const SizedBox(height: 16),
                  CcCard(
                    children: [
                      KindRow(
                        name: _old == null ? l.kindsFieldCancelAdd : l.kindsFieldDrop,
                        danger: true,
                        onTap: () => _done(droppedField(widget.all, widget.was, _f.key)),
                      ),
                    ],
                  ),
                  if (_old != null)
                    Padding(
                      padding: const EdgeInsets.fromLTRB(4, 8, 4, 0),
                      child: Text(
                        l.kindsFieldAfterDrop(_old.name, widget.used[_f.key] ?? 0),
                        style: TextStyle(fontSize: 12, height: 1.5, color: c.text3),
                      ),
                    ),
                ],
              ],
            ),
          ),
        ],
      ),
    );
  }
}

/// 一个选项：直接改字，× 去掉；键盘上「下一项」接着加
class _OptionRow extends StatelessWidget {
  const _OptionRow({super.key, required this.text, required this.focus, required this.onDrop, required this.onNext});
  final TextEditingController text;
  final FocusNode focus;
  final VoidCallback onDrop;
  final VoidCallback? onNext;

  @override
  Widget build(BuildContext context) {
    final l = L.of(context);
    final c = context.cc;
    return ConstrainedBox(
      constraints: const BoxConstraints(minHeight: CcSize.mRowH),
      child: Row(
        children: [
          Expanded(
            child: Semantics(
              label: l.kindsFieldOption,
              child: CupertinoTextField.borderless(
                controller: text,
                focusNode: focus,
                textInputAction: TextInputAction.next,
                onSubmitted: (x) => x.trim().isEmpty ? null : onNext?.call(),
                inputFormatters: [LengthLimitingTextInputFormatter(fieldOptionMax)],
                padding: const EdgeInsets.symmetric(vertical: 10),
                placeholder: l.kindsFieldOption,
                placeholderStyle: TextStyle(fontSize: 15, color: c.text3),
                style: TextStyle(fontSize: 15, color: c.text),
              ),
            ),
          ),
          Semantics(
            button: true,
            label: l.uisTakeOff(text.text),
            child: CupertinoButton(
              padding: EdgeInsets.zero,
              minimumSize: const Size(CcSize.mTouch, CcSize.mTouch),
              alignment: Alignment.centerRight,
              onPressed: onDrop,
              child: Icon(CupertinoIcons.xmark, size: 14, color: c.text2),
            ),
          ),
        ],
      ),
    );
  }
}
