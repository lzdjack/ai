// 设置 → 执行器 / 我的账号 / 全局 AI (docs/01 §10; 06 §2.3, §2.4, §5.4): enrolling and revoking
// executors, checking a stored personal account, what the caller may do in each project, and the
// workspace's AI settings. The model credential is sealed to the model proxy's key before it is
// stored, so neither the API process nor an executor can read it back.
import { Type, type Static } from 'typebox';
import { RunnerSummary } from './api-ops.ts';

const closed = { additionalProperties: false } as const;

// ---------- executors ----------

export const RUNNER_KINDS = ['bot', 'release'] as const;

export const CreateRunnerRequest = Type.Object(
  {
    name: Type.String({ minLength: 1, maxLength: 60 }),
    role: Type.Enum(RUNNER_KINDS),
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

export const AiLimits = Type.Object(
  {
    timeout_minutes: Type.Integer({ minimum: 5, maximum: 240 }),
    max_turns: Type.Integer({ minimum: 10, maximum: 1000 }),
    max_requests: Type.Integer({ minimum: 10, maximum: 1000 }),
    /** tokens of one AI step, in and out; null: no cap */
    max_tokens: Type.Union([Type.Integer({ minimum: 10_000, maximum: 100_000_000 }), Type.Null()]),
    /** how often a step that could not be run is run again before people are asked (06 §5.8) */
    auto_retry: Type.Integer({ minimum: 0, maximum: 3 }),
    /** the model that takes a second look at deliveries (06 §5.7); left out: the server's, '': none */
    review_model: Type.Optional(Type.String({ maxLength: 200 })),
    /** how many days an eval score counts for 按单选模型 and for making a Skill always on (M2f-2) */
    score_days: Type.Optional(Type.Integer({ minimum: 1, maximum: 365 })),
    /** how many minutes without new activity before a task shows 可能卡住 (06 §16.2 D6); only a hint */
    task_stuck_minutes: Type.Optional(Type.Integer({ minimum: 3, maximum: 240 })),
  },
  closed,
);
export type AiLimits = Static<typeof AiLimits>;

/** The engine's own defaults (06 §5.4): what a workspace that changed nothing runs with. */
export const AI_LIMIT_DEFAULTS: AiLimits = {
  timeout_minutes: 60,
  max_turns: 150,
  max_requests: 200,
  max_tokens: null,
  auto_retry: 1,
  score_days: 30,
  task_stuck_minutes: 10,
};

/**
 * When the Bot stops and asks people. same_error and files are checked by the host; a text is given
 * to the AI, which then stops through its own tool with a reason.
 */
export const AiStopRule = Type.Union([
  Type.Object(
    { kind: Type.Literal('same_error'), count: Type.Integer({ minimum: 2, maximum: 10 }) },
    closed,
  ),
  Type.Object(
    { kind: Type.Literal('files'), count: Type.Integer({ minimum: 1, maximum: 100 }) },
    closed,
  ),
  Type.Object(
    { kind: Type.Literal('text'), text: Type.String({ minLength: 2, maxLength: 120 }) },
    closed,
  ),
]);
export type AiStopRule = Static<typeof AiStopRule>;

/** A workspace that changed nothing: the same call failing three times in a row (06 §5.4). */
export const AI_STOP_DEFAULTS: AiStopRule[] = [{ kind: 'same_error', count: 3 }];

export const UpdateAiSettingsRequest = Type.Object(
  {
    /** 0: no row yet */
    rev: Type.Integer({ minimum: 0 }),
    prompt: Type.Optional(Type.String({ maxLength: 4000 })),
    browser_repro: Type.Optional(Type.Boolean()),
    stop_rules: Type.Optional(Type.Array(AiStopRule, { maxItems: 20 })),
    /** auto_retry may be left out (clients from before it): it stays as it is */
    limits: Type.Optional(
      Type.Object(
        { ...AiLimits.properties, auto_retry: Type.Optional(AiLimits.properties.auto_retry) },
        closed,
      ),
    ),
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

/** One short request to the model, sent by the model proxy. */
export interface AiTryResult {
  ok: boolean;
  ms: number;
  error: string | null;
  at: string;
}

export interface AiGatewayView {
  /** own: the workspace's; server: what this server was set up with; none: no model at all */
  source: 'own' | 'server' | 'none';
  api: string | null;
  model: string | null;
  /** only of the workspace's own gateway */
  base_url: string | null;
  key_hint: string | null;
}

export interface AiSettingsView {
  rev: number;
  can_edit: boolean;
  /** the model proxy answers */
  proxy_online: boolean;
  gateway: AiGatewayView;
  /** a server default exists, so the own gateway can be dropped */
  server_default: boolean;
  last_try: AiTryResult | null;
  /** engines the executors that are online reported */
  engines: { id: string; name: string; version: string; runners: number }[];
  prompt: string;
  browser_repro: boolean;
  stop_rules: AiStopRule[];
  limits: AiLimits;
  stats: {
    runners_online: number;
    requests: number;
    failed: number;
    avg_ms: number | null;
  };
  changes: { id: string; actor: string | null; at: string; fields: string[] }[];
}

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
  { url: Type.Union([Type.String({ pattern: '^https?://', maxLength: 300 }), Type.Null()]) },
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
