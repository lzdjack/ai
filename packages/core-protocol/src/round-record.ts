// What a round leaves for its reviewer (docs/06 §6.2; designs PC-代码改动, PC-证据, PC-执行日志报错):
// the diff snapshots and step logs the executor uploads as evidence files, and the page's view of
// them. The snapshots make the change readable without the code platform.
import { Type, type Static } from 'typebox';
import { BrowserStep, NoPage } from './browser-repro.ts';
import { Nullable } from './schema-kit.ts';

const Side = Type.Union([Type.Literal('before'), Type.Literal('after')]);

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
  'image/jpeg': 'jpg',
  'video/quicktime': 'mov',
  'video/webm': 'webm',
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
export const ReplayFile = Type.Object({
  schema: Type.Literal(1),
  duration_ms: Type.Number(),
  viewport: Type.Object({ width: Type.Number(), height: Type.Number() }),
  steps: Type.Array(
    Type.Object({
      step: Type.Integer(),
      op: Type.String(),
      ok: Type.Boolean(),
      start_ms: Type.Number(),
      end_ms: Type.Number(),
      box: Nullable(
        Type.Object({ x: Type.Number(), y: Type.Number(), w: Type.Number(), h: Type.Number() }),
      ),
      /** the page's new errors while the step ran (redacted) */
      errors: Type.Array(Type.String()),
    }),
  ),
});
export type ReplayFile = Static<typeof ReplayFile>;

/** Names of the uploaded files that are not screenshots; the number is the repo's place in changes. */
export const diffName = (vs: 'base' | 'prev', index: number) => `diff-${vs}-${index}`;
export const STEP_LOG_NAME = 'step-log';

/** Why a file's change is not in the snapshot; never shown as "no change". */
export const DiffNotLoaded = Type.Union([Type.Literal('binary'), Type.Literal('too_large')]);
export type DiffNotLoaded = Static<typeof DiffNotLoaded>;

export const DiffFile = Type.Object({
  path: Type.String(),
  status: Type.Union([Type.Literal('A'), Type.Literal('M'), Type.Literal('D')]),
  added: Type.Integer(),
  deleted: Type.Integer(),
  /** unified diff from the first @@ on; null when it is not loaded */
  patch: Nullable(Type.String()),
  /** the patch holds the whole file as context, so any line can be unfolded */
  full: Type.Boolean(),
  not_loaded: Nullable(DiffNotLoaded),
});
export type DiffFile = Static<typeof DiffFile>;

/** One repository's change, against where the fix started or against the round before. */
export const DiffSnapshot = Type.Object({
  schema: Type.Literal(1),
  repo: Type.String(),
  vs: Type.Union([Type.Literal('base'), Type.Literal('prev')]),
  from_sha: Type.String(),
  to_sha: Type.String(),
  files: Type.Array(DiffFile),
});
export type DiffSnapshot = Static<typeof DiffSnapshot>;

export const StepLogLine = Type.Object({
  text: Type.String(),
  /** ISO time when the source knows it (engine events) */
  at: Type.Optional(Type.String()),
  level: Type.Optional(Type.Union([Type.Literal('warn'), Type.Literal('error')])),
});
export type StepLogLine = Static<typeof StepLogLine>;

/** One command or phase of a step. */
export const StepLogSection = Type.Object({
  /** e.g. head-tests, base-repro, browser-head, deps, agent */
  kind: Type.String(),
  repo: Type.Optional(Type.String()),
  exit_code: Type.Optional(Type.Integer()),
  /** a base repro is right when it fails; absent when there is nothing to judge */
  ok: Type.Optional(Type.Boolean()),
  lines: Type.Array(StepLogLine),
  /** lines left out at the start */
  omitted: Type.Integer(),
});
export type StepLogSection = Static<typeof StepLogSection>;

export const StepLog = Type.Object({
  schema: Type.Literal(1),
  sections: Type.Array(StepLogSection),
});
export type StepLog = Static<typeof StepLog>;

// ---------- GET /v1/workspaces/:ws/tickets/:id/rounds/:no ----------

export const RoundRepoChange = Type.Object({
  repo: Type.String(),
  branch: Type.String(),
  base_sha: Type.String(),
  head_sha: Type.String(),
  /** the head of the round delivered before this one, when there is one */
  prev_sha: Nullable(Type.String()),
  /** the facts of the delivery ("M src/a.ts"), known even without a snapshot */
  files: Type.Array(Type.String()),
  added: Type.Integer(),
  deleted: Type.Integer(),
  /** evidence ids of the snapshots; null when the executor did not send one */
  base_diff: Nullable(Type.String()),
  prev_diff: Nullable(Type.String()),
});
export type RoundRepoChange = Static<typeof RoundRepoChange>;

export const RoundImage = Type.Object({
  /** null when the executor's upload did not arrive */
  evidence_id: Nullable(Type.String()),
  name: Type.String(),
  sha256: Type.String(),
  side: Side,
  captured_at: Nullable(Type.String()),
  /** the file was cleaned up after its retention time */
  purged: Type.Boolean(),
});
export type RoundImage = Static<typeof RoundImage>;

/** How one step went on one build; start / end on that build's video, null without one. */
export const RoundStepRun = Type.Object({
  ok: Type.Boolean(),
  error: Nullable(Type.String()),
  actual: Nullable(Type.String()),
  start_ms: Nullable(Type.Number()),
  end_ms: Nullable(Type.Number()),
});
export type RoundStepRun = Static<typeof RoundStepRun>;

/** One step of the browser repro on both builds. */
export const RoundBrowserStep = Type.Object({
  plan: BrowserStep,
  before: Nullable(RoundStepRun),
  after: Nullable(RoundStepRun),
});
export type RoundBrowserStep = Static<typeof RoundBrowserStep>;

/** The recorded browser run of one build (06 §5.2); trace only for a run that went unexpectedly. */
export const RoundVideo = Type.Object({
  side: Side,
  /** null when the upload did not arrive */
  video_id: Nullable(Type.String()),
  replay_id: Nullable(Type.String()),
  trace_id: Nullable(Type.String()),
  duration_ms: Type.Number(),
  /** why there is no video: the executor has no encoder, or it failed (06 §16.21 第 16 条) */
  no_video: Nullable(Type.Enum(['no_encoder', 'encode_failed'])),
  purged: Type.Boolean(),
  trace_purged: Type.Boolean(),
});
export type RoundVideo = Static<typeof RoundVideo>;

/** One repro test file, run before and after the fix (exit codes of its repository's run). */
export const RoundTestRun = Type.Object({
  path: Type.String(),
  before: Nullable(Type.Integer()),
  after: Nullable(Type.Integer()),
});
export type RoundTestRun = Static<typeof RoundTestRun>;

export const RoundLogAttempt = Type.Object({
  attempt_no: Type.Integer(),
  /** the executor could not run the attempt before it: this one started by itself (06 §5.8) */
  auto_retry: Type.Boolean(),
  /** the machine check sent the work back to the AI by itself before this attempt (06 §5.7) */
  returned: Type.Boolean(),
  status: Type.String(),
  started_at: Nullable(Type.String()),
  finished_at: Nullable(Type.String()),
  error: Nullable(Type.String()),
  /** why it did not run: a condition, or kept from an earlier round (round:<no>) */
  skip_reason: Nullable(Type.String()),
  log_id: Nullable(Type.String()),
  /** what a plugin step said back (06 §12.2), or what the step that writes the acceptance tests came
   * to: neither has a log of its own */
  output: Nullable(Type.String()),
  /** screenshots taken in this attempt */
  images: Type.Array(RoundImage),
});
export type RoundLogAttempt = Static<typeof RoundLogAttempt>;

export const RoundLogStep = Type.Object({
  key: Type.String(),
  title: Nullable(Type.String()),
  node_kind: Type.String(),
  /** pending until its first attempt */
  status: Type.String(),
  attempts: Type.Array(RoundLogAttempt),
});
export type RoundLogStep = Static<typeof RoundLogStep>;

export const REVIEW_MARK_KINDS = ['file', 'evidence'] as const;
/** What the caller has looked at: their own note, never a gate (06 §6.2). */
export const SetReviewMark = Type.Object({
  kind: Type.Enum([...REVIEW_MARK_KINDS]),
  /** file: "<repo>/<path>"; evidence: the screenshot's name */
  key: Type.String({ minLength: 1, maxLength: 600 }),
  seen: Type.Boolean(),
});
export type SetReviewMark = Static<typeof SetReviewMark>;

export const RoundRecord = Type.Object({
  round_no: Type.Integer(),
  /** the round delivered before this one, what "against the last round" compares with */
  prev_round_no: Nullable(Type.Integer()),
  delivered_at: Nullable(Type.String()),
  repos: Type.Array(RoundRepoChange),
  images: Type.Array(RoundImage),
  videos: Type.Array(RoundVideo),
  browser: Nullable(
    Type.Object({
      repo: Type.String(),
      env_url: Type.String(),
      steps: Type.Array(RoundBrowserStep),
    }),
  ),
  /** why the page shows nothing about the fix, as on the delivery card (06 §16.21) */
  no_page: Nullable(NoPage),
  /**
   * the round's repos whose fix can be checked on a page (verify_strategy browser_dist_replace, frozen
   * when the round started); empty when the project turned the browser repro off
   */
  browser_repos: Type.Array(Type.String()),
  /**
   * the retest of this round after it went to a test environment (06 §2.6 test_records); null until
   * it was sent there. Several repos released together count as one: pending while any waits.
   */
  retest: Nullable(
    Type.Object({
      outcome: Type.Enum(['pending', 'passed', 'rejected']),
      version: Nullable(Type.String()),
      entry_url: Type.String(),
      tester: Type.String(),
      /** the caller is the one to retest */
      mine: Type.Boolean(),
      sent_at: Type.String(),
      decided_at: Nullable(Type.String()),
      comment: Nullable(Type.String()),
    }),
  ),
  /** its workflow has the round retested in a test environment; false: there is no retest to wait for */
  retest_planned: Type.Boolean(),
  tests: Type.Array(RoundTestRun),
  /** the host's verdict of the delivery */
  checks: Type.Array(Type.Object({ key: Type.String(), ok: Type.Boolean() })),
  steps: Type.Array(RoundLogStep),
  /** the caller's marks as "<kind>:<key>" */
  seen: Type.Array(Type.String()),
});
export type RoundRecord = Static<typeof RoundRecord>;
