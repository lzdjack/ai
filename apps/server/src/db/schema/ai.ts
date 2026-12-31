// The workspace's AI settings (docs/06 §2.4 ai_settings; 01 设置 → 全局 AI): one row per workspace,
// none until something is changed. The credential of the workspace's own model gateway is sealed to
// the model proxy's key (secret_items, class llm_gateway): this process cannot open it.
import { sql } from 'drizzle-orm';
import {
  bigint,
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
  AI_USAGE_SOURCES,
  ENGINE_ROUTE_CAUSES,
  ENGINE_THINKING,
  type AiLimits,
  type AiUsageSource,
  type AiGuard,
  type AiTryResult,
  type AiEgressKind,
} from '@cloudcraft/core-protocol';
import { accessKeys } from './access-keys.ts';
import { evalRuns } from './tickets.ts';
import { repos, secretItems } from './sources.ts';
import { enumCheck, projectTable, users, workspaceTable } from './tenant.ts';

const big = () => bigint({ mode: 'number' });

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

/** 哪一家的哪个模型；address：空间自己网关的地址，服务器默认的是 `server:` 加地址的指纹 */
export interface AiModelPlace {
  api: string;
  address: string;
  model: string;
}
export interface AiDownModel {
  model: string;
  /** 从什么时候起没有回答、最近一次试是什么时候 */
  since: string;
  tried_at: string;
}

export const aiSettings = workspaceTable(
  'ai_settings',
  {
    /** null: the model this server was set up with */
    api: text(),
    baseUrl: text(),
    model: text(),
    /** 快的模型（docs/10 §12.3）：同一个网关里的另一个，整理旧对话用它，考过以后也核对「是不是你说的」；null：都用主力模型 */
    fastModel: text(),
    secretId: uuid(),
    /** 备用模型（docs/10 §13.5）：主力模型一直不行时换成它；协议、地址、凭据空着就是和主力模型同一家 */
    backupModel: text(),
    backupApi: text(),
    backupBaseUrl: text(),
    backupSecretId: uuid(),
    /** 现在没有回答的模型，每分钟试一次，好了就拿掉；直接写，不记操作记录 */
    downModels: jsonb().$type<AiDownModel[]>(),
    /** 考过、及格了的模型（docs/10 §11.6），协议、地址、模型都对上才算；null：一个都没有 */
    examinedModels: jsonb().$type<AiModelPlace[]>(),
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
    visionModels: jsonb().$type<AiModelPlace[]>(),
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
    foreignKey({
      name: 'ai_settings_backup_secret_fk',
      columns: [t.workspaceId, t.backupSecretId],
      foreignColumns: [secretItems.workspaceId, secretItems.id],
    }),
  ],
  // last_try and down_models are written by themselves, without an event; everything else goes through updateRow. How many a
  // workspace may have running is read when a session is claimed (sys_claim_ai_session)
  { audit: false, definerAccess: true },
);

/**
 * 用量（docs/10 §12.5）：每次请求模型记一行，新读的、读过再用的、写出来的各多少，是谁、哪把登录钥匙、为了什么、做哪个
 * 操作用的。只有数字，没有内容；怎么看、怎么算上限都从这里合计。
 */
export const aiUsage = workspaceTable(
  'ai_usage',
  {
    /** 团队同事替全队做的没有人 */
    userId: uuid().references(() => users.id),
    accessKeyId: uuid(),
    source: text().$type<AiUsageSource>().notNull(),
    /** 这次回答要做的操作，按编号；只说话的为空 */
    actions: text()
      .array()
      .notNull()
      .default(sql`'{}'::text[]`),
    model: text().notNull(),
    input: big().notNull(),
    cacheRead: big().notNull(),
    output: big().notNull(),
  },
  (t) => [
    enumCheck('ai_usage_source_check', 'source', AI_USAGE_SOURCES),
    foreignKey({
      name: 'ai_usage_access_key_fk',
      columns: [t.workspaceId, t.accessKeyId],
      foreignColumns: [accessKeys.workspaceId, accessKeys.id],
    }),
    index('ai_usage_day_idx').on(t.workspaceId, t.createdAt),
    index('ai_usage_person_idx').on(t.workspaceId, t.userId, t.createdAt),
  ],
  { audit: false, appendOnly: true },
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
