import 'package:cloudcraft/core/ai_text.dart';
import 'package:flutter_test/flutter_test.dart';

/// Bold parts in 【】, the same examples as packages/workbench-ui/src/ai-text.test.ts.
String shown(String s) => aiTextSpans(s).map((x) => x.style == null ? x.text : '【${x.text}】').join();

void main() {
  test('what the AI says: only bold is read, code and links stay as written', () {
    for (final (from, to) in [
      ('- **梳理待办**：查单\n- **调查问题**：读日志', '- 【梳理待办】：查单\n- 【调查问题】：读日志'),
      ('先看**两处**再改', '先看【两处】再改'),
      ('先看**两', '先看**两'),
      ('** 不是加粗 ** 和 ****', '** 不是加粗 ** 和 ****'),
      ('跨行的**一\n二**不算', '跨行的**一\n二**不算'),
      ('`2**3` 和 `4**5` 要**改**', '`2**3` 和 `4**5` 要【改】'),
      ('```\na**b**c\n```\n**好了**', '```\na**b**c\n```\n【好了】'),
      ('```\na**b**c', '```\na**b**c'),
      ('<b>x</b> [看](https://a.test)', '<b>x</b> [看](https://a.test)'),
    ]) {
      expect(shown(from), to);
    }
  });
}
