// 历史版本「第 N 版和现在比」 on the phone: same rule as compareTabs in packages/workbench-ui (by tab label,
// element ids don't count), fed the generated UiSpec models the API returns.
import 'package:cloudcraft/api/export.dart';
import 'package:cloudcraft/pages/layout_diff.dart';
import 'package:flutter_test/flutter_test.dart';

UiSpec tabs(List<(String, String)> labels, String prefix) {
  final elements = <String, Object>{
    'p': {
      'type': 'page',
      'props': <String, Object>{},
      'children': ['t'],
    },
    't': {
      'type': 'tabs',
      'props': <String, Object>{},
      'children': [for (var i = 0; i < labels.length; i++) '$prefix$i'],
    },
  };
  for (var i = 0; i < labels.length; i++) {
    elements['$prefix$i'] = {
      'type': 'tab',
      'props': {'label': labels[i].$1},
      'children': ['${prefix}x$i'],
    };
    elements['${prefix}x$i'] = {
      'type': 'text',
      'props': {'text': labels[i].$2},
    };
  }
  return UiSpec.fromJson({'root': 'p', 'elements': elements});
}

void main() {
  test('按标签页名比较，零件 id 不同但内容一样算一样', () {
    final d = compareTabs(
      tabs([('本周', 'a'), ('发布', 'b'), ('旧页', 'c')], 'o'),
      tabs([('本周', 'a'), ('发布', 'B'), ('我的单', 'd')], 'n'),
    );
    expect(d.missing, ['我的单']);
    expect(d.added, ['旧页']);
    expect(d.changed, ['发布']);
    expect(d.same, ['本周']);
    expect(d.isSame, isFalse);
  });
}
