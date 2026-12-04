import '@cloudcraft/ui-kit/styles.css';
import '@cloudcraft/admin-ui/styles.css';
import {
  I18nProvider,
  LocalePrefProvider,
  applyTheme,
  resolveLocale,
  type LocalePref,
} from '@cloudcraft/ui-kit';
import { StrictMode, useEffect, useMemo, useState, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import en from '../../../i18n/en-US.json';
import zh from '../../../i18n/zh-CN.json';
import { setRequestLocale } from './api.ts';
import { AdminApp } from './app.tsx';

// ?mode=light|dark forces a theme (side-by-side checks against the design renders); otherwise the
// choice remembered in this browser, or the system's
const mode = new URLSearchParams(location.search).get('mode');
const forced = mode === 'light' || mode === 'dark';
if (forced) applyTheme(mode);

// the language the workbench remembered on this device (same origin), else the system's
const LOCALE_KEY = 'cc.locale';
function Localized({ children }: { children: ReactNode }) {
  const [pref, setPref] = useState<LocalePref>(
    () => (localStorage.getItem(LOCALE_KEY) as LocalePref | null) ?? 'system',
  );
  const locale = resolveLocale(pref);
  setRequestLocale(locale);
  useEffect(() => {
    document.documentElement.lang = locale;
  }, [locale]);
  const messages = useMemo(() => (locale === 'en-US' ? { ...zh, ...en } : zh), [locale]);
  const value = useMemo(() => ({ pref, setPref }), [pref]);
  return (
    <LocalePrefProvider value={value}>
      <I18nProvider messages={messages} locale={locale}>
        {children}
      </I18nProvider>
    </LocalePrefProvider>
  );
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <Localized>
      <AdminApp forcedTheme={forced} />
    </Localized>
  </StrictMode>,
);
