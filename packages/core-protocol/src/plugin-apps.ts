// A plugin's own interface (docs/06 §12.2 「两种渲染」; 02 「插件自带界面只用一套：MCP Apps」). What an interface
// and a service share with the core is in the public contract (@cloudcraft/slot-contract apps.ts, so the
// page kit and the official integrations need nothing else); what the core's own API carries is here.
import { Type, type Static } from 'typebox';

export {
  APP_CONTEXT_KEY,
  APP_ERROR_META,
  APP_HOST_META,
  APP_PLACE_LINKS,
  APP_PROJECT_META,
  APP_SETTINGS_LINK,
  APP_SLOTS,
  MCP_APP_MIME,
  type AppHostContext,
  type AppPlace,
  type McpUiResourceContent,
  type PluginResourceRequest,
} from '@cloudcraft/slot-contract';
/** On a tool of a service: which slot of the core it fills (06 §12.5). */
export { SLOT_META } from '@cloudcraft/slot-contract';

export const PluginAppQuery = Type.Object({
  ticket_id: Type.Optional(Type.String({ format: 'uuid' })),
});
export type PluginAppQuery = Static<typeof PluginAppQuery>;

/**
 * An interface as the core hands it to the page. Phase one honours none of the domains it declares
 * (`_meta.ui.csp`): the sandbox's policy is the standard's default, with no network at all.
 */
export const PluginAppResource = Type.Object({
  uri: Type.String(),
  html: Type.String(),
  prefers_border: Type.Boolean(),
});
export type PluginAppResource = Static<typeof PluginAppResource>;
