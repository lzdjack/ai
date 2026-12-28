// 终端里显示的字：自己的话从词典来，云匠给的先去掉控制字符，免得有人借工单里的内容改终端画面、冒充系统的话。
import en from '../../../i18n/en-US.json' with { type: 'json' };
import zh from '../../../i18n/zh-CN.json' with { type: 'json' };

export type Language = 'zh-CN' | 'en-US';
export type Say = (key: string, values?: Record<string, string>) => string;

/** 按终端的语言；没写就用中文 */
export const languageOf = (env: NodeJS.ProcessEnv): Language =>
  /^en/i.test(env.LC_ALL || env.LC_MESSAGES || env.LANG || '') ? 'en-US' : 'zh-CN';

export const wordsIn = (language: Language): Say => {
  const book: Record<string, string> = language === 'en-US' ? en : zh;
  return (key, values = {}) =>
    (book[key] ?? key).replace(/\{(\w+)\}/g, (all, k: string) => values[k] ?? all);
};

/** 换行和制表留着；别的控制字符、改变文字方向的、看不见的标签字都去掉 */
const HIDDEN =
  // eslint-disable-next-line no-control-regex -- 要找的就是控制字符
  /[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u061c\u200e\u200f\u2028-\u202e\u2066-\u2069\ufff9-\ufffb\u{e0000}-\u{e007f}]/gu;

export const clean = (s: string) => s.replace(HIDDEN, '');
/** 只占一行 */
export const oneLine = (s: string) => clean(s).replace(/\s*\n\s*/g, ' ');
/** 换行以后往里缩，看得出还是同一样东西的 */
export const indent = (s: string, by: string) => clean(s).replace(/\n/g, `\n${by}`);

/** 给程序读的：一个字不丢，看不见的写成 \uXXXX */
export const jsonOf = (x: unknown) =>
  JSON.stringify(x).replace(HIDDEN, (c) =>
    Array.from(
      { length: c.length },
      (_, i) => `\\u${c.charCodeAt(i).toString(16).padStart(4, '0')}`,
    ).join(''),
  );
