// What a round leaves for its reviewer (docs/06 §6.2; designs PC-代码改动, PC-证据, PC-执行日志报错):
// the diff snapshots and step logs the executor uploads as evidence files, and the page's view of
// them. The snapshots make the change readable without the code platform.
import { Type, type Static } from 'typebox';
import type { BrowserStep } from './browser-repro.ts';

/** Content types of evidence files; the server derives kind and file name from them. */
export const EVIDENCE_TYPES = {
  screenshot: 'image/png',
  diff: 'application/vnd.cloudcraft.diff+json',
  log: 'application/vnd.cloudcraft.log+json',
  /** the browser run as a video, with replay.json beside it (06 §5.2) */
  video: 'video/mp4',
  replay: 'application/vnd.cloudcraft.replay+json',
  /** Playwright trace of a run that did not go as expected; kept for a few days only (06 §2.10) */
  trace: 'application/zip',
} as const;
export type EvidenceKind = keyof typeof EVIDENCE_TYPES;

const EXT: Record<string, string> = {
  [EVIDENCE_TYPES.screenshot]: 'png',
  [EVIDENCE_TYPES.video]: 'mp4',
  [EVIDENCE_TYPES.trace]: 'zip',
};
/** The file an evidence is kept in: its sha256 and an extension by type (.json for the data ones). */
export const evidenceFileName = (sha256: string, contentType: string) =>
  `${sha256}.${EXT[contentType] ?? 'json'}`;

/** Names of a browser run's recording files under its side (evidenceName). */
export const RECORDING_NAMES = {
  video: 'replay.mp4',
  replay: 'replay.json',
  trace: 'trace.zip',
} as const;

/**
 * replay.json (06 §5.2): when each step of the recorded run happened, on the video's clock, and where
 * it acted (box normalized to the viewport, 0–1), so the page draws click rings over the video itself.
 */
export interface ReplayFile {
  schema: 1;
  duration_ms: number;
  viewport: { width: number; height: number };
  steps: {
    step: number;
    op: string;
    ok: boolean;
    start_ms: number;
    end_ms: number;
    box: { x: number; y: number; w: number; h: number } | null;
    /** the page's new errors while the step ran (redacted) */
    errors: string[];
  }[];
}

/** Names of the uploaded files that are not screenshots; the number is the repo's place in changes. */
export const diffName = (vs: 'base' | 'prev', index: number) => `diff-${vs}-${index}`;
export const STEP_LOG_NAME = 'step-log';

/** Why a file's change is not in the snapshot; never shown as "no change". */
export type DiffNotLoaded = 'binary' | 'too_large';

export interface DiffFile {
  path: string;
  status: 'A' | 'M' | 'D';
  added: number;
  deleted: number;
  /** unified diff from the first @@ on; null when it is not loaded */
  patch: string | null;
  /** the patch holds the whole file as context, so any line can be unfolded */
  full: boolean;
  not_loaded: DiffNotLoaded | null;
}

/** One repository's change, against where the fix started or against the round before. */
export interface DiffSnapshot {
  schema: 1;
  repo: string;
  vs: 'base' | 'prev';
  from_sha: string;
  to_sha: string;
  files: DiffFile[];
}

export interface StepLogLine {
  text: string;
  /** ISO time when the source knows it (engine events) */
  at?: string;
  level?: 'warn' | 'error';
}

/** One command or phase of a step. */
export interface StepLogSection {
  /** e.g. head-tests, base-repro, browser-head, deps, agent */
  kind: string;
  repo?: string;
  exit_code?: number;
  /** a base repro is right when it fails; absent when there is nothing to judge */
  ok?: boolean;
  lines: StepLogLine[];
  /** lines left out at the start */
  omitted: number;
}

export interface StepLog {
  schema: 1;
  sections: StepLogSection[];
}

// ---------- GET /v1/workspaces/:ws/tickets/:id/rounds/:no ----------

export interface RoundRepoChange {
  repo: string;
  branch: string;
  base_sha: string;
  head_sha: string;
  /** the head of the round delivered before this one, when there is one */
  prev_sha: string | null;
  /** the facts of the delivery ("M src/a.ts"), known even without a snapshot */
  files: string[];
  added: number;
  deleted: number;
  /** evidence ids of the snapshots; null when the executor did not send one */
  base_diff: string | null;
  prev_diff: string | null;
}

export interface RoundImage {
  /** null when the executor's upload did not arrive */
  evidence_id: string | null;
  name: string;
  sha256: string;
  side: 'before' | 'after';
  captured_at: string | null;
  /** the file was cleaned up after its retention time */
  purged: boolean;
}

/** How one step went on one build; start / end on that build's video, null without one. */
export interface RoundStepRun {
  ok: boolean;
  error: string | null;
  actual: string | null;
  start_ms: number | null;
  end_ms: number | null;
}

/** One step of the browser repro on both builds. */
export interface RoundBrowserStep {
  plan: BrowserStep;
  before: RoundStepRun | null;
  after: RoundStepRun | null;
}

/** The recorded browser run of one build (06 §5.2); trace only for a run that went unexpectedly. */
export interface RoundVideo {
  side: 'before' | 'after';
  /** null when the upload did not arrive */
  video_id: string | null;
  replay_id: string | null;
  trace_id: string | null;
  duration_ms: number;
  purged: boolean;
  trace_purged: boolean;
}

/** One repro test file, run before and after the fix (exit codes of its repository's run). */
export interface RoundTestRun {
  path: string;
  before: number | null;
  after: number | null;
}

export interface RoundLogAttempt {
  attempt_no: number;
  /** the executor could not run the attempt before it: this one started by itself (06 §5.8) */
  auto_retry: boolean;
  status: string;
  started_at: string | null;
  finished_at: string | null;
  error: string | null;
  /** why it did not run: a condition, or kept from an earlier round (round:<no>) */
  skip_reason: string | null;
  log_id: string | null;
  /** what a plugin step said back (06 §12.2); it has no log of its own */
  output: string | null;
  /** screenshots taken in this attempt */
  images: RoundImage[];
}

export interface RoundLogStep {
  key: string;
  title: string | null;
  node_kind: string;
  /** pending until its first attempt */
  status: string;
  attempts: RoundLogAttempt[];
}

export const REVIEW_MARK_KINDS = ['file', 'evidence'] as const;
/** What the caller has looked at: their own note, never a gate (06 §6.2). */
export const SetReviewMark = Type.Object({
  kind: Type.Enum([...REVIEW_MARK_KINDS]),
  /** file: "<repo>/<path>"; evidence: the screenshot's name */
  key: Type.String({ minLength: 1, maxLength: 600 }),
  seen: Type.Boolean(),
});
export type SetReviewMark = Static<typeof SetReviewMark>;

export interface RoundRecord {
  round_no: number;
  /** the round delivered before this one, what "against the last round" compares with */
  prev_round_no: number | null;
  delivered_at: string | null;
  repos: RoundRepoChange[];
  images: RoundImage[];
  videos: RoundVideo[];
  browser: { repo: string; env_url: string; steps: RoundBrowserStep[] } | null;
  tests: RoundTestRun[];
  /** the host's verdict of the delivery */
  checks: { key: string; ok: boolean }[];
  steps: RoundLogStep[];
  /** the caller's marks as "<kind>:<key>" */
  seen: string[];
}
