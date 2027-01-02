// AI 同事底座的表（docs/06 §16.3）。对话和工具的记录由 pi-durable 定格式，存在 ai_record_* 一组表里，只有
// 存储适配包（packages/durable-session）读写；其余业务变化写各自的表。二期才用的字段（团队同事身份、
// ai_inbox 的 channel / on_behalf_of）一期一起建。
//
// 都不进操作记录（audit: false）：会话记录本身就是 AI 的记录，做过什么、谁点的头、拦了什么在 action_runs、ai_approvals、
// ai_blocked_actions。
// 认领会话、出口认领跨空间读写，由 cc_migrator 的 SECURITY DEFINER 函数做（functions.sql「AI 同事」一节），
// 只有它们碰的表开 definerAccess。
import { sql } from 'drizzle-orm';
import {
  bigint,
  boolean,
  check,
  foreignKey,
  index,
  integer,
  json,
  jsonb,
  pgTable,
  primaryKey,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
  type PgColumn,
  type PgTableExtraConfigValue,
} from 'drizzle-orm/pg-core';
import {
  ACCEPTANCE_CHECK_AUTHORS,
  ACCEPTANCE_CHECK_KINDS,
  AI_ABOUT_KINDS,
  AI_ACTION_TIERS,
  AI_AGENT_KINDS,
  AI_AGENT_STATUSES,
  AI_APPROVAL_ORIGINS,
  AI_APPROVAL_STATUSES,
  AI_APPROVAL_VIA,
  AI_BLOCK_KINDS,
  AI_EGRESS_OUTCOMES,
  AI_COMMITMENT_KINDS,
  AI_COMMITMENT_STATUSES,
  AI_CONSTRAINT_SCOPES,
  AI_EFFECT_CLASSES,
  AI_ENV_HOLDER_KINDS,
  AI_ENV_KINDS,
  AI_FEED_KINDS,
  AI_FEED_TONES,
  COMPUTER_ISOLATIONS,
  COMPUTER_PROVIDERS,
  COMPUTER_STATES,
  AI_INBOX_CHANNELS,
  AI_INBOX_KINDS,
  AI_INBOX_STATUSES,
  AI_MEMORY_SHARES,
  AI_MERGE_INTO,
  AI_MERGE_LEFT,
  AI_OFFER_KINDS,
  AI_MEMORY_STATUSES,
  AI_OUTLET_CLAIM_STATUSES,
  AI_SCHEDULE_KINDS,
  AI_SCHEDULE_STATUSES,
  AI_ROUTINE_OUTCOMES,
  AI_ROUTINE_DELIVERIES,
  AI_ROUTINE_PAUSE_REASONS,
  AI_OPENED_KINDS,
  AI_OPENED_STATES,
  AI_QUEUES,
  AI_SESSION_KINDS,
  AI_SHOWS,
  AI_SESSION_STATUSES,
  AI_TASK_KINDS,
  AI_WORK_ITEM_KINDS,
  AI_TASK_STATUSES,
  AI_TRUST,
  GATE_LEVELS,
  GATE_RESULTS,
  USER_CHANGE_KINDS,
  type AiMergeLeft,
  type AiTaskPlan,
  type AiQueue,
} from '@cloudcraft/core-protocol';
import { LOGIN_CLIENTS } from '../events.ts';
import { accessKeys } from './access-keys.ts';
import { sharedLessons } from './lessons.ts';
import { runners } from './runner.ts';
import { skills } from './skills.ts';
import { enumCheck, projects, registerTenantTable, users, workspaceTable } from './tenant.ts';

const ts = () => timestamp({ withTimezone: true });
const big = () => bigint({ mode: 'number' });
/** rows of one session: whoever may read the session may read them */
const ofSession = { table: 'ai_sessions', column: 'session_id' };
const ofDurable = { table: 'ai_durable_sessions', column: 'durable_session_id' };
/** composite FK to another table of the same workspace (the helper's UNIQUE(workspace_id, id)) */
const sameWs = (
  name: string,
  ws: PgColumn,
  col: PgColumn,
  target: { workspaceId: PgColumn; id: PgColumn },
) => foreignKey({ name, columns: [ws, col], foreignColumns: [target.workspaceId, target.id] });

// ---------- 同事身份与会话 ----------

/** 同事身份（§16.18）：个人同事一人一个，团队同事每空间一个；二期团队同事完整版沿用这张表 */
export const aiAgentProfiles = workspaceTable(
  'ai_agent_profiles',
  {
    kind: text().notNull(),
    /** personal 才有 */
    userId: uuid().references(() => users.id),
    displayName: text().notNull(),
    avatar: text(),
    settings: jsonb().notNull().default({}),
    status: text().notNull().default('active'),
  },
  (t) => [
    enumCheck('ai_agent_profiles_kind_check', 'kind', AI_AGENT_KINDS),
    enumCheck('ai_agent_profiles_status_check', 'status', AI_AGENT_STATUSES),
    check('ai_agent_profiles_user_check', sql`(kind = 'personal') = (user_id is not null)`),
    uniqueIndex('ai_agent_profiles_personal_key')
      .on(t.workspaceId, t.userId)
      .where(sql`kind = 'personal'`),
    uniqueIndex('ai_agent_profiles_team_key')
      .on(t.workspaceId)
      .where(sql`kind = 'team'`),
  ],
  { audit: false },
);

/**
 * 写入单位（§16.3、§16.5）：一行一个 pi-durable 会话，同一时间只有一个进程能写，认领、续租、交接都在这一行上。
 * 每次换手令牌加一；写记录的事务先锁这一行并核对令牌，失去会话的进程因此写不进任何东西。
 */
export interface AiTurnModels {
  /** 哪一句：它第一条输入的提交编号 */
  turn: number;
  /** 还能用的，照顺序；第一个就是正在用的 */
  left: { model: string | null; place: string; backup: boolean }[];
  /** 正在用的连着几次没答成 */
  failures: number;
  /** 快的模型这一句里没答上来，不再用它 */
  fast_off: boolean;
}

export const aiDurableSessions = workspaceTable(
  'ai_durable_sessions',
  {
    ownerUserId: uuid().references(() => users.id),
    /** 下一个记录编号；1 留给根对话 */
    nextId: big().notNull().default(2),
    nextSeq: big().notNull().default(1),
    leaseToken: big().notNull().default(0),
    leaseOwner: text(),
    leaseExpiresAt: ts(),
    /** 有活要干的最早时间；空表示没有 */
    wakeAt: ts(),
    /** 用户什么时候按的停止，持有会话的进程取走就清空；太久没人取，别的进程可以直接接手 */
    stopSince: ts(),
    minWorkerVersion: integer().notNull().default(0),
    /** 排哪一队（docs/10 §12.8），建会话时照种类定 */
    queue: text().$type<AiQueue>().notNull().default('talk'),
    /** 最近一次认领是什么时候、那一次占了多久：各个空间轮着来、估要等多久，都从这里算 */
    claimedAt: ts(),
    heldMs: big(),
    /** 每条对话正在答的那句用哪些模型：重试、等人点卡会放手，接回来还用原来那个（docs/10 §13.5） */
    models: jsonb().$type<Record<string, AiTurnModels>>().notNull().default({}),
  },
  (t) => [
    enumCheck('ai_durable_sessions_queue_check', 'queue', AI_QUEUES),
    index('ai_durable_sessions_held_idx')
      .on(t.queue, t.workspaceId)
      .where(sql`lease_owner is not null`),
    index('ai_durable_sessions_claimed_idx').on(t.queue, t.workspaceId, t.claimedAt),
    index('ai_durable_sessions_wake_idx')
      .on(t.wakeAt)
      .where(sql`wake_at is not null and deleted_at is null`),
  ],
  { audit: false, definerAccess: true, ownerColumn: 'owner_user_id', ownerNullable: true },
);

/**
 * 会话：全局 AI、项目对话、别的程序说的、Skill 和向导里的、话题、任务、定时运行、分诊。指到 pi-durable 里的一条对话；
 * 以前分叉出来的话题和原话题共用一个写入单位。个人会话只有本人读得到；团队同事的会话 owner_user_id 为空，空间里都读得到。
 */
export const aiSessions = workspaceTable(
  'ai_sessions',
  {
    durableSessionId: uuid().notNull(),
    /** 写入单位里的哪条对话；1 是根对话。重答出了新版本、换版本时改指那一版（§16.2 D7） */
    conversationId: big().notNull().default(1),
    ownerUserId: uuid().references(() => users.id),
    agentProfileId: uuid().notNull(),
    kind: text().notNull(),
    /** 话题的名字：用户起的，或者第一句话；主对话、项目对话、任务为空 */
    title: text(),
    /** 项目对话是哪个项目的（docs/10 §17.16 第 2 条）；别的种类为空 */
    projectId: uuid(),
    parentSessionId: uuid(),
    /** 以前「从这里分叉」开的话题，分叉自父会话的哪一条；现在不再写 */
    forkedFromEntry: big(),
    /** 哪张事项（ai_tasks.work_item_kind 说是哪一种）；没有工作项为空 */
    workItemId: uuid(),
    /** 关于别的什么（§16.1）：skill 是那份 Skill 的编号，setup（开工向导）是空间的编号 */
    aboutKind: text(),
    aboutId: uuid(),
    taskId: uuid(),
    /** 拿哪把登录钥匙说的话都在这里（docs/10 §9.3）；这个会话里能做什么照它定 */
    accessKeyId: uuid(),
    /** 那边能显示什么（docs/10 §9.4） */
    show: text(),
    status: text().notNull().default('active'),
    /**
     * 回合污染（§16.11）：哪个回合（它第一条输入的提交编号）读过外部内容、读过哪些。只对那个回合有效，下一回合
     * 编号变了就不算，不用到回合结束去清
     */
    taintTurn: big(),
    taintSources: text()
      .array()
      .notNull()
      .default(sql`'{}'::text[]`),
  },
  (t): PgTableExtraConfigValue[] => [
    enumCheck('ai_sessions_kind_check', 'kind', AI_SESSION_KINDS),
    enumCheck('ai_sessions_about_kind_check', 'about_kind', AI_ABOUT_KINDS),
    check('ai_sessions_about_check', sql`(about_kind is null) = (about_id is null)`),
    enumCheck('ai_sessions_status_check', 'status', AI_SESSION_STATUSES),
    check('ai_sessions_project_check', sql`(kind = 'project') = (project_id is not null)`),
    sameWs('ai_sessions_project_fk', t.workspaceId, t.projectId, projects),
    sameWs('ai_sessions_durable_fk', t.workspaceId, t.durableSessionId, aiDurableSessions),
    sameWs('ai_sessions_agent_fk', t.workspaceId, t.agentProfileId, aiAgentProfiles),
    sameWs('ai_sessions_parent_fk', t.workspaceId, t.parentSessionId, aiSessions),
    sameWs('ai_sessions_task_fk', t.workspaceId, t.taskId, aiTasks),
    sameWs('ai_sessions_access_key_fk', t.workspaceId, t.accessKeyId, accessKeys),
    enumCheck('ai_sessions_show_check', 'show', AI_SHOWS),
    index('ai_sessions_access_key_idx')
      .on(t.workspaceId, t.accessKeyId)
      .where(sql`access_key_id is not null`),
    unique('ai_sessions_conversation_key').on(t.durableSessionId, t.conversationId),
    uniqueIndex('ai_sessions_main_key')
      .on(t.workspaceId, t.ownerUserId)
      .where(sql`kind = 'main' and deleted_at is null`),
    // 一个人在一个项目里只有一段对话，两个窗口同时打开也一样
    uniqueIndex('ai_sessions_project_key')
      .on(t.workspaceId, t.ownerUserId, t.projectId)
      .where(sql`kind = 'project'`),
    // 工作项话题：同一个人、同一张单只有一个，从单子页再点进来回到它（分叉出来的不算）
    uniqueIndex('ai_sessions_work_item_key')
      .on(t.workspaceId, t.ownerUserId, t.workItemId)
      .where(
        sql`kind = 'topic' and work_item_id is not null and parent_session_id is null and deleted_at is null`,
      ),
    // 一份 Skill、一个空间的向导，同一个人也只有一段
    uniqueIndex('ai_sessions_about_key')
      .on(t.workspaceId, t.ownerUserId, t.aboutKind, t.aboutId)
      .where(
        sql`kind = 'about' and about_kind is not null and parent_session_id is null and deleted_at is null`,
      ),
    uniqueIndex('ai_sessions_triage_key')
      // 找代码按谁的权限找就是谁的会话（§16.20.1 第 38 条）：请别人来看是另一条
      .on(
        t.agentProfileId,
        t.workItemId,
        sql`coalesce(${t.ownerUserId}, '00000000-0000-0000-0000-000000000000'::uuid)`,
      )
      .where(sql`kind = 'triage' and deleted_at is null`),
    index('ai_sessions_owner_idx').on(t.workspaceId, t.ownerUserId, t.kind),
  ],
  // 找代码用掉的 token、停下来问过几次只经数据库函数给合计（app_find_code_tokens、app_request_stats）。
  // 看不到项目的人读不到那个项目的对话
  {
    audit: false,
    definerAccess: true,
    ownerColumn: 'owner_user_id',
    ownerNullable: true,
    mixedProject: true,
    heldBy: 'durable_session_id',
  },
);

// ---------- pi-durable 的记录 ----------
// 编号是会话内的整数，不是 uuid，所以不走 workspaceTable；登记、隔离策略和复合外键照样有。记录只增改、由
// 存储适配包写，没有 rev / deleted_at（删会话时整个写入单位一起删）。正文用 json 不用 jsonb：jsonb 不收 \u0000。

const record = <T extends string>(name: T, o: { definerAccess?: boolean } = {}) => {
  registerTenantTable(name, 'workspace', { audit: false, within: ofDurable, ...o });
  return name;
};
const recordBase = () => ({ workspaceId: uuid().notNull(), durableSessionId: uuid().notNull() });
const recordExtra = (
  name: string,
  t: { workspaceId: PgColumn; durableSessionId: PgColumn },
  ...key: [PgColumn, ...PgColumn[]]
) => [
  primaryKey({ name: `${name}_pkey`, columns: [t.durableSessionId, ...key] }),
  sameWs(`${name}_session_fk`, t.workspaceId, t.durableSessionId, aiDurableSessions),
];

/** 共用编号表：一个编号只属于一类记录 */
export const aiRecordIds = pgTable(
  record('ai_record_ids'),
  { ...recordBase(), id: big().notNull(), recordType: text().notNull() },
  (t) => recordExtra('ai_record_ids', t, t.id),
);

export const aiRecordConversations = pgTable(
  record('ai_record_conversations'),
  {
    ...recordBase(),
    id: big().notNull(),
    ownerConversationId: big(),
    ownerTaskId: big(),
    record: json().notNull(),
  },
  (t) => recordExtra('ai_record_conversations', t, t.id),
);

/** 条目；commit_seq 同一写入单位内连续递增，客户端续传用它（§16.9） */
export const aiRecordEntries = pgTable(
  // 按天按模型的用量合计（app_assistant_usage）只经数据库函数读，读不到谁说了什么
  record('ai_record_entries', { definerAccess: true }),
  {
    ...recordBase(),
    id: big().notNull(),
    conversationId: big().notNull(),
    head: big(),
    commitSeq: big().notNull(),
    record: json().notNull(),
  },
  (t) => [
    ...recordExtra('ai_record_entries', t, t.id),
    index('ai_record_entries_conversation_idx').on(t.durableSessionId, t.conversationId, t.id),
    index('ai_record_entries_head_idx')
      .on(t.durableSessionId, t.conversationId, t.id)
      .where(sql`head is not null`),
    index('ai_record_entries_seq_idx').on(t.durableSessionId, t.commitSeq),
  ],
);

export const aiRecordTasks = pgTable(
  record('ai_record_tasks'),
  {
    ...recordBase(),
    id: big().notNull(),
    conversationId: big().notNull(),
    kind: text().notNull(),
    status: text().notNull(),
    abortRequested: boolean().notNull(),
    background: boolean().notNull(),
    record: json().notNull(),
  },
  (t) => [
    ...recordExtra('ai_record_tasks', t, t.id),
    index('ai_record_tasks_status_idx').on(t.durableSessionId, t.status, t.id),
    index('ai_record_tasks_conversation_idx').on(t.durableSessionId, t.conversationId, t.id),
  ],
);

export const aiRecordSubmissions = pgTable(
  record('ai_record_submissions'),
  {
    ...recordBase(),
    id: big().notNull(),
    conversationId: big().notNull(),
    requestId: text(),
    status: text().notNull(),
    record: json().notNull(),
  },
  (t) => [
    ...recordExtra('ai_record_submissions', t, t.id),
    index('ai_record_submissions_request_idx').on(
      t.durableSessionId,
      t.conversationId,
      t.requestId,
    ),
    index('ai_record_submissions_status_idx').on(t.durableSessionId, t.status, t.id),
  ],
);

export const aiRecordDocuments = pgTable(
  record('ai_record_documents'),
  {
    ...recordBase(),
    id: big().notNull(),
    address: text().notNull(),
    scope: text().notNull(),
    kind: text().notNull(),
    /** 建立和退役时的提交序号，不是时间 */
    createdSeq: big().notNull(),
    retiredSeq: big(),
    record: json().notNull(),
  },
  (t) => [
    ...recordExtra('ai_record_documents', t, t.id),
    index('ai_record_documents_address_idx').on(t.durableSessionId, t.address, t.createdSeq),
    index('ai_record_documents_scope_idx').on(t.durableSessionId, t.scope, t.id),
  ],
);

export const aiRecordDocumentRevisions = pgTable(
  record('ai_record_document_revisions'),
  {
    ...recordBase(),
    documentId: big().notNull(),
    seq: big().notNull(),
    kind: text().notNull(),
    version: integer().notNull(),
    content: json().notNull(),
  },
  (t) => recordExtra('ai_record_document_revisions', t, t.documentId, t.seq),
);

// ---------- 投影、用户级事件、收件箱 ----------

/** 投影（§16.3）：和会话提交同一事务更新；resync 直接读它 */
export const aiSessionViews = workspaceTable(
  'ai_session_views',
  {
    sessionId: uuid().notNull(),
    throughSeq: big().notNull().default(0),
    view: jsonb().notNull().default({}),
  },
  (t) => [
    unique('ai_session_views_session_key').on(t.sessionId),
    sameWs('ai_session_views_session_fk', t.workspaceId, t.sessionId, aiSessions),
  ],
  { audit: false, within: ofSession },
);

/** 用户级事件流（§16.3）：序号由提交后的中继发（同 change_stream），只有本人读得到 */
export const userChanges = workspaceTable(
  'user_changes',
  {
    userId: uuid()
      .notNull()
      .references(() => users.id),
    userSeq: big(),
    kind: text().notNull(),
    refId: uuid(),
  },
  (t) => [
    enumCheck('user_changes_kind_check', 'kind', USER_CHANGE_KINDS),
    unique('user_changes_seq_key').on(t.workspaceId, t.userId, t.userSeq),
    index('user_changes_pending_idx')
      .on(t.createdAt)
      .where(sql`user_seq is null`),
  ],
  // 中继的编号函数（definer）要看到所有人的待编号行
  { audit: false, ownerColumn: 'user_id', definerAccess: true },
);

/**
 * 待处理输入（§16.3）：写入和把 wake_at 设成现在同一事务。持有会话的 worker 取走，用 id 作 requestId 提交给
 * pi-durable，重复取到也只生效一次。
 */
export const aiInbox = workspaceTable(
  'ai_inbox',
  {
    sessionId: uuid().notNull(),
    clientMsgId: text().notNull(),
    channel: text().notNull().default('app'),
    kind: text().notNull(),
    /** 客户端以为正在进行的回合（pi-durable 的提交编号） */
    expectedTurnId: big(),
    orderNo: big().notNull(),
    payload: jsonb().notNull().default({}),
    status: text().notNull().default('queued'),
    rejectReason: text(),
    /** 二期：替谁说 */
    onBehalfOf: uuid(),
  },
  (t) => [
    enumCheck('ai_inbox_channel_check', 'channel', AI_INBOX_CHANNELS),
    // fork 是以前「从这里分叉」留下的，代码不再写
    enumCheck('ai_inbox_kind_check', 'kind', [...AI_INBOX_KINDS, 'fork']),
    enumCheck('ai_inbox_status_check', 'status', AI_INBOX_STATUSES),
    sameWs('ai_inbox_session_fk', t.workspaceId, t.sessionId, aiSessions),
    unique('ai_inbox_client_msg_key').on(t.sessionId, t.clientMsgId),
    unique('ai_inbox_order_key').on(t.sessionId, t.orderNo),
    index('ai_inbox_queued_idx')
      .on(t.sessionId, t.orderNo)
      .where(sql`status = 'queued'`),
  ],
  { audit: false, within: ofSession },
);

// ---------- 出口认领与确认卡 ----------

/**
 * 出口认领（§16.5 第 4 步、§16.6）：出口真正放行过什么，一个调用一行。call_key 是 pi-durable 的任务编号，崩溃重跑
 * 不变。只由 sys_claim_ai_outlet / sys_finish_ai_outlet 写；参数和结果正文在会话记录里。
 */
export const aiOutletClaims = workspaceTable(
  'ai_outlet_claims',
  {
    durableSessionId: uuid().notNull(),
    callKey: text().notNull(),
    sessionId: uuid().notNull(),
    toolName: text().notNull(),
    toolVersion: text().notNull(),
    effectClass: text().notNull(),
    argsDigest: text().notNull(),
    approvalId: uuid(),
    envId: uuid(),
    credentialOwnerId: uuid().references(() => users.id),
    leaseToken: big().notNull(),
    claimedAt: ts().notNull().defaultNow(),
    status: text().notNull().default('claimed'),
    resultRef: text(),
  },
  (t) => [
    enumCheck('ai_outlet_claims_effect_class_check', 'effect_class', AI_EFFECT_CLASSES),
    enumCheck('ai_outlet_claims_status_check', 'status', AI_OUTLET_CLAIM_STATUSES),
    sameWs('ai_outlet_claims_durable_fk', t.workspaceId, t.durableSessionId, aiDurableSessions),
    sameWs('ai_outlet_claims_session_fk', t.workspaceId, t.sessionId, aiSessions),
    sameWs('ai_outlet_claims_approval_fk', t.workspaceId, t.approvalId, aiApprovals),
    sameWs('ai_outlet_claims_env_fk', t.workspaceId, t.envId, aiEnvironments),
    unique('ai_outlet_claims_call_key').on(t.durableSessionId, t.callKey),
  ],
  { audit: false, definerAccess: true, readOnly: true, within: ofDurable },
);

/** 确认卡（§16.10）：过期时间必填；一次调用最多一张。好几件事合成一张的，每件一行（docs/10 §4.7） */
export const aiApprovals = workspaceTable(
  'ai_approvals',
  {
    durableSessionId: uuid().notNull(),
    /** 停在这张卡上的工具调用（pi-durable 的任务编号）；合在一起出、还没轮到的先占位（ai/same-step.ts） */
    callKey: text().notNull(),
    sessionId: uuid().notNull(),
    toolName: text().notNull(),
    actionDigest: text().notNull(),
    systemDescription: text().notNull(),
    /** 卡上分行写的：[{ label, value }]，系统按工具和参数写 */
    fields: jsonb().notNull().default([]),
    /** AI 调这个工具时自己说的话，卡上单独标「AI 说明」，自动审查不看 */
    aiRationale: text(),
    riskLevel: text().notNull(),
    /** 动作在哪一档（AI_ACTION_TIERS） */
    tier: text().notNull(),
    policyVersion: text().notNull(),
    /** 合格审批人：{ user_ids }，默认会话主人；用到个人凭据时只能是本人 */
    eligible: jsonb().notNull().default({}),
    /** 出卡时这一回合读过的外部内容；不空就必须人点（§16.11） */
    taintSources: text()
      .array()
      .notNull()
      .default(sql`'{}'::text[]`),
    /** 能点「以后都允许」 */
    canRemember: boolean().notNull().default(false),
    /** 自动审查没给出结论，转给人 */
    reviewFailed: boolean().notNull().default(false),
    origin: text().notNull(),
    mobileAllowed: boolean().notNull().default(false),
    strongAuth: boolean().notNull().default(false),
    status: text().notNull().default('pending'),
    decidedBy: uuid().references(() => users.id),
    decidedVia: text(),
    decidedAt: ts(),
    expiresAt: ts().notNull(),
    voidReason: text(),
    /** 好几件事合成一张卡：第一件的编号（第一件自己也写着），和它是第几件；单独一件的为空 */
    batchId: uuid(),
    batchNo: integer().notNull().default(0),
    /** 一次要改很多处才问的：这一次回答一共要改几处 */
    total: integer(),
    /** 备用模型要做的、它又没考过，所以问人（docs/10 §13.5） */
    unexamined: boolean().notNull().default(false),
  },
  (t) => [
    enumCheck('ai_approvals_origin_check', 'origin', AI_APPROVAL_ORIGINS),
    enumCheck('ai_approvals_status_check', 'status', AI_APPROVAL_STATUSES),
    enumCheck('ai_approvals_decided_via_check', 'decided_via', AI_APPROVAL_VIA),
    enumCheck('ai_approvals_tier_check', 'tier', AI_ACTION_TIERS),
    sameWs('ai_approvals_durable_fk', t.workspaceId, t.durableSessionId, aiDurableSessions),
    sameWs('ai_approvals_session_fk', t.workspaceId, t.sessionId, aiSessions),
    unique('ai_approvals_call_key').on(t.durableSessionId, t.callKey),
    index('ai_approvals_batch_idx').on(t.batchId),
  ],
  { audit: false, definerAccess: true, within: ofSession },
);

/**
 * 放行规则（§16.10 第 7 条）：确认卡上点「以后都允许」生成，只放一模一样的动作（工具 + 规范化参数 + 环境），
 * 只对生成它的人有效；被 AI 改过的脚本、换了电脑都对不上。本人或管理员能收回。
 */
export const aiAllowRules = workspaceTable(
  'ai_allow_rules',
  {
    ownerUserId: uuid()
      .notNull()
      .references(() => users.id),
    toolName: text().notNull(),
    actionDigest: text().notNull(),
    /** 系统写的动作，给人看 */
    action: text().notNull(),
    /** 在哪台电脑上（ai_environments.env_key）；不用电脑的动作为空 */
    envKey: text(),
    approvalId: uuid().notNull(),
    revokedAt: ts(),
    revokedBy: uuid().references(() => users.id),
  },
  (t) => [
    uniqueIndex('ai_allow_rules_key')
      .on(t.workspaceId, t.ownerUserId, t.actionDigest)
      .where(sql`revoked_at is null and deleted_at is null`),
  ],
  { audit: false },
);

/**
 * 被拦记录（D10）：能力关了、规则拦的、自动审查拒的、硬规则。「只放这一次」写 released_*，AI 再做一模一样的
 * 动作时用掉（used_at）；硬规则的不能放行。
 */
export const aiBlockedActions = workspaceTable(
  'ai_blocked_actions',
  {
    sessionId: uuid().notNull(),
    /** 被拦的那次调用；钩子重跑不记第二条 */
    callKey: text().notNull(),
    /** 会话主人；团队同事的会话为空 */
    ownerUserId: uuid().references(() => users.id),
    turnId: big(),
    kind: text().notNull(),
    toolName: text().notNull(),
    tier: text().notNull(),
    actionDigest: text().notNull(),
    action: text().notNull(),
    /** 参数原文，截断过 */
    detail: text().notNull(),
    reason: text().notNull(),
    /** 先不做的：当时确认卡上分行写的那几项，人是看着它点的「做」 */
    fields: jsonb(),
    releasedBy: uuid().references(() => users.id),
    /** 在哪里点的 */
    releasedVia: text(),
    releasedAt: ts(),
    usedAt: ts(),
  },
  (t) => [
    enumCheck('ai_blocked_actions_kind_check', 'kind', AI_BLOCK_KINDS),
    enumCheck('ai_blocked_actions_tier_check', 'tier', AI_ACTION_TIERS),
    enumCheck('ai_blocked_actions_via_check', 'released_via', LOGIN_CLIENTS),
    sameWs('ai_blocked_actions_session_fk', t.workspaceId, t.sessionId, aiSessions),
    index('ai_blocked_actions_recent_idx').on(t.workspaceId, t.createdAt),
    unique('ai_blocked_actions_call_key').on(t.sessionId, t.callKey),
  ],
  { audit: false },
);

// ---------- 电脑 ----------

/**
 * 电脑（§16.3 的 environments、§16.8）：表名带 ai_ 前缀，和项目的测试 / 生产环境表 environments 分开。
 * env_key 如 personal:{user}、task:{ticket}，生命周期调用天然幂等。
 */
export const aiEnvironments = workspaceTable(
  'ai_environments',
  {
    envKey: text().notNull(),
    ownerUserId: uuid().references(() => users.id),
    kind: text().notNull(),
    provider: text().notNull(),
    /** 提供方那边叫它什么（容器名、Pod 名） */
    providerRef: text(),
    /** 团队执行器上的电脑（AC8c）绑在哪台执行器上：第一次开机时选定，磁盘在那台上，之后一直在那台开 */
    runnerId: uuid(),
    isolationLevel: text().notNull(),
    state: text().notNull(),
    executorVersion: text(),
    deviceKeyFpr: text(),
    /** 服务端电脑最后一次被用（或排队的一方最后一次来问）的时间：空闲休眠、回收、排队失效都按它 */
    lastActiveAt: ts(),
    /** 排上队的时间，先来先给槽位；不在排队时为空（AC5-2） */
    queuedAt: ts(),
  },
  (t) => [
    enumCheck('ai_environments_kind_check', 'kind', AI_ENV_KINDS),
    enumCheck('ai_environments_provider_check', 'provider', COMPUTER_PROVIDERS),
    enumCheck('ai_environments_isolation_check', 'isolation_level', COMPUTER_ISOLATIONS),
    enumCheck('ai_environments_state_check', 'state', COMPUTER_STATES),
    unique('ai_environments_key').on(t.workspaceId, t.envKey),
    sameWs('ai_environments_runner_fk', t.workspaceId, t.runnerId, runners),
    check('ai_environments_runner_check', sql`${t.runnerId} is null or ${t.provider} = 'runner'`),
    index('ai_environments_runner_idx')
      .on(t.runnerId)
      .where(sql`${t.runnerId} is not null`),
  ],
  { audit: false, definerAccess: true, ownerColumn: 'owner_user_id', ownerNullable: true },
);

/**
 * 出口代理记下的（D9、§16.13，AC4d-3）：换了真值放行的、本人打开后往代码仓库网站写的请求每次一条；拦下的同一台
 * 电脑、同一主机、同一原因一分钟记一条。只能追加，进安全审计。
 */
export const aiEgressEvents = workspaceTable(
  'ai_egress_events',
  {
    envId: uuid().notNull(),
    computerKind: text().notNull(),
    method: text().notNull(),
    host: text().notNull(),
    /** 不带查询参数，截断过 */
    path: text().notNull(),
    outcome: text().notNull(),
    reason: text(),
    /** 用了哪条规则的密钥（带着别的规则的替身被拦下时也记那条规则） */
    ruleId: uuid(),
    /** 上传超过上限时这次要传多少字节 */
    uploadBytes: bigint({ mode: 'number' }),
  },
  (t) => [
    enumCheck('ai_egress_events_outcome_check', 'outcome', AI_EGRESS_OUTCOMES),
    sameWs('ai_egress_events_env_fk', t.workspaceId, t.envId, aiEnvironments),
    index('ai_egress_events_recent_idx').on(t.workspaceId, t.createdAt),
  ],
  { appendOnly: true },
);

/** 电脑租约：多行；有任一未过期的就不休眠（检查和人工接手也会占着电脑） */
export const aiEnvLeases = workspaceTable(
  'ai_env_leases',
  {
    envId: uuid().notNull(),
    holderKind: text().notNull(),
    holderId: uuid().notNull(),
    expiresAt: ts().notNull(),
  },
  (t) => [
    enumCheck('ai_env_leases_holder_kind_check', 'holder_kind', AI_ENV_HOLDER_KINDS),
    sameWs('ai_env_leases_env_fk', t.workspaceId, t.envId, aiEnvironments),
    index('ai_env_leases_env_idx').on(t.envId, t.expiresAt),
    // 一个持有方在一台电脑上一行，用一次续一次
    uniqueIndex('ai_env_leases_holder_key').on(t.workspaceId, t.envId, t.holderKind, t.holderId),
  ],
  // 环境控制器跨空间看有没有人占着电脑（sys_computers_*）
  { audit: false, definerAccess: true },
);

// ---------- 任务、检查与判定 ----------

/** 任务（§16.3、§16.12）：同一工作项同时只有一个活跃的顶层改代码任务（单一写者） */
export const aiTasks = workspaceTable(
  'ai_tasks',
  {
    workItemKind: text().$type<(typeof AI_WORK_ITEM_KINDS)[number]>().notNull(),
    workItemId: uuid(),
    /**
     * 没有单号的任务是哪个项目的（docs/10 §17.16 第 4 条），建任务时必填；带单号的看单子的项目，这里为空。加这一列
     * 以前建的也为空
     */
    projectId: uuid(),
    parentTaskId: uuid(),
    workflowInstanceId: uuid(),
    nodeRunId: uuid(),
    kind: text().notNull(),
    roundNo: integer().notNull().default(1),
    ownerUserId: uuid()
      .notNull()
      .references(() => users.id),
    sessionId: uuid(),
    envId: uuid(),
    repos: uuid()
      .array()
      .notNull()
      .default(sql`'{}'::uuid[]`),
    baseSha: text(),
    headSha: text(),
    branch: text(),
    status: text().notNull().default('active'),
    lastActivityAt: ts(),
    /**
     * 并到哪件里去做（docs/10 §17.13 第 29、32 条）：有单号的记那张单，没有的记那个任务。还在 active 是正在保存代码，
     * 停掉以后留着
     */
    mergeInto: uuid(),
    mergeIntoType: text().$type<(typeof AI_MERGE_INTO)[number]>(),
    /** 停掉时可能还有没推上去的改动，留在哪种电脑上 */
    mergeLeft: text().$type<AiMergeLeft>(),
    /**
     * 先看计划（docs/10 §17.15）：没有单号的任务，点头以前改不了代码，点头就清掉。带着单子的看单子上的那一个，
     * 子任务看拆它的那个
     */
    planFirst: boolean().notNull().default(false),
    /** 最新一版计划；点过头的留着 */
    plan: jsonb().$type<AiTaskPlan>(),
  },
  (t): PgTableExtraConfigValue[] => [
    enumCheck('ai_tasks_merge_into_type_check', 'merge_into_type', AI_MERGE_INTO),
    enumCheck('ai_tasks_merge_left_check', 'merge_left', AI_MERGE_LEFT),
    check(
      'ai_tasks_merge_into_check',
      sql`(merge_into is null) = (merge_into_type is null) and (merge_left is null or merge_into is not null)`,
    ),
    enumCheck('ai_tasks_kind_check', 'kind', AI_TASK_KINDS),
    enumCheck('ai_tasks_work_item_kind_check', 'work_item_kind', AI_WORK_ITEM_KINDS),
    enumCheck('ai_tasks_status_check', 'status', AI_TASK_STATUSES),
    check('ai_tasks_project_check', sql`project_id is null or work_item_id is null`),
    sameWs('ai_tasks_project_fk', t.workspaceId, t.projectId, projects),
    sameWs('ai_tasks_parent_fk', t.workspaceId, t.parentTaskId, aiTasks),
    sameWs('ai_tasks_session_fk', t.workspaceId, t.sessionId, aiSessions),
    sameWs('ai_tasks_env_fk', t.workspaceId, t.envId, aiEnvironments),
    uniqueIndex('ai_tasks_single_writer_key')
      .on(t.workItemId)
      .where(
        sql`kind = 'code' and parent_task_id is null and status = 'active' and work_item_id is not null`,
      ),
  ],
  // 环境控制器按任务结束的时间回收它的工作区（sys_computers_expired）
  {
    audit: false,
    ownerColumn: 'owner_user_id',
    definerAccess: true,
    mixedProject: true,
    heldBy: 'session_id',
  },
);

/** 验收检查（§16.12）：Bug 的验收检查就是复现检查（kind=repro） */
export const acceptanceChecks = workspaceTable(
  'acceptance_checks',
  {
    /** 写它的任务（盲写任务）；改代码的任务按工作项找它 */
    taskId: uuid().notNull(),
    workItemId: uuid().notNull(),
    kind: text().notNull(),
    authorKind: text().notNull(),
    /** 检查在哪：写它的任务的分支、各仓库（计划里的仓库名）的提交、测试文件（仓库名/路径） */
    branch: text().notNull(),
    heads: jsonb().$type<Record<string, string>>().notNull(),
    tests: text().array().notNull(),
    /** 改之前跑它时失败输出里要出现的一句 */
    expectedOutcome: text().notNull(),
    /** 人确认（§16.12 第 2 步）：L1 及以上审核通过前要有；L0 看项目的风险规则 */
    confirmedBy: uuid().references(() => users.id),
    confirmedAt: ts(),
    version: integer().notNull().default(1),
  },
  (t) => [
    enumCheck('acceptance_checks_kind_check', 'kind', ACCEPTANCE_CHECK_KINDS),
    enumCheck('acceptance_checks_author_kind_check', 'author_kind', ACCEPTANCE_CHECK_AUTHORS),
    sameWs('acceptance_checks_task_fk', t.workspaceId, t.taskId, aiTasks),
    unique('acceptance_checks_task_key').on(t.taskId),
    index('acceptance_checks_work_item_idx').on(t.workItemId),
  ],
  { audit: false },
);

/**
 * 证据（§16.12）：检查运行器在验证环境跑的一项检查（kind 如 base-repro、head-tests、reverse-repro），
 * 不可改，只有检查运行器的账号能写
 */
export const evidenceItems = workspaceTable(
  'evidence_items',
  {
    taskId: uuid().notNull(),
    checkId: uuid(),
    kind: text().notNull(),
    repo: text(),
    /** 这项检查的结果对不对：基线上的复现、反向验证要失败，其余要通过 */
    ok: boolean().notNull(),
    commitSha: text().notNull(),
    command: text().notNull(),
    exitCode: integer(),
    logRef: text(),
    sha256: text(),
    producer: text().notNull(),
  },
  (t) => [
    sameWs('evidence_items_task_fk', t.workspaceId, t.taskId, aiTasks),
    sameWs('evidence_items_check_fk', t.workspaceId, t.checkId, acceptanceChecks),
  ],
  { audit: false, appendOnly: true, checkerWrites: true },
);

/** 判定（§16.12）：同一任务、提交、策略版本只判一次 */
export const gateVerdicts = workspaceTable(
  'gate_verdicts',
  {
    taskId: uuid().notNull(),
    commitSha: text().notNull(),
    policyVersion: text().notNull(),
    result: text().notNull(),
    level: text().notNull(),
    evidenceIds: uuid()
      .array()
      .notNull()
      .default(sql`'{}'::uuid[]`),
    reasons: jsonb().notNull().default([]),
  },
  (t) => [
    enumCheck('gate_verdicts_result_check', 'result', GATE_RESULTS),
    enumCheck('gate_verdicts_level_check', 'level', GATE_LEVELS),
    sameWs('gate_verdicts_task_fk', t.workspaceId, t.taskId, aiTasks),
    unique('gate_verdicts_key').on(t.taskId, t.commitSha, t.policyVersion),
  ],
  { audit: false, appendOnly: true, checkerWrites: true },
);

// ---------- 定时、约束、记忆、承诺 ----------

/** 定时与事件触发的规则（§16.2 D13）：工具范围在创建时冻结 */
export const schedules = workspaceTable(
  'schedules',
  {
    /** routine：本人建的定时；proactive：主动检查（每人最多一条，AC7d） */
    kind: text().notNull().default('routine'),
    ownerUserId: uuid().references(() => users.id),
    agentProfileId: uuid().notNull(),
    /** 给人看的名字（「每天 09:00 早报」） */
    title: text().notNull(),
    /** 每次做什么：本人确认过的那句 */
    prompt: text().notNull(),
    /** 多久跑一次（AiRoutineRule）；事件条件随 AC7b 加 */
    rule: jsonb().notNull(),
    /** 建的时候冻结的工具（AI_ROUTINE_TOOLS 里的） */
    toolScope: jsonb().notNull(),
    /** 每次跑的结果都进这个会话（kind = routine_run），不进主对话 */
    sessionId: uuid().notNull(),
    status: text().notNull().default('active'),
    pauseReason: text(),
    /** 下一次到点；停着或只一次且跑过的为空 */
    nextAt: ts(),
    /** 跑完了还没打开看的次数 */
    unseenRuns: integer().notNull().default(0),
    /** 结果发到哪（AC7b）：routine 只在定时页面，main 同时按时间插进主对话 */
    deliver: text().notNull().default('routine'),
    /** 照哪份 Skill 做，建的时候记下最新版；每次跑都照这一版 */
    skillId: uuid(),
    skillVersion: integer(),
  },
  (t) => [
    enumCheck('schedules_kind_check', 'kind', AI_SCHEDULE_KINDS),
    enumCheck('schedules_status_check', 'status', AI_SCHEDULE_STATUSES),
    uniqueIndex('schedules_proactive_key')
      .on(t.workspaceId, t.ownerUserId)
      .where(sql`kind = 'proactive' and deleted_at is null`),
    enumCheck('schedules_pause_reason_check', 'pause_reason', AI_ROUTINE_PAUSE_REASONS),
    enumCheck('schedules_deliver_check', 'deliver', AI_ROUTINE_DELIVERIES),
    sameWs('schedules_skill_fk', t.workspaceId, t.skillId, skills),
    sameWs('schedules_agent_fk', t.workspaceId, t.agentProfileId, aiAgentProfiles),
    sameWs('schedules_session_fk', t.workspaceId, t.sessionId, aiSessions),
  ],
  {
    audit: false,
    ownerColumn: 'owner_user_id',
    ownerNullable: true,
    // 一份 Skill 有几个定时在用，只经 app_skill_schedules 数
    definerAccess: true,
  },
);

export const scheduleFires = workspaceTable(
  'schedule_fires',
  {
    scheduleId: uuid().notNull(),
    plannedAt: ts().notNull(),
    /** 到点写进会话的那条输入；没跑的没有 */
    inboxId: uuid(),
    /** 跑完了才有 */
    outcome: text(),
    /** 没跑成、没跑的原因：回合结束的原因，或 owner_left */
    reason: text(),
    finishedAt: ts(),
    /** 这次交的结果（AiRoutineResult）：过了校验的卡，或跑完时 AI 最后那句；跑完才有 */
    result: jsonb(),
    /** 主动检查：到点时代码查出的新发现的指纹，跑完记进那条动态 */
    findingDigests: text().array(),
  },
  (t) => [
    sameWs('schedule_fires_schedule_fk', t.workspaceId, t.scheduleId, schedules),
    sameWs('schedule_fires_inbox_fk', t.workspaceId, t.inboxId, aiInbox),
    enumCheck('schedule_fires_outcome_check', 'outcome', AI_ROUTINE_OUTCOMES),
    unique('schedule_fires_key').on(t.scheduleId, t.plannedAt),
  ],
  { audit: false, definerAccess: true },
);

/** 约束清单：只收用户的原话，记着出自哪个会话的哪一条 */
export const constraints = workspaceTable(
  'constraints',
  {
    ownerUserId: uuid()
      .notNull()
      .references(() => users.id),
    scope: text().notNull(),
    /** scope=session 时是哪个会话 */
    sessionId: uuid(),
    text: text().notNull(),
    sourceSessionId: uuid().notNull(),
    sourceEntryId: big().notNull(),
    confirmedBy: uuid().references(() => users.id),
    expiresAt: ts(),
  },
  (t) => [
    enumCheck('constraints_scope_check', 'scope', AI_CONSTRAINT_SCOPES),
    check('constraints_session_check', sql`(scope = 'session') = (session_id is not null)`),
    sameWs('constraints_session_fk', t.workspaceId, t.sessionId, aiSessions),
    sameWs('constraints_source_fk', t.workspaceId, t.sourceSessionId, aiSessions),
  ],
  { audit: false, ownerColumn: 'owner_user_id' },
);

/** 只有本人的记忆，别人读不到；全队共用的在 shared_lessons */
export const memoryItems = workspaceTable(
  'memory_items',
  {
    ownerUserId: uuid()
      .notNull()
      .references(() => users.id),
    /** 说的是哪个项目的事 */
    projectId: uuid(),
    /** suggested：说的是项目或团队的事，等本人点头给全队用 */
    share: text().notNull().default('private'),
    /** 已经提给全队的那一条：等点头时不再问，生效后本人这条就删掉（functions.sql app_memory_shared） */
    lessonId: uuid(),
    text: text().notNull(),
    sourceSessionId: uuid(),
    sourceEntryId: big(),
    sourceTrust: text().notNull(),
    status: text().notNull().default('active'),
    version: integer().notNull().default(1),
  },
  (t) => [
    enumCheck('memory_items_share_check', 'share', AI_MEMORY_SHARES),
    enumCheck('memory_items_source_trust_check', 'source_trust', AI_TRUST),
    enumCheck('memory_items_status_check', 'status', AI_MEMORY_STATUSES),
    sameWs('memory_items_source_fk', t.workspaceId, t.sourceSessionId, aiSessions),
    sameWs('memory_items_project_fk', t.workspaceId, t.projectId, projects),
    sameWs('memory_items_lesson_fk', t.workspaceId, t.lessonId, sharedLessons),
    index('memory_items_lesson_idx').on(t.lessonId),
  ],
  { audit: false, ownerColumn: 'owner_user_id', mixedProject: true, definerAccess: true },
);

/**
 * 主对话里 AI 问的一句（§16.20.1 第 20、27、41 条）最近一次是谁怎么答的，管多久以后再问。只记答案，不记问了什么；
 * topic：告诉全队按人（用户编号），整理成 Skill 按项目，两个仓库放在一起按这一对
 */
export const aiOfferAnswers = workspaceTable(
  'ai_offer_answers',
  {
    kind: text().notNull(),
    topic: text().notNull(),
    answeredBy: uuid()
      .notNull()
      .references(() => users.id),
    yes: boolean().notNull(),
    answeredAt: ts().notNull(),
  },
  (t) => [
    unique('ai_offer_answers_key').on(t.workspaceId, t.kind, t.topic),
    enumCheck('ai_offer_answers_kind_check', 'kind', AI_OFFER_KINDS),
  ],
  { audit: false },
);

/**
 * 交给项目（docs/10 §17.16 第 11、12 条）：人在一段对话里说的哪句话，原样交到了本人在哪个项目里的对话。同一句话交给
 * 同一个项目只有一条。
 */
export const aiHandoffs = workspaceTable(
  'ai_handoffs',
  {
    fromSessionId: uuid().notNull(),
    /** 交过去的最后一句，在原来那段对话的记录里是哪一条 */
    fromEntryId: big().notNull(),
    toSessionId: uuid().notNull(),
    /** AI 加的一句：说的是其中哪一件 */
    about: text(),
  },
  (t) => [
    sameWs('ai_handoffs_from_fk', t.workspaceId, t.fromSessionId, aiSessions),
    sameWs('ai_handoffs_to_fk', t.workspaceId, t.toSessionId, aiSessions),
    unique('ai_handoffs_key').on(t.fromSessionId, t.fromEntryId, t.toSessionId),
    index('ai_handoffs_to_idx').on(t.workspaceId, t.toSessionId),
  ],
  { audit: false, within: { table: 'ai_sessions', column: 'from_session_id' } },
);

/**
 * 从对话里开的事（docs/10 §17.13）：哪段对话开的、上次看到它怎么样。和开那件事在同一个事务里记；cc-sys 定时比一比，
 * 变了就往那段对话投一条。`mark` 是第几轮，状态一样、轮次变了也算变了。
 */
export const aiOpenedItems = workspaceTable(
  'ai_opened_items',
  {
    sessionId: uuid().notNull(),
    refType: text().notNull(),
    refId: uuid().notNull(),
    state: text().notNull().default('working'),
    mark: integer().notNull().default(0),
    /** 停下来时停在哪一句上：哪个任务、人给它说过几次话；同一轮里问第二句、换一个子任务问，都要再说一次 */
    about: text(),
    reportedAt: ts(),
    /** 不用再看了：完了、不做了、看不到了、太久没动静 */
    closedAt: ts(),
    /** 因为哪句交过来的话开的；开它的那段对话照样细说，交过来的那段只写一行 */
    handoffId: uuid(),
  },
  (t) => [
    enumCheck('ai_opened_items_ref_type_check', 'ref_type', AI_OPENED_KINDS),
    enumCheck('ai_opened_items_state_check', 'state', AI_OPENED_STATES),
    sameWs('ai_opened_items_session_fk', t.workspaceId, t.sessionId, aiSessions),
    sameWs('ai_opened_items_handoff_fk', t.workspaceId, t.handoffId, aiHandoffs),
    index('ai_opened_items_handoff_idx')
      .on(t.workspaceId, t.handoffId)
      .where(sql`handoff_id is not null`),
    unique('ai_opened_items_key').on(t.workspaceId, t.sessionId, t.refType, t.refId),
    index('ai_opened_items_open_idx')
      .on(t.workspaceId, t.sessionId)
      .where(sql`closed_at is null`),
  ],
  { audit: false, definerAccess: true, within: ofSession },
);

/**
 * 一段对话登记的等待（docs/10 §17.13 第 17 条）：几件事都到了、或者到了时间，再回来接着做。到没到由 cc-sys 现算，
 * 和自动回报同一遍看（opened-item-service.ts）
 */
export const commitments = workspaceTable(
  'commitments',
  {
    sessionId: uuid().notNull(),
    kind: text().notNull(),
    /** items：{ refs, until }；time：{ at } */
    target: jsonb().notNull(),
    /** 等到了做什么，照人的原话 */
    next: text().notNull(),
    /** 照哪句话登记的；认不出是哪句的为空 */
    saidEntryId: big(),
    dueAt: ts().notNull(),
    status: text().notNull().default('waiting'),
    endedAt: ts(),
  },
  (t) => [
    enumCheck('commitments_kind_check', 'kind', AI_COMMITMENT_KINDS),
    enumCheck('commitments_status_check', 'status', AI_COMMITMENT_STATUSES),
    check('commitments_ended_check', sql`(status = 'waiting') = (ended_at is null)`),
    sameWs('commitments_session_fk', t.workspaceId, t.sessionId, aiSessions),
    index('commitments_waiting_idx')
      .on(t.workspaceId, t.sessionId)
      .where(sql`status = 'waiting'`),
  ],
  { audit: false, definerAccess: true, within: ofSession },
);

// ---------- 「动态」收件箱与主动检查（AC7d，06 §16.2 D13） ----------

/**
 * 主动检查的设置（按个人隔离）：查哪几项、超时阈值和上次检查的摘要。开没开、多久一次、停的原因、未看次数都在它那条
 * 定时（schedules.kind = proactive）上，不在这里另记一份。
 */
export const aiProactiveConfigs = workspaceTable(
  'ai_proactive_configs',
  {
    userId: uuid()
      .notNull()
      .references(() => users.id),
    scheduleId: uuid().notNull(),
    checks: text()
      .array()
      .notNull()
      .default(sql`'{stale_reviews,stuck_tasks,pending_releases}'::text[]`),
    staleHours: integer().notNull().default(24),
    lastCheckedAt: ts(),
    lastSummary: jsonb(),
    manualCheckedAt: ts(),
  },
  (t) => [
    uniqueIndex('ai_proactive_configs_user_key')
      .on(t.workspaceId, t.userId)
      .where(sql`deleted_at is null`),
    sameWs('ai_proactive_configs_schedule_fk', t.workspaceId, t.scheduleId, schedules),
    check('ai_proactive_configs_stale_hours_check', sql`stale_hours in (4, 12, 24, 48)`),
  ],
  { audit: false, ownerColumn: 'user_id' },
);

/** 「动态」收件箱条目（按个人隔离）：主动检查发现 + 定时结果，不进主对话上下文 */
export const aiFeedItems = workspaceTable(
  'ai_feed_items',
  {
    userId: uuid()
      .notNull()
      .references(() => users.id),
    kind: text().notNull(),
    sourceKey: text().notNull(),
    scheduleId: uuid(),
    scheduleFireId: uuid(),
    title: text().notNull(),
    summary: text().notNull().default(''),
    tone: text().notNull().default('normal'),
    /** §16.19 card 场合的界面 JSON */
    card: jsonb(),
    /** 定时出卡时照哪份 Skill 出的（{ name, version }） */
    skill: jsonb(),
    /** 主动检查：这条报了哪些发现（每项检查一个指纹），24 小时内同样的不再报、暂时忽略按它静音 */
    findingDigests: text().array(),
    readAt: ts(),
    dismissedUntil: ts(),
  },
  (t) => [
    enumCheck('ai_feed_items_kind_check', 'kind', AI_FEED_KINDS),
    enumCheck('ai_feed_items_tone_check', 'tone', AI_FEED_TONES),
    sameWs('ai_feed_items_schedule_fk', t.workspaceId, t.scheduleId, schedules),
    sameWs('ai_feed_items_fire_fk', t.workspaceId, t.scheduleFireId, scheduleFires),
    uniqueIndex('ai_feed_items_fire_key')
      .on(t.workspaceId, t.scheduleFireId)
      .where(sql`schedule_fire_id is not null and deleted_at is null`),
    index('ai_feed_items_user_created_idx').on(t.workspaceId, t.userId, t.createdAt),
  ],
  { audit: false, ownerColumn: 'user_id' },
);
