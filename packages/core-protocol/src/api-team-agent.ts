// 团队同事与收单分诊契约（docs/06 §16.18.2～.4、§16.18.9、§16.18.11）：
// 团队同事设置（缺字段补默认值、越界值拒收、问法清理禁链接）、统计、分诊规则、项目「没负责人的单」策略。
import { plain, UiSpec } from '@cloudcraft/ui-spec';
import { Type, type Static } from 'typebox';
import { Value } from 'typebox/value';
import { Nullable } from './schema-kit.ts';
import { COMMENT_ERRORS } from './slots.ts';

const closed = { additionalProperties: false } as const;
const Uuid = Type.String({ format: 'uuid' });

// ---------- 枚举与上限 ----------

export const TRIAGE_TRIGGERS = ['created', 'retriage', 'reply'] as const;
export type TriageTrigger = (typeof TRIAGE_TRIGGERS)[number];

export const TRIAGE_STATUSES = ['queued', 'running', 'done', 'failed', 'skipped'] as const;
export type TriageStatus = (typeof TRIAGE_STATUSES)[number];

export const TRIAGE_ERROR_CODES = [
  'model_unavailable',
  'timeout',
  'invalid_output',
  'over_limit',
  'internal',
] as const;
export type TriageErrorCode = (typeof TRIAGE_ERROR_CODES)[number];

export const TRIAGE_FIELD_KEYS = ['project', 'kind', 'severity', 'assignee', 'labels'] as const;
export type TriageFieldKey = (typeof TRIAGE_FIELD_KEYS)[number];

export const TRIAGE_DECISION_ACTIONS = ['applied_auto', 'adopted', 'changed', 'undone'] as const;
export type TriageDecisionAction = (typeof TRIAGE_DECISION_ACTIONS)[number];

export const TRIAGE_APPLY_MODES = ['auto', 'suggest'] as const;
export type TriageApplyMode = (typeof TRIAGE_APPLY_MODES)[number];

export const TRIAGE_CONFIDENCES = ['high', 'medium', 'low'] as const;
export type TriageConfidence = (typeof TRIAGE_CONFIDENCES)[number];

export const TRIAGE_ASK_MODES = ['auto', 'confirm', 'off'] as const;
export type TriageAskMode = (typeof TRIAGE_ASK_MODES)[number];

export const INFO_REQUEST_KEYS = [
  'repro_steps',
  'account',
  'environment',
  'expected',
  'frequency',
  'screenshot',
  'error_text',
] as const;
export type InfoRequestKey = (typeof INFO_REQUEST_KEYS)[number];

export const INFO_REQUEST_CHANNELS = ['source_comment', 'in_app'] as const;
export type InfoRequestChannel = (typeof INFO_REQUEST_CHANNELS)[number];

export const INFO_REQUEST_STATUSES = [
  'pending_confirm',
  'sent',
  'failed',
  'answered',
  'unsupported',
  'cancelled',
] as const;
export type InfoRequestStatus = (typeof INFO_REQUEST_STATUSES)[number];

export const TRIAGE_RULE_STATUSES = ['pending', 'active', 'rejected', 'disabled'] as const;
export type TriageRuleStatus = (typeof TRIAGE_RULE_STATUSES)[number];

/** 没负责人时：自动算给最像的人（默认）、等人认领、交给兜底的人（§16.20.1 U5） */
export const PROJECT_NO_OWNER_POLICIES = ['auto', 'wait', 'fallback'] as const;
export type ProjectNoOwnerPolicy = (typeof PROJECT_NO_OWNER_POLICIES)[number];

export const TRIAGE_RULE_ACTIVE_MAX = 30;
export const TRIAGE_RULE_PENDING_PER_USER_MAX = 5;
export const TRIAGE_RULE_TEXT_MAX = 200;
export const TRIAGE_LABELS_MAX = 20;
export const TRIAGE_LABEL_LEN_MAX = 12;
export const TRIAGE_ASK_WORDING_MAX = 60;

// ---------- 团队同事设置（06 §16.18.3） ----------

const ApplyMode = Type.Enum(TRIAGE_APPLY_MODES);

export const TeamAgentAskKeySetting = Type.Object(
  {
    on: Type.Boolean(),
    wording: Nullable(Type.String({ minLength: 1, maxLength: TRIAGE_ASK_WORDING_MAX })),
  },
  closed,
);
export type TeamAgentAskKeySetting = Static<typeof TeamAgentAskKeySetting>;

export const TeamAgentSkillRef = Type.Object(
  {
    id: Type.String({ minLength: 1, maxLength: 100 }),
    version: Type.Integer({ minimum: 1 }),
  },
  closed,
);
export type TeamAgentSkillRef = Static<typeof TeamAgentSkillRef>;

export const TeamAgentApply = Type.Object(
  {
    labels: ApplyMode,
    kind: ApplyMode,
    severity: ApplyMode,
    project: ApplyMode,
    assignee: ApplyMode,
  },
  closed,
);
export type TeamAgentApply = Static<typeof TeamAgentApply>;

export const TeamAgentAskKeys = Type.Object(
  {
    repro_steps: TeamAgentAskKeySetting,
    account: TeamAgentAskKeySetting,
    environment: TeamAgentAskKeySetting,
    expected: TeamAgentAskKeySetting,
    frequency: TeamAgentAskKeySetting,
    screenshot: TeamAgentAskKeySetting,
    error_text: TeamAgentAskKeySetting,
  },
  closed,
);
export type TeamAgentAskKeys = Static<typeof TeamAgentAskKeys>;

export const TeamAgentAsk = Type.Object(
  {
    mode: Type.Enum(TRIAGE_ASK_MODES),
    max_per_ticket: Type.Integer({ minimum: 1, maximum: 3 }),
    keys: TeamAgentAskKeys,
  },
  closed,
);
export type TeamAgentAsk = Static<typeof TeamAgentAsk>;

/** ai_agent_profiles.settings（团队同事那一行的设置；读写都过它，缺的字段补默认值） */
export const TeamAgentSettings = Type.Object(
  {
    enabled: Type.Boolean(),
    name: Nullable(Type.String({ minLength: 1, maxLength: 40 })),
    avatar: Nullable(Type.String({ minLength: 1, maxLength: 500 })),
    apply: TeamAgentApply,
    wait_before_fix_min: Type.Integer({ minimum: 0, maximum: 10 }),
    hourly_limit: Type.Integer({ minimum: 1, maximum: 500 }),
    model: Nullable(Type.String({ minLength: 1, maxLength: 200 })),
    skill: Nullable(TeamAgentSkillRef),
    labels: Type.Array(Type.String({ minLength: 1, maxLength: TRIAGE_LABEL_LEN_MAX }), {
      maxItems: TRIAGE_LABELS_MAX,
    }),
    ask: TeamAgentAsk,
  },
  closed,
);
export type TeamAgentSettings = Static<typeof TeamAgentSettings>;

/** 默认标签的 i18n 词条键（06 §16.18.3）；服务端从 i18n/zh-CN.json 读取具体文案 */
export const DEFAULT_TRIAGE_LABEL_KEYS = [
  'triage.label.default.frontend',
  'triage.label.default.backend',
  'triage.label.default.data_refresh',
  'triage.label.default.permission',
  'triage.label.default.performance',
  'triage.label.default.experience',
] as const;

export function defaultTeamAgentSettings(labels: readonly string[] = []): TeamAgentSettings {
  return {
    enabled: true,
    name: null,
    avatar: null,
    apply: {
      labels: 'auto',
      kind: 'suggest',
      severity: 'suggest',
      project: 'suggest',
      assignee: 'suggest',
    },
    wait_before_fix_min: 0,
    hourly_limit: 60,
    model: null,
    skill: null,
    labels: [...labels],
    ask: {
      mode: 'auto',
      max_per_ticket: 2,
      keys: {
        repro_steps: { on: true, wording: null },
        account: { on: true, wording: null },
        environment: { on: true, wording: null },
        expected: { on: true, wording: null },
        frequency: { on: true, wording: null },
        screenshot: { on: true, wording: null },
        error_text: { on: false, wording: null },
      },
    },
  };
}

export const DEFAULT_TEAM_AGENT_SETTINGS: TeamAgentSettings = defaultTeamAgentSettings();

const LINK_RE =
  /(?:https?:\/\/|ftp:\/\/|mailto:|javascript:|www\.[^\s]+|\[[^\]]*\]\([^)]+\)|<a\b)/i;

/** 问法里不允许出现链接（06 §16.18.3） */
export function containsLink(text: string): boolean {
  return LINK_RE.test(text);
}

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

const TOP_KEYS = new Set<string>([
  'enabled',
  'name',
  'avatar',
  'apply',
  'wait_before_fix_min',
  'hourly_limit',
  'model',
  'skill',
  'labels',
  'ask',
]);
const APPLY_KEYS = new Set<string>(TRIAGE_FIELD_KEYS);
const ASK_TOP_KEYS = new Set<string>(['mode', 'max_per_ticket', 'keys']);
const ASK_ITEM_KEYS = new Set<string>(INFO_REQUEST_KEYS);
const ASK_ENTRY_KEYS = new Set<string>(['on', 'wording']);
const SKILL_KEYS = new Set<string>(['id', 'version']);

function checkKnownKeys(
  obj: Record<string, unknown>,
  allowed: ReadonlySet<string>,
  prefix: string,
  errors: string[],
) {
  for (const k of Object.keys(obj))
    if (!allowed.has(k)) errors.push(`${prefix ? `${prefix}.` : ''}${k}: unknown field`);
}

function cleanNullableText(
  v: unknown,
  path: string,
  maxLen: number,
  sanitize: boolean,
  errors: string[],
): string | null {
  if (v === null) return null;
  if (typeof v !== 'string') {
    errors.push(`${path}: must be a string or null`);
    return null;
  }
  const s = sanitize ? plain(v) : v.trim();
  if (!s) return null;
  if (s.length > maxLen) {
    errors.push(`${path}: at most ${maxLen} characters`);
    return null;
  }
  return s;
}

export type ParseTeamAgentSettingsResult =
  { ok: true; value: TeamAgentSettings } | { ok: false; errors: string[] };

/**
 * 合并并校验团队同事设置：缺失字段用 base（默认 DEFAULT_TEAM_AGENT_SETTINGS）补齐，越界值、
 * 未知字段、非法类型、问法里的链接一律拒收；文字字段按 §16.19 第 4 条清理。
 */
export function parseTeamAgentSettings(
  raw: unknown,
  base: TeamAgentSettings = DEFAULT_TEAM_AGENT_SETTINGS,
): ParseTeamAgentSettingsResult {
  if (!isRecord(raw)) return { ok: false, errors: ['settings: must be an object'] };
  const errors: string[] = [];
  checkKnownKeys(raw, TOP_KEYS, '', errors);

  const next = structuredClone(base);

  if (raw.enabled !== undefined) {
    if (typeof raw.enabled !== 'boolean') errors.push('enabled: must be a boolean');
    else next.enabled = raw.enabled;
  }
  if (raw.name !== undefined) {
    next.name = cleanNullableText(raw.name, 'name', 40, true, errors);
  }
  if (raw.avatar !== undefined) {
    next.avatar = cleanNullableText(raw.avatar, 'avatar', 500, false, errors);
  }
  if (raw.wait_before_fix_min !== undefined) {
    if (
      typeof raw.wait_before_fix_min !== 'number' ||
      !Number.isInteger(raw.wait_before_fix_min) ||
      raw.wait_before_fix_min < 0 ||
      raw.wait_before_fix_min > 10
    )
      errors.push('wait_before_fix_min: must be an integer between 0 and 10');
    else next.wait_before_fix_min = raw.wait_before_fix_min;
  }
  if (raw.hourly_limit !== undefined) {
    if (
      typeof raw.hourly_limit !== 'number' ||
      !Number.isInteger(raw.hourly_limit) ||
      raw.hourly_limit < 1 ||
      raw.hourly_limit > 500
    )
      errors.push('hourly_limit: must be an integer between 1 and 500');
    else next.hourly_limit = raw.hourly_limit;
  }
  if (raw.model !== undefined) {
    next.model = cleanNullableText(raw.model, 'model', 200, false, errors);
  }
  if (raw.skill !== undefined) {
    if (raw.skill === null) {
      next.skill = null;
    } else if (!isRecord(raw.skill)) {
      errors.push('skill: must be an object or null');
    } else {
      checkKnownKeys(raw.skill, SKILL_KEYS, 'skill', errors);
      const id = typeof raw.skill.id === 'string' ? raw.skill.id.trim() : '';
      const version = raw.skill.version;
      if (!id || id.length > 100) errors.push('skill.id: must be a non-empty string');
      if (typeof version !== 'number' || !Number.isInteger(version) || version < 1)
        errors.push('skill.version: must be an integer >= 1');
      if (id && typeof version === 'number' && Number.isInteger(version) && version >= 1)
        next.skill = { id, version };
    }
  }
  if (raw.labels !== undefined) {
    if (!Array.isArray(raw.labels)) {
      errors.push('labels: must be an array');
    } else if (raw.labels.length > TRIAGE_LABELS_MAX) {
      errors.push(`labels: at most ${TRIAGE_LABELS_MAX} items`);
    } else {
      const cleaned: string[] = [];
      const seen = new Set<string>();
      raw.labels.forEach((item, i) => {
        if (typeof item !== 'string') {
          errors.push(`labels.${i}: must be a string`);
          return;
        }
        const s = plain(item);
        if (!s) {
          errors.push(`labels.${i}: must not be empty`);
          return;
        }
        if (s.length > TRIAGE_LABEL_LEN_MAX) {
          errors.push(`labels.${i}: at most ${TRIAGE_LABEL_LEN_MAX} characters`);
          return;
        }
        if (!seen.has(s)) {
          seen.add(s);
          cleaned.push(s);
        }
      });
      next.labels = cleaned;
    }
  }
  if (raw.apply !== undefined) {
    if (!isRecord(raw.apply)) {
      errors.push('apply: must be an object');
    } else {
      checkKnownKeys(raw.apply, APPLY_KEYS, 'apply', errors);
      for (const k of TRIAGE_FIELD_KEYS) {
        const v = raw.apply[k];
        if (v === undefined) continue;
        if (typeof v !== 'string' || !(TRIAGE_APPLY_MODES as readonly string[]).includes(v))
          errors.push(`apply.${k}: must be auto or suggest`);
        else next.apply[k] = v as TriageApplyMode;
      }
    }
  }
  if (raw.ask !== undefined) {
    if (!isRecord(raw.ask)) {
      errors.push('ask: must be an object');
    } else {
      checkKnownKeys(raw.ask, ASK_TOP_KEYS, 'ask', errors);
      if (raw.ask.mode !== undefined) {
        if (
          typeof raw.ask.mode !== 'string' ||
          !(TRIAGE_ASK_MODES as readonly string[]).includes(raw.ask.mode)
        )
          errors.push('ask.mode: must be auto, confirm, or off');
        else next.ask.mode = raw.ask.mode as TriageAskMode;
      }
      if (raw.ask.max_per_ticket !== undefined) {
        if (
          typeof raw.ask.max_per_ticket !== 'number' ||
          !Number.isInteger(raw.ask.max_per_ticket) ||
          raw.ask.max_per_ticket < 1 ||
          raw.ask.max_per_ticket > 3
        )
          errors.push('ask.max_per_ticket: must be an integer between 1 and 3');
        else next.ask.max_per_ticket = raw.ask.max_per_ticket;
      }
      if (raw.ask.keys !== undefined) {
        if (!isRecord(raw.ask.keys)) {
          errors.push('ask.keys: must be an object');
        } else {
          checkKnownKeys(raw.ask.keys, ASK_ITEM_KEYS, 'ask.keys', errors);
          for (const k of INFO_REQUEST_KEYS) {
            const entry = raw.ask.keys[k];
            if (entry === undefined) continue;
            if (!isRecord(entry)) {
              errors.push(`ask.keys.${k}: must be an object`);
              continue;
            }
            checkKnownKeys(entry, ASK_ENTRY_KEYS, `ask.keys.${k}`, errors);
            if (entry.on !== undefined) {
              if (typeof entry.on !== 'boolean') errors.push(`ask.keys.${k}.on: must be a boolean`);
              else next.ask.keys[k].on = entry.on;
            }
            if (entry.wording !== undefined) {
              if (entry.wording === null) {
                next.ask.keys[k].wording = null;
              } else if (typeof entry.wording !== 'string') {
                errors.push(`ask.keys.${k}.wording: must be a string or null`);
              } else if (containsLink(entry.wording)) {
                errors.push(`ask.keys.${k}.wording: links are not allowed`);
              } else {
                const rawTrimmed = entry.wording.trim();
                const cleaned = plain(entry.wording);
                if (
                  rawTrimmed.length > TRIAGE_ASK_WORDING_MAX ||
                  cleaned.length > TRIAGE_ASK_WORDING_MAX
                )
                  errors.push(
                    `ask.keys.${k}.wording: at most ${TRIAGE_ASK_WORDING_MAX} characters`,
                  );
                else if (containsLink(cleaned))
                  errors.push(`ask.keys.${k}.wording: links are not allowed`);
                else next.ask.keys[k].wording = cleaned || null;
              }
            }
          }
        }
      }
    }
  }

  if (errors.length) return { ok: false, errors };
  if (!Value.Check(TeamAgentSettings, next)) {
    for (const e of [...Value.Errors(TeamAgentSettings, next)].slice(0, 8))
      errors.push(`${e.instancePath || '/'}: ${e.message}`);
    return { ok: false, errors };
  }
  return { ok: true, value: next };
}

/** 读库里存的 settings：缺字段自动补默认，空值返回整份默认值 */
export function readTeamAgentSettings(
  raw: unknown,
  base: TeamAgentSettings = DEFAULT_TEAM_AGENT_SETTINGS,
): TeamAgentSettings {
  if (raw === null || raw === undefined) return structuredClone(base);
  const parsed = parseTeamAgentSettings(raw, base);
  return parsed.ok ? parsed.value : structuredClone(base);
}

// ---------- API 契约：团队同事设置与统计 ----------

const PartialAskKeySetting = Type.Object(
  {
    on: Type.Optional(Type.Boolean()),
    wording: Type.Optional(Nullable(Type.String({ maxLength: TRIAGE_ASK_WORDING_MAX }))),
  },
  closed,
);

export const UpdateTeamAgentRequest = Type.Object(
  {
    rev: Type.Optional(Type.Integer({ minimum: 0 })),
    enabled: Type.Optional(Type.Boolean()),
    name: Type.Optional(Nullable(Type.String({ maxLength: 40 }))),
    avatar: Type.Optional(Nullable(Type.String({ maxLength: 500 }))),
    apply: Type.Optional(
      Type.Object(
        {
          labels: Type.Optional(ApplyMode),
          kind: Type.Optional(ApplyMode),
          severity: Type.Optional(ApplyMode),
          project: Type.Optional(ApplyMode),
          assignee: Type.Optional(ApplyMode),
        },
        closed,
      ),
    ),
    wait_before_fix_min: Type.Optional(Type.Integer({ minimum: 0, maximum: 10 })),
    hourly_limit: Type.Optional(Type.Integer({ minimum: 1, maximum: 500 })),
    model: Type.Optional(Nullable(Type.String({ maxLength: 200 }))),
    skill: Type.Optional(Nullable(TeamAgentSkillRef)),
    labels: Type.Optional(
      Type.Array(Type.String({ minLength: 1, maxLength: TRIAGE_LABEL_LEN_MAX }), {
        maxItems: TRIAGE_LABELS_MAX,
      }),
    ),
    ask: Type.Optional(
      Type.Object(
        {
          mode: Type.Optional(Type.Enum(TRIAGE_ASK_MODES)),
          max_per_ticket: Type.Optional(Type.Integer({ minimum: 1, maximum: 3 })),
          keys: Type.Optional(
            Type.Object(
              {
                repro_steps: Type.Optional(PartialAskKeySetting),
                account: Type.Optional(PartialAskKeySetting),
                environment: Type.Optional(PartialAskKeySetting),
                expected: Type.Optional(PartialAskKeySetting),
                frequency: Type.Optional(PartialAskKeySetting),
                screenshot: Type.Optional(PartialAskKeySetting),
                error_text: Type.Optional(PartialAskKeySetting),
              },
              closed,
            ),
          ),
        },
        closed,
      ),
    ),
  },
  { ...closed, minProperties: 1 },
);
export type UpdateTeamAgentRequest = Static<typeof UpdateTeamAgentRequest>;

export const TriageSkillSummary = Type.Object({
  id: Uuid,
  name: Type.String(),
  version: Type.Integer({ minimum: 1 }),
});
export type TriageSkillSummary = Static<typeof TriageSkillSummary>;

export const TeamAgentView = Type.Object({
  id: Uuid,
  rev: Type.Integer({ minimum: 0 }),
  can_manage: Type.Boolean(),
  can_triage: Type.Boolean(),
  settings: TeamAgentSettings,
  /** 当前实际跟随的分诊 Skill（settings.skill 为 null 时为内置「收单分诊」最新版） */
  resolved_skill: Nullable(TriageSkillSummary),
  updated_at: Type.String(),
});
export type TeamAgentView = Static<typeof TeamAgentView>;

export const TeamAgentStatsQuery = Type.Object(
  { days: Type.Optional(Type.Integer({ minimum: 1, maximum: 90 })) },
  closed,
);
export type TeamAgentStatsQuery = Static<typeof TeamAgentStatsQuery>;

export const TeamAgentRecentItem = Type.Object({
  id: Uuid,
  ticket_id: Uuid,
  ticket_no: Type.String(),
  ticket_title: Type.String(),
  status: Type.Enum(TRIAGE_STATUSES),
  error_code: Nullable(Type.Enum(TRIAGE_ERROR_CODES)),
  created_at: Type.String(),
});
export type TeamAgentRecentItem = Static<typeof TeamAgentRecentItem>;

export const TeamAgentStats = Type.Object({
  days: Type.Integer({ minimum: 1 }),
  triaged: Type.Integer({ minimum: 0 }),
  adopted: Type.Integer({ minimum: 0 }),
  changed: Type.Integer({ minimum: 0 }),
  auto_applied: Type.Integer({ minimum: 0 }),
  asked: Type.Integer({ minimum: 0 }),
  answered: Type.Integer({ minimum: 0 }),
  failed: Type.Integer({ minimum: 0 }),
  rules_pending: Type.Integer({ minimum: 0 }),
  rules_active: Type.Integer({ minimum: 0 }),
  recent: Type.Array(TeamAgentRecentItem),
});
export type TeamAgentStats = Static<typeof TeamAgentStats>;

// ---------- API 契约：分诊规则（06 §16.18.11） ----------

export const TriageRuleQuery = Type.Object(
  { status: Type.Optional(Type.Enum(TRIAGE_RULE_STATUSES)) },
  closed,
);
export type TriageRuleQuery = Static<typeof TriageRuleQuery>;

export const TriageRuleRow = Type.Object({
  id: Uuid,
  text: Type.String(),
  status: Type.Enum(TRIAGE_RULE_STATUSES),
  proposed_by: Uuid,
  proposed_by_name: Nullable(Type.String()),
  from_ticket_id: Nullable(Uuid),
  from_ticket_no: Nullable(Type.String()),
  decided_by: Nullable(Uuid),
  decided_by_name: Nullable(Type.String()),
  decided_at: Nullable(Type.String()),
  reject_reason: Nullable(Type.String()),
  used_count: Type.Integer({ minimum: 0 }),
  created_at: Type.String(),
  updated_at: Type.String(),
  rev: Type.Integer({ minimum: 0 }),
});
export type TriageRuleRow = Static<typeof TriageRuleRow>;

export const TriageRuleList = Type.Object({
  items: Type.Array(TriageRuleRow),
  active_count: Type.Integer({ minimum: 0 }),
  active_limit: Type.Integer({ minimum: 1 }),
  my_pending_count: Type.Integer({ minimum: 0 }),
  pending_limit: Type.Integer({ minimum: 1 }),
  next_cursor: Nullable(Type.String()),
  has_more: Type.Boolean(),
});
export type TriageRuleList = Static<typeof TriageRuleList>;

export const CreateTriageRuleRequest = Type.Object(
  {
    text: Type.String({ minLength: 1, maxLength: TRIAGE_RULE_TEXT_MAX }),
    from_ticket_id: Type.Optional(Nullable(Uuid)),
  },
  closed,
);
export type CreateTriageRuleRequest = Static<typeof CreateTriageRuleRequest>;

export const UpdateTriageRuleRequest = Type.Object(
  {
    text: Type.String({ minLength: 1, maxLength: TRIAGE_RULE_TEXT_MAX }),
    rev: Type.Optional(Type.Integer({ minimum: 0 })),
  },
  closed,
);
export type UpdateTriageRuleRequest = Static<typeof UpdateTriageRuleRequest>;

export const RejectTriageRuleRequest = Type.Object(
  { reason: Type.Optional(Nullable(Type.String({ maxLength: 200 }))) },
  closed,
);
export type RejectTriageRuleRequest = Static<typeof RejectTriageRuleRequest>;

// ---------- API 契约：项目「没负责人的单」（06 §16.18.3、§16.18.9） ----------

export const ProjectNoOwnerPolicyView = Type.Object({
  rev: Type.Integer({ minimum: 0 }),
  policy: Type.Enum(PROJECT_NO_OWNER_POLICIES),
  fallback_owner_user_id: Nullable(Uuid),
  fallback_owner_name: Nullable(Type.String()),
  can_manage: Type.Boolean(),
});
export type ProjectNoOwnerPolicyView = Static<typeof ProjectNoOwnerPolicyView>;

export const SaveProjectNoOwnerPolicyRequest = Type.Object(
  {
    policy: Type.Enum(PROJECT_NO_OWNER_POLICIES),
    fallback_owner_user_id: Type.Optional(Nullable(Uuid)),
    rev: Type.Optional(Type.Integer({ minimum: 0 })),
  },
  closed,
);
export type SaveProjectNoOwnerPolicyRequest = Static<typeof SaveProjectNoOwnerPolicyRequest>;

// ---------- API 契约：工单分诊与采纳 / 改 / 撤销 / 重新分诊（06 §16.18.6、§16.18.7） ----------

export const TRIAGE_NOTE_MAX = 200;

export const RetriageRequest = Type.Object(
  {
    note: Type.Optional(Nullable(Type.String({ maxLength: TRIAGE_NOTE_MAX }))),
  },
  closed,
);
export type RetriageRequest = Static<typeof RetriageRequest>;

export const TriageFieldValue = Type.Union([
  Type.String({ minLength: 1, maxLength: 120 }),
  Type.Array(Type.String({ minLength: 1, maxLength: TRIAGE_LABEL_LEN_MAX }), { maxItems: 3 }),
]);
export type TriageFieldValue = Static<typeof TriageFieldValue>;

export const ChangeTriageFieldRequest = Type.Object(
  {
    value: TriageFieldValue,
  },
  closed,
);
export type ChangeTriageFieldRequest = Static<typeof ChangeTriageFieldRequest>;

export const TriageDecisionView = Type.Object({
  id: Uuid,
  key: Type.Enum(TRIAGE_FIELD_KEYS),
  action: Type.Enum(TRIAGE_DECISION_ACTIONS),
  value: Type.Unknown(),
  previous: Type.Unknown(),
  by_user: Nullable(Uuid),
  by_user_name: Nullable(Type.String()),
  created_at: Type.String(),
});
export type TriageDecisionView = Static<typeof TriageDecisionView>;

export const TriageSuggestionView = Type.Object({
  key: Type.Enum(TRIAGE_FIELD_KEYS),
  value: TriageFieldValue,
  display_value: Type.Union([Type.String(), Type.Array(Type.String())]),
  current_value: Type.Union([Type.String(), Type.Array(Type.String()), Type.Null()]),
  current_display: Type.Union([Type.String(), Type.Array(Type.String()), Type.Null()]),
  reason: Type.String(),
  quote: Nullable(Type.String()),
  confidence: Type.Enum(TRIAGE_CONFIDENCES),
  rule_id: Nullable(Uuid),
  rule_text: Nullable(Type.String()),
  same_as_current: Type.Boolean(),
  decision: Nullable(TriageDecisionView),
});
export type TriageSuggestionView = Static<typeof TriageSuggestionView>;

export const INFO_REQUEST_ANSWER_MAX = 500;

export const AnswerInfoRequestRequest = Type.Object(
  {
    answers: Type.Record(
      Type.String({ minLength: 1, maxLength: 40 }),
      Type.Union([Type.String({ maxLength: INFO_REQUEST_ANSWER_MAX }), Type.Boolean()]),
    ),
  },
  closed,
);
export type AnswerInfoRequestRequest = Static<typeof AnswerInfoRequestRequest>;

export const TriageInfoRequestSummary = Type.Object({
  id: Uuid,
  triage_result_id: Uuid,
  keys: Type.Array(Type.Enum(INFO_REQUEST_KEYS)),
  channel: Type.Enum(INFO_REQUEST_CHANNELS),
  status: Type.Enum(INFO_REQUEST_STATUSES),
  body: Type.String(),
  external_comment_id: Nullable(Type.String()),
  error_code: Nullable(Type.Enum(COMMENT_ERRORS)),
  confirmed_by: Nullable(Uuid),
  confirmed_by_name: Nullable(Type.String()),
  sent_at: Nullable(Type.String()),
  answered_at: Nullable(Type.String()),
  answer: Nullable(Type.Record(Type.String(), Type.String())),
  reply_author: Nullable(Type.String()),
  form: Nullable(UiSpec),
  can_answer: Type.Boolean(),
  created_at: Type.String(),
});
export type TriageInfoRequestSummary = Static<typeof TriageInfoRequestSummary>;

export const TriageAssigneeCandidate = Type.Object({
  user_id: Uuid,
  name: Type.String(),
  reason_code: Type.Union([
    Type.Literal('source_identity'),
    Type.Literal('similar_ticket'),
    Type.Literal('project_lead'),
  ]),
  open_tickets: Type.Integer({ minimum: 0 }),
});
export type TriageAssigneeCandidate = Static<typeof TriageAssigneeCandidate>;

export const TriageResultView = Type.Object({
  id: Uuid,
  ticket_id: Uuid,
  run_no: Type.Integer({ minimum: 1 }),
  trigger: Type.Enum(TRIAGE_TRIGGERS),
  status: Type.Enum(TRIAGE_STATUSES),
  requested_by: Nullable(Uuid),
  requested_by_name: Nullable(Type.String()),
  note: Nullable(Type.String()),
  card: Nullable(UiSpec),
  suggestions: Type.Array(TriageSuggestionView),
  missing_keys: Type.Array(Type.Enum(INFO_REQUEST_KEYS)),
  info_requests: Type.Array(TriageInfoRequestSummary),
  skill: Nullable(TriageSkillSummary),
  model: Nullable(Type.String()),
  error_code: Nullable(Type.Enum(TRIAGE_ERROR_CODES)),
  queued_at: Type.String(),
  started_at: Nullable(Type.String()),
  finished_at: Nullable(Type.String()),
});
export type TriageResultView = Static<typeof TriageResultView>;

export const TriageHistoryItem = Type.Object({
  id: Uuid,
  run_no: Type.Integer({ minimum: 1 }),
  trigger: Type.Enum(TRIAGE_TRIGGERS),
  status: Type.Enum(TRIAGE_STATUSES),
  error_code: Nullable(Type.Enum(TRIAGE_ERROR_CODES)),
  queued_at: Type.String(),
  started_at: Nullable(Type.String()),
  finished_at: Nullable(Type.String()),
});
export type TriageHistoryItem = Static<typeof TriageHistoryItem>;

export const TriageQueueInfo = Type.Object({
  position: Type.Integer({ minimum: 1 }),
  estimated_at: Type.String(),
});
export type TriageQueueInfo = Static<typeof TriageQueueInfo>;

export const TicketTriageView = Type.Object({
  latest: Nullable(TriageResultView),
  history: Type.Array(TriageHistoryItem),
  info_requests: Type.Array(TriageInfoRequestSummary),
  queue: Nullable(TriageQueueInfo),
  /** 「改」负责人时的系统候选列表（附理由和手上未结单数，最多 5 人） */
  assignee_candidates: Type.Array(TriageAssigneeCandidate),
  /** 本空间可供挑选的标签池（供「改」标签使用） */
  labels_catalog: Type.Array(Type.String()),
  can_assign: Type.Boolean(),
  can_triage: Type.Boolean(),
  can_change_project: Type.Boolean(),
  team_agent: Type.Object({
    name: Nullable(Type.String()),
    avatar: Nullable(Type.String()),
    enabled: Type.Boolean(),
    wait_before_fix_min: Type.Integer({ minimum: 0 }),
    hourly_limit: Type.Integer({ minimum: 1 }),
    hourly_remaining: Type.Integer({ minimum: 0 }),
  }),
});
export type TicketTriageView = Static<typeof TicketTriageView>;
