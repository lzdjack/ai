// The host side of a plugin's own interface (docs/06 §12.2 「两种渲染」, M2t-4), written once for the
// computer and the phone: the standard's AppBridge in the sandbox page, the host context, tool calls
// and links. No React here: the workbench's PluginAppFrame and the phone's host page (app-host-mobile,
// in a Flutter WebView) both drive it, each with how its own side calls a tool and opens a link.
import {
  APP_CONTEXT_KEY,
  APP_ERROR_META,
  APP_PROJECT_META,
  type AppHostContext,
} from '@cloudcraft/core-protocol';
import {
  AppBridge,
  PostMessageTransport,
  type McpUiHostContext,
  type McpUiStyles,
} from '@modelcontextprotocol/ext-apps/app-bridge';

const READY = 'ui/notifications/sandbox-proxy-ready';

/** how long an opening may take. An iframe that cannot reach its page raises no error, so without a
 *  limit a broken network leaves the loading note up for good. */
export const APP_OPEN_TIMEOUT_MS = 20_000;

/** where an opening is; `timeout`: nothing answered in time (it may still open later) */
export type AppHostState = 'ready' | { error: string; timeout?: true };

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

/** The standard's variables as the page's tokens are now. */
export function styleVariables(): McpUiStyles {
  const css = getComputedStyle(document.documentElement);
  const out: Record<string, string> = {};
  for (const [k, token] of Object.entries(STANDARD)) {
    const v = css.getPropertyValue(token).trim();
    if (v) out[k] = v;
  }
  return out as McpUiStyles;
}

type ToolResult = Awaited<ReturnType<NonNullable<AppBridge['oncalltool']>>>;

export interface AppHostOptions {
  iframe: HTMLIFrameElement;
  /** the sandbox page of this plugin (PluginViewItem.app_url) */
  sandboxUrl: string;
  platform: 'desktop' | 'mobile';
  /** the interface and what it is told of where it is */
  load(): Promise<{ html: string; context: AppHostContext }>;
  look(): { dark: boolean; skin: AppHostContext['skin'] };
  locale(): string;
  focus(): string | null;
  /** phones: the edges the interface should keep clear of */
  safeArea?(): { top: number; right: number; bottom: number; left: number };
  /** one tool of this plugin, as the viewer, about the ticket or the project; throws when refused */
  callTool(
    name: string,
    args: Record<string, unknown> | undefined,
    projectId: string,
  ): Promise<unknown>;
  /** what to tell the interface of a refusal */
  refusal(e: unknown): { text: string; code?: string | null };
  /** a link the interface asks to open; false: refused */
  openLink(url: string): boolean;
  /** the project the interface named is not one it was given */
  noProjectText: string;
  /** the interface did not open within APP_OPEN_TIMEOUT_MS */
  timeoutText: string;
  onState(s: AppHostState): void;
  log?(data: unknown): void;
}

/** Opens the interface in the iframe; `update` tells it of a new look, size or language. */
export function openAppHost(o: AppHostOptions): { update(): void; close(): void } {
  const { iframe } = o;
  let gone = false;
  let ctx: AppHostContext | null = null;
  let bridge: AppBridge | null = null;
  // nothing goes to the interface before it says it is initialized (the standard)
  let inited = false;
  const sandboxOrigin = new URL(o.sandboxUrl).origin;
  const late = setTimeout(
    () => o.onState({ error: o.timeoutText, timeout: true }),
    APP_OPEN_TIMEOUT_MS,
  );

  const contextOf = (): McpUiHostContext => {
    const box = iframe.getBoundingClientRect();
    const look = o.look();
    return {
      theme: look.dark ? 'dark' : 'light',
      styles: { variables: styleVariables() },
      locale: o.locale(),
      timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
      platform: o.platform,
      displayMode: 'inline',
      availableDisplayModes: ['inline'],
      containerDimensions: { width: Math.round(box.width), height: Math.round(box.height) },
      ...(o.safeArea ? { safeAreaInsets: o.safeArea() } : {}),
      [APP_CONTEXT_KEY]: { ...ctx!, focus: o.focus(), skin: look.skin },
    };
  };

  const open = (first: McpUiHostContext) => {
    const b = new AppBridge(
      null,
      { name: 'cloudcraft', version: '1' },
      { openLinks: {}, serverTools: {}, logging: {} },
      { hostContext: first },
    );
    b.oncalltool = async (params): Promise<ToolResult> => {
      const project = params._meta?.[APP_PROJECT_META];
      const where = ctx?.projects.find((x) => x.id === project);
      if (!where) return { isError: true, content: [{ type: 'text', text: o.noProjectText }] };
      try {
        return (await o.callTool(params.name, params.arguments, where.id)) as ToolResult;
      } catch (e) {
        const r = o.refusal(e);
        return {
          isError: true,
          content: [{ type: 'text', text: r.text }],
          ...(r.code ? { _meta: { [APP_ERROR_META]: r.code } } : {}),
        };
      }
    };
    b.onopenlink = async ({ url }) => (o.openLink(url) ? {} : { isError: true });
    b.onloggingmessage = (m) => o.log?.(m.data);
    b.oninitialized = () => {
      inited = true;
      clearTimeout(late);
      if (!gone) o.onState('ready');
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

  void (async () => {
    try {
      // the sandbox page comes from another origin: a connection of its own, made while the interface loads
      iframe.src = o.sandboxUrl;
      const { html, context } = await o.load();
      ctx = context;
      await ready;
      if (gone) return;
      bridge = open(contextOf());
      const w = iframe.contentWindow!;
      await bridge.connect(new PostMessageTransport(w, w));
      await bridge.sendSandboxResourceReady({ html });
    } catch (e) {
      clearTimeout(late);
      if (!gone) o.onState({ error: o.refusal(e).text });
    }
  })();

  return {
    update() {
      if (inited) bridge?.setHostContext(contextOf());
    },
    close() {
      gone = true;
      clearTimeout(late);
      if (bridge && inited) void bridge.teardownResource({}).catch(() => undefined);
      void bridge?.close();
    },
  };
}
