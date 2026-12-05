// The inside of a plugin's own interface (MCP Apps, docs/02 「插件自带界面只用一套：MCP Apps」; 06 §12.2
// 「两种渲染」): connects to the workbench with the standard's App and keeps the page's look in step with
// the workbench's (light / dark, the skin, the language). The workbench's styles and components come
// from '@cloudcraft/ui-kit' and its styles.css as for any page; what the interface may do goes through
// here: call one of its plugin's tools on one of the projects it was given, open a link, open 「插件设置」
// or a page of the workbench.
// Import it as '@cloudcraft/ui-kit/app'.
import {
  APP_CONTEXT_KEY,
  APP_ERROR_META,
  APP_PLACE_LINKS,
  APP_PROJECT_META,
  APP_SETTINGS_LINK,
  type AppHostContext,
  type AppPlace,
} from '@cloudcraft/slot-contract';
import { App, type McpUiHostContext } from '@modelcontextprotocol/ext-apps';
import { useSyncExternalStore } from 'react';
import { applySkin } from './theme.ts';

/** What the workbench says about where the interface is open. */
export interface AppHost {
  /** dark or light */
  dark: boolean;
  locale: 'zh-CN' | 'en-US';
  /** the workbench's own part: the view, the projects with the tools allowed on each, the ticket */
  cloudcraft: AppHostContext;
}

/** A refused tool call: the text to show, and the code (`领域.原因`) when the plugin or core gave one. */
export class AppToolError extends Error {
  readonly code: string;
  constructor(message: string, code: string) {
    super(message);
    this.code = code;
  }
}

export interface CloudcraftApp {
  host(): AppHost;
  /** called on each change of the host's context */
  subscribe(on: () => void): () => void;
  /**
   * One of this plugin's tools, as the viewer on one of the projects in host().cloudcraft.projects; the
   * workbench may ask for a confirmation first. Resolves to its structured result; rejects with an
   * AppToolError holding the text and the code the workbench or the plugin gave when it fails.
   */
  callTool<T = unknown>(name: string, args: Record<string, unknown>, projectId: string): Promise<T>;
  /** an http(s) link, in the system browser */
  openLink(url: string): Promise<void>;
  /** the plugin's 「插件设置」 drawer, when it has settings */
  openSettings(): Promise<void>;
  /** a page of the workbench: 设置 → 我的账号 (accounts), 设置 → 执行器 (runners) */
  openPlace(to: AppPlace): Promise<void>;
}

function hostOf(h: McpUiHostContext | undefined): AppHost {
  const own = (h?.[APP_CONTEXT_KEY] ?? null) as AppHostContext | null;
  if (!own) throw new Error('not opened by the workbench');
  return {
    dark: h?.theme === 'dark',
    locale: h?.locale === 'en-US' ? 'en-US' : 'zh-CN',
    cloudcraft: own,
  };
}

function apply(h: AppHost) {
  document.documentElement.classList.toggle('dark', h.dark);
  document.documentElement.lang = h.locale;
  applySkin(h.cloudcraft.skin);
}

/** Connects to the workbench: once per page, before the interface draws. */
export async function connectApp(info: { name: string; version: string }): Promise<CloudcraftApp> {
  // the interface fills the place the workbench gives it, so it never asks for a size
  const app = new App(info, {}, { autoResize: false });
  const listeners = new Set<() => void>();
  let host: AppHost | null = null;
  app.onhostcontextchanged = () => {
    host = hostOf(app.getHostContext());
    apply(host);
    for (const on of listeners) on();
  };
  await app.connect();
  host = hostOf(app.getHostContext());
  apply(host);

  return {
    host: () => host!,
    subscribe(on) {
      listeners.add(on);
      return () => void listeners.delete(on);
    },
    async callTool<T>(name: string, args: Record<string, unknown>, projectId: string) {
      const r = await app.callServerTool({
        name,
        arguments: args,
        _meta: { [APP_PROJECT_META]: projectId },
      });
      if (r.isError) {
        const text = r.content?.find((c) => c.type === 'text');
        const code = r._meta?.[APP_ERROR_META];
        throw new AppToolError(
          text && 'text' in text ? text.text : name,
          typeof code === 'string' ? code : '',
        );
      }
      return r.structuredContent as T;
    },
    async openLink(url) {
      await app.openLink({ url });
    },
    async openSettings() {
      await app.openLink({ url: APP_SETTINGS_LINK });
    },
    async openPlace(to) {
      await app.openLink({ url: APP_PLACE_LINKS[to] });
    },
  };
}

/** The host's context, drawn again when it changes. */
export function useAppHost(app: CloudcraftApp): AppHost {
  return useSyncExternalStore(app.subscribe, app.host);
}
