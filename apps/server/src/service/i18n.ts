// Server-side text (mail, notifications, error messages) from the same i18n dictionaries as the
// clients (docs/06 §9, §13.6 item 9). Error messages: key `error.<code>`. zh-CN is the source;
// en-US is made from it by `pnpm i18n:sync`, and a key it lacks falls back to Chinese.
import fs from 'node:fs';
import path from 'node:path';
import { IntlMessageFormat } from 'intl-messageformat';

export type Locale = 'zh-CN' | 'en-US';
const DIR = path.resolve(import.meta.dirname, '../../../../i18n');
const read = (l: Locale): Record<string, string> => {
  const f = path.join(DIR, `${l}.json`);
  return fs.existsSync(f) ? (JSON.parse(fs.readFileSync(f, 'utf8')) as Record<string, string>) : {};
};
const books: Record<Locale, Record<string, string>> = {
  'zh-CN': read('zh-CN'),
  'en-US': read('en-US'),
};
const cache = new Map<string, IntlMessageFormat>();

export function tr(
  key: string,
  values?: Record<string, string | number>,
  locale: Locale = 'zh-CN',
) {
  const own = books[locale][key];
  const l = own === undefined ? 'zh-CN' : locale;
  const src = own ?? books['zh-CN'][key];
  if (src === undefined) return key;
  let f = cache.get(`${l}:${key}`);
  if (!f) cache.set(`${l}:${key}`, (f = new IntlMessageFormat(src, l)));
  return String(f.format(values));
}

export const hasText = (key: string) => key in books['zh-CN'];

/** the language a request asks for: the client sends the user's (06 §9.3); English when it leads */
export const localeOf = (acceptLanguage: string | undefined): Locale =>
  /^\s*en\b/i.test(acceptLanguage ?? '') ? 'en-US' : 'zh-CN';
