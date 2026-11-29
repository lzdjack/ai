// The workspace's AI settings (docs/06 §2.4 ai_settings; 01 设置 → 全局 AI): one row per workspace,
// none until something is changed. The credential of the workspace's own model gateway is sealed to
// the model proxy's key (secret_items, class llm_gateway): this process cannot open it.
import { boolean, foreignKey, jsonb, text, unique, uuid } from 'drizzle-orm/pg-core';
import type { AiLimits, AiStopRule, AiTryResult } from '@cloudcraft/core-protocol';
import { secretItems } from './sources.ts';
import { workspaceTable } from './tenant.ts';

export const aiSettings = workspaceTable(
  'ai_settings',
  {
    /** null: the model this server was set up with */
    api: text(),
    baseUrl: text(),
    model: text(),
    /** the light model for short answers; used by the ticket's AI later (P11c) */
    fastModel: text(),
    secretId: uuid(),
    /** price per million tokens, when the gateway bills differently (shown by the cost plugin) */
    modelPricingOverride: jsonb(),
    /** goes into every AI step of every project */
    prompt: text().notNull().default(''),
    browserRepro: boolean().notNull().default(true),
    /** null: the defaults (AI_STOP_DEFAULTS, AI_LIMIT_DEFAULTS) */
    stopRules: jsonb().$type<AiStopRule[]>(),
    limits: jsonb().$type<AiLimits>(),
    lastTry: jsonb().$type<AiTryResult>(),
  },
  (t) => [
    unique('ai_settings_workspace_key').on(t.workspaceId),
    foreignKey({
      name: 'ai_settings_secret_fk',
      columns: [t.workspaceId, t.secretId],
      foreignColumns: [secretItems.workspaceId, secretItems.id],
    }),
  ],
  // last_try is written by itself, without an event; everything else goes through updateRow
  { audit: false },
);
