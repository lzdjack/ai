// A plugin's own interface on a Dock page or a ticket tab (docs/06 §12.2 「两种渲染」; 02 「插件自带界面只用一
// 套：MCP Apps」): the host side of MCP Apps (SEP-1865) on the standard's AppBridge. The interface runs in
// the sandbox page on an origin of its own and holds no credential: each tool call it makes is one of
// this plugin's tools, called as the viewer through the server, which checks the key, the project and
// asks for a confirmation card as for any button. Links open in the system browser; the settings
// link opens 「插件设置」, a place link that page of the workbench. Look (light / dark, skin), language and
// the viewer's projects follow along.
import {
  APP_CONTEXT_KEY,
  APP_ERROR_META,
  APP_PLACE_LINKS,
  APP_PROJECT_META,
  APP_SETTINGS_LINK,
  type AppHostContext,
  type AppPlace,
  type PluginViewItem,
} from '@cloudcraft/core-protocol';
import {
  LoaderIcon,
  lookNow,
  onLook,
  resolveLocale,
  useLocalePref,
  useT,
  type Look,
} from '@cloudcraft/ui-kit';
import {
  AppBridge,
  PostMessageTransport,
  type McpUiHostContext,
  type McpUiStyles,
} from '@modelcontextprotocol/ext-apps/app-bridge';
import { useEffect, useRef, useState } from 'react';
import type { PluginCalls } from './plugin-slots.tsx';
import { refusal } from './plugin-read.ts';

const READY = 'ui/notifications/sandbox-proxy-ready';

/** the standard's style variables, read from the tokens of tokens/theme.css they stand for */
const STANDARD: Record<string, string> = {
  '--color-background-primary': '--surface',
  '--color-background-secondary': '--glass-2',
  '--color-background-tertiary': '--fill',
  '--color-background-ghost': '--hover-tint',
  '--color-text-primary': '--text',
  '--color-text-secondary': '--text-2',
  '--color-text-tertiary': '--text-3',
  '--color-text-info': '--ink-blue',
  '--color-text-danger': '--ink-red',
  '--color-text-success': '--ink-green',
  '--color-text-warning': '--ink-orange',
  '--color-border-primary': '--border-ctl',
  '--color-border-secondary': '--hair',
  '--color-ring-primary': '--focus-ring',
  '--font-sans': '--font',
  '--font-mono': '--font-mono',
  '--border-radius-xs': '--r-xs',
  '--border-radius-sm': '--r-sm',
  '--border-radius-md': '--r-md',
  '--border-radius-lg': '--r-lg',
  '--border-radius-xl': '--r-xl',
  '--border-radius-full': '--r-full',
  '--shadow-sm': '--shadow-ctl',
  '--shadow-md': '--shadow-pop',
  '--shadow-lg': '--shadow-dialog',
};

function variables(): McpUiStyles {
  const css = getComputedStyle(document.documentElement);
  const out: Record<string, string> = {};
  for (const [k, token] of Object.entries(STANDARD)) {
    const v = css.getPropertyValue(token).trim();
    if (v) out[k] = v;
  }
  return out as McpUiStyles;
}

export interface PluginAppFrameProps {
  calls: PluginCalls;
  v: PluginViewItem;
  /** the sandbox page (PluginViewList.app_sandbox_url) */
  sandboxUrl: string;
  /** the projects the viewer may look at; inside a ticket only its own */
  projects: { id: string; name: string }[];
  ticket?: { id: string; no: string };
  /** what the page opens on (a notice's subject, a link from another page) */
  focus?: string | null;
  onSettings: (v: PluginViewItem) => void;
  /** a page of the workbench the interface sends the viewer to */
  onPlace?: (to: AppPlace) => void;
}

export function PluginAppFrame(p: PluginAppFrameProps) {
  const t = useT();
  const locale = resolveLocale(useLocalePref().pref);
  const frame = useRef<HTMLIFrameElement>(null);
  const [state, setState] = useState<'loading' | 'ready' | { error: string }>('loading');
  // what changes while the interface is open goes to it as it changes, not by opening it again
  const now = useRef({ ...p, locale });
  now.current = { ...p, locale };
  const update = useRef<() => void>(() => undefined);
  const projectKey = p.projects.map((x) => x.id).join();
  // each opening gets an iframe of its own: one window is reused across loads, so a later opening
  // could take the ready message of the load it replaces
  const opening = `${p.v.module_id}/${p.v.view_id}/${p.ticket?.id ?? ''}/${projectKey}`;
  const focus = p.focus ?? null;

  useEffect(() => {
    const iframe = frame.current!;
    const { calls, v } = now.current;
    setState('loading');
    let gone = false;
    let ctx: AppHostContext | null = null;
    let bridge: AppBridge | null = null;
    // nothing goes to the interface before it says it is initialized (the standard)
    let inited = false;
    const sandboxOrigin = new URL(now.current.sandboxUrl).origin;

    const contextOf = (look: Look): McpUiHostContext => {
      const box = iframe.getBoundingClientRect();
      return {
        theme: look.dark ? 'dark' : 'light',
        styles: { variables: variables() },
        locale: now.current.locale,
        timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
        platform: 'desktop',
        displayMode: 'inline',
        availableDisplayModes: ['inline'],
        containerDimensions: { width: Math.round(box.width), height: Math.round(box.height) },
        [APP_CONTEXT_KEY]: { ...ctx!, focus: now.current.focus ?? null, skin: look.skin },
      };
    };

    const open = (first: McpUiHostContext) => {
      const b = new AppBridge(
        null,
        { name: 'cloudcraft', version: '1' },
        { openLinks: {}, serverTools: {}, logging: {} },
        { hostContext: first },
      );
      b.oncalltool = async (params) => {
        const project = params._meta?.[APP_PROJECT_META];
        const where = ctx?.projects.find((x) => x.id === project);
        if (!where)
          return { isError: true, content: [{ type: 'text', text: t('pl.app.no_project') }] };
        try {
          // inside a ticket the call is about that ticket (its project is the only one given)
          const ticketId = now.current.ticket?.id;
          const r = await calls.callTool(v.module_id, params.name, {
            ...(ticketId ? { ticket_id: ticketId } : { project_id: where.id }),
            ...(params.arguments ? { arguments: params.arguments } : {}),
          });
          return r as Awaited<ReturnType<NonNullable<AppBridge['oncalltool']>>>;
        } catch (e) {
          const r = refusal(e);
          return {
            isError: true,
            content: [{ type: 'text', text: r.text }],
            ...(r.code ? { _meta: { [APP_ERROR_META]: r.code } } : {}),
          };
        }
      };
      b.onopenlink = async ({ url }) => {
        if (url === APP_SETTINGS_LINK) {
          if (now.current.v.has_settings) now.current.onSettings(now.current.v);
          return {};
        }
        const place = (Object.keys(APP_PLACE_LINKS) as AppPlace[]).find(
          (k) => APP_PLACE_LINKS[k] === url,
        );
        if (place) {
          if (!now.current.onPlace) return { isError: true };
          now.current.onPlace(place);
          return {};
        }
        if (!/^https?:\/\//i.test(url)) return { isError: true };
        window.open(url, '_blank', 'noopener,noreferrer');
        return {};
      };
      b.onloggingmessage = (m) => console.info(`[${v.module_id}]`, m.data);
      b.oninitialized = () => {
        inited = true;
        if (!gone) setState('ready');
      };
      return b;
    };

    // the sandbox page says it is ready before the interface can be handed over
    const ready = new Promise<void>((resolve) => {
      const on = (e: MessageEvent) => {
        if (e.source !== iframe.contentWindow || e.origin !== sandboxOrigin) return;
        if ((e.data as { method?: string } | null)?.method !== READY) return;
        window.removeEventListener('message', on);
        resolve();
      };
      window.addEventListener('message', on);
    });

    const projectsOf = async () => {
      const all = await Promise.all(
        now.current.projects.map(async (x) => {
          const caps = await calls.capabilities(x.id).catch(() => ({ items: [] }));
          const tools = caps.items
            .filter((c) => c.module_id === v.module_id && c.gate.allowed)
            .map((c) => c.tool.name);
          return { id: x.id, name: x.name, tools };
        }),
      );
      return all;
    };

    void (async () => {
      try {
        const [res, projects] = await Promise.all([
          calls.app(v.module_id, v.view_id, now.current.ticket?.id),
          projectsOf(),
        ]);
        ctx = {
          view: { module_id: v.module_id, view_id: v.view_id, title: v.title, icon: v.icon },
          projects,
          ticket: now.current.ticket ?? null,
          focus: now.current.focus ?? null,
          has_settings: v.has_settings,
          skin: null,
        };
        iframe.src = now.current.sandboxUrl;
        await ready;
        if (gone) return;
        bridge = open(contextOf(lookNow()));
        const w = iframe.contentWindow!;
        await bridge.connect(new PostMessageTransport(w, w));
        await bridge.sendSandboxResourceReady({ html: res.html });
      } catch (e) {
        if (!gone) setState({ error: refusal(e).text });
      }
    })();

    const push = () => {
      if (inited) bridge?.setHostContext(contextOf(lookNow()));
    };
    update.current = push;
    const off = onLook(push);
    const resize = new ResizeObserver(push);
    resize.observe(iframe);
    return () => {
      gone = true;
      off();
      resize.disconnect();
      if (bridge && inited) void bridge.teardownResource({}).catch(() => undefined);
      void bridge?.close();
    };
    // a new plugin, view, ticket or set of projects opens the interface again
  }, [opening]);
  // a new language, or a new subject to open on (another notice), goes to the open interface
  useEffect(() => {
    update.current();
  }, [locale, focus]);

  return (
    <div className="grow pl-app">
      <iframe
        key={opening}
        ref={frame}
        className={`pl-app-frame${state === 'ready' ? ' is-ready' : ''}`}
        title={p.v.title}
        sandbox="allow-scripts allow-same-origin allow-forms"
        referrerPolicy="origin"
        allow=""
      />
      {state === 'loading' ? (
        <div className="row g8 f13 t3 pl-app-note">
          <LoaderIcon width={14} height={14} className="wb-spin" />
          {t('pl.app.loading')}
        </div>
      ) : state !== 'ready' ? (
        <div className="f13 pl-app-note" style={{ color: 'var(--ink-red)' }}>
          {state.error}
        </div>
      ) : null}
    </div>
  );
}
