// The phone's host page for plugin interfaces (docs/06 §12.2 「两种渲染」, M2t-4; M3s loads it): the same
// host as the computer's (app-host.ts) in a Flutter WebView. The App opens it from the server
// (`GET /app-host/mobile.html`, so the sandbox page lets it frame) and talks over a JS channel:
//
// - App → page: `ccAppHost.open(params)` with what the computer's frame loads itself (the interface, the
//   context, the look), `ccAppHost.set(changes)` when the look, language, subject or safe area change,
//   `ccAppHost.reply(id, { result } | { error: { text, code } })` with the end of a tool call;
// - page → App: `CloudcraftHost.postMessage(json)` of `{ type: 'state' | 'call' | 'link' | 'log' }`.
//
// The App makes the call to the server itself, with `from_app: true`, as the computer's frame does.
// the tokens the standard's style variables are read from (styleVariables); nothing else of the kit
import '../../../../tokens/theme.css';
import type { AppHostContext } from '@cloudcraft/core-protocol';
import { openAppHost, type AppHostState } from '../app-host.ts';

interface Look {
  dark: boolean;
  skin: AppHostContext['skin'];
  locale: string;
  focus: string | null;
  safe_area: { top: number; right: number; bottom: number; left: number };
}
interface OpenParams extends Look {
  /** PluginViewItem.app_url */
  app_url: string;
  html: string;
  context: AppHostContext;
  /** words of the App's language the page shows */
  texts: { no_project: string; timeout: string };
}
type Out =
  | { type: 'state'; state: AppHostState }
  | {
      type: 'call';
      id: number;
      name: string;
      arguments: Record<string, unknown> | null;
      project_id: string;
    }
  | { type: 'link'; url: string }
  | { type: 'log'; data: unknown };

declare global {
  interface Window {
    CloudcraftHost?: { postMessage(json: string): void };
    ccAppHost: {
      open(p: OpenParams): void;
      set(p: Partial<Look>): void;
      reply(
        id: number,
        r: { result?: unknown; error?: { text: string; code?: string | null } },
      ): void;
    };
  }
}

const send = (m: Out) => window.CloudcraftHost?.postMessage(JSON.stringify(m));
class Refused extends Error {
  constructor(readonly r: { text: string; code?: string | null }) {
    super(r.text);
  }
}

let look: Look | null = null;
let host: { update(): void; close(): void } | null = null;
let n = 0;
const waiting = new Map<number, { ok(v: unknown): void; no(e: unknown): void }>();

/** light or dark, and the skin of a theme plugin over the tokens, as the workbench's applySkin does */
const paint = () => {
  if (!look) return;
  document.documentElement.classList.toggle('dark', look.dark);
  document.getElementById('cc-skin')?.remove();
  if (!look.skin) return;
  const block = (sel: string, t: Record<string, string> = {}) =>
    `${sel}{${Object.entries(t)
      .map(([k, v]) => `${k}:${v}`)
      .join(';')}}`;
  const el = document.createElement('style');
  el.id = 'cc-skin';
  el.textContent = block(':root', look.skin.light) + block('html.dark', look.skin.dark);
  document.head.append(el);
};

window.ccAppHost = {
  open(p) {
    host?.close();
    document.body.replaceChildren();
    const iframe = document.createElement('iframe');
    iframe.setAttribute('sandbox', 'allow-scripts allow-same-origin allow-forms');
    iframe.setAttribute('referrerpolicy', 'origin');
    iframe.title = p.context.view.title;
    document.body.appendChild(iframe);
    look = { dark: p.dark, skin: p.skin, locale: p.locale, focus: p.focus, safe_area: p.safe_area };
    paint();
    host = openAppHost({
      iframe,
      sandboxUrl: p.app_url,
      platform: 'mobile',
      load: async () => ({ html: p.html, context: p.context }),
      look: () => ({ dark: look!.dark, skin: look!.skin }),
      locale: () => look!.locale,
      focus: () => look!.focus,
      safeArea: () => look!.safe_area,
      callTool: (name, args, projectId) =>
        new Promise((ok, no) => {
          const id = ++n;
          waiting.set(id, { ok, no });
          send({ type: 'call', id, name, arguments: args ?? null, project_id: projectId });
        }),
      refusal: (e) => (e instanceof Refused ? e.r : { text: String(e) }),
      openLink: (url) => {
        send({ type: 'link', url });
        return true;
      },
      noProjectText: p.texts.no_project,
      timeoutText: p.texts.timeout,
      onState: (state) => send({ type: 'state', state }),
      log: (data) => send({ type: 'log', data }),
    });
    new ResizeObserver(() => host?.update()).observe(iframe);
  },
  set(p) {
    if (!look) return;
    look = { ...look, ...p };
    paint();
    host?.update();
  },
  reply(id, r) {
    const w = waiting.get(id);
    if (!w) return;
    waiting.delete(id);
    if (r.error) w.no(new Refused(r.error));
    else w.ok(r.result);
  },
};
