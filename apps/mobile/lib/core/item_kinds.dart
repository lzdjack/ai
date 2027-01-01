// 事项的种类（docs/10 §8.7、§8.9，packages/workbench-ui/src/item-kinds.tsx）：自带 Bug 和需求，团队可以自己加。没联网时
// 用上次读到的那份。
import 'dart:convert';

import 'package:flutter/foundation.dart' show setEquals;
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../api/export.dart';
import '../l10n/app_localizations.dart';
import 'item_fields.dart';
import 'local_store.dart';
import 'session.dart';

/// 按空间读：换了空间不会先显示上一个空间的种类
final itemKindsOf = FutureProvider.family<ItemKindList?, String?>((ref, ws) async {
  if (ws == null) return null;
  final kept = ref.read(localStoreProvider);
  try {
    final v = await ref.read(apiProvider).itemKinds.getWorkspacesItemKinds(ws: ws);
    await kept.write(ws, 'item_kinds', jsonDecode(jsonEncode(v)));
    return v;
  } on Object catch (e) {
    final f = ApiFailure.from(e);
    final k = f.offline ? await kept.read(ws, 'item_kinds') : null;
    if (k == null) throw f;
    return ItemKindList.fromJson((k.body! as Map).cast());
  }
});

final itemKindsProvider = Provider<ItemKindList?>(
  (ref) => ref.watch(itemKindsOf(ref.watch(authProvider.select((a) => a.workspaceId)))).value,
);

/// 没读到的照编号写
String kindName(ItemKindList? list, String kind) => list?.items.where((k) => k.kind == kind).firstOrNull?.name ?? kind;

/// 照什么验收：需求按验收标准，别的（团队加的也是）先复现再修。和 core-protocol 的 `checksOf` 一样
bool reproFirst(String? kind) => kind != null && kind != 'requirement';

/// 开头字母：1 到 4 个
final kindLetters = RegExp(r'^[A-Z]{1,4}$');

/// 发布记录的编号用着（core-protocol 的 `RESERVED_PREFIXES`）
const reservedLetters = {'R'};
const kindNameMax = 20;
const kindHintMax = 300;

/// 一种事项能改的几样
typedef KindSpec = ({
  String name,
  String prefix,
  String hint,
  List<String> createRoles,
  List<String> editRoles,
  List<ItemField> itemFields,
});

const KindSpec emptyKind = (name: '', prefix: '', hint: '', createRoles: [], editRoles: [], itemFields: []);

KindSpec specOf(ItemKind k) => (
  name: k.name,
  prefix: k.prefix,
  hint: k.hint,
  createRoles: k.createRoles,
  editRoles: k.editRoles,
  itemFields: k.itemFields,
);

bool _same(List<String> a, List<String> b) => setEquals(a.toSet(), b.toSet());

/// 从 [a] 到 [b] 改了哪几样
Set<Fields> changedOf(KindSpec a, KindSpec b) => {
  if (a.name != b.name) Fields.name,
  if (a.prefix != b.prefix) Fields.prefix,
  if (a.hint != b.hint) Fields.hint,
  if (!_same(a.createRoles, b.createRoles)) Fields.createRoles,
  if (!_same(a.editRoles, b.editRoles)) Fields.editRoles,
  if (!sameFields(a.itemFields, b.itemFields)) Fields.itemFields,
};

/// 从 [from] 改到 [to] 的那几样，盖到 [on] 上；字段一个一个比
KindSpec laidOn(KindSpec on, KindSpec from, KindSpec to) {
  final f = changedOf(from, to);
  return (
    name: f.contains(Fields.name) ? to.name : on.name,
    prefix: f.contains(Fields.prefix) ? to.prefix : on.prefix,
    hint: f.contains(Fields.hint) ? to.hint : on.hint,
    createRoles: f.contains(Fields.createRoles) ? to.createRoles : on.createRoles,
    editRoles: f.contains(Fields.editRoles) ? to.editRoles : on.editRoles,
    itemFields: mergedFields(on.itemFields, from.itemFields, to.itemFields),
  );
}

/// 选的角色都删掉了：只剩能管理空间的人
bool onlyGone(ItemKindList list, List<String> ids) =>
    ids.isNotEmpty && !ids.any((id) => list.roles.any((r) => r.id == id));

String kindFieldText(L l, Fields f) => switch (f) {
  Fields.name => l.itemKindFName,
  Fields.prefix => l.itemKindFPrefix,
  Fields.hint => l.itemKindFHint,
  Fields.createRoles => l.itemKindFCreateRoles,
  Fields.editRoles => l.itemKindFEditRoles,
  Fields.itemFields => l.itemKindFItemFields,
  Fields.$unknown => '',
};

String kindFieldsText(L l, Iterable<Fields> fields) => fields.map((f) => kindFieldText(l, f)).join(l.obListSep);

/// 选了哪些角色；一个都没选是不另外限制，删掉了的角色照样算一个
String kindRolesText(L l, ItemKindList list, Fields f, List<String> roles) => roles.isEmpty
    ? (f == Fields.createRoles ? l.itemKindAnyoneCreates : l.itemKindAnyoneEdits)
    : roles.map((id) => list.roles.where((r) => r.id == id).firstOrNull?.name ?? l.itemKindRoleGone).join(l.obListSep);

/// 字段不写在这里：改了哪几个另外说（[fieldNamesText]）
String kindValueText(L l, ItemKindList list, Fields f, KindSpec s) => switch (f) {
  Fields.name => s.name,
  Fields.prefix => s.prefix,
  Fields.hint => s.hint,
  Fields.createRoles => kindRolesText(l, list, f, s.createRoles),
  Fields.editRoles => kindRolesText(l, list, f, s.editRoles),
  Fields.itemFields || Fields.$unknown => '',
};

/// 打开以后别人又存了一版（409 item_kind.stale）
class KindStale {
  KindStale(Map<Object?, Object?> d)
    : by = d['by']! as String,
      versionNo = (d['version_no']! as num).toInt(),
      now = _spec((d['now']! as Map).cast());
  final String by;
  final int versionNo;
  final KindSpec now;

  static KindSpec _spec(Map<String, Object?> s) => (
    name: s['name']! as String,
    prefix: s['prefix']! as String,
    hint: s['hint']! as String,
    createRoles: (s['create_roles']! as List).cast(),
    editRoles: (s['edit_roles']! as List).cast(),
    itemFields: [for (final f in s['item_fields']! as List) ItemField.fromJson((f as Map).cast())],
  );
}

/// 加、改、停用、删、换回以前的；都返回这一次的编号，拿去撤回
final itemKindActs = Provider<ItemKindActs>(ItemKindActs.new);

class ItemKindActs {
  ItemKindActs(this._ref);
  final Ref _ref;
  String get _ws => _ref.read(authProvider).workspaceId!;
  ItemKindsClient get _api => _ref.read(apiProvider).itemKinds;

  Future<T> _ask<T>(Future<T> Function() act) async {
    try {
      return await act();
    } on Object catch (e) {
      throw ApiFailure.from(e);
    }
  }

  Future<String> _change(Future<ItemKindChanged> Function() act) async {
    final x = await _ask(act);
    _ref.invalidate(itemKindsOf);
    return x.runId;
  }

  Future<String> add(KindSpec s) => _change(
    () => _api.postWorkspacesItemKinds(
      ws: _ws,
      body: AddItemKind(
        name: s.name,
        prefix: s.prefix,
        hint: s.hint,
        createRoles: s.createRoles,
        editRoles: s.editRoles,
        itemFields: fieldsSaid(s.itemFields, const []),
      ),
    ),
  );

  /// [known] 是服务端有的那些字段：里面没有的是这里新加的，编号由服务端编
  Future<String> save(String kind, KindSpec s, int base, List<ItemField> known) => _change(
    () => _api.putWorkspacesItemKindsByKind(
      ws: _ws,
      kind: kind,
      body: SaveItemKind(
        name: s.name,
        prefix: s.prefix,
        hint: s.hint,
        createRoles: s.createRoles,
        editRoles: s.editRoles,
        itemFields: fieldsSaid(s.itemFields, known),
        baseVersionNo: base,
      ),
    ),
  );

  Future<String> turn(String kind, {required bool on}) => _change(
    () => _api.putWorkspacesItemKindsByKindOn(
      ws: _ws,
      kind: kind,
      body: SwitchItemKind(onValue: on),
    ),
  );

  Future<String> remove(String kind) => _change(() => _api.deleteWorkspacesItemKindsByKind(ws: _ws, kind: kind));

  Future<String> revert(String kind, int versionNo) => _change(
    () => _api.postWorkspacesItemKindsByKindRevert(
      ws: _ws,
      kind: kind,
      body: RevertItemKind(versionNo: versionNo),
    ),
  );

  Future<ItemKindOpen> open(String kind) => _ask(() => _api.getWorkspacesItemKindsByKindOpen(ws: _ws, kind: kind));

  /// 每个字段几张单填过，去掉的也在
  Future<Map<String, int>> fieldsUsed(String kind) => _ask(
    () async => {
      for (final x in (await _api.getWorkspacesItemKindsByKindFields(ws: _ws, kind: kind)).items) x.key: x.used,
    },
  );

  Future<ItemKindVersions> versions(String kind, [String? cursor]) =>
      _ask(() => _api.getWorkspacesItemKindsByKindVersions(ws: _ws, kind: kind, cursor: cursor));
}
