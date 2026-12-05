// A plugin's own interface (docs/06 §12.2 「两种渲染」; 02 「插件自带界面只用一套：MCP Apps」): a Dock page or
// a ticket tab may declare a `ui://` resource that the core renders by the MCP Apps standard
// (SEP-1865) in a sandbox on another origin. What crosses between the core and such an interface
// beyond the standard is named here, for the host, for the interface (ui-kit/app) and for a service
// that serves interfaces of its own (06 §12.5).

/** the standard's MIME type of an interface resource */
export const MCP_APP_MIME = 'text/html;profile=mcp-app';
/** where an interface's tool call names its project (`params._meta`) */
export const APP_PROJECT_META = 'cloudcraft/project_id';
/** a link the core opens itself: this plugin's 「插件设置」 drawer */
export const APP_SETTINGS_LINK = 'cloudcraft://plugin-settings';
/** links the core opens itself: a page of the workbench the viewer goes to (设置 → 我的账号 / 执行器) */
export const APP_PLACE_LINKS = {
  accounts: 'cloudcraft://settings/accounts',
  runners: 'cloudcraft://settings/runners',
} as const;
export type AppPlace = keyof typeof APP_PLACE_LINKS;
/** where a refused tool call's code (`领域.原因`) goes beside its text (`CallToolResult._meta`) */
export const APP_ERROR_META = 'cloudcraft/error_code';
/** the host context's own key beside the standard fields */
export const APP_CONTEXT_KEY = 'cloudcraft';
/**
 * In a `tools/call` to a service: where to call the Host API back (06 §12.2), as HostAccess. A
 * company's service gets `url` and `token`; a plugin of the official service also its `settings`.
 */
export const APP_HOST_META = 'cloudcraft/host';
/** a slot whose view may be an interface of its own: pages and tabs; small slots stay native cards */
export const APP_SLOTS = ['dock.items', 'ticket.tabs'] as const;

/** What a plugin's `onResource` is handed: one `uri` its manifest declares. */
export interface PluginResourceRequest {
  uri: string;
}

/** One item of `resources/read` contents (MCP), as `onResource` answers it. */
export interface McpUiResourceContent {
  uri: string;
  mimeType: string;
  text?: string;
  /** base64, instead of `text` */
  blob?: string;
  _meta?: {
    ui?: {
      csp?: Record<string, string[] | undefined>;
      permissions?: Record<string, unknown>;
      prefersBorder?: boolean;
    };
  };
}

/** `hostContext.cloudcraft`: what an interface of ours knows beyond the standard fields. */
export interface AppHostContext {
  view: { module_id: string; view_id: string; title: string; icon: string | null };
  /** the projects the viewer may look at, each with this plugin's tools they may call there */
  projects: { id: string; name: string; tools: string[] }[];
  /** inside a ticket: its project is the only one in `projects` */
  ticket: { id: string; no: string } | null;
  /** what the page was opened on (a notice's subject, a link from another page); null: nothing */
  focus: string | null;
  /** whether the plugin has settings: `APP_SETTINGS_LINK` opens them */
  has_settings: boolean;
  /** the plugin skin in use (06 §12.2 themes) over tokens/theme.css; null: the default look */
  skin: { light: Record<string, string>; dark?: Record<string, string> } | null;
}
