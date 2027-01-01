// 团队自己给一种事项加的字段（docs/10 §8.5）：改字段的规则照抄 packages/workbench-ui/src/item-kind-fields.tsx，按字段筛的
// 照抄 item-field-filter.tsx。填的内容在 [TicketNotifier.setField] 存，能不能填、填得对不对都由服务端查。
import 'dart:convert';

import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../api/export.dart';
import '../l10n/app_localizations.dart';
import 'push.dart' show newUuid;
import 'session.dart';

// ---------- 改字段 ----------

const fieldNameMax = 20;
const fieldOptionMax = 30;
const fieldTextMax = 500;
const fieldLinkMax = 2000;

/// 新加的先用一个临时编号，存的时候去掉，由服务端编
String freshId(String kind) => '${kind}_${newUuid().replaceAll('-', '').substring(0, 8)}';

String _low(String x) => x.trim().toLowerCase();

bool isOff(ItemField f) => f.off ?? false;
bool optionOff(ItemFieldOption o) => o.off ?? false;

/// 要有「能选哪些」的
bool isChoice(ItemFieldType t) => t == ItemFieldType.one || t == ItemFieldType.many;

ItemField fieldWith(
  ItemField f, {
  String? name,
  ItemFieldType? type,
  bool? required,
  List<ItemFieldOption>? options,
  bool? off,
}) {
  final kind = type ?? f.type;
  return ItemField(
    key: f.key,
    name: name ?? f.name,
    type: kind,
    requiredValue: required ?? f.requiredValue,
    options: isChoice(kind) ? options ?? f.options ?? const [] : null,
    off: (off ?? isOff(f)) ? true : null,
  );
}

ItemFieldOption optionWith(ItemFieldOption o, {String? text, bool? off}) =>
    ItemFieldOption(id: o.id, text: text ?? o.text, off: (off ?? optionOff(o)) ? true : null);

List<Object?> _plain(ItemField f) => [
  f.key,
  f.name.trim(),
  f.type.json,
  f.requiredValue,
  if (f.options case final all?)
    [
      for (final o in all) [o.id, o.text, optionOff(o)],
    ]
  else
    null,
  isOff(f),
];

bool sameFields(List<ItemField> a, List<ItemField> b) =>
    jsonEncode(a.map(_plain).toList()) == jsonEncode(b.map(_plain).toList());

/// 哪几个不一样：加的、改的、去掉的；都一样的是改了先后
String fieldNamesText(L l, List<ItemField> a, List<ItemField> b) {
  final names = [
    for (final f in b)
      if (a.where((x) => x.key == f.key).firstOrNull case final old when old == null || !sameFields([old], [f]))
        l.lyQuote(f.name.trim()),
  ];
  return names.isEmpty ? l.kindsStaleOrder : names.join(l.obListSep);
}

/// 存的那一份：[known] 里没有的编号是这里临时编的
List<ItemFieldSaid> fieldsSaid(List<ItemField> all, List<ItemField> known) => [
  for (final f in all)
    if (known.where((x) => x.key == f.key).firstOrNull case final old)
      ItemFieldSaid(
        key: old?.key,
        name: f.name.trim(),
        type: ItemFieldSaidType.fromJson(f.type.json!),
        requiredValue: f.requiredValue,
        options: f.options
            ?.map(
              (o) => ItemFieldSaidOptions(
                id: (old?.options?.any((x) => x.id == o.id) ?? false) ? o.id : null,
                text: o.text,
                off: o.off,
              ),
            )
            .toList(),
        off: f.off,
      ),
];

/// 两边都改过：我动过的用我的，没动过的用对方的；对方新加的留着
List<T> _both<T>(
  List<T> theirs,
  List<T> was,
  List<T> mine,
  String Function(T) idOf,
  T Function(T theirs, T was, T mine) merge,
) {
  T? of(List<T> all, String id) => all.where((x) => idOf(x) == id).firstOrNull;
  return [
    for (final m in mine)
      if ((of(theirs, idOf(m)), of(was, idOf(m))) case (final x?, final old?)) merge(x, old, m) else m,
    for (final x in theirs)
      if (of(was, idOf(x)) == null && of(mine, idOf(x)) == null) x,
  ];
}

List<ItemField> mergedFields(List<ItemField> theirs, List<ItemField> was, List<ItemField> mine) => _both(
  theirs,
  was,
  mine,
  (f) => f.key,
  (x, old, m) => sameFields([old], [m])
      ? x
      : fieldWith(
          m,
          options: m.options == null
              ? null
              : _both(
                  x.options ?? const [],
                  old.options ?? const [],
                  m.options!,
                  (o) => o.id,
                  (a, b, c) => b.text == c.text && optionOff(b) == optionOff(c) ? a : c,
                ),
        ),
);

enum FieldWrong { empty, twice, builtin, dropped, options }

/// 这个字段现在哪里不对；对的是空的
FieldWrong? wrongOf(L l, List<ItemField> all, ItemField f) {
  final name = _low(f.name);
  if (name.isEmpty) return FieldWrong.empty;
  final same = all.where((x) => x.key != f.key && _low(x.name) == name);
  if (same.any((x) => !isOff(x))) return FieldWrong.twice;
  final builtin = [
    l.triageFieldProject,
    l.triageFieldKind,
    l.triageFieldSeverity,
    l.triageFieldAssignee,
    l.triageFieldLabels,
  ];
  if (builtin.any((x) => _low(x) == name)) return FieldWrong.builtin;
  if (same.isNotEmpty) return FieldWrong.dropped;
  return isChoice(f.type) && (f.options ?? const []).every(optionOff) ? FieldWrong.options : null;
}

/// 去掉：新加的直接没了，本来就有的只是标一下
List<ItemField> droppedField(List<ItemField> all, List<ItemField> was, String key) => [
  for (final f in all)
    if (f.key != key) f else if (was.any((x) => x.key == key)) fieldWith(f, off: true),
];

List<ItemField> broughtField(List<ItemField> all, String key) => [
  for (final f in all) f.key == key ? fieldWith(f, off: false) : f,
];

/// 和去掉的同名：用回原来的那个。新加的换成它，改名字的退回原来的名字
List<ItemField> broughtInstead(List<ItemField> all, List<ItemField> was, ItemField f) {
  final old = sameDropped(all, f);
  if (old == null) return all;
  final before = was.where((x) => x.key == f.key).firstOrNull;
  if (before != null) {
    return [
      for (final x in all)
        if (x.key == f.key)
          fieldWith(f, name: before.name)
        else if (x.key == old.key)
          fieldWith(old, off: false)
        else
          x,
    ];
  }
  final had = all.any((x) => x.key == f.key);
  return [
    for (final x in all)
      if (x.key == f.key) fieldWith(old, off: false) else if (x.key != old.key) x,
    if (!had) fieldWith(old, off: false),
  ];
}

ItemField? sameDropped(List<ItemField> all, ItemField f) =>
    all.where((x) => x.key != f.key && isOff(x) && _low(x.name) == _low(f.name)).firstOrNull;

/// 写好的选项：空的不要；写的是去掉过的那个就用回它
List<ItemFieldOption> tidyOptions(List<ItemFieldOption> all, List<ItemFieldOption> was) {
  bool isNew(ItemFieldOption o) => !was.any((x) => x.id == o.id);
  ItemFieldOption? back(ItemFieldOption o) =>
      isNew(o) ? all.where((x) => optionOff(x) && _low(x.text) == _low(o.text)).firstOrNull : null;
  final used = {for (final o in all) ?back(o)?.id};
  return [
    for (final o in all.where((o) => !used.contains(o.id)))
      if (o.text.trim().isNotEmpty)
        switch (back(o)) {
          final old? => optionWith(old, off: false),
          null => optionWith(o, text: o.text.trim()),
        }
      else if (!isNew(o))
        // 本来就有的不会因为清空了字就没了：用回原来的字
        was.firstWhere((x) => x.id == o.id),
  ];
}

/// 写了两次的那个
String? optionTwice(List<ItemFieldOption> all) {
  final seen = <String>{};
  for (final o in all) {
    if (!seen.add(_low(o.text))) return o.text;
  }
  return null;
}

String fieldTypeText(L l, String? type) => switch (type) {
  'text' => l.itemFieldTypeText,
  'number' => l.itemFieldTypeNumber,
  'date' => l.itemFieldTypeDate,
  'one' => l.itemFieldTypeOne,
  'many' => l.itemFieldTypeMany,
  'person' => l.itemFieldTypePerson,
  'link' => l.itemFieldTypeLink,
  _ => '',
};

String fieldTypeEg(L l, ItemFieldType type) => switch (type) {
  ItemFieldType.text => l.kindsFieldEgText,
  ItemFieldType.number => l.kindsFieldEgNumber,
  ItemFieldType.date => l.kindsFieldEgDate,
  ItemFieldType.one => l.kindsFieldEgOne,
  ItemFieldType.many => l.kindsFieldEgMany,
  ItemFieldType.person => l.kindsFieldEgPerson,
  ItemFieldType.link => l.kindsFieldEgLink,
  ItemFieldType.$unknown => '',
};

// ---------- 填 ----------

/// 「人」能选谁
typedef FieldPerson = TicketAttachment;

final fieldPeopleProvider = FutureProvider.autoDispose.family<List<FieldPerson>, String>((ref, ticket) async {
  final ws = ref.watch(authProvider.select((a) => a.workspaceId));
  if (ws == null) return const [];
  try {
    return (await ref.read(apiProvider).tickets.getWorkspacesTicketsByIdItemFieldsPeople(ws: ws, id: ticket)).items;
  } on Object catch (e) {
    throw ApiFailure.from(e);
  }
});

// ---------- 按字段筛 ----------

/// 一次最多按几个字段（core-protocol 的 `FIELD_FILTERS_MAX`）
const fieldFiltersMax = 5;

/// 一个条件；名字和文字留着，还没读到有哪些字段时也写得出
typedef FieldCond = ItemFields;

/// 一种事项能按哪些字段筛
typedef KindFilter = Items;

/// 每次打开都重读：张数会变
final kindFiltersProvider = FutureProvider.autoDispose.family<List<KindFilter>, String>((ref, kind) async {
  final ws = ref.watch(authProvider.select((a) => a.workspaceId));
  if (ws == null) return const [];
  try {
    return (await ref.read(apiProvider).itemKinds.getWorkspacesItemKindsByKindFilters(ws: ws, kind: kind)).items;
  } on Object catch (e) {
    throw ApiFailure.from(e);
  }
});

bool isPickable(String? type) => const {'one', 'many', 'person'}.contains(type);
bool isRange(String? type) => const {'number', 'date'}.contains(type);

final _number = RegExp(r'^-?\d{1,15}(\.\d{1,6})?$');
bool isNumber(String x) => _number.hasMatch(x);

/// 写进查询参数：`<编号>:<怎么比>:<值>`（core-protocol 的 `fieldFilterText`）
String condParam(FieldCond c) => '${c.key}:${c.op.json}:${Uri.encodeComponent(c.value)}';

/// 一个字段的几个条件写成一句
String condText(L l, Iterable<FieldCond> all) {
  String? of(Op op) => all.where((c) => c.op == op).firstOrNull?.value;
  final range = switch ((of(Op.from), of(Op.to))) {
    (final from?, final to?) => l.wbFilterFromTo(from, to),
    (final from?, null) => l.itemFieldRangeFrom(from),
    (null, final to?) => l.itemFieldRangeTo(to),
    _ => '',
  };
  return [
    for (final c in all)
      if (c.op == Op.valueIs) c.text,
    if (range.isNotEmpty) range,
    for (final c in all)
      if (c.op == Op.has) l.wbFilterHasText(c.value),
    if (all.any((c) => c.op == Op.none)) l.itemFieldNotFilled,
  ].join(l.ikSep);
}

/// 在筛的每个字段一句，按先后
List<({String key, String name, String text})> condGroups(L l, List<FieldCond> all) => [
  for (final key in {for (final c in all) c.key})
    if (all.where((c) => c.key == key).toList() case final mine)
      (key: key, name: mine.first.name, text: condText(l, mine)),
];

FieldCond condOf(KindFilter f, Op op, [String value = '', String text = '']) =>
    FieldCond(key: f.key, op: op, value: value, name: f.name, text: text);

bool condOn(List<FieldCond> all, KindFilter f, Op op, [String value = '']) =>
    all.any((c) => c.key == f.key && c.op == op && c.value == value);

List<FieldCond> condFlip(List<FieldCond> all, FieldCond x) => [
  for (final c in all)
    if (!(c.key == x.key && c.op == x.op && c.value == x.value)) c,
  if (!all.any((c) => c.key == x.key && c.op == x.op && c.value == x.value)) x,
];
