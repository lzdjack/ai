import { describe, expect, it } from 'vitest';
import { aiTextParts } from './ai-text.tsx';

/** 加粗的段用 【】 标出来，和手机端 test/ai_text_test.dart 用同一组例子 */
const shown = (s: string) =>
  aiTextParts(s)
    .map((x) => (x.bold ? `【${x.text}】` : x.text))
    .join('');

describe('AI 说的话只认加粗', () => {
  it.each([
    [
      '- **梳理待办**：查单\n- **调查问题**：读日志',
      '- 【梳理待办】：查单\n- 【调查问题】：读日志',
    ],
    ['先看**两处**再改', '先看【两处】再改'],
    // 还在一个字一个字出来：没收尾的先原样
    ['先看**两', '先看**两'],
    ['** 不是加粗 ** 和 ****', '** 不是加粗 ** 和 ****'],
    ['跨行的**一\n二**不算', '跨行的**一\n二**不算'],
    // 代码里的星号是代码
    ['`2**3` 和 `4**5` 要**改**', '`2**3` 和 `4**5` 要【改】'],
    ['```\na**b**c\n```\n**好了**', '```\na**b**c\n```\n【好了】'],
    ['```\na**b**c', '```\na**b**c'],
    // 链接和 HTML 不解析
    ['<b>x</b> [看](https://a.test)', '<b>x</b> [看](https://a.test)'],
  ])('%j', (from, to) => expect(shown(from)).toBe(to));
});
