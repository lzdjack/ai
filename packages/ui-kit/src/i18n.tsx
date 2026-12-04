// UI text comes from i18n/zh-CN.json (ICU MessageFormat, docs/06 §13.6 item 9); never written in code.
import { IntlMessageFormat } from 'intl-messageformat';
import { createContext, useContext, useMemo, type ReactNode } from 'react';

export type Messages = Record<string, string>;
export type Translate = (key: string, values?: Record<string, string | number>) => string;

const I18nContext = createContext<Translate>((key) => key);

export function createTranslate(messages: Messages, locale: string): Translate {
  const cache = new Map<string, IntlMessageFormat>();
  return (key, values) => {
    const src = messages[key];
    if (src === undefined) return key;
    let f = cache.get(key);
    if (!f) cache.set(key, (f = new IntlMessageFormat(src, locale)));
    return String(f.format(values));
  };
}

export function I18nProvider(p: { messages: Messages; locale: string; children: ReactNode }) {
  const t = useMemo(() => createTranslate(p.messages, p.locale), [p.messages, p.locale]);
  return <I18nContext.Provider value={t}>{p.children}</I18nContext.Provider>;
}

export const useT = () => useContext(I18nContext);

/** what the user picked for the language (06 §9.1): 'system' follows the device */
export type LocalePref = 'system' | 'zh-CN' | 'en-US';
export const resolveLocale = (pref: string): 'zh-CN' | 'en-US' =>
  pref === 'en-US' || pref === 'zh-CN'
    ? pref
    : /^en\b/i.test(globalThis.navigator?.language ?? '')
      ? 'en-US'
      : 'zh-CN';

const LocaleContext = createContext<{ pref: LocalePref; setPref: (p: LocalePref) => void }>({
  pref: 'system',
  setPref: () => {},
});
export const LocalePrefProvider = LocaleContext.Provider;
/** the language picked on this device, and the way to switch it at once */
export const useLocalePref = () => useContext(LocaleContext);
