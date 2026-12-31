import '@cloudcraft/ui-kit/styles.css';
import '@cloudcraft/workbench-ui/styles.css';
import {
  I18nProvider,
  LocalePrefProvider,
  applyTheme,
  resolveLocale,
  useTheme,
  type LocalePref,
  type ThemePref,
} from '@cloudcraft/ui-kit';
import { AiVerifyMe, ClashHost } from '@cloudcraft/workbench-ui';
import { StrictMode, useEffect, useMemo, useState, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import en from '../../../../i18n/en-US.json';
import zh from '../../../../i18n/zh-CN.json';
import { sessionReady, setRequestLocale } from './api.ts';
import { ErrorBoundary } from './error-boundary.tsx';
import { host } from './host.ts';
import { Root } from './root.tsx';

// ?mode=light|dark forces a theme (side-by-side checks against the design renders); otherwise the
// user's choice or the system's
const mode = new URLSearchParams(location.search).get('mode');
if (mode === 'light' || mode === 'dark') applyTheme(mode as ThemePref);

// in the desktop client the page's top bar is the window's title bar (07 M2m): the styles move out of
// the window buttons' way and let the top bar drag the window
const chrome = host.windowChrome;
if (chrome.available && chrome.titleBar === 'inset')
  document.documentElement.dataset.titlebar = chrome.platform;

// the language (06 §9.1): remembered on this device so the sign-in page has it too; once signed in
// the account's choice wins (App). A key English lacks shows in Chinese.
const LOCALE_KEY = 'cc.locale';
function Localized({ children }: { children: ReactNode }) {
  const [pref, setPref] = useState<LocalePref>(
    () => (localStorage.getItem(LOCALE_KEY) as LocalePref | null) ?? 'system',
  );
  const locale = resolveLocale(pref);
  useEffect(() => {
    localStorage.setItem(LOCALE_KEY, pref);
    document.documentElement.lang = locale;
  }, [pref, locale]);
  const messages = useMemo(() => (locale === 'en-US' ? { ...zh, ...en } : zh), [locale]);
  setRequestLocale(locale, messages);
  const value = useMemo(() => ({ pref, setPref }), [pref]);
  return (
    <LocalePrefProvider value={value}>
      <I18nProvider messages={messages} locale={locale}>
        {children}
      </I18nProvider>
    </LocalePrefProvider>
  );
}

/** the device's light / dark choice, or the system's, from the sign-in page on */
function ThemeFollower() {
  useTheme();
  return null;
}
const forcedTheme = mode === 'light' || mode === 'dark';

// 验证本人 for the AI colleague's 不能撤回 cards (06 D10); none here → they are confirmed on the phone
const verifyMe = host.userPresence.available ? host.userPresence.verify : null;

// the stored session first (the desktop client reads it from the keychain), then the page
void sessionReady.then(() =>
  createRoot(document.getElementById('root')!).render(
    <StrictMode>
      <Localized>
        {forcedTheme ? null : <ThemeFollower />}
        <ErrorBoundary>
          <AiVerifyMe.Provider value={verifyMe}>
            <Root />
            <ClashHost />
          </AiVerifyMe.Provider>
        </ErrorBoundary>
      </Localized>
    </StrictMode>,
  ),
);
