// The ticket list's filter (06 §4.8 item 11, 01 §10.19): kind and label, one each, and the fields brought from the
// platforms, any of the values chosen. The same rules as the computer's (packages/workbench-ui/src/ticket-filter.tsx).
import 'dart:convert';

import 'package:flutter/foundation.dart' show immutable, listEquals;
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../api/export.dart';
import '../l10n/app_localizations.dart';
import 'item_fields.dart';
import 'item_page.dart';
import 'session.dart';
import 'tickets.dart';

/// A field the list can be filtered by, with its options and how many tickets have each.
typedef FilterField = Items6;

/// The values asked for in one field; the names are kept, so the chip reads without the field list.
@immutable
class FieldChoice {
  const FieldChoice({required this.connectorId, required this.key, required this.name, required this.values});
  final String connectorId;
  final String key;
  final String name;

  /// id → what it says; the empty id is 没填
  final Map<String, String> values;

  String get id => '$connectorId:$key';
}

@immutable
class TicketFilter {
  const TicketFilter({this.kind, this.phase, this.label, this.fields = const [], this.itemFields = const []});

  /// 接口和页面配置里写的那种
  TicketFilter.at(ItemFilterAt f)
    : this(
        kind: f.kind,
        phase: switch (f.phase) {
          ItemFilterAtPhase.todo => Phase.todo,
          ItemFilterAtPhase.doing => Phase.doing,
          ItemFilterAtPhase.waiting => Phase.waiting,
          ItemFilterAtPhase.done => Phase.done,
          _ => null,
        },
        label: f.label,
        fields: [
          for (final x in f.fields)
            FieldChoice(
              connectorId: x.connectorId,
              key: x.key,
              name: x.name,
              values: {for (final v in x.values) v.id: v.text},
            ),
        ],
        itemFields: f.itemFields ?? const [],
      );

  /// 哪一种（core/item_kinds.dart）
  final String? kind;

  /// 没开始、进行中、等人、做完了: the same for every kind
  final Phase? phase;
  final String? label;
  final List<FieldChoice> fields;

  /// 按这一种自己的字段筛的；没选种类就没有
  final List<FieldCond> itemFields;

  int get count =>
      (kind == null ? 0 : 1) +
      (phase == null ? 0 : 1) +
      (label == null ? 0 : 1) +
      fields.length +
      {for (final c in itemFields) c.key}.length;
  bool get any => count > 0;

  /// the `field` parameters of the ticket list
  List<String> get params => [
    for (final f in fields)
      for (final v in f.values.keys) [f.connectorId, f.key, v].map(Uri.encodeComponent).join(':'),
  ];

  /// the `item_field` parameters
  List<String> get itemParams => [for (final c in itemFields) condParam(c)];

  /// 换了种类，按原来那种的字段筛的就不算了
  TicketFilter withKind(String? k) => TicketFilter(kind: k, phase: phase, label: label, fields: fields);
  TicketFilter withPhase(Phase? p) =>
      TicketFilter(kind: kind, phase: p, label: label, fields: fields, itemFields: itemFields);
  TicketFilter withLabel(String? l) =>
      TicketFilter(kind: kind, phase: phase, label: l, fields: fields, itemFields: itemFields);
  TicketFilter withItemFields(List<FieldCond> all) =>
      TicketFilter(kind: kind, phase: phase, label: label, fields: fields, itemFields: all);
  TicketFilter without(FieldChoice f) => TicketFilter(
    kind: kind,
    phase: phase,
    label: label,
    fields: [
      for (final x in fields)
        if (x.id != f.id) x,
    ],
    itemFields: itemFields,
  );

  Map<String, String> chosen(FilterField f) =>
      fields.where((x) => x.connectorId == f.connectorId && x.key == f.key).firstOrNull?.values ?? const {};

  /// The value on or off; a field with none left is no longer asked for.
  TicketFilter toggle(FilterField f, TicketFieldFilterOption o) {
    final values = {...chosen(f)};
    if (values.remove(o.id) == null) values[o.id] = o.text;
    final next = FieldChoice(connectorId: f.connectorId, key: f.key, name: f.name, values: values);
    final had = fields.any((x) => x.id == next.id);
    return TicketFilter(
      kind: kind,
      phase: phase,
      label: label,
      fields: [
        for (final x in fields)
          if (x.id != next.id) x else if (values.isNotEmpty) next,
        if (!had) next,
      ],
      itemFields: itemFields,
    );
  }

  @override
  bool operator ==(Object other) =>
      other is TicketFilter &&
      other.kind == kind &&
      other.phase == phase &&
      other.label == label &&
      listEquals(other.params, params) &&
      listEquals(other.itemParams, itemParams);

  @override
  int get hashCode => Object.hash(kind, phase, label, Object.hashAll(params), Object.hashAll(itemParams));
}

String phaseText(L l, Phase p) => switch (p) {
  Phase.todo => l.phaseTodo,
  Phase.doing => l.phaseDoing,
  Phase.waiting => l.phaseWaiting,
  _ => l.phaseDone,
};

/// What values say: 支付、退款; the empty one is 没填.
String valuesText(L l, Iterable<String> texts) => texts.map((x) => x.isEmpty ? l.sfNotFilled : x).join(l.ikSep);

/// What the list is filtered by now; another workspace starts with what its page asks for.
final ticketFilterProvider = NotifierProvider<TicketFilterNotifier, TicketFilter>(TicketFilterNotifier.new);

class TicketFilterNotifier extends Notifier<TicketFilter> {
  @override
  TicketFilter build() {
    ref.watch(authProvider.select((a) => a.workspaceId));
    // 页面重读了、怎么筛没变的，不动这个人正在用的
    ref.watch(itemPageProvider.select((p) => jsonEncode(p.list.filter)));
    return TicketFilter.at(ref.read(itemPageProvider).list.filter);
  }

  void set(TicketFilter f) => state = f;
}

/// The tickets a filter leaves, read again whenever the list is. Apart from [ticketsProvider]: the badge and the
/// phone's own copy are of the whole list.
final _filteredProvider = FutureProvider.autoDispose.family<List<TicketSummary>, TicketFilter>((ref, f) async {
  final ws = ref.watch(authProvider.select((a) => a.workspaceId));
  await ref.watch(ticketsProvider.future);
  if (ws == null) return const [];
  try {
    final (params, itemParams) = (f.params, f.itemParams);
    return (await ref
            .read(apiProvider)
            .tickets
            .getWorkspacesTickets(
              ws: ws,
              kind: f.kind,
              phase: f.phase,
              label: f.label,
              field: params.isEmpty ? null : params,
              itemField: itemParams.isEmpty ? null : itemParams,
            ))
        .items;
  } on Object catch (e) {
    throw ApiFailure.from(e);
  }
});

/// What the list shows: every ticket, or those the filter leaves.
final shownTicketsProvider = Provider.autoDispose<AsyncValue<List<TicketSummary>>>((ref) {
  final f = ref.watch(ticketFilterProvider);
  return f.any ? ref.watch(_filteredProvider(f)) : ref.watch(ticketsProvider);
});

/// The fields with their options, read each time the sheet opens: the counts move.
final filterFieldsProvider = FutureProvider.autoDispose<List<FilterField>>((ref) async {
  final ws = ref.watch(authProvider.select((a) => a.workspaceId));
  if (ws == null) return const [];
  try {
    return (await ref.read(apiProvider).tickets.getWorkspacesTicketsFieldFilters(ws: ws)).items;
  } on Object catch (e) {
    throw ApiFailure.from(e);
  }
});
