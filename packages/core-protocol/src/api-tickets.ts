// Contracts of tickets, rounds and the delivery card (docs/06 §2.5, §3.1, §3.2, §5.7; 05 step 3).
import { Type, type Static } from 'typebox';
import type { BotQuestionView } from './api-assistant.ts';
import type { PluginBadge, PluginCard } from './host-api.ts';
import type { SupplementStatus } from './runner-transport.ts';
import type { UsedSkill } from './skills.ts';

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
export const ROUND_STATUSES = ['queued', 'fixing', 'needs_help', 'delivered', 'stopped'] as const;
export type RoundStatus = (typeof ROUND_STATUSES)[number];
/** who works on a round: the Bot, or a person who took it over (06 §3.1 我来接手) */
export type RoundExecutor = 'bot' | 'human';
export type RiskLevel = 'L0' | 'L1' | 'L2';

export const CreateTicketRequest = Type.Object({
  title: Type.String({ minLength: 1, maxLength: 120 }),
  body: Type.String({ maxLength: 20000 }),
  priority: Type.Optional(
    Type.Union([Type.Literal('P0'), Type.Literal('P1'), Type.Literal('P2'), Type.Literal('P3')]),
  ),
  repro_steps: Type.Optional(Type.Array(Type.String({ maxLength: 500 }), { maxItems: 30 })),
});
export type CreateTicketRequest = Static<typeof CreateTicketRequest>;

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
export interface RestartOption {
  key: string;
  title: string;
  phase: 'execution' | 'delivery';
  node_kind: string;
  /**
   * may be picked here: an execution node starts the next round from it; a delivery node before the
   * step being decided reruns in place (no new round)
   */
  selectable: boolean;
}
export interface RestartChoices {
  nodes: RestartOption[];
  /** the template's default (retry_routing), preselected */
  default: string | null;
}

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

export const ReviewRequest = Type.Object({
  decision: Type.Union([Type.Literal('approve'), Type.Literal('reject')]),
  round_no: Type.Integer({ minimum: 1 }),
  delivery_digest: Type.String({ minLength: 1, maxLength: 128 }),
  review_rev: Type.Integer({ minimum: 0 }),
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
  location: Type.Optional(
    Type.Object({
      repo: Type.String({ maxLength: 200 }),
      path: Type.String({ maxLength: 500 }),
      line: Type.Optional(Type.Integer({ minimum: 1 })),
      text: Type.Optional(Type.String({ maxLength: 500 })),
    }),
  ),
});
export type ReviewRequest = Static<typeof ReviewRequest>;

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
   * the verifier ratchet (06 §5.7 item 3): rounds sent back for one of these reasons do not have their
   * repro tests frozen; every other sent-back round does
   */
  ratchet_skip?: RejectCategory[];
  /** false: no repro tests are frozen */
  ratchet?: boolean;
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
export const DEFAULT_RISK_RULES: Required<RiskRules> = {
  l0_max_lines: 30,
  l0_max_files: 3,
  l1_max_lines: 300,
  l1_max_files: 15,
  high_risk_paths: ['auth', 'rbac', 'pay', 'salary', 'migration', 'migrations', 'Dockerfile'],
  // the tests of an approach the reviewer turned down say how it was done, not what must hold
  ratchet_skip: ['approach_rejected'],
  ratchet: true,
};

/** One repo's facts of a delivery: read by the host from git and checked against the remote branch. */
export interface EnvironmentRow {
  id: string;
  env_code: string;
  env_tier: string;
  name: string;
  entry_url: string;
}

export interface DeliveryRepoFacts {
  repo: string;
  branch: string;
  base_sha: string;
  head_sha: string;
  files: string[];
  added: number;
  deleted: number;
}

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
export interface DiagnosisFacts {
  category: DiagnosisCategory;
  /** what it tried, following the report, and what it saw */
  attempts: string[];
  /** what people should do now */
  next_step: string | null;
  /** the host ran its tests on the code as it is and they passed; false: it brought none */
  verified: boolean;
}

/** The delivery card (01 §3.4): what the model said, next to what the host established. */
export interface DeliveryCard {
  round_no: number;
  delivered_at: string;
  /** model's words */
  root_cause: string;
  summary: string;
  verification: string;
  /** host facts */
  repos: DeliveryRepoFacts[];
  checks: { key: string; ok: boolean }[];
  repro: { tests: string[]; browser: boolean };
  /** evidence_id: the file uploaded by the executor (GET …/evidence/:id), null when it is missing */
  screenshots: { name: string; sha256: string; evidence_id?: string | null }[];
  touched_tests: string[];
  risk_level: RiskLevel;
  risk_reasons: string[];
  delivery_digest: string;
  model: string | null;
  /** who made the change; cards delivered before M1b have none (the Bot's) */
  executor?: RoundExecutor;
  /** executor human: who handed it over */
  by?: string | null;
  /** the Skills the round's AI steps used (06 §5.9); cards delivered before P8d have none */
  skills?: UsedSkill[];
  /** no code has to change (rounds.delivery_mode no_code_fix); absent: a code fix */
  diagnosis?: DiagnosisFacts;
}

/** A doubt another model has about a delivery; location: in the change, line of the new file. */
export interface SecondReviewFinding {
  id: string;
  doubt: string;
  basis: string;
  location: { repo: string; path: string; line: number | null } | null;
  /** what a fixer did with it (M2g): 不是问题, or 附到打回 (its text goes into the send-back) */
  mark?: SecondReviewMark | null;
}

export interface SecondReviewMark {
  kind: 'dismissed' | 'attached';
  by_name: string;
  at: string;
}

/** The second look at a delivery by another model (06 §5.7 item 6). Decides nothing. */
export interface SecondReview {
  status: 'pending' | 'done' | 'failed';
  model: string | null;
  findings: SecondReviewFinding[];
  /** failed: no_model, same_model, timeout, model_failed, proxy_offline, answer_unreadable, lost */
  error: string | null;
  at: string;
}

/** GET /v1/workspaces/:ws/tickets item (newest change first). */
/** Where a collected ticket came from (06 §4.3); manual tickets have none. */
export interface TicketSource {
  connector_id: string;
  /** what people call it there (OKR-412) */
  external_key: string | null;
  url: string | null;
}

export interface TicketSummary {
  id: string;
  no: string;
  title: string;
  status: TicketStatus;
  /** why it is done: completed, cancelled, no_code_fix; null while it is open */
  close_reason: string | null;
  priority: string;
  current_round: number;
  /** who works on the current round */
  executor: RoundExecutor;
  reporter_name: string | null;
  /** why the current round needs help */
  help_reason: string | null;
  /** the Bot asked a question that waits for an answer (06 §5.6; group 「Bot 在问你」) */
  question_open: boolean;
  /** the caller is one of its assignees ("我的") */
  is_assignee: boolean;
  /** a delivery step waits on the caller as tester or MR reviewer (also "我的", 05 steps 6, 9, 10) */
  waiting_on_me: 'retest' | 'merge_review' | null;
  source: TicketSource | null;
  /** collected without every fixer found: an identity issue is open (06 §4.4, 01 §10.16) */
  missing_fixer: boolean;
  /** approved on review, still waiting for 「我已在原单确认」 on its source (06 §2.7; group 待原平台确认) */
  platform_pending: boolean;
  /** an emergency rollback took its change off production (the release tab's 「已回滚」) */
  prod_rolled_back: boolean;
  /** the round waits for an executor that runs its engine (按单选模型): since when; null otherwise */
  waiting_runner_since: string | null;
  updated_at: string;
}

/**
 * Why a round has not started (the conversation's 「等执行器」 card): the engine its route picked has no
 * online executor taking new work.
 */
export interface WaitingRunnerView {
  engine_id: string;
  /** as executors report it; the id when none ever did */
  engine_name: string;
  /** which rule of 「全局 AI · 按单选模型」 picked it (1 = the first) */
  route_no: number | null;
  /** when the round started waiting */
  since: string;
  /** an online executor that runs another engine, and won't take it; null: none is online */
  online_name: string | null;
  /** the last executor that ran this engine, and when it was last seen; null: none ever did */
  last: { name: string; at: string } | null;
}

/**
 * 待原平台确认 (06 §2.7, 05 step 13): made when a ticket collected from a platform that wants it
 * (manifest capabilities.requires_external_confirm) passes review; null for every other ticket.
 */
export interface PlatformConfirmView {
  status: 'pending' | 'confirmed';
  confirmed_by_name: string | null;
  confirmed_at: string | null;
  /** the source connector's name, as on the source pill */
  platform: string;
}

export interface SourceRecallView {
  kind: 'recalled' | 'closed';
  at: string;
  /** 「仍然继续修」: who kept it going; null while the warning stands */
  kept_by_name: string | null;
  kept_at: string | null;
  /** the source connector's name, as on the source pill */
  platform: string;
}

export interface TicketDetail {
  id: string;
  no: string;
  title: string;
  body: string;
  priority: string;
  status: TicketStatus;
  close_reason: string | null;
  project_id: string;
  current_round: number;
  rev: number;
  /** the caller is one of the ticket's assignees (only they review, 05 step 4) */
  is_assignee: boolean;
  source: TicketSource | null;
  missing_fixer: boolean;
  /** who fixes it (ticket_assignees) */
  assignees: { user_id: string; display_name: string }[];
  /** where sending back the round under review may start again; null when nothing is in review */
  restart: RestartChoices | null;
  /** what the Bot asked in any round, oldest first (06 §5.6) */
  questions: BotQuestionView[];
  /** an approved ticket: what 「修复完成」 shows before the click (05 step 14); null otherwise */
  completion: {
    /** a production release of this ticket took effect */
    prod_live: boolean;
    /** a release of this ticket is on its way (completing waits for it) */
    releasing: boolean;
    /** the source platform was confirmed; null: this ticket needs no confirmation */
    platform_confirmed: boolean | null;
    /** the caller holds core:tickets:complete */
    can: boolean;
  } | null;
  /** 回原平台确认: only an assignee confirms it (POST …/platform-confirm, no body) */
  platform_confirm: PlatformConfirmView | null;
  /**
   * The report was withdrawn or closed on its platform while this ticket was open (M2k-1, 06 §3.1):
   * releases not started yet wait until a fixer keeps it going (kept_*) or cancels the ticket.
   */
  source_recall: SourceRecallView | null;
  /** the current round waits for an executor that runs its engine; null otherwise */
  waiting_runner: WaitingRunnerView | null;
  /** what plugins put into the conversation, oldest first; stays readable while one is disabled */
  plugin_cards: PluginCard[];
  /** one per enabled plugin that set it */
  plugin_badges: PluginBadge[];
  rounds: {
    round_no: number;
    started_at: string;
    /** new, code_rejected … (06 §2.5 rounds.cause) */
    cause: string;
    status: RoundStatus;
    reason: string | null;
    executor: RoundExecutor;
    /** 「我来接手」: who took this round over, when, on which branch */
    takeover: {
      by_name: string;
      by_me: boolean;
      at: string;
      branch: string;
      /** handed over, the machine gate has not said yet */
      checking: boolean;
    } | null;
    /** notes people sent to the Bot while it ran (06 §5.5), oldest first */
    supplements: {
      id: string;
      text: string;
      by_name: string;
      by_me: boolean;
      at: string;
      status: SupplementStatus;
      /** what the Bot said about it */
      note: string | null;
    }[];
    /** names of the rules its AI steps loaded */
    skills: string[];
    flow_id: string | null;
    /** the round's automatic steps as its workflow version names them, with the latest attempt */
    steps: { key: string; title: string | null; status: string }[];
    /** steps that could not be run and were run again by themselves, oldest first (06 §5.8) */
    auto_retries: {
      key: string;
      title: string | null;
      /** the attempt that failed, and what it said */
      attempt_no: number;
      error: string | null;
      at: string;
    }[];
    review_rev: number;
    delivery: DeliveryCard | null;
    /** null: none was asked for */
    second_review: SecondReview | null;
    review: {
      result: 'approved' | 'rejected';
      reviewer_id: string;
      comment: string | null;
      reject_category: string | null;
      location: ReviewRequest['location'] | null;
      at: string;
    } | null;
  }[];
}
