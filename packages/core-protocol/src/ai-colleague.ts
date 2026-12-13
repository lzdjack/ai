// AI 同事底座的状态与取值（docs/06 §16.3～§16.6）：表的 CHECK 约束、worker、客户端都只认这里的列表。

/** ai_agent_profiles.kind：个人同事一人一个，团队同事每空间一个（§16.18） */
export const AI_AGENT_KINDS = ['personal', 'team'] as const;
export const AI_AGENT_STATUSES = ['active', 'disabled'] as const;

export const AI_SESSION_KINDS = [
  'main',
  'topic',
  'task',
  'routine_run',
  'scratch',
  'triage',
] as const;
export type AiSessionKind = (typeof AI_SESSION_KINDS)[number];
export const AI_SESSION_STATUSES = ['active', 'archived'] as const;

export const AI_TRUST = ['trusted', 'untrusted'] as const;

/** 二期加 IM、邮件（§16.15） */
export const AI_INBOX_CHANNELS = ['app'] as const;
export const AI_INBOX_KINDS = ['message', 'steer', 'stop', 'answer', 'withdraw'] as const;
export type AiInboxKind = (typeof AI_INBOX_KINDS)[number];
export const AI_INBOX_STATUSES = [
  'queued',
  'consumed',
  'withdrawn',
  'rejected',
  'converted',
] as const;

/** §16.6 的四类；「正式动作」不在 AI 工具表里 */
export const AI_EFFECT_CLASSES = ['read', 'idempotent', 'irreversible', 'formal_request'] as const;
export type AiEffectClass = (typeof AI_EFFECT_CLASSES)[number];
/**
 * 出口认领的状态：claimed 已放行、还没回报；in_doubt 放行后会话换了手，是否执行完不确定。
 */
export const AI_OUTLET_CLAIM_STATUSES = ['claimed', 'succeeded', 'failed', 'in_doubt'] as const;
/** 出口认领的答复，claimed 以外都不许执行 */
export const AI_OUTLET_ANSWERS = [
  'claimed',
  'lease_lost',
  'already_claimed',
  'call_changed',
  'approval_invalid',
] as const;
export type AiOutletAnswer = (typeof AI_OUTLET_ANSWERS)[number];

export const AI_APPROVAL_ORIGINS = ['foreground', 'background'] as const;
export const AI_APPROVAL_STATUSES = ['pending', 'approved', 'denied', 'expired', 'voided'] as const;
export const AI_APPROVAL_VIA = ['pc', 'mobile', 'auto_review', 'rule'] as const;

export const AI_ENV_KINDS = ['personal', 'task', 'verify', 'scratch', 'device'] as const;
export const AI_ENV_HOLDER_KINDS = ['session', 'check', 'human_takeover'] as const;

export const AI_WORK_ITEM_KINDS = ['requirement', 'bug', 'none'] as const;
export const AI_TASK_KINDS = ['code', 'research'] as const;
/** 单一写者只看 active 的任务（§16.3 ai_tasks） */
export const AI_TASK_STATUSES = ['active', 'done', 'failed', 'cancelled'] as const;

export const ACCEPTANCE_CHECK_KINDS = ['repro', 'acceptance'] as const;
export const ACCEPTANCE_CHECK_AUTHORS = ['human', 'blind_session'] as const;
export const GATE_RESULTS = ['pass', 'fail', 'needs_human'] as const;
export const GATE_LEVELS = ['L0', 'L1', 'L2'] as const;

export const USER_CHANGE_KINDS = [
  'session_created',
  'session_deleted',
  'inbox_item',
  'card_count',
  'task_updated',
] as const;

export const AI_SCHEDULE_STATUSES = ['active', 'paused'] as const;
export const AI_CONSTRAINT_SCOPES = ['session', 'user'] as const;
export const AI_MEMORY_SCOPES = ['user', 'space'] as const;
export const AI_MEMORY_STATUSES = ['active', 'pending_confirm', 'deleted'] as const;
export const AI_COMMITMENT_KINDS = ['watch', 'timer'] as const;
