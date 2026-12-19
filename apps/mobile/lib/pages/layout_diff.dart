/// How an old layout version differs from the current one, tab by tab; the same rule as
/// `compareTabs` in packages/workbench-ui/src/layout-editor-parts.ts (历史版本「第 N 版和现在比」).
library;

import 'dart:convert';

class TabDiff {
  final missing = <String>[], added = <String>[], changed = <String>[], same = <String>[];
  bool get isSame => missing.isEmpty && added.isEmpty && changed.isEmpty;

  /// the layout has no tabs, so there is nothing to name
  bool get untitled => same.contains('') || changed.contains('');
}

Object? _shape(Map els, String id) {
  final x = els[id] as Map?;
  if (x == null) return null;
  return {
    'type': x['type'],
    'props': x['props'],
    'children': [for (final k in (x['children'] as List? ?? const [])) _shape(els, k as String)],
  };
}

Map<String, String> _tabs(Map spec) {
  final els = spec['elements'] as Map;
  final root = els[spec['root']] as Map?;
  final kids = root?['children'] as List? ?? const [];
  final first = kids.isEmpty ? null : els[kids.first] as Map?;
  if (first?['type'] != 'tabs') return {'': jsonEncode(_shape(els, spec['root'] as String))};
  return {
    for (final k in (first!['children'] as List? ?? const []))
      '${(els[k] as Map?)?['props']?['label'] ?? ''}': jsonEncode(_shape(els, k as String)),
  };
}

/// [old] and [now] are generated `UiSpec` models (or plain maps); a JSON round trip turns the nested
/// element models into maps.
TabDiff compareTabs(Object old, Object now) {
  Map plain(Object x) => jsonDecode(jsonEncode(x)) as Map;
  final a = _tabs(plain(old)), b = _tabs(plain(now)), d = TabDiff();
  b.forEach((k, v) => (a.containsKey(k) ? (a[k] == v ? d.same : d.changed) : d.missing).add(k));
  for (final k in a.keys) {
    if (!b.containsKey(k)) d.added.add(k);
  }
  return d;
}
