// Contracts of tickets, rounds and the delivery card (docs/06 §2.5, §3.1, §3.2, §5.7; 05 step 3).
import { Type, type Static } from 'typebox';
import { ActionState } from './actions.ts';
import { AttachmentIds, TicketAttachment, TicketFile } from './api-attachments.ts';
import { TicketKind } from './api-item-kinds.ts';
import { PluginBadge, PluginCard } from './host-api.ts';
import { FIELD_CONDITIONS_MAX, FIELD_FILTER_TEXT, ItemFieldShown } from './item-fields.ts';
import { PluginItemData } from './plugin-links.ts';
import { TicketSourceFields } from './intake.ts';
import { NoPage } from './browser-repro.ts';
import { Nullable, Page } from './schema-kit.ts';
import { SUPPLEMENT_STATUSES, type IsolationTier } from './runner-transport.ts';
import { UsedSkill } from './skills.ts';
import { AI_TASK_STATES, AI_TASK_STEPS } from './ai-colleague.ts';
import { AcceptanceCheckView, AiClaim, AiQuestion } from './api-ai-task.ts';
import { DeliveryStages } from './workflow.ts';

/** What a release waits for a person to do, wherever it is told: the ticket list, 等你决定, find_tickets. */
export const RELEASE_ASKS = [
  'test_request',
  'merge_review',
  'retest',
  'main_request',
  'approval',
  'prod_request',
] as const;
export type ReleaseAsk = (typeof RELEASE_ASKS)[number];

export const TICKET_STATUSES = [
  'pending',
  'fixing',
  'needs_help',
  'in_review',
  'rework',
  'approved',
  'done',
] as const;
export type TicketStatus = (typeof TICKET_STATUSES)[number];
/** The four stages every kind of item goes through (10 §8.5); fixed, no team adds or renames one. */
export const ITEM_PHASES = ['todo', 'doing', 'waiting', 'done'] as const;
export type ItemPhase = (typeof ITEM_PHASES)[number];
/**
 * The phase of each status. Only the server reads it (`phaseSql`, repo/ticket-repo.ts), which adds the one
 * thing the status does not say: whether an approved item's release waits for a person. Others take `phase`.
 */
export const PHASE_OF_STATUS: Record<TicketStatus, ItemPhase> = {
  pending: 'todo',
  fixing: 'doing',
  rework: 'doing',
  approved: 'doing',
  needs_help: 'waiting',
  in_review: 'waiting',
  done: 'done',
};
export const ROUND_STATUSES = ['queued', 'fixing', 'needs_help', 'delivered', 'stopped'] as const;
/** a round still being worked on: the bot has it or waits for help */
export const ROUND_ACTIVE: readonly (typeof ROUND_STATUSES)[number][] = [
  'queued',
  'fixing',
  'needs_help',
];
export type RoundStatus = (typeof ROUND_STATUSES)[number];
export const ROUND_QUEUE_REASONS = [
  'waiting_onboard',
  'waiting_runner',
  'waiting_triage',
  'waiting_owner',
] as const;
export type RoundQueueReason = (typeof ROUND_QUEUE_REASONS)[number];
/** who works on a round: the Bot, or a person who took it over (06 §3.1 我来接手) */
export const RoundExecutor = Type.Union([Type.Literal('bot'), Type.Literal('human')]);
export type RoundExecutor = Static<typeof RoundExecutor>;
export const RiskLevel = Type.Union([Type.Literal('L0'), Type.Literal('L1'), Type.Literal('L2')]);
export type RiskLevel = Static<typeof RiskLevel>;

export const DELIVERY_WAIT_REASONS = [
  'no_release_runner',
  'no_bot_runner',
  'queue',
  'approval',
  'review',
  'retest',
  'human',
] as const;
export type DeliveryWaitReason = (typeof DELIVERY_WAIT_REASONS)[number];

export const ProjectFixer = Type.Object({
  user_id: Type.String(),
  name: Type.String(),
  avatar: Nullable(Type.String()),
  open_count: Type.Integer(),
});
export type ProjectFixer = Static<typeof ProjectFixer>;

export const ProjectFixerList = Type.Object({
  items: Type.Array(ProjectFixer),
});
export type ProjectFixerList = Static<typeof ProjectFixerList>;

export const CreateEnvironmentRequest = Type.Object({
  env_code: Type.String({ pattern: '^[a-z0-9][a-z0-9-]{0,31}$' }),
  name: Type.String({ minLength: 1, maxLength: 40 }),
  env_tier: Type.Union([
    Type.Literal('dev'),
    Type.Literal('test_gate'),
    Type.Literal('production'),
  ]),
  entry_url: Type.String({ pattern: '^https?://' }),
});

/** Quick reasons of the send-back dialog (01 PC-打回原因); stored as reviews.reject_category. */
export const REJECT_CATEGORIES = [
  'still_broken',
  'regression',
  'insufficient_verification',
  'approach_rejected',
] as const;
export type RejectCategory = (typeof REJECT_CATEGORIES)[number];

/** A node key of the workflow template (06 §5.1a restart choices). */
export const RestartFrom = Type.String({ pattern: '^[a-z][a-z0-9_]{0,39}$' });

/** One entry of the "all nodes" dropdown when sending back (01 PC-打回原因, 06 §5.1a). */
export const RestartOption = Type.Object({
  key: Type.String(),
  title: Type.String(),
  phase: Type.Union([Type.Literal('execution'), Type.Literal('delivery')]),
  node_kind: Type.String(),
  /**
   * may be picked here: an execution node starts the next round from it; a delivery node before the
   * step being decided reruns in place (no new round)
   */
  selectable: Type.Boolean(),
});
export type RestartOption = Static<typeof RestartOption>;
export const RestartChoices = Type.Object({
  nodes: Type.Array(RestartOption),
  /** the template's default (retry_routing), preselected */
  default: Nullable(Type.String()),
});
export type RestartChoices = Static<typeof RestartChoices>;

/**
 * Approve or send back the current round (06 §3.1 "待我审核 → 审核通过 / 打回重修"). The round and
 * its delivery_digest + review_rev must be the latest, otherwise 409 (the bot delivered again).
 */
/** POST …/tickets/:id/complete (05 step 14 修复完成): an approved ticket is closed as completed. */
export const CompleteTicketRequest = Type.Object({
  /** the caller saw the reminder (prod not live yet) and completes anyway */
  confirm_unfinished: Type.Optional(Type.Boolean()),
});
export type CompleteTicketRequest = Static<typeof CompleteTicketRequest>;

/** POST …/tickets/:id/merge (06 §16.22 第 18 条): this ticket stops, what it was made of is fixed with `into`. */
export const MergeTicketRequest = Type.Object(
  { into: Type.String({ format: 'uuid' }), rev: Type.Integer() },
  { additionalProperties: false },
);
export type MergeTicketRequest = Static<typeof MergeTicketRequest>;

/** POST …/tickets/:id/not-same: 「不是」, these two are never offered to be put together again. */
export const NotSameRequest = Type.Object(
  { ticket_id: Type.String({ format: 'uuid' }), rev: Type.Integer() },
  { additionalProperties: false },
);
export type NotSameRequest = Static<typeof NotSameRequest>;

/** POST …/tickets/:id/platform-confirm: which of its source reports was closed there. */
export const PlatformConfirmRequest = Type.Object(
  { external_id: Type.String({ minLength: 1, maxLength: 200 }) },
  { additionalProperties: false },
);
export type PlatformConfirmRequest = Static<typeof PlatformConfirmRequest>;

/**
 * POST …/tickets/:id/source-recall (M2k-1): what a fixer decides about a report withdrawn or closed
 * on its platform. keep: 仍然继续修 (the warning folds, releases may start); cancel: 取消这张单.
 */
export const SourceRecallRequest = Type.Object({
  decision: Type.Union([Type.Literal('keep'), Type.Literal('cancel')]),
});
export type SourceRecallRequest = Static<typeof SourceRecallRequest>;

/**
 * PUT …/tickets/:id/rounds/:no/second-review/findings/:finding (M2g): 不是问题 / 附到打回, or null
 * to take the mark back. Only the round under review, only its fixers; nothing waits for it.
 */
export const MarkFindingRequest = Type.Object({
  mark: Type.Union([Type.Literal('dismissed'), Type.Literal('attached'), Type.Null()]),
});
export type MarkFindingRequest = Static<typeof MarkFindingRequest>;

/** where in the change a review comment is about */
export const ReviewLocation = Type.Object({
  repo: Type.String({ maxLength: 200 }),
  path: Type.String({ maxLength: 500 }),
  line: Type.Optional(Type.Integer({ minimum: 1 })),
  /** the last line when several were picked; left out for one line */
  end_line: Type.Optional(Type.Integer({ minimum: 1 })),
  text: Type.Optional(Type.String({ maxLength: 500 })),
});
export type ReviewLocation = Static<typeof ReviewLocation>;

/**
 * 「重新开一轮」 of an approved ticket whose delivery has not started (06 §5.1a): the new round binds the
 * project's workflow of now. null when there is nothing to open again, or the caller is not its fixer.
 */
export const TicketReopen = Type.Object({
  /** the project's workflow was published again since this round started */
  outdated: Type.Boolean(),
  /** 「让 Bot 再改一次」: where it may start, by the project's workflow of now */
  restart: RestartChoices,
  /** 「沿用这次改动」: the step it starts from; null when it cannot be kept, or outdated is false */
  keep: Nullable(Type.Object({ from: Type.String(), title: Type.String() })),
  /** why the change cannot be kept although the workflow changed */
  keep_blocked: Nullable(
    Type.Object({
      reason: Type.Enum(['new_ai_step', 'human_delivery', 'fresh_run', 'no_check']),
      /** new_ai_step: the titles of the steps without a result */
      steps: Type.Array(Type.String()),
    }),
  ),
});
export type TicketReopen = Static<typeof TicketReopen>;

/** POST …/tickets/:id/reopen */
export const ReopenRoundRequest = Type.Object({
  round_no: Type.Integer({ minimum: 1 }),
  /** keep: the same change through the new workflow; redo: the bot works on it again */
  mode: Type.Union([Type.Literal('keep'), Type.Literal('redo')]),
  /** redo: required, handed to the bot as is */
  comment: Type.Optional(Type.String({ maxLength: 5000 })),
  reject_category: Type.Optional(Type.Enum(REJECT_CATEGORIES)),
  restart_from: Type.Optional(RestartFrom),
});
export type ReopenRoundRequest = Static<typeof ReopenRoundRequest>;

export const ReviewRequest = Type.Object({
  decision: Type.Union([Type.Literal('approve'), Type.Literal('reject')]),
  round_no: Type.Integer({ minimum: 1 }),
  delivery_digest: Type.String({ minLength: 1, maxLength: 128 }),
  review_rev: Type.Integer({ minimum: 0 }),
  /** approving: the reviewer ticked that they know of the checks that did not hold (06 §5.7) */
  accept_failed_checks: Type.Optional(Type.Boolean()),
  /** approving: the version of the acceptance check the card showed; the approval confirms it (06 §16.20.1 U8) */
  acceptance_version: Type.Optional(Type.Integer({ minimum: 1 })),
  /** required to send back: handed to the bot as is */
  comment: Type.Optional(Type.String({ maxLength: 5000 })),
  reject_category: Type.Optional(
    Type.Union([
      Type.Literal('still_broken'),
      Type.Literal('regression'),
      Type.Literal('insufficient_verification'),
      Type.Literal('approach_rejected'),
    ]),
  ),
  /**
   * sending back: the node the next round starts from (06 §5.1a, the "all nodes" dropdown); the
   * template's retry_routing.on_review_reject when left out
   */
  restart_from: Type.Optional(RestartFrom),
  /** code position the comment is about */
  location: Type.Optional(ReviewLocation),
  /** sending back: pictures shown with the comment (M3d-3) */
  attachment_ids: Type.Optional(AttachmentIds),
});
export type ReviewRequest = Static<typeof ReviewRequest>;

/** The header the phone app sends with every request: some rules hold on the phone only (L2 approval). */
export const CLIENT_HEADER = 'x-cc-client';

/**
 * Project risk rules (06 §5.7 item 2, `projects.risk_rules`); anything left out keeps the default of
 * 06 §13.6: L0 up to 30 lines / 3 files, L1 up to 300 / 15, high-risk path segments below.
 */
export interface RiskRules {
  l0_max_lines?: number;
  l0_max_files?: number;
  l1_max_lines?: number;
  l1_max_files?: number;
  /** path segments (directory or file name) that make a change L2 */
  high_risk_paths?: string[];
  /**
   * paths a Bot's push may not change (git glob pathspecs, 06 §16.13): the platform's CI runs what is
   * there with its keys, so a change to them is made by a person
   */
  ci_paths?: string[];
  /**
   * the verifier ratchet (06 §5.7 item 3): rounds sent back for one of these reasons do not have their
   * repro tests frozen; every other sent-back round does
   */
  ratchet_skip?: RejectCategory[];
  /** false: no repro tests are frozen */
  ratchet?: boolean;
  /**
   * true: an L2 round may be approved from the phone too, after its whole change was looked at there and
   * confirmed twice (01 §16.4 item 2); false (default): the phone sends it back or hands it to PC
   */
  mobile_l2_approve?: boolean;
  /**
   * a person confirms the acceptance check before approving an L1 or L2 round (06 §16.12 step 2);
   * true (default): an L0 round too, false: an L0 round without it
   */
  l0_acceptance_confirm?: boolean;
  /**
   * the weakest isolation an executor may run a round of each risk level in (06 §5.3, §13.6 item 15).
   * A round's level is known once it is delivered; until then it counts as the highest level an earlier
   * round of the ticket was delivered at, L0 for the first one
   */
  isolation?: Partial<Record<RiskLevel, IsolationTier>>;
}

/** A repro test of an earlier round the host keeps running; frozen into the round's plan. */
export interface RatchetTest {
  repo: string;
  /** inside the repository */
  path: string;
  /** what it was delivered in, and its fingerprint when the host replayed it */
  commit: string;
  sha256: string;
  round_no: number;
}
/** Where the common CI services read their pipelines from. */
export const DEFAULT_CI_PATHS = [
  '.gitlab-ci.yml',
  '.gitlab/ci/**',
  '.github/workflows/**',
  '.github/actions/**',
  'Jenkinsfile',
  '.circleci/**',
  'azure-pipelines.yml',
  '.drone.yml',
  'bitbucket-pipelines.yml',
  '.travis.yml',
  '.buildkite/**',
] as const;
export const DEFAULT_RISK_RULES: Required<RiskRules> = {
  l0_max_lines: 30,
  l0_max_files: 3,
  l1_max_lines: 300,
  l1_max_files: 15,
  high_risk_paths: ['auth', 'rbac', 'pay', 'salary', 'migration', 'migrations', 'Dockerfile'],
  ci_paths: [...DEFAULT_CI_PATHS],
  // the tests of an approach the reviewer turned down say how it was done, not what must hold
  ratchet_skip: ['approach_rejected'],
  ratchet: true,
  mobile_l2_approve: false,
  l0_acceptance_confirm: true,
  // a ticket whose fix was L2 before is fixed again only where keys and the network are fenced
  isolation: { L0: 'process', L1: 'process', L2: 'process_sandboxed' },
};

/** GET /v1/workspaces/:ws/projects/:id/environments item: one environment a project is checked against. */
export const EnvironmentRow = Type.Object({
  id: Type.String(),
  env_code: Type.String(),
  env_tier: Type.String(),
  name: Type.String(),
  entry_url: Type.String(),
});
export type EnvironmentRow = Static<typeof EnvironmentRow>;
export const EnvironmentList = Page(EnvironmentRow);
export type EnvironmentList = Static<typeof EnvironmentList>;

/** One repo's facts of a delivery: read by the host from git and checked against the remote branch. */

export const DeliveryRepoFacts = Type.Object({
  repo: Type.String(),
  branch: Type.String(),
  base_sha: Type.String(),
  head_sha: Type.String(),
  files: Type.Array(Type.String()),
  added: Type.Integer(),
  deleted: Type.Integer(),
});
export type DeliveryRepoFacts = Static<typeof DeliveryRepoFacts>;

/** Why a round needs no code change (06 §5.7 no_code_fix). */
export const DIAGNOSIS_CATEGORIES = [
  'data',
  'config',
  'third_party',
  'by_design',
  'not_reproduced',
] as const;
export type DiagnosisCategory = (typeof DIAGNOSIS_CATEGORIES)[number];

/** A conclusion that no code has to change: the model's words, and what the host checked of them. */
export const DiagnosisFacts = Type.Object({
  category: Type.Enum(DIAGNOSIS_CATEGORIES),
  /** what it tried, following the report, and what it saw */
  attempts: Type.Array(Type.String()),
  /** what people should do now */
  next_step: Nullable(Type.String()),
  /** the host ran its tests on the code as it is and they passed; false: it brought none */
  verified: Type.Boolean(),
});
export type DiagnosisFacts = Static<typeof DiagnosisFacts>;

const Check = Type.Object({ key: Type.String(), ok: Type.Boolean() });

/** A check that did not hold where the template only reminds (06 §5.7): what the reviewer is told. */
export const FailedCheck = Type.Object({
  /** as in `checks` */
  key: Type.String(),
  repo: Nullable(Type.String()),
  /** the first error of its log */
  line: Nullable(Type.String()),
});
export type FailedCheck = Static<typeof FailedCheck>;

/** 「替你定的」一件：拿不准什么、它选了哪种、为什么、别的选法 */
export const DeliveryDecision = Type.Object({
  question: Type.String(),
  chose: Type.String(),
  why: Nullable(Type.String()),
  options: Type.Array(Type.String()),
});
export type DeliveryDecision = Static<typeof DeliveryDecision>;
/** a card shows this many of them at most */
export const DELIVERY_DECISIONS_MAX = 10;

/**
 * 「要你点头才做」一件（06 §16.20.1 U3）：修的时候先没做的动作。todo 还没点，doing 点了、AI 还没去做，
 * done 做了，failed 去做了但没做成
 */
export const LaterAction = Type.Object({
  id: Type.String(),
  /** 要做什么，系统按参数写的 */
  action: Type.String(),
  /** 动作的原文（参数） */
  detail: Type.String(),
  state: Type.Enum(['todo', 'doing', 'done', 'failed']),
  /** 点「做」时要在这台设备上验证本人（空间把这一档设成了这样） */
  strong_auth: Type.Boolean(),
  /** 参数太长，手机上看不全，只能在电脑上点 */
  pc_only: Type.Boolean(),
});
export type LaterAction = Static<typeof LaterAction>;

/** The delivery card (01 §3.4): what the model said, next to what the host established. */
export const DeliveryCard = Type.Object({
  round_no: Type.Integer(),
  delivered_at: Type.String(),
  /** model's words */
  root_cause: Type.String(),
  summary: Type.String(),
  verification: Type.String(),
  /** host facts */
  repos: Type.Array(DeliveryRepoFacts),
  checks: Type.Array(Check),
  /** the template lets a delivery through that a check turned down; absent: every check held */
  failed_checks: Type.Optional(Type.Array(FailedCheck)),
  repro: Type.Object({
    tests: Type.Array(Type.String()),
    /** the page showed the bug before the fix and not after it */
    browser: Type.Boolean(),
    /** why not, when it could have been checked on a page; null when it could not (06 §16.21) */
    no_page: Nullable(NoPage),
  }),
  /** evidence_id: the file uploaded by the executor (GET …/evidence/:id), null when it is missing */
  screenshots: Type.Array(
    Type.Object({
      name: Type.String(),
      sha256: Type.String(),
      evidence_id: Type.Optional(Nullable(Type.String())),
    }),
  ),
  /** the replay's recordings that arrived (06 §5.2), their length for the card's frames */
  videos: Type.Array(
    Type.Object({
      side: Type.Union([Type.Literal('before'), Type.Literal('after')]),
      duration_ms: Type.Number(),
    }),
  ),
  touched_tests: Type.Array(Type.String()),
  risk_level: RiskLevel,
  risk_reasons: Type.Array(Type.String()),
  delivery_digest: Type.String(),
  model: Nullable(Type.String()),
  /** who made the change; cards delivered before M1b have none (the Bot's) */
  executor: Type.Optional(RoundExecutor),
  /** executor human: who handed it over */
  by: Type.Optional(Nullable(Type.String())),
  /** the Skills the round's AI steps used (06 §5.9); cards delivered before P8d have none */
  skills: Type.Optional(Type.Array(UsedSkill)),
  /** no code has to change (rounds.delivery_mode no_code_fix); absent: a code fix */
  diagnosis: Type.Optional(DiagnosisFacts),
  /** the task's explanation, sentence by sentence with the checks it cites (06 §16.12 step 8); a person's hand-over has none */
  claims: Type.Array(AiClaim),
  /** 替你定的: what the task settled by itself this round, collected from its session (06 §16.20.1 U2) */
  decisions: Type.Array(DeliveryDecision),
});
export type DeliveryCard = Static<typeof DeliveryCard>;

export const SecondReviewMark = Type.Object({
  kind: Type.Union([Type.Literal('dismissed'), Type.Literal('attached')]),
  by_name: Type.String(),
  at: Type.String(),
});
export type SecondReviewMark = Static<typeof SecondReviewMark>;

/** A doubt another model has about a delivery; location: in the change, line of the new file. */
export const SecondReviewFinding = Type.Object({
  id: Type.String(),
  doubt: Type.String(),
  basis: Type.String(),
  location: Nullable(
    Type.Object({ repo: Type.String(), path: Type.String(), line: Nullable(Type.Integer()) }),
  ),
  /** what a fixer did with it (M2g): 不是问题, or 附到打回 (its text goes into the send-back) */
  mark: Type.Optional(Nullable(SecondReviewMark)),
});
export type SecondReviewFinding = Static<typeof SecondReviewFinding>;

/** The second look at a delivery by another model (06 §5.7 item 6). Decides nothing. */
export const SecondReview = Type.Object({
  status: Type.Union([Type.Literal('pending'), Type.Literal('done'), Type.Literal('failed')]),
  model: Nullable(Type.String()),
  findings: Type.Array(SecondReviewFinding),
  /** failed: no_model, same_model, timeout, model_failed, proxy_offline, answer_unreadable, used_up, lost */
  error: Nullable(Type.String()),
  at: Type.String(),
});
export type SecondReview = Static<typeof SecondReview>;

/** Where a collected ticket came from (06 §4.3); manual tickets have none. */
export const TicketSource = Type.Object({
  connector_id: Type.String(),
  /** what people call it there (OKR-412) */
  external_key: Nullable(Type.String()),
  url: Nullable(Type.String()),
});
export type TicketSource = Static<typeof TicketSource>;

const TicketFieldFilter = Type.String({ pattern: '^[^:]+:[^:]+:[^:]*$', maxLength: 5000 });
const ItemFieldFilterText = Type.String({ pattern: FIELD_FILTER_TEXT, maxLength: 1000 });
/** GET /v1/workspaces/:ws/tickets 查询筛选（AC9d，06 §16.18.2）：按类型或标签筛 */
export const TicketListQuery = Type.Object(
  {
    kind: Type.Optional(TicketKind),
    phase: Type.Optional(Type.Enum(ITEM_PHASES)),
    label: Type.Optional(Type.String({ minLength: 1, maxLength: 40 })),
    /**
     * 原单字段（06 §4.8）：`<连接器 id>:<key>:<值 id>`，各段先 encodeURIComponent，可重复；值 id 为空是「没填」。
     * 同一字段的几个值是「或」，不同字段是「且」。
     */
    field: Type.Optional(
      Type.Union([TicketFieldFilter, Type.Array(TicketFieldFilter, { maxItems: 100 })]),
    ),
    /** 团队自己加的字段（docs/10 §8.5）：`<编号>:<怎么比>:<值>`（fieldFilterText），可重复 */
    item_field: Type.Optional(
      Type.Union([
        ItemFieldFilterText,
        Type.Array(ItemFieldFilterText, { maxItems: FIELD_CONDITIONS_MAX }),
      ]),
    ),
  },
  { additionalProperties: false },
);
export type TicketListQuery = Static<typeof TicketListQuery>;

/** GET /v1/workspaces/:ws/tickets item (newest change first). */
export const TicketSummary = Type.Object({
  id: Type.String(),
  no: Type.String(),
  title: Type.String(),
  status: Type.Enum(TICKET_STATUSES),
  /** not started, going on, waiting for a person, or over (10 §8.5) */
  phase: Type.Enum(ITEM_PHASES),
  /** why it is done: completed, cancelled, no_code_fix; null while it is open */
  close_reason: Nullable(Type.String()),
  priority: Type.String(),
  kind: TicketKind,
  labels: Type.Array(Type.String()),
  /** 这一种的页面上每行放着的那几个团队字段（item-page.ts）；没放、没填的不在 */
  item_fields: Type.Array(
    Type.Object({ key: Type.String(), name: Type.String(), text: Type.String() }),
  ),
  current_round: Type.Integer(),
  /** who works on the current round */
  executor: RoundExecutor,
  reporter_name: Nullable(Type.String()),
  /** why the current round needs help */
  help_reason: Nullable(Type.String()),
  /** the task doing the round's AI step asks its owner (06 §16.2 D6; group 「AI 在问你」) */
  question_open: Type.Boolean(),
  /** the model's account has no money left: its fix goes on by itself once that is paid (06 §16.20.1 U11) */
  no_credit: Type.Boolean(),
  /** it stopped because something is missing: what it is, as the AI named it (06 §16.20.1 U10) */
  missing: Nullable(Type.String()),
  /** it waits for its review: when it was done, how much was settled for the reviewer (01 §10.22) */
  finished: Nullable(
    Type.Object({
      at: Type.String({ format: 'date-time' }),
      started_at: Type.String({ format: 'date-time' }),
      project_id: Type.String(),
      files: Type.Integer(),
      decided: Type.Integer(),
    }),
  ),
  /** the caller is one of its assignees ("我的") */
  is_assignee: Type.Boolean(),
  /** its release waits on the caller, as its row in the Dock list says (also "我的", 05 steps 5–12) */
  waiting_on_me: Nullable(Type.Union(RELEASE_ASKS.map((x) => Type.Literal(x)))),
  source: Nullable(TicketSource),
  /** collected without every fixer found: an identity issue is open (06 §4.4, 01 §10.16) */
  missing_fixer: Type.Boolean(),
  /** approved on review, still waiting for 「我已在原单确认」 on its source (06 §2.7; group 待原平台确认) */
  platform_pending: Type.Boolean(),
  /** an emergency rollback took its change off production (the release tab's 「已回滚」) */
  prod_rolled_back: Type.Boolean(),
  /** 团队同事分诊建议的负责人名字（仅在尚无负责人且最新分诊有未决建议时返回，01 §10.17） */
  triage_suggested_assignee: Type.Optional(Nullable(Type.String())),
  /** 有正在等待提单人回复的补充信息请求（01 §10.17） */
  waiting_reporter: Type.Optional(Type.Boolean()),
  /** 有正在等待当前查看者（站内提单人本人）填写的补充信息表单 */
  waiting_reporter_me: Type.Optional(Type.Boolean()),
  /** being fixed where the AI thinks its code is, though somewhere else fits too: that place's name (第 35 条) */
  guessed_place: Nullable(Type.String()),
  /** how many people said it (06 §16.22): 1 for most */
  people: Type.Integer(),
  /** the caller said it too, theirs is put with this ticket: it is one of 「我的」 */
  said_by_me: Type.Boolean(),
  updated_at: Type.String(),
});
export type TicketSummary = Static<typeof TicketSummary>;
/**
 * 「我的」: assigned to the caller, or a delivery step waits on them as tester or MR reviewer, or they said it
 * too; a collected ticket with no fixer yet has nobody else to wait on, so it shows to whoever can see it.
 * What is over is not in it.
 */
export const isMine = (x: {
  phase: ItemPhase;
  is_assignee: boolean;
  waiting_on_me: string | null;
  missing_fixer: boolean;
  waiting_reporter_me?: boolean;
  said_by_me: boolean;
}) =>
  x.phase !== 'done' &&
  (x.is_assignee ||
    !!x.waiting_on_me ||
    x.missing_fixer ||
    !!x.waiting_reporter_me ||
    x.said_by_me);
export const TicketList = Page(TicketSummary);
export type TicketList = Static<typeof TicketList>;

/**
 * The AI colleague's task that does the current round's AI step (06 §16.2 D6): asking, the step it is at,
 * and where to answer it.
 */
export const RoundTaskView = Type.Object({
  session_id: Type.String(),
  state: Type.Enum(AI_TASK_STATES),
  step: Nullable(Type.Enum(AI_TASK_STEPS)),
  /** what it stopped to ask and nobody answered yet (06 §16.20.1 U2) */
  asked: Nullable(AiQuestion),
});
export type RoundTaskView = Static<typeof RoundTaskView>;

/**
 * 待原平台确认 (06 §2.7, 05 step 13): made when a ticket collected from a platform that wants it
 * (manifest capabilities.requires_external_confirm) passes review, one for each report it was made of.
 */
export const PlatformConfirmView = Type.Object({
  connector_id: Type.String(),
  external_id: Type.String(),
  /** its number there */
  key: Type.String(),
  url: Nullable(Type.String()),
  /** who has it on that platform */
  handler_name: Nullable(Type.String()),
  /** it was withdrawn there; the others still wait for the fix */
  recalled: Type.Boolean(),
  /** the caller may say it is closed there: a fixer, or whoever has this report on its platform */
  can: Type.Boolean(),
  status: Type.Union([Type.Literal('pending'), Type.Literal('confirmed')]),
  confirmed_by_name: Nullable(Type.String()),
  confirmed_at: Nullable(Type.String()),
  /** the source connector's name, as on the source pill */
  platform: Type.String(),
});
export type PlatformConfirmView = Static<typeof PlatformConfirmView>;

export const SourceRecallView = Type.Object({
  kind: Type.Union([Type.Literal('recalled'), Type.Literal('closed')]),
  at: Type.String(),
  /** 「仍然继续修」: who kept it going; null while the warning stands */
  kept_by_name: Nullable(Type.String()),
  kept_at: Nullable(Type.String()),
  /** the source connector's name, as on the source pill */
  platform: Type.String(),
});
export type SourceRecallView = Static<typeof SourceRecallView>;

/** One round of a ticket, as its conversation shows it. */
/** Where a round reproduces the problem, frozen when it starts; before that, as of now (06 §17.1 第 17 条). */
export const ReproEnv = Type.Object({
  /** null: no environment, reproduced by tests only */
  name: Nullable(Type.String()),
  url: Nullable(Type.String()),
  tier: Nullable(Type.String()),
  /** the environment the ticket asks for is gone; this round took the first test one instead */
  missing: Nullable(Type.String()),
});
export type ReproEnv = Static<typeof ReproEnv>;

export const TicketRound = Type.Object({
  round_no: Type.Integer(),
  started_at: Type.String(),
  /** new, code_rejected … (06 §2.5 rounds.cause) */
  cause: Type.String(),
  status: Type.Enum(ROUND_STATUSES),
  queue_reason: Type.Optional(Nullable(Type.Enum(ROUND_QUEUE_REASONS))),
  reason: Nullable(Type.String()),
  executor: RoundExecutor,
  /** 「我来接手」: who took this round over, when, on which branch */
  takeover: Nullable(
    Type.Object({
      by_name: Type.String(),
      by_me: Type.Boolean(),
      at: Type.String(),
      branch: Type.String(),
      /** handed over, the machine gate has not said yet */
      checking: Type.Boolean(),
    }),
  ),
  /** notes people sent to the Bot while it ran (06 §5.5), oldest first */
  supplements: Type.Array(
    Type.Object({
      id: Type.String(),
      text: Type.String(),
      by_name: Type.String(),
      by_me: Type.Boolean(),
      /** not a note: what somebody else said of the same problem, told to the Bot meanwhile (06 §16.22) */
      request_id: Nullable(Type.String()),
      at: Type.String(),
      status: Type.Enum(SUPPLEMENT_STATUSES),
      /** what the Bot said about it */
      note: Nullable(Type.String()),
    }),
  ),
  repro_env: ReproEnv,
  /** names of the rules its AI steps loaded */
  skills: Type.Array(Type.String()),
  /** 这一轮带上的「记住的事」（06 §16.20.1 第 13、16a 条）；by 为空：AI 自己从打回里学到的，或者后来删掉了 */
  lessons: Type.Array(
    Type.Object({
      text: Type.String(),
      by: Nullable(Type.Object({ name: Type.String(), me: Type.Boolean(), left: Type.Boolean() })),
    }),
  ),
  flow_id: Nullable(Type.String()),
  /** the round's automatic steps as its workflow version names them, with the latest attempt */
  steps: Type.Array(
    Type.Object({
      key: Type.String(),
      title: Nullable(Type.String()),
      status: Type.String(),
      /** an AI step: what the progress bar shows of it, in order (06 §5.1 里程碑) */
      milestones: Type.Optional(Type.Array(Type.String())),
      /** the milestone its latest attempt reported last */
      milestone: Type.Optional(Nullable(Type.String())),
      /** still open and waiting for a plugin: why, as round-reason.ts puts into words */
      waits: Type.Optional(Type.String()),
    }),
  ),
  /**
   * steps the round went on from by itself, oldest first: run again because they could not be run
   * (06 §5.8), or a check that turned the work down and sent it back to the AI (`returned`, 06 §5.7)
   */
  auto_retries: Type.Array(
    Type.Object({
      key: Type.String(),
      title: Nullable(Type.String()),
      /** the attempt that failed, and what it said */
      attempt_no: Type.Integer(),
      error: Nullable(Type.String()),
      returned: Type.Boolean(),
      at: Type.String(),
    }),
  ),
  review_rev: Type.Integer(),
  delivery: Nullable(DeliveryCard),
  /** 这一轮的验收检查（Bug 是复现检查）；没有检查或还没判定时为空 */
  acceptance: Nullable(AcceptanceCheckView),
  /** 要你点头才做的: only the owner of the round's task sees them (06 §16.20.1 U3) */
  later: Type.Array(LaterAction),
  /** how often the task broke off and was taken up again by itself this round (06 §16.20.1 U11) */
  resumed: Type.Integer(),
  /**
   * how often this round stopped to wait for a person (06 §16.20.1 U10): the AI asked for what is missing, or
   * the round went to 需要协助. null: an earlier round, or the caller does not own the round's task
   */
  stops: Nullable(Type.Integer()),
  /** null: none was asked for */
  second_review: Nullable(SecondReview),
  review: Nullable(
    Type.Object({
      result: Type.Union([Type.Literal('approved'), Type.Literal('rejected')]),
      reviewer_id: Type.String(),
      comment: Nullable(Type.String()),
      reject_category: Nullable(Type.String()),
      location: Nullable(ReviewLocation),
      /** pictures sent back with the comment */
      attachments: Type.Array(TicketAttachment),
      at: Type.String(),
    }),
  ),
});
export type TicketRound = Static<typeof TicketRound>;

/**
 * test: it goes to the test environment by itself; test_review: an MR into the test branch opens and
 * waits for its reviewers first; main, main_review: the same into main; done: nothing comes after; click: someone clicks in 「发布」.
 */
export const AfterApprove = Type.Object({
  goes: Type.Enum(['test', 'test_review', 'main', 'main_review', 'done', 'click']),
  /** who retests it there; null: no retest, or nobody set yet */
  tester_name: Nullable(Type.String()),
  /** the reviewer is one of who release it to production later */
  releases: Type.Boolean(),
});
export type AfterApprove = Static<typeof AfterApprove>;

/** Another ticket that may be the same problem: it is fixed on its own until a person puts them together. */
export const MaybeSame = Type.Object({
  ticket_id: Type.String(),
  no: Type.String(),
  title: Type.String(),
  why: Type.String(),
  /** 「合到一起」 changes the other one too: false when this person may not edit that kind */
  can_merge: Type.Boolean(),
});
export type MaybeSame = Static<typeof MaybeSame>;
export const TicketCancelled = Type.Object({
  by_name: Nullable(Type.String()),
  at: Type.String(),
  reason: Nullable(Type.String()),
});
export const TicketCan = Type.Object({
  /** 「合到一起 / 不是」 */
  merge: Type.Boolean(),
});

export const TicketDetail = Type.Object({
  id: Type.String(),
  /** 操作清单里登记在工单上的操作，看的人现在能不能做、不能做时为什么（10 §3.1） */
  actions: Type.Array(ActionState),
  no: Type.String(),
  title: Type.String(),
  body: Type.String(),
  /** the screenshots and recordings it was made with */
  attachments: Type.Array(TicketFile),
  /** who made it, or reported it on its platform when that person is known here */
  created_by_name: Nullable(Type.String()),
  priority: Type.String(),
  kind: TicketKind,
  labels: Type.Array(Type.String()),
  status: Type.Enum(TICKET_STATUSES),
  /** not started, going on, waiting for a person, or over (10 §8.5) */
  phase: Type.Enum(ITEM_PHASES),
  close_reason: Nullable(Type.String()),
  project_id: Type.String(),
  current_round: Type.Integer(),
  rev: Type.Integer(),
  /** the caller is one of the ticket's assignees (only they review, 05 step 4) */
  is_assignee: Type.Boolean(),
  /**
   * the project lets the phone approve an L2 change once the reviewer marked every file of it seen
   * (risk_rules.mobile_l2_approve, 01 §16.4 item 2); off: L2 is approved on PC only
   */
  mobile_l2_approve: Type.Boolean(),
  source: Nullable(TicketSource),
  /** 原单字段: null when its connector has none picked, and for tickets made by hand */
  source_fields: Nullable(TicketSourceFields),
  /** 这一种团队自己加的字段，没填的也在 */
  item_fields: Type.Array(ItemFieldShown),
  /** 这个人现在能不能填；不能的写为什么 */
  item_fields_why: Nullable(Type.String()),
  missing_fixer: Type.Boolean(),
  /** nobody was named, so it went to the likeliest person: 「算你的，不对就转给别人」 (06 §16.20.1 U5) */
  owner_likely: Type.Boolean(),
  /** who fixes it (ticket_assignees) */
  assignees: Type.Array(Type.Object({ user_id: Type.String(), display_name: Type.String() })),
  /** where sending back the round under review may start again; null when nothing is in review */
  restart: Nullable(RestartChoices),
  /** an approved ticket not being delivered yet may get a new round */
  reopen: Nullable(TicketReopen),
  /** an approved ticket: what 「修复完成」 shows before the click (05 step 14); null otherwise */
  completion: Nullable(
    Type.Object({
      /** a production release of this ticket took effect */
      prod_live: Type.Boolean(),
      /** delivery is finished (prod_live if the flow has production; to_main merged if trunk-only) */
      delivered: Type.Boolean(),
      /** the stages its workflow has: without production, merging into main is the last step */
      stages: DeliveryStages,
      /** a release of this ticket is on its way (completing waits for it) */
      releasing: Type.Boolean(),
      /** the source platform was confirmed; null: this ticket needs no confirmation */
      platform_confirmed: Nullable(Type.Boolean()),
      /** the caller holds core:tickets:complete */
      can: Type.Boolean(),
    }),
  ),
  /** in review: the stages its workflow has after the approval; null otherwise */
  stages: Nullable(DeliveryStages),
  /** in review, for who reviews it: what their passing sets off (06 §16.20.1 U9); null otherwise */
  after_approve: Nullable(AfterApprove),
  /** 回原平台确认, one for each source report (POST …/platform-confirm); empty: nothing to confirm */
  platform_confirms: Type.Array(PlatformConfirmView),
  /** those that may be the same problem (06 §16.22 第 10 条); only tickets the reader sees */
  maybe_same: Type.Array(MaybeSame),
  /** in review: the requests put with it after it was delivered, which that result does not answer */
  late_reports: Type.Array(Type.String()),
  /** closed as cancelled: who did it, when and why, when that is known */
  cancelled: Nullable(TicketCancelled),
  can: TicketCan,
  /**
   * The report was withdrawn or closed on its platform while this ticket was open (M2k-1, 06 §3.1):
   * releases not started yet wait until a fixer keeps it going (kept_*) or cancels the ticket.
   */
  source_recall: Nullable(SourceRecallView),
  /** the task doing the current round's AI step; null when none is (yet) */
  round_task: Nullable(RoundTaskView),
  /** the model's account has no money left, which everyone who sees the ticket is told (06 §16.20.1 U11) */
  no_credit: Type.Boolean(),
  /** what plugins put into the conversation, oldest first; stays readable while one is disabled */
  plugin_cards: Type.Array(PluginCard),
  /** one per enabled plugin that set it */
  plugin_badges: Type.Array(PluginBadge),
  /** what plugins put on it for people and each other (docs/10 §7.5) */
  plugin_data: Type.Array(PluginItemData),
  rounds: Type.Array(TicketRound),
});
export type TicketDetail = Static<typeof TicketDetail>;

/**
 * How words reach the Bot. supplement: to the Bot working on the round now (06 §5.5); reject: sends the
 * round back, the next round answers it; retry: the stopped step runs again with it.
 */
export type BotInstructWay = 'supplement' | 'reject' | 'retry';

/**
 * 「补充后让 Bot 重试」(06 §3.1 需要协助 → AI 修复中; 01 PC-执行日志报错): the step that stopped runs
 * again in the same round (earlier steps and the MR are kept); the note, if any, goes to it.
 */
export const RetryRoundRequest = Type.Object({
  note: Type.Optional(Type.String({ maxLength: 2000 })),
  /** only after `plugin_unsure`: somebody looked and it was done, so the step is not run again */
  already_done: Type.Optional(Type.Boolean()),
});
export type RetryRoundRequest = Static<typeof RetryRoundRequest>;
