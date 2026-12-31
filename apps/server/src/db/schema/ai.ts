// The workspace's AI settings (docs/06 §2.4 ai_settings; 01 设置 → 全局 AI): one row per workspace,
// none until something is changed. The credential of the workspace's own model gateway is sealed to
// the model proxy's key (secret_items, class llm_gateway): this process cannot open it.
import {
  boolean,
  foreignKey,
  index,
  integer,
  jsonb,
  text,
  unique,
  uuid,
} from 'drizzle-orm/pg-core';
import {
  ENGINE_ROUTE_CAUSES,
  ENGINE_THINKING,
  type AiLimits,
  type AiGuard,
  type AiTryResult,
  type AiEgressKind,
} from '@cloudcraft/core-protocol';
import { evalRuns } from './tickets.ts';
import { repos, secretItems } from './sources.ts';
import { enumCheck, projectTable, workspaceTable } from './tenant.ts';

/** 出网规则存的样子：密钥在 secret_items，这里只记是哪一行 */
export interface AiEgressStored {
  upload_limit_mb: number;
  rules: {
    id: string;
    host: string;
    path_prefix: string;
    write: boolean;
    kinds: AiEgressKind[];
    secret_env: string | null;
    secret_id: string | null;
    /** 谁、什么时候填的这个值 */
    secret_set_by: string | null;
    secret_set_at: string | null;
    note: string;
  }[];
}

/** 一个测过能看图的模型；address：空间自己网关的地址，服务器默认的是 `server:` 加地址的指纹 */
export interface AiVisionModel {
  api: string;
  address: string;
  model: string;
}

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
    /** 从打回里自己学（06 §16.20.1 第 26 条） */
    learnFromFeedback: boolean().notNull().default(true),
    /** 同一个问题合到一起修（06 §16.22 第 34 条） */
    joinSame: boolean().notNull().default(true),
    /** null: the defaults (AI_LIMIT_DEFAULTS) */
    limits: jsonb().$type<AiLimits>(),
    lastTry: jsonb().$type<AiTryResult>(),
    /** 看得懂图的模型（06 §17.1 第 17 条）：测过才记，协议、地址、模型都对上才算；null：一个都没有 */
    visionModels: jsonb().$type<AiVisionModel[]>(),
    /** AI 同事能做什么（06 §16.2 D10）；null：推荐默认值 AI_GUARD_DEFAULTS */
    guard: jsonb().$type<AiGuard>(),
    /** 不让 AI 做的操作，按编号（docs/10 §3.5） */
    offActions: jsonb().$type<string[]>().notNull().default([]),
    /** 服务端电脑的出网规则（06 §16.2 D9，AC4d-3）；null：没有规则，上传上限用默认值 */
    egress: jsonb().$type<AiEgressStored>(),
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

/**
 * 按单选模型 (06 §2.13 engine_routes, §8 第 6 项; M2f-2): which model a project's tickets are fixed
 * with, by repository and by first round or rework. Tried by position, the first that matches wins;
 * none: the main model. Saved only with a recent eval score of that model in the project
 * (basis_run_id is the run that let it be saved). A round freezes the route it took.
 */
export const engineRoutes = projectTable(
  'engine_routes',
  {
    /** null: every repository of the project */
    repoId: uuid(),
    cause: text().notNull().default('any'),
    position: integer().notNull(),
    model: text().notNull(),
    thinking: text().notNull().default('default'),
    basisRunId: uuid(),
  },
  (t) => [
    foreignKey({
      name: 'engine_routes_repo_fk',
      columns: [t.workspaceId, t.repoId],
      foreignColumns: [repos.workspaceId, repos.id],
    }),
    foreignKey({
      name: 'engine_routes_basis_fk',
      columns: [t.workspaceId, t.basisRunId],
      foreignColumns: [evalRuns.workspaceId, evalRuns.id],
    }),
    index('engine_routes_position_idx').on(t.workspaceId, t.position),
    enumCheck('engine_routes_cause_check', 'cause', ENGINE_ROUTE_CAUSES),
    enumCheck('engine_routes_thinking_check', 'thinking', ENGINE_THINKING),
  ],
);
