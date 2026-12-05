// Light / dark (01 §6): only tokens change, through html.dark (tokens/theme.css). Follows the system
// unless the user picked one; the picker lives in "My account" (01 §10.14). One store for the page, so
// the picker and the follower never disagree.
import { useEffect, useSyncExternalStore } from 'react';

export type ThemePref = 'system' | 'light' | 'dark';
const KEY = 'cc.theme';

const systemDark = () => window.matchMedia('(prefers-color-scheme: dark)').matches;

function readPref(): ThemePref {
  try {
    const v = localStorage.getItem(KEY);
    return v === 'light' || v === 'dark' ? v : 'system';
  } catch {
    return 'system';
  }
}

let current: ThemePref | undefined;
const listeners = new Set<() => void>();
const snapshot = () => (current ??= readPref());
const subscribe = (on: () => void) => {
  listeners.add(on);
  return () => listeners.delete(on);
};
function setPref(p: ThemePref) {
  try {
    localStorage.setItem(KEY, p);
  } catch {
    // private mode: keep it for this session only
  }
  current = p;
  for (const on of listeners) on();
}

/** The page's look now (dark or not, the skin), for what renders apart from it: plugin interfaces. */
export interface Look {
  dark: boolean;
  skin: { light: Record<string, string>; dark?: Record<string, string> } | null;
}
let look: Look = { dark: false, skin: null };
const lookers = new Set<(l: Look) => void>();
const setLook = (l: Partial<Look>) => {
  look = { ...look, ...l };
  for (const on of lookers) on(look);
};
export const lookNow = () => look;
export function onLook(on: (l: Look) => void) {
  lookers.add(on);
  return () => void lookers.delete(on);
}

export function applyTheme(pref: ThemePref) {
  const dark = pref === 'dark' || (pref === 'system' && systemDark());
  document.documentElement.classList.toggle('dark', dark);
  if (dark !== look.dark) setLook({ dark });
}

/** What the user picked on this device, and the way to change it; applying it is useTheme's. */
export function useThemePref() {
  return { pref: useSyncExternalStore(subscribe, snapshot), setPref };
}

export function useTheme() {
  const { pref } = useThemePref();
  useEffect(() => {
    applyTheme(pref);
    if (pref !== 'system') return;
    const mq = window.matchMedia('(prefers-color-scheme: dark)');
    const on = () => applyTheme('system');
    mq.addEventListener('change', on);
    return () => mq.removeEventListener('change', on);
  }, [pref]);
}

/**
 * A plugin skin (06 §12.2 themes): its colour tokens over tokens/theme.css, light under :root and
 * dark under html.dark, in one <style> of its own; null takes the default look back.
 */
export function applySkin(
  tokens: { light: Record<string, string>; dark?: Record<string, string> } | null,
) {
  const id = 'cc-skin';
  document.getElementById(id)?.remove();
  if (tokens !== look.skin) setLook({ skin: tokens });
  if (!tokens) return;
  const block = (sel: string, t: Record<string, string> = {}) =>
    `${sel}{${Object.entries(t)
      .map(([k, v]) => `${k}:${v}`)
      .join(';')}}`;
  const el = document.createElement('style');
  el.id = id;
  el.textContent = block(':root', tokens.light) + block('html.dark', tokens.dark);
  document.head.append(el);
}
