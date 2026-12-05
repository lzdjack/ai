// RunnerTransport (docs/06 §5.3a, §2.12): how an executor talks to cc-app. Executors never connect
// to the database; every call is authenticated by the runner's long-term secret, and every write-back
// carries the lease token and fence it was handed, so a runner that lost its lease cannot write.
//
// Implemented now (E1): registerRunner, heartbeatAndPoll, completeRoundStep, over HTTP POST with JSON
// bodies of at most RUNNER_FRAME_LIMIT bytes. A step's log goes up whole when the step ends
// (uploadEvidence, P11a); reportRoundEvent and streamLogChunk are not there yet.
import { Type, type Static } from 'typebox';
import { EVIDENCE_TYPES } from './round-record.ts';

/** control frames stay small; logs, recordings and bundles go through presigned uploads */
export const RUNNER_FRAME_LIMIT = 64 * 1024;
/** structured output of one step, inside a frame */
export const STEP_OUTPUT_LIMIT = 16 * 1024;

export const RUNNER_PATHS = {
  registerRunner: '/v1/runner/register',
  heartbeatAndPoll: '/v1/runner/heartbeat',
  completeRoundStep: '/v1/runner/complete',
  fetchCredential: '/v1/runner/credential',
  uploadEvidence: '/v1/runner/evidence',
  uploadArtifact: '/v1/runner/artifact',
  fetchArtifact: '/v1/runner/artifact/fetch',
  fetchStepSecrets: '/v1/runner/step-secrets',
  checkAncestry: '/v1/runner/ancestry',
  mergeOnServer: '/v1/runner/merge',
  providerCall: '/v1/runner/provider-call',
} as const;

/** A built target's files in one upload (M1: the server keeps them on disk, 06 §7.1 craft build). */
export const ARTIFACT_LIMIT = 16 * 1024 * 1024;

/**
 * One evidence file (screenshot, diff snapshot, step log) per upload; M1 keeps them on the server's
 * disk (06 §6.2).
 */
export const EVIDENCE_LIMIT = 16 * 1024 * 1024;

/** Prefix of the one-time enrollment token; the long-term secret has its own prefix. */
export const ENROLL_TOKEN_PREFIX = 'cc_run_live_';
export const RUNNER_SECRET_PREFIX = 'cc_run_key_';

export const RegisterRunnerRequest = Type.Object({
  enroll_token: Type.String({ minLength: 20, maxLength: 200 }),
  /** X25519 public key (base64 SPKI DER) of the bot_exec key pair; the private key stays on the host */
  bot_exec_public_key: Type.Optional(Type.String({ minLength: 40, maxLength: 200 })),
  /**
   * The release executor's key instead (06 §2.10 release_exec domain): personal accounts are sealed
   * only to it. A runner registers exactly one of the two.
   */
  release_exec_public_key: Type.Optional(Type.String({ minLength: 40, maxLength: 200 })),
  /** sha256 of the long-term secret the runner generated; the secret itself is never sent */
  secret_sha256: Type.String({ pattern: '^[0-9a-f]{64}$' }),
});
export type RegisterRunnerRequest = Static<typeof RegisterRunnerRequest>;

export const RegisterRunnerResponse = Type.Object({
  runner_id: Type.String({ format: 'uuid' }),
  workspace_id: Type.String({ format: 'uuid' }),
  lease_seconds: Type.Integer(),
  poll_ms: Type.Integer(),
});
export type RegisterRunnerResponse = Static<typeof RegisterRunnerResponse>;

export const LeaseRef = Type.Object({
  work_item_id: Type.String({ format: 'uuid' }),
  lease_token: Type.String({ format: 'uuid' }),
});
export type LeaseRef = Static<typeof LeaseRef>;

/** What the executor's machine is and how busy it is (设置 → 执行器); never a path or an account. */
export const RunnerHost = Type.Object({
  os: Type.String({ maxLength: 40 }),
  arch: Type.String({ maxLength: 20 }),
  cpus: Type.Integer({ minimum: 0 }),
  memory_gb: Type.Integer({ minimum: 0 }),
  /** shares in use, 0..1 */
  cpu_used: Type.Number({ minimum: 0, maximum: 1 }),
  /** null where the system does not tell (macOS counts its file cache as used) */
  // null first: the validator would otherwise read it as 0
  memory_used: Type.Union([Type.Null(), Type.Number({ minimum: 0, maximum: 1 })]),
  slots: Type.Integer({ minimum: 0, maximum: 32 }),
  version: Type.String({ maxLength: 40 }),
  /** the engine plugin it loaded; the release executor has none */
  engine: Type.Union([
    Type.Object({
      id: Type.String({ maxLength: 80 }),
      name: Type.String({ maxLength: 80 }),
      version: Type.String({ maxLength: 40 }),
    }),
    Type.Null(),
  ]),
});
export type RunnerHost = Static<typeof RunnerHost>;

/**
 * What became of a person's note sent while the step runs (06 §5.5). read: the engine has it and
 * the AI has not said more; adopted / declined: what it answered with ack_supplement.
 */
export const SUPPLEMENT_STATUSES = ['sent', 'read', 'adopted', 'declined'] as const;
export type SupplementStatus = (typeof SUPPLEMENT_STATUSES)[number];

export const SupplementAck = Type.Object({
  id: Type.String({ format: 'uuid' }),
  status: Type.Union([Type.Literal('read'), Type.Literal('adopted'), Type.Literal('declined')]),
  note: Type.Optional(Type.String({ maxLength: 500 })),
});
export type SupplementAck = Static<typeof SupplementAck>;

export const HeartbeatRequest = Type.Object({
  /** steps the runner can take on now; 0 just renews */
  free_slots: Type.Integer({ minimum: 0, maximum: 32 }),
  /** leases the runner is still working on */
  leases: Type.Array(LeaseRef, { maxItems: 64 }),
  host: Type.Optional(RunnerHost),
  /** what became of people's notes in the steps it holds */
  supplements: Type.Optional(
    Type.Array(
      Type.Object({ work_item_id: Type.String({ format: 'uuid' }), ...SupplementAck.properties }),
      { maxItems: 100 },
    ),
  ),
});
export type HeartbeatRequest = Static<typeof HeartbeatRequest>;

export const RepoSpec = Type.Object({
  id: Type.String(),
  name: Type.String(),
  clone_url: Type.String(),
  ref: Type.String(),
  build_command: Type.String(),
  /** runs the repo's tests; extra arguments are test files (replay, 06 §5.7) */
  test_command: Type.Optional(Type.String()),
  typecheck_command: Type.Optional(Type.String()),
  /**
   * How a fix of this repo is checked (06 §5.7): 'browser_dist_replace' also replays a browser repro
   * on the test environment with the repo's build output swapped in; default 'test_suite'.
   */
  verify_strategy: Type.Optional(
    Type.Union([Type.Literal('test_suite'), Type.Literal('browser_dist_replace')]),
  ),
  /** build output directory, relative to the repo (browser_dist_replace) */
  dist_dir: Type.Optional(Type.String()),
  /**
   * URL prefixes of this app's assets on the environment page, absolute or a path on the page's
   * origin, e.g. /assets/ (06 §5.2 DistAssetMatcher)
   */
  asset_url_patterns: Type.Optional(Type.Array(Type.String())),
  /** secret the executor fetches as an envelope to clone and push (06 §2.10); none: public or local */
  credential_ref: Type.Optional(Type.String({ format: 'uuid' })),
});
export type RepoSpec = Static<typeof RepoSpec>;

/** One node run handed to a runner, with everything it needs except credentials. */
export const StepAssignment = Type.Object({
  work_item_id: Type.String({ format: 'uuid' }),
  lease_token: Type.String({ format: 'uuid' }),
  fence: Type.Integer(),
  lease_expires_at: Type.String(),
  flow_instance_id: Type.String({ format: 'uuid' }),
  node_run_id: Type.String({ format: 'uuid' }),
  node_key: Type.String(),
  node_kind: Type.String(),
  attempt_no: Type.Integer(),
  /** set for per_repo nodes */
  repo_id: Type.Union([Type.String(), Type.Null()]),
  config: Type.Record(Type.String(), Type.Unknown()),
  /** the round's repos in dependency order (frozen in the plan) */
  repos: Type.Array(RepoSpec),
});
export type StepAssignment = Static<typeof StepAssignment>;

export const HeartbeatResponse = Type.Object({
  /** leases that are gone: stop that work now, its result will be refused */
  lost: Type.Array(Type.String({ format: 'uuid' })),
  assigned: Type.Array(StepAssignment),
  poll_ms: Type.Integer(),
  /**
   * An admin set this runner to drain (06 §13.5): it is handed nothing new and may be restarted once
   * its running steps are written back. Optional so older executors keep working.
   */
  drain_mode: Type.Optional(Type.Boolean()),
  /** people's notes for AI steps it runs (06 §5.5), until it reports them read */
  supplements: Type.Optional(
    Type.Array(
      Type.Object({
        work_item_id: Type.String({ format: 'uuid' }),
        id: Type.String({ format: 'uuid' }),
        text: Type.String(),
      }),
    ),
  ),
});
export type HeartbeatResponse = Static<typeof HeartbeatResponse>;

export const CompleteStepRequest = Type.Object({
  work_item_id: Type.String({ format: 'uuid' }),
  lease_token: Type.String({ format: 'uuid' }),
  fence: Type.Integer(),
  /**
   * asked: an AI step stopped to ask people (output.question, 06 §5.6); the flow waits for the
   * answer and runs the step again
   */
  outcome: Type.Union([Type.Literal('done'), Type.Literal('failed'), Type.Literal('asked')]),
  /** what the step found, e.g. per-repo build results with timings and an output tail */
  output: Type.Record(Type.String(), Type.Unknown()),
  error: Type.Optional(Type.String({ maxLength: 4000 })),
  /**
   * With outcome failed: the step could not be run (the engine crashed, the model was not reachable,
   * dependencies would not install), as opposed to what it found. The server may run it again by
   * itself (06 §5.8); without it a failure waits for people.
   */
  retryable: Type.Optional(Type.Boolean()),
  /**
   * The runner keeps the flow's workspace and wants the flow's next sandbox step, if the write-back
   * opened one: a segment of execution nodes stays on one runner (06 §2.12). False while draining.
   */
  take_next: Type.Optional(Type.Boolean()),
  /** what became of people's notes the step got, not yet told with a heartbeat (06 §5.5) */
  supplements: Type.Optional(Type.Array(SupplementAck, { maxItems: 100 })),
});
export type CompleteStepRequest = Static<typeof CompleteStepRequest>;

/**
 * How a step's error starts when the workspace earlier steps worked in is not on this executor any
 * more: running the same step again would not find it either.
 */
export const WORKSPACE_LOST = 'workspace_lost';

export const CompleteStepResponse = Type.Object({
  accepted: Type.Boolean(),
  /** the flow's next sandbox step, already leased to this runner (only with take_next) */
  next: Type.Optional(StepAssignment),
});
export type CompleteStepResponse = Static<typeof CompleteStepResponse>;

/** Error codes a runner reacts to (ApiError.code). */
export const RUNNER_ERRORS = {
  unauthorized: 'runner.unauthorized',
  leaseLost: 'runner.lease_lost',
  outputTooLarge: 'runner.output_too_large',
} as const;

/** The credential of one repo of a step the runner holds, sealed to the runner's bot_exec key. */
export const FetchCredentialRequest = Type.Object({
  work_item_id: Type.String({ format: 'uuid' }),
  lease_token: Type.String({ format: 'uuid' }),
  fence: Type.Integer(),
  secret_id: Type.String({ format: 'uuid' }),
});
export type FetchCredentialRequest = Static<typeof FetchCredentialRequest>;

/** An evidence file of the step this runner holds; the server checks the lease and the sha256. */
export const UploadEvidenceRequest = Type.Object({
  work_item_id: Type.String({ format: 'uuid' }),
  lease_token: Type.String({ format: 'uuid' }),
  fence: Type.Integer(),
  name: Type.String({ pattern: '^[A-Za-z0-9._-]{1,120}$' }),
  sha256: Type.String({ pattern: '^[0-9a-f]{64}$' }),
  content_type: Type.Enum(Object.values(EVIDENCE_TYPES)),
  data_base64: Type.String({ maxLength: Math.ceil((EVIDENCE_LIMIT * 4) / 3) + 4 }),
});
export type UploadEvidenceRequest = Static<typeof UploadEvidenceRequest>;

/** Name of a replay screenshot as uploaded and as the delivery card lists it (base / head side). */
export const evidenceName = (side: 'base' | 'head', name: string) =>
  `${side}-${name}`.replace(/[^A-Za-z0-9._-]/g, '_').slice(0, 120);

/** Lease of the step a call is about; every runner call below is refused without it. */
export const HeldLease = Type.Object({
  work_item_id: Type.String({ format: 'uuid' }),
  lease_token: Type.String({ format: 'uuid' }),
  fence: Type.Integer(),
});
export type HeldLease = Static<typeof HeldLease>;

/** craft build output of a release step (build sandbox): the files, base64, with their sha256. */
export const UploadArtifactRequest = Type.Object({
  ...HeldLease.properties,
  version: Type.String({ minLength: 1, maxLength: 100 }),
  commit: Type.String({ pattern: '^[0-9a-f]{40}$' }),
  files: Type.Array(
    Type.Object({
      path: Type.String({ minLength: 1, maxLength: 300 }),
      sha256: Type.String({ pattern: '^[0-9a-f]{64}$' }),
      data_base64: Type.String(),
    }),
    { minItems: 1, maxItems: 2000 },
  ),
});
export type UploadArtifactRequest = Static<typeof UploadArtifactRequest>;

export const FetchArtifactRequest = Type.Object({
  ...HeldLease.properties,
  sha256: Type.String({ pattern: '^[0-9a-f]{64}$' }),
});
export type FetchArtifactRequest = Static<typeof FetchArtifactRequest>;

/**
 * What a release step needs from connectors, sealed to the release executor's key: the shared
 * connector (settings + credential) and the acting person's own account. The server decides whose
 * account from the step (who reviewed the MR, who clicked release or retry); the executor cannot ask.
 */
export interface StepSecrets {
  plugin_id: string;
  config: Record<string, unknown>;
  credential: Record<string, unknown>;
  personal: Record<string, unknown>;
  /**
   * The connector is one of a connector service (06 §12.5): only the server may call it, so the step's
   * calls go there (merge: mergeOnServer; release and rollback: providerCall) and no secret comes here.
   */
  served?: { category: 'code_source' | 'release' };
}

/** What a release or rollback step on a served connector has the server do; the account is the step's. */
export const PROVIDER_CALLS = [
  'publish',
  'release',
  'current',
  'history',
  'snapshot',
  'rollback',
] as const;
export type ProviderCallMethod = (typeof PROVIDER_CALLS)[number];
export const ProviderCallRequest = Type.Object({
  ...HeldLease.properties,
  method: Type.Union([
    Type.Literal('publish'),
    Type.Literal('release'),
    Type.Literal('current'),
    Type.Literal('history'),
    Type.Literal('snapshot'),
    Type.Literal('rollback'),
  ]),
  /** the provider method's arguments after its context, by name; publish names files by sha256 */
  args: Type.Record(Type.String(), Type.Unknown()),
});
export type ProviderCallRequest = Static<typeof ProviderCallRequest>;
export const ProviderCallResult = Type.Object({ result: Type.Unknown() });
export type ProviderCallResult = Static<typeof ProviderCallResult>;

export const CheckAncestryRequest = Type.Object({
  ...HeldLease.properties,
  repo_id: Type.String({ format: 'uuid' }),
  ancestor: Type.String({ pattern: '^[0-9a-f]{40}$' }),
  descendant: Type.String({ pattern: '^[0-9a-f]{40}$' }),
});
export type CheckAncestryRequest = Static<typeof CheckAncestryRequest>;

/**
 * The merge step of a repository bound to a service (06 §12.5): the server merges, calling the
 * service's slot or the core's own Git, since only it may call the service. The server takes what to
 * merge from the step, not from here; this only says which step.
 */
export const MergeOnServerResult = Type.Object({
  merge_sha: Type.Union([Type.String(), Type.Null()]),
  read_back: Type.Boolean(),
  /** set when the merge was refused (MergeRefusal) */
  refusal: Type.Union([Type.String(), Type.Null()]),
  error: Type.Union([Type.String(), Type.Null()]),
});
export type MergeOnServerResult = Static<typeof MergeOnServerResult>;
