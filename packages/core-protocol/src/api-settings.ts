// 设置 → 执行器 / 我的账号 / 全局 AI (docs/01 §10; 06 §2.3, §2.4, §5.4): enrolling and revoking
// executors, checking a stored personal account, what the caller may do in each project, and the
// workspace's AI settings. The model credential is sealed to the model proxy's key before it is
// stored, so neither the API process nor an executor can read it back.
import { Type, type Static } from 'typebox';
import { AI_USAGE_SOURCES } from './ai-colleague.ts';
import { Nullable } from './schema-kit.ts';
import { RunnerSummary } from './api-ops.ts';
import { RunnerComputerSlots } from './runner-transport.ts';

const closed = { additionalProperties: false } as const;

// ---------- executors ----------

export const RUNNER_KINDS = ['bot', 'release'] as const;

export const CreateRunnerRequest = Type.Object(
  {
    name: Type.String({ minLength: 1, maxLength: 60 }),
    role: Type.Enum(RUNNER_KINDS),
    /** 团队修单执行器是否默认勾选「开 AI 同事的电脑」（06 §16.8 AC8c；不填默认 true） */
    computer: Type.Optional(Type.Boolean()),
  },
  closed,
);
export type CreateRunnerRequest = Static<typeof CreateRunnerRequest>;

/**
 * 「使用这台电脑」(M3j): the caller's own executor, built into the desktop client. Only in a personal
 * space; the token goes to the desktop client, which enrolls with it at once.
 */
/**
 * 「使用这台电脑」(M3j): the desktop client registers two personal executors, one per key domain
 * (06 §2.10): the Bot executor and the release executor.
 */
export const CreateThisComputerRequest = Type.Object(
  {
    name: Type.String({ minLength: 1, maxLength: 60 }),
    role: Type.Union([Type.Literal('bot'), Type.Literal('release')]),
  },
  closed,
);
export type CreateThisComputerRequest = Static<typeof CreateThisComputerRequest>;

/** The token is shown once; the server keeps only its hash. */
export const RunnerEnrollment = Type.Object({
  runner: RunnerSummary,
  token: Type.String(),
  expires_at: Type.String({ format: 'date-time' }),
});
export type RunnerEnrollment = Static<typeof RunnerEnrollment>;

export const RenameRunnerRequest = Type.Object(
  { name: Type.String({ minLength: 1, maxLength: 60 }), rev: Type.Integer() },
  closed,
);
export type RenameRunnerRequest = Static<typeof RenameRunnerRequest>;

/** 设置 → 执行器：开关团队执行器的「开电脑」角色，并可选自定义个人电脑 / 任务工作区并发上限（AC8c） */
export const UpdateRunnerComputersRequest = Type.Object(
  {
    enabled: Type.Boolean(),
    /** 不传保留原值；传 null 恢复按执行器机器内存计算的默认值 */
    slots: Type.Optional(Type.Union([RunnerComputerSlots, Type.Null()])),
    rev: Type.Integer(),
  },
  closed,
);
export type UpdateRunnerComputersRequest = Static<typeof UpdateRunnerComputersRequest>;

export const RevokeRunnerRequest = Type.Object({ rev: Type.Integer() }, closed);
export type RevokeRunnerRequest = Static<typeof RevokeRunnerRequest>;

export const RevokeRunnerResult = Type.Object({
  ok: Type.Literal(true),
  /** connectors whose credential this executor was handed at some point: worth replacing */
  exposed: Type.Array(Type.String()),
});
export type RevokeRunnerResult = Static<typeof RevokeRunnerResult>;

/** What an executor did lately, newest first (看最近的步骤). */
export interface RunnerStep {
  id: string;
  ticket_no: string | null;
  ticket_id: string | null;
  title: string;
  status: string;
  started_at: string | null;
  finished_at: string | null;
  error: string | null;
}

// ---------- 我的账号 ----------

export interface PersonalAccountCheck {
  ok: boolean;
  identity: string | null;
  error: string | null;
}

export const CAPABILITIES = [
  'merge_test',
  'merge_main',
  'release_test',
  'release_production',
] as const;
export type Capability = (typeof CAPABILITIES)[number];

/**
 * yes: at any ticket; own: at tickets one is assigned to; reported: at tickets one reported;
 * no_account: allowed, but the own account on the system is missing; no: not allowed;
 * none: the project has no such step (no repository released, no such environment).
 */
export const CAPABILITY_STATES = ['yes', 'own', 'reported', 'no_account', 'no', 'none'] as const;
export type CapabilityState = (typeof CAPABILITY_STATES)[number];

const State = Type.Enum(CAPABILITY_STATES);
export const MyCapabilities = Type.Object({
  items: Type.Array(
    Type.Object({
      project_id: Type.String(),
      project_name: Type.String(),
      // one per CAPABILITIES
      can: Type.Object({
        merge_test: State,
        merge_main: State,
        release_test: State,
        release_production: State,
      } satisfies Record<Capability, typeof State>),
    }),
  ),
});
export type MyCapabilities = Static<typeof MyCapabilities>;

// ---------- 全局 AI ----------

export const MODEL_APIS = ['openai-completions', 'openai-responses', 'anthropic-messages'] as const;

/** 用量上限最多能填多少 token */
export const AI_TOKENS_MAX = 1_000_000_000_000;

/**
 * How far one AI step of a round may go before it stops and is handed to people (06 §5.4). When to stop
 * and ask is written in the shared prompt; the AI then stops through its own tool with a reason.
 */
export const AiLimits = Type.Object(
  {
    /** minutes since the step started */
    timeout_minutes: Type.Integer({ minimum: 5, maximum: 240 }),
    /** answers of the model in one step */
    max_requests: Type.Integer({ minimum: 10, maximum: 1000 }),
    /** how often a step that could not be run is run again before people are asked (06 §5.8) */
    auto_retry: Type.Integer({ minimum: 0, maximum: 3 }),
    /** the model that takes a second look at deliveries (06 §5.7); left out: the server's, '': none */
    review_model: Type.Optional(Type.String({ maxLength: 200 })),
    /** how many days an eval score counts for 按单选模型 and for making a Skill always on (M2f-2) */
    score_days: Type.Optional(Type.Integer({ minimum: 1, maximum: 365 })),
    /** how many minutes without new activity before a task shows 可能卡住 (06 §16.2 D6); only a hint */
    task_stuck_minutes: Type.Optional(Type.Integer({ minimum: 3, maximum: 240 })),
    /** 没人在等的活（修单、定时、分配负责人），这个空间同时最多做几个（docs/10 §12.8） */
    at_once: Type.Optional(Type.Integer({ minimum: 1, maximum: 100 })),
    /** 用量上限（docs/10 §12.5），按 token 数，新读的加写出来的；0 是不设 */
    month_tokens: Type.Optional(Type.Integer({ minimum: 0, maximum: AI_TOKENS_MAX })),
    person_day_tokens: Type.Optional(Type.Integer({ minimum: 0, maximum: AI_TOKENS_MAX })),
    /** 插件请插件做事，一件事最多转几手（docs/10 §7.5）；不能不限 */
    max_hops: Type.Optional(Type.Integer({ minimum: 1, maximum: 10 })),
  },
  closed,
);
export type AiLimits = Static<typeof AiLimits>;

/** What a workspace that changed nothing runs with (06 §5.4). */
export const AI_LIMIT_DEFAULTS: AiLimits = {
  timeout_minutes: 60,
  max_requests: 200,
  auto_retry: 1,
  score_days: 30,
  task_stuck_minutes: 10,
  at_once: 10,
  month_tokens: 0,
  person_day_tokens: 0,
  max_hops: 3,
};

const UsedTokens = { today: Type.Integer(), month: Type.Integer() };

/** 设置 → 全局 AI「AI 用量」（docs/10 §12.5），只有管理员能看。除了 `cache_read` 都是新读的加写出来的 */
export const AiUsageView = Type.Object({
  month: Type.Object({
    input: Type.Integer(),
    output: Type.Integer(),
    /** 读过再用的，不算进上限 */
    cache_read: Type.Integer(),
  }),
  /** 最近 30 天，旧的在前，没用过的日子是 0；日期照空间的时区 */
  days: Type.Array(Type.Object({ day: Type.String(), tokens: Type.Integer() })),
  /** 这个月用过的人，用得多的在前；`name` 为空是团队同事替全队做的 */
  people: Type.Array(Type.Object({ name: Nullable(Type.String()), ...UsedTokens })),
  sources: Type.Array(Type.Object({ source: Type.Enum(AI_USAGE_SOURCES), ...UsedTokens })),
});
export type AiUsageView = Static<typeof AiUsageView>;

export const UpdateAiSettingsRequest = Type.Object(
  {
    /** 0: no row yet */
    rev: Type.Integer({ minimum: 0 }),
    prompt: Type.Optional(Type.String({ maxLength: 4000 })),
    browser_repro: Type.Optional(Type.Boolean()),
    /** 从打回里自己学（06 §16.20.1 第 26 条） */
    learn_from_feedback: Type.Optional(Type.Boolean()),
    /** 同一个问题合到一起修（06 §16.22 第 34 条） */
    join_same: Type.Optional(Type.Boolean()),
    /** 快的模型（docs/10 §12.3）：和主力模型同一个网关里的另一个；空的是不用 */
    fast_model: Type.Optional(Type.String({ maxLength: 200 })),
    limits: Type.Optional(AiLimits),
  },
  closed,
);
export type UpdateAiSettingsRequest = Static<typeof UpdateAiSettingsRequest>;

export const SetAiGatewayRequest = Type.Object(
  {
    rev: Type.Integer({ minimum: 0 }),
    /** null: back to the model this server was set up with */
    gateway: Type.Union([
      Type.Null(),
      Type.Object(
        {
          api: Type.Enum(MODEL_APIS),
          base_url: Type.String({ pattern: '^https?://', maxLength: 500 }),
          model: Type.String({ minLength: 1, maxLength: 200 }),
          /** left out keeps the stored one; needed again when the protocol or address changes */
          api_key: Type.Optional(Type.String({ minLength: 1, maxLength: 4000 })),
        },
        closed,
      ),
    ]),
  },
  closed,
);
export type SetAiGatewayRequest = Static<typeof SetAiGatewayRequest>;

/** 备用模型（docs/10 §13.5）：主力模型一直不行时换成它 */
export const SetAiBackupRequest = Type.Object(
  {
    rev: Type.Integer({ minimum: 0 }),
    /** null：不要备用模型 */
    backup: Type.Union([
      Type.Null(),
      Type.Object(
        {
          model: Type.String({ minLength: 1, maxLength: 200 }),
          /** 另一家的协议和地址；不写就和主力模型同一家 */
          api: Type.Optional(Type.Enum(MODEL_APIS)),
          base_url: Type.Optional(Type.String({ pattern: '^https?://', maxLength: 500 })),
          /** 不写就用存着的；换了协议或地址要重新填 */
          api_key: Type.Optional(Type.String({ minLength: 1, maxLength: 4000 })),
        },
        closed,
      ),
    ]),
  },
  closed,
);
export type SetAiBackupRequest = Static<typeof SetAiBackupRequest>;

/** 看截图：打开前先让这个模型认一张带数字的小图，认对了才打开 */
export const SetAiVisionRequest = Type.Object(
  { model: Type.String({ minLength: 1, maxLength: 200 }), on: Type.Boolean() },
  closed,
);
export type SetAiVisionRequest = Static<typeof SetAiVisionRequest>;

export interface AiVisionResult {
  settings: AiSettingsView;
  /** 没打开：为什么；`wrong_digits` 是没认出数字，said 是模型答的话 */
  error: string | null;
  said: string | null;
}

/** One short request to the model, sent by the model proxy. */
export const AiTryResult = Type.Object({
  ok: Type.Boolean(),
  ms: Type.Number(),
  error: Nullable(Type.String()),
  at: Type.String(),
});
export type AiTryResult = Static<typeof AiTryResult>;

export const AiGatewayView = Type.Object({
  /** own: the workspace's; server: what this server was set up with; none: no model at all */
  source: Type.Enum(['own', 'server', 'none']),
  api: Nullable(Type.String()),
  model: Nullable(Type.String()),
  /** only of the workspace's own gateway */
  base_url: Nullable(Type.String()),
  key_hint: Nullable(Type.String()),
});
export type AiGatewayView = Static<typeof AiGatewayView>;

export const AiSettingsView = Type.Object({
  rev: Type.Integer(),
  can_edit: Type.Boolean(),
  /** the model proxy answers */
  proxy_online: Type.Boolean(),
  gateway: AiGatewayView,
  /** a server default exists, so the own gateway can be dropped */
  server_default: Type.Boolean(),
  last_try: Nullable(AiTryResult),
  /** models of the gateway in use that may see screenshots */
  vision_models: Type.Array(Type.String()),
  /** 快的模型；空着就都用主力模型 */
  fast_model: Nullable(Type.String()),
  backup: Nullable(
    Type.Object({
      model: Type.String(),
      /** 另一家的；和主力模型同一家时是空的 */
      api: Nullable(Type.String()),
      base_url: Nullable(Type.String()),
      key_hint: Nullable(Type.String()),
      /** 考过、及格了；没有的，换成它时 AI 要改东西都先问人（docs/10 §11.6） */
      examined: Type.Boolean(),
    }),
  ),
  /** 主力模型从什么时候起没有回答、现在用着备用模型；空的是好的 */
  main_down_since: Nullable(Type.String()),
  prompt: Type.String(),
  browser_repro: Type.Boolean(),
  learn_from_feedback: Type.Boolean(),
  join_same: Type.Boolean(),
  limits: AiLimits,
  stats: Type.Object({
    runners_online: Type.Integer(),
    requests: Type.Integer(),
    failed: Type.Integer(),
    avg_ms: Nullable(Type.Integer()),
  }),
  changes: Type.Array(
    Type.Object({
      id: Type.String(),
      actor: Nullable(Type.String()),
      at: Type.String(),
      fields: Type.Array(Type.String()),
    }),
  ),
});
export type AiSettingsView = Static<typeof AiSettingsView>;

// ---------- 截图和录像保留 (06 §2.10) ----------

export const EVIDENCE_KEEP_FROM = ['ticket_end', 'captured'] as const;
export type EvidenceKeepFrom = (typeof EVIDENCE_KEEP_FROM)[number];

/** What a project keeps: off by default, nothing is deleted until a project manager turns it on. */
export const EvidenceRetention = Type.Object(
  {
    purge: Type.Boolean(),
    keep_days: Type.Integer({ minimum: 1, maximum: 3650 }),
    /** ticket_end: open tickets keep everything */
    keep_from: Type.Enum(EVIDENCE_KEEP_FROM),
    /** the hour of the day it runs, in the workspace's timezone */
    purge_hour: Type.Integer({ minimum: 0, maximum: 23 }),
  },
  closed,
);
export type EvidenceRetention = Static<typeof EvidenceRetention>;

export const SaveEvidenceRetentionRequest = Type.Object(
  { rev: Type.Integer({ minimum: 0 }), ...EvidenceRetention.properties },
  closed,
);
export type SaveEvidenceRetentionRequest = Static<typeof SaveEvidenceRetentionRequest>;

/** GET …/evidence-retention/preview: what a cleanup would delete with these settings now. */
export const EvidenceRetentionPreviewQuery = Type.Object(
  {
    keep_days: EvidenceRetention.properties.keep_days,
    keep_from: EvidenceRetention.properties.keep_from,
  },
  closed,
);
export type EvidenceRetentionPreviewQuery = Static<typeof EvidenceRetentionPreviewQuery>;

/** Screenshots, videos and replays still kept (counts and bytes; replays count only in bytes). */
export interface EvidenceUsage {
  screenshots: number;
  videos: number;
  bytes: number;
  /** when the oldest still kept was captured; null when there is none */
  oldest_at: string | null;
}

export interface EvidenceRetentionView extends EvidenceRetention {
  rev: number;
  usage: EvidenceUsage;
  /** the caller may change it (core:projects:manage) */
  can_manage: boolean;
}

export interface EvidenceRetentionPreview extends Omit<EvidenceUsage, 'oldest_at'> {
  tickets: number;
}

/**
 * 执行器连的地址 (01 §14.5): the one address executors connect to. `url` null = nothing saved and no
 * deployment address either; the page then offers the browser's own address.
 */
export const RunnerConnectInfo = Type.Object({
  url: Type.Union([Type.String(), Type.Null()]),
  source: Type.Union([Type.Literal('workspace'), Type.Literal('deployment'), Type.Literal('none')]),
  updated_at: Type.Union([Type.String({ format: 'date-time' }), Type.Null()]),
});
export type RunnerConnectInfo = Static<typeof RunnerConnectInfo>;

/** Saving it; null clears it back to the deployment's address. */
export const SaveRunnerConnectRequest = Type.Object(
  {
    url: Type.Union([Type.String({ pattern: '^https?://', maxLength: 300 }), Type.Null()]),
    /** 打开时看到的：别人在这之后改过同一处，先不改（docs/10 §13.4） */
    was: Type.Optional(Nullable(Type.String())),
  },
  closed,
);
export type SaveRunnerConnectRequest = Static<typeof SaveRunnerConnectRequest>;

export const CheckRunnerConnectRequest = Type.Object(
  { url: Type.String({ pattern: '^https?://', maxLength: 300 }) },
  closed,
);
export type CheckRunnerConnectRequest = Static<typeof CheckRunnerConnectRequest>;

/**
 * 检查能否打开: whether the server reaches the address (it serves the install script there), and,
 * for an https address whose certificate the usual roots do not trust, the fingerprints the
 * enrollment command carries: `ca_sha256` of the certificate to trust (the top of the chain the
 * address sends), `pin_sha256` of the address's own public key for the first download (curl's
 * --pinnedpubkey, base64) and `leaf_sha256` of its certificate (Windows checks that one).
 * `error` says why it would not open, as a kind the page words for people: `not_cloudcraft` is an
 * address that answers but is not this deployment (no install script there).
 */
export const RunnerConnectError = Type.Union([
  Type.Literal('dns'),
  Type.Literal('refused'),
  Type.Literal('unreachable'),
  Type.Literal('timeout'),
  Type.Literal('tls'),
  Type.Literal('not_cloudcraft'),
  Type.Literal('other'),
]);
export type RunnerConnectError = Static<typeof RunnerConnectError>;
export const RunnerConnectCheck = Type.Object({
  reachable: Type.Boolean(),
  error: Type.Union([RunnerConnectError, Type.Null()]),
  self_signed: Type.Union([
    Type.Object({
      ca_sha256: Type.String(),
      pin_sha256: Type.String(),
      leaf_sha256: Type.String(),
    }),
    Type.Null(),
  ]),
});
export type RunnerConnectCheck = Static<typeof RunnerConnectCheck>;
