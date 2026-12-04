// 多语言补译与校验（06 §9.2）：zh-CN.json 是唯一词源，en-US.json 由模型补译生成。
// en-US.source.json 记每条译文对应的中文原文指纹，中文改了就重译那一条，没改的不动。
import { createHash } from 'node:crypto';
import { IntlMessageFormat } from 'intl-messageformat';

export type Book = Record<string, string>;
export const fingerprint = (zh: string) =>
  createHash('sha256').update(zh).digest('hex').slice(0, 12);

/** the keys to translate: new ones and ones whose Chinese changed since their English was made */
export function pending(zh: Book, en: Book, source: Book): string[] {
  return Object.keys(zh).filter((k) => en[k] === undefined || source[k] !== fingerprint(zh[k]!));
}

/** ICU arguments a message takes: {name}, {count, plural, …}; branch texts are not arguments */
export function argsOf(msg: string): string[] {
  return [...new Set([...msg.matchAll(/\{\s*([A-Za-z_]\w*)\s*[,}]/g)].map((m) => m[1]!))].sort();
}

const HAN = /\p{Script=Han}/u;
/** what is wrong with one English message, or null */
export function problemOf(zh: string, en: string): string | null {
  if (HAN.test(en)) return 'chinese_left';
  if (argsOf(zh).join() !== argsOf(en).join()) return 'arguments_differ';
  try {
    new IntlMessageFormat(en, 'en-US');
  } catch {
    return 'icu_invalid';
  }
  return null;
}

/** the whole English dictionary against the Chinese one: missing, extra, stale or broken keys */
export function check(zh: Book, en: Book, source: Book) {
  const issues: { key: string; problem: string }[] = [];
  for (const [k, v] of Object.entries(zh)) {
    if (en[k] === undefined) issues.push({ key: k, problem: 'missing' });
    else if (source[k] !== fingerprint(v)) issues.push({ key: k, problem: 'stale' });
    else {
      const p = problemOf(v, en[k]);
      if (p) issues.push({ key: k, problem: p });
    }
  }
  for (const k of Object.keys(en))
    if (zh[k] === undefined) issues.push({ key: k, problem: 'extra' });
  return issues;
}

/** a stand-in translation for running the flow without a model: the Chinese runs masked */
export const fakeEnglish = (zh: string) =>
  zh.replace(/[\p{Script=Han}，。、；：？！（）「」『』《》【】…—·]+/gu, 'Xx');

export function prompt(glossary: Book) {
  const terms = Object.entries(glossary)
    .map(([a, b]) => `${a} → ${b}`)
    .join('\n');
  return [
    'You translate the UI strings of CloudCraft, a tool where an AI fixes bugs and people review and release the fixes, from Simplified Chinese into natural, concise US English.',
    'Each value is an ICU MessageFormat message: keep every {argument}, plural/select keyword, # and branch key exactly; translate only the text.',
    'Keep it about as short as the Chinese (buttons, tags and column headers sit in narrow slots). Use sentence case.',
    'Never translate code, file names, branch names, commands, product names or anything in backticks.',
    `Fixed terms:\n${terms}`,
    'Answer with one JSON object only: the same keys, each with its English.',
  ].join('\n');
}
