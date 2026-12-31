// Emergency rollback (docs/06 §7.4 item 4, §2.6 rollbacks): the part of the Host API a rollback plugin
// works through. Reading a provider and rolling back both run in the release executor with the acting
// person's own account, so both are started here and their result is read afterwards.
import { Type, type Static } from 'typebox';
import type { ReleaseRecord } from './connectors.ts';

const Uuid = Type.String({ format: 'uuid' });
const Revision = Type.String({ minLength: 1, maxLength: 100 });

export const ROLLBACK_STATUSES = [
  'queued',
  'running',
  'done',
  'failed',
  'interrupted',
  'cancelled',
] as const;
export type RollbackStatus = (typeof ROLLBACK_STATUSES)[number];
/** while one of these, releases to the same place wait (06 §7.4 item 4 rule 2) */
export const ROLLBACK_OPEN: RollbackStatus[] = ['queued', 'running'];

export const ROLLBACK_METHODS = ['rollback', 'republish'] as const;
export type RollbackMethod = (typeof ROLLBACK_METHODS)[number];

/** Why a rollback did not happen: the environment had moved on, the version is gone, anything else. */
export const ROLLBACK_FAILURES = ['live_changed', 'target_gone', 'other'] as const;
export type RollbackFailure = (typeof ROLLBACK_FAILURES)[number];

/** One repository in one environment that can be rolled back. */
export interface RollbackTarget {
  repo_id: string;
  repo_path: string;
  environment_id: string;
  environment_name: string;
  env_tier: string;
  /** what the person types to confirm */
  env_code: string;
  connector_id: string;
  connector_name: string;
  /** where on the provider the version lives (cluster, namespace), as the provider calls it */
  labels: string[];
  /** the caller's own account on that connector is set up */
  account_ready: boolean;
  /** its name there; null when not set up or the connector names none */
  account_name: string | null;
  /** one under way right now */
  running_rollback_id: string | null;
}

/** Whether a release executor would read the provider now, and the one seen last. */
export interface ReleaseExecutorState {
  online: boolean;
  /** the release executor seen last (the online one when there is one); null when none is enrolled */
  last_name: string | null;
  last_seen_at: string | null;
}

export interface RollbackTargetList {
  items: RollbackTarget[];
  release_executor: ReleaseExecutorState;
}

export const StartRollbackReadRequest = Type.Object(
  {
    repo_id: Uuid,
    environment_id: Uuid,
    /** left out: the release history; given: what going back to that version would change */
    target_revision: Type.Optional(Revision),
  },
  { additionalProperties: false },
);
export type StartRollbackReadRequest = Static<typeof StartRollbackReadRequest>;

export interface RollbackHistoryEntry extends ReleaseRecord {
  /** the release task of this workspace that published it */
  release_no: string | null;
  ticket_no: string | null;
  /** it passed the read-back (and the retest, in a test environment) here */
  verified: boolean;
  /** the repositories released together with it, itself included; empty when it was no bundle */
  bundle_repos: string[];
}

export interface RollbackHistory {
  /** the live one first, then the verified ones, the rest, and the ones taken off; newest first within each */
  items: RollbackHistoryEntry[];
  /** why there is nothing to go back to */
  empty_reason: 'never_released' | 'only_one' | null;
}

/** own: what this rollback is about · with_it: comes back with it · same: does not change */
export const DIFF_KINDS = ['own', 'with_it', 'same'] as const;
export interface RollbackDiffRow {
  key: string;
  kind: (typeof DIFF_KINDS)[number];
  /** null: the item is not there. Passwords and keys are never shown. */
  now: string | null;
  target: string | null;
}

export interface RollbackPreview {
  live: { revision: string; version: string | null; commit: string | null };
  target: { revision: string; version: string | null; commit: string | null };
  rows: RollbackDiffRow[];
  /** more rows than are listed */
  more: number;
  /** on the provider, changed but not published: the next release would bring them along */
  unpublished: string[];
  /** repositories whose version really changes */
  affected_repos: string[];
}

export interface RollbackRead {
  id: string;
  state: 'pending' | 'done' | 'failed';
  error: string | null;
  history: RollbackHistory | null;
  preview: RollbackPreview | null;
}

export const StartRollbackRequest = Type.Object(
  {
    /** the preview the person confirmed: what was live then must still be live when it runs */
    preview_id: Uuid,
    reason: Type.String({ minLength: 1, maxLength: 1000 }),
    /** the same key finds the rollback that was already started */
    request_key: Type.String({ minLength: 8, maxLength: 100 }),
    ticket_id: Type.Optional(Uuid),
    /** which of the plugin's notice kinds the result is told under; left out: nobody is told */
    notify_kind: Type.Optional(Type.String({ maxLength: 32 })),
  },
  { additionalProperties: false },
);
export type StartRollbackRequest = Static<typeof StartRollbackRequest>;

export const RollbackQuery = Type.Object({
  environment_id: Type.Optional(Uuid),
  repo_id: Type.Optional(Uuid),
  limit: Type.Optional(Type.Integer({ minimum: 1, maximum: 100 })),
});
export type RollbackQuery = Static<typeof RollbackQuery>;

export const VerifyRollbackRequest = Type.Object(
  {
    result: Type.Union([Type.Literal('passed'), Type.Literal('failed')]),
    note: Type.Optional(Type.String({ maxLength: 1000 })),
  },
  { additionalProperties: false },
);
export type VerifyRollbackRequest = Static<typeof VerifyRollbackRequest>;

/** The three results are kept apart: asked for, configured, working again (06 §7.4 item 4). */
export const RollbackVerification = Type.Object({
  readback: Type.Union([
    Type.Literal('pending'),
    Type.Literal('matched'),
    Type.Literal('mismatch'),
    Type.Literal('unknown'),
  ]),
  /** items that were not as expected when read back */
  readback_keys: Type.Optional(Type.Array(Type.String())),
  business: Type.Union([Type.Literal('pending'), Type.Literal('passed'), Type.Literal('failed')]),
  business_note: Type.Optional(Type.String()),
  business_by: Type.Optional(Type.String()),
  business_at: Type.Optional(Type.String()),
});
export type RollbackVerification = Static<typeof RollbackVerification>;

export interface RollbackRow {
  id: string;
  repo_id: string;
  repo_path: string;
  environment_id: string;
  environment_name: string;
  status: RollbackStatus;
  failure: RollbackFailure | null;
  /** as the provider said it */
  error: string | null;
  method: RollbackMethod | null;
  command: string | null;
  from: { revision: string; version: string | null; commit: string | null };
  to: { revision: string; version: string | null; commit: string | null };
  /** the rows that changed */
  changes: RollbackDiffRow[];
  affected_repos: string[];
  verification: RollbackVerification;
  reason: string;
  operator_id: string;
  operator_name: string;
  ticket_id: string | null;
  /** whose release brought the version it took off; null: not released from here */
  undone_ticket: { id: string; no: string } | null;
  /** releases it paused, by number (R-12) */
  paused_releases: string[];
  created_at: string;
  finished_at: string | null;
}
