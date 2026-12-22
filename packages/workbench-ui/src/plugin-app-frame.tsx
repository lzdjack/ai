// A plugin's own interface on a Dock page or a ticket tab (docs/06 §12.2 「两种渲染」; 02 「插件自带界面只用一
// 套：MCP Apps」): the workbench side of the host written once in app-host.ts (M2t-4). The interface runs
// in the sandbox page on an origin of its own and holds no credential: each tool call it makes is one of
// this plugin's tools, called as the viewer through the server, which checks the key, the project and
// asks for a confirmation card as for any button. Links open in the system browser; the settings
// link opens 「插件设置」, a place link that page of the workbench. Look (light / dark, skin), language and
// the viewer's projects follow along.
import {
  APP_PLACE_LINKS,
  APP_SETTINGS_LINK,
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
} from '@cloudcraft/ui-kit';
import { useEffect, useRef, useState } from 'react';
import { openAppHost, type AppHostState } from './app-host.ts';
import { DownPage, type PluginCalls } from './plugin-slots.tsx';
import { refusal } from './plugin-read.ts';

export interface PluginAppFrameProps {
  calls: PluginCalls;
  v: PluginViewItem;
  /** the sandbox page (PluginViewList.app_sandbox_url); the view's own app_url comes first */
  sandboxUrl: string;
  /** the projects the viewer may look at; inside a ticket only its own */
  projects: { id: string; name: string }[];
  ticket?: { id: string; no: string };
  /** what the page opens on (a notice's subject, a link from another page) */
  focus?: string | null;
  onSettings: (v: PluginViewItem) => void;
  /** inside a ticket: back to the conversation when the interface can't be opened */
  onBack?: () => void;
  /** a page of the workbench the interface sends the viewer to */
  onPlace?: (to: AppPlace) => void;
}

export function PluginAppFrame(p: PluginAppFrameProps) {
  const t = useT();
  const locale = resolveLocale(useLocalePref().pref);
  const frame = useRef<HTMLIFrameElement>(null);
  const [state, setState] = useState<'loading' | AppHostState>('loading');
  const [round, setRound] = useState(0);
  // what changes while the interface is open goes to it as it changes, not by opening it again
  const now = useRef({ ...p, locale });
  now.current = { ...p, locale };
  const update = useRef<() => void>(() => undefined);
  const projectKey = p.projects.map((x) => x.id).join();
  // each opening gets an iframe of its own: one window is reused across loads, so a later opening
  // could take the ready message of the load it replaces
  const opening = `${p.v.module_id}/${p.v.view_id}/${p.ticket?.id ?? ''}/${projectKey}#${round}`;
  const focus = p.focus ?? null;

  useEffect(() => {
    const { calls, v } = now.current;
    setState('loading');
    const projectsOf = () =>
      Promise.all(
        now.current.projects.map(async (x) => {
          const caps = await calls.capabilities(x.id).catch(() => ({ items: [] }));
          const tools = caps.items
            .filter((c) => c.module_id === v.module_id && c.gate.allowed)
            .map((c) => c.tool.name);
          return { id: x.id, name: x.name, tools };
        }),
      );
    const host = openAppHost({
      iframe: frame.current!,
      sandboxUrl: v.app_url ?? now.current.sandboxUrl,
      platform: 'desktop',
      load: async () => {
        const [res, projects] = await Promise.all([
          calls.app(v.module_id, v.view_id, now.current.ticket?.id),
          projectsOf(),
        ]);
        return {
          html: res.html,
          context: {
            view: { module_id: v.module_id, view_id: v.view_id, title: v.title, icon: v.icon },
            projects,
            ticket: now.current.ticket ?? null,
            focus: now.current.focus ?? null,
            has_settings: v.has_settings,
            skin: null,
          },
        };
      },
      look: lookNow,
      locale: () => now.current.locale,
      focus: () => now.current.focus ?? null,
      // inside a ticket the call is about that ticket (its project is the only one given)
      callTool: (name, args, projectId) => {
        const ticketId = now.current.ticket?.id;
        return calls.callTool(v.module_id, name, {
          ...(ticketId ? { ticket_id: ticketId } : { project_id: projectId }),
          ...(args ? { arguments: args } : {}),
          from_app: true,
        });
      },
      refusal,
      openLink: (url) => {
        if (url === APP_SETTINGS_LINK) {
          if (now.current.v.has_settings) now.current.onSettings(now.current.v);
          return true;
        }
        const place = (Object.keys(APP_PLACE_LINKS) as AppPlace[]).find(
          (k) => APP_PLACE_LINKS[k] === url,
        );
        if (place) {
          if (!now.current.onPlace) return false;
          now.current.onPlace(place);
          return true;
        }
        if (!/^https?:\/\//i.test(url)) return false;
        window.open(url, '_blank', 'noopener,noreferrer');
        return true;
      },
      noProjectText: t('pl.app.no_project'),
      timeoutText: t('pl.app.timeout'),
      onState: setState,
      log: (data) => console.info(`[${v.module_id}]`, data),
    });
    update.current = host.update;
    const off = onLook(host.update);
    const resize = new ResizeObserver(host.update);
    resize.observe(frame.current!);
    return () => {
      off();
      resize.disconnect();
      host.close();
    };
    // a new plugin, view, ticket or set of projects, or 重试, opens the interface again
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
        title={t('pl.app.from', { name: p.v.module_name })}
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
        <div className="pl-app-note">
          <DownPage
            v={p.v}
            scope={p.ticket ? 'tab' : 'page'}
            timeout={false}
            why={state.timeout ? state.error : undefined}
            message={state.error}
            onRetry={() => setRound((n) => n + 1)}
            onBack={p.onBack}
          />
        </div>
      ) : null}
    </div>
  );
}
