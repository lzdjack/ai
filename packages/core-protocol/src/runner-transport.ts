// RunnerTransport (docs/06 §5.3a, §2.12): how an executor talks to cc-app. Executors never connect
// to the database and open no port: control calls go through one outbound WebSocket tunnel
// (RUNNER_TUNNEL_PATH), frames of at most RUNNER_FRAME_LIMIT bytes; enrollment and files (evidence,
// artifacts) are outbound HTTPS. Every call is authenticated by the runner's long-term secret, every
// write-back carries the lease token and fence it was handed, so a runner that lost its lease cannot
// write, and is signed with the runner's attest key, so a result nobody signed is refused.
import { Type, type Static } from 'typebox';
import { CredentialEnvelope } from './connectors.ts';
import { EVIDENCE_TYPES } from './round-record.ts';

/** control frames stay small; logs, recordings and bundles go through presigned uploads */
export const RUNNER_FRAME_LIMIT = 64 * 1024;
/** structured output of one step, inside a frame */
export const STEP_OUTPUT_LIMIT = 16 * 1024;

/** Calls that are not control frames: enrollment (no secret yet) and files, over HTTPS. */
export const RUNNER_PATHS = {
  registerRunner: '/v1/runner/register',
  uploadEvidence: '/v1/runner/evidence',
  uploadArtifact: '/v1/runner/artifact',
  fetchArtifact: '/v1/runner/artifact/fetch',
  /**
   * Model traffic of an executor on another machine (M3j): its sandbox's requests, forwarded by the
   * server to its model proxy, so the model credential never leaves the server. Streams, so it is
   * not a control frame; signed in with RUNNER_MODEL_AUTH, the round token stays the request's own.
   */
  model: '/v1/runner/llm',
  /**
   * The Git proxy (06 §16.2 D9, §16.13; AC4d-2): `<git>/<repo_id>` stands for a repository of the step,
   * reached with the short-lived token of RunnerGitAccess; pushes pass the step's push rules first.
   */
  git: '/v1/runner/git',
} as const;

/** The header an executor signs its model traffic with: `<runner_id>:<secret>` (M3j). */
export const RUNNER_MODEL_AUTH = 'x-cc-runner';

/** The control tunnel: the executor dials out, says hello with its secret, then sends calls. */
export const RUNNER_TUNNEL_PATH = '/v1/runner/tunnel';

/** Control calls through the tunnel (TunnelRequest.method). */
export const RUNNER_RPCS = [
  'heartbeatAndPoll',
  'completeRoundStep',
  'fetchCredential',
  'fetchGitAccess',
  'reportPush',
  'fetchStepSecrets',
  'checkAncestry',
  'mergeOnServer',
  'providerCall',
  'rotateKeys',
  'sealedKeys',
  'openModelRound',
  'closeModelRound',
] as const;
export type RunnerRpc = (typeof RUNNER_RPCS)[number];

/** First frame on a tunnel; the server answers TunnelWelcome or closes with RUNNER_CLOSE.unauthorized. */
export const TunnelHello = Type.Object({
  op: Type.Literal('hello'),
  runner_id: Type.String({ format: 'uuid' }),
  secret: Type.String({ minLength: 20, maxLength: 200 }),
});
export type TunnelHello = Static<typeof TunnelHello>;
export const TunnelWelcome = Type.Object({ op: Type.Literal('welcome') });
export type TunnelWelcome = Static<typeof TunnelWelcome>;

/** One call; any number may be in flight, each answered by its id. */
export const TunnelRequest = Type.Object({
  id: Type.Integer({ minimum: 0 }),
  method: Type.Union(RUNNER_RPCS.map((m) => Type.Literal(m))),
  body: Type.Unknown(),
});
export type TunnelRequest = Static<typeof TunnelRequest>;

/** The answer to a call: its result, or the ApiError an HTTP call would have had, with its status. */
export type TunnelReply =
  | { id: number; result: unknown }
  | { id: number; error: { status: number; code: string; message: string; data?: unknown } };

/**
 * A call to a plugin service the executor runs (06 §12.6 第 4 条, M3t): the server sends it down the
 * tunnel, the executor passes it to the service on its own loopback and sends the answer back. A body
 * goes in base64 parts so no frame is over RUNNER_FRAME_LIMIT; the first part carries the head.
 */
/** base64 characters in one part: with the rest of the frame well under RUNNER_FRAME_LIMIT */
export const PLUGIN_PART_CHARS = 40 * 1024;
/** the largest body a plugin call or answer may have (the MCP client's own limit) */
export const PLUGIN_BODY_LIMIT = 2 * 1024 * 1024;
const PLUGIN_PARTS_MAX = Math.ceil((PLUGIN_BODY_LIMIT * 4) / 3 / PLUGIN_PART_CHARS) + 1;
export const TunnelPluginCall = Type.Object({
  op: Type.Literal('plugin_call'),
  id: Type.String({ maxLength: 40 }),
  part: Type.Integer({ minimum: 0 }),
  parts: Type.Integer({ minimum: 1, maximum: PLUGIN_PARTS_MAX }),
  head: Type.Optional(
    Type.Object({
      module_id: Type.String({ maxLength: 100 }),
      method: Type.Enum(['POST', 'DELETE']),
      /** path and query on the service's loopback address */
      path: Type.String({ maxLength: 500, pattern: '^/' }),
      headers: Type.Record(Type.String(), Type.String()),
    }),
  ),
  data: Type.String(),
});
export type TunnelPluginCall = Static<typeof TunnelPluginCall>;
/** The service's answer, in parts the same way; status 502 when the executor could not reach it. */
export const TunnelPluginReply = Type.Object({
  op: Type.Literal('plugin_reply'),
  id: Type.String({ maxLength: 40 }),
  part: Type.Integer({ minimum: 0 }),
  parts: Type.Integer({ minimum: 1, maximum: PLUGIN_PARTS_MAX }),
  head: Type.Optional(
    Type.Object({
      status: Type.Integer({ minimum: 100, maximum: 599 }),
      headers: Type.Record(Type.String(), Type.String()),
    }),
  ),
  data: Type.String(),
});
export type TunnelPluginReply = Static<typeof TunnelPluginReply>;
/** A body cut into the parts of TunnelPluginCall / TunnelPluginReply (at least one, maybe empty). */
export function pluginParts(body: Buffer): string[] {
  const b64 = body.toString('base64');
  const out: string[] = [];
  for (let i = 0; i < b64.length; i += PLUGIN_PART_CHARS)
    out.push(b64.slice(i, i + PLUGIN_PART_CHARS));
  return out.length ? out : [''];
}
/** Headers a plugin call or answer carries; the rest stay where they are. */
export const PLUGIN_HEADERS = [
  'content-type',
  'accept',
  'authorization',
  'mcp-session-id',
  'mcp-protocol-version',
] as const;

/** Why the server closed a tunnel; the executor does not dial again with the same secret. */
export const RUNNER_CLOSE = {
  /** hello missing, late or with a secret that does not match */
  unauthorized: 4401,
  /** the runner was unbound (解绑) while connected */
  revoked: 4403,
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
  /** Ed25519 public key (base64 SPKI DER) the runner signs its results with (attest) */
  attest_public_key: Type.String({ minLength: 40, maxLength: 200 }),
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

/**
 * How strongly an executor keeps its runs apart from its machine (06 §5.3, `isolation_tier`), weakest
 * first: process — a host process with a clean environment and its own HOME only; process_sandboxed —
 * a host process under the OS sandbox (keys unreadable, writes and network fenced); container — Docker,
 * non-root, no capabilities, its own network.
 */
export const ISOLATION_TIERS = ['process', 'process_sandboxed', 'container'] as const;
export type IsolationTier = (typeof ISOLATION_TIERS)[number];
/** a tier is at least another when it comes no earlier in ISOLATION_TIERS */
export const isolationAtLeast = (have: IsolationTier, need: IsolationTier) =>
  ISOLATION_TIERS.indexOf(have) >= ISOLATION_TIERS.indexOf(need);

/**
 * A plugin service the executor runs (M3t), as it reports it: the revision it was handed, and whether
 * it is up — starting until its port answers; failed with why (the service exited or never came up).
 */
export const RunnerPluginState = Type.Object({
  module_id: Type.String({ maxLength: 100 }),
  revision: Type.String({ maxLength: 64 }),
  state: Type.Enum(['starting', 'running', 'failed']),
  error: Type.Optional(Type.String({ maxLength: 300 })),
});
export type RunnerPluginState = Static<typeof RunnerPluginState>;

/**
 * A plugin service the executor is to run (06 §12.6 第 4 条): the whole set comes with every heartbeat,
 * and one left out is stopped. `deploy` only when the executor does not already run this revision: the
 * author's notes and the workspace's values for its environment, sealed to the executor's bot_exec key.
 */
export const RunnerPluginSpec = Type.Object({
  module_id: Type.String({ maxLength: 100 }),
  revision: Type.String({ maxLength: 64 }),
  deploy: Type.Optional(
    Type.Object({
      run: Type.String({ maxLength: 300 }),
      port: Type.Integer({ minimum: 1, maximum: 65535 }),
      /** what it may connect to (McpDeploy.hosts): the executor's egress for it lets nothing else out */
      hosts: Type.Array(Type.String({ maxLength: 260 }), { maxItems: 30 }),
      env: Type.Union([CredentialEnvelope, Type.Null()]),
    }),
  ),
});
export type RunnerPluginSpec = Static<typeof RunnerPluginSpec>;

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
  /** rounds it fixes at once (the fix slots, 06 §5.3a) */
  slots: Type.Integer({ minimum: 0, maximum: 32 }),
  /** how its runs are kept apart; null: it runs no sandbox (the release executor) */
  isolation: Type.Union([Type.Null(), Type.Enum([...ISOLATION_TIERS])]),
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
  /** the plugin services it runs for the workspace (M3t) and how each is doing */
  plugins: Type.Optional(Type.Array(RunnerPluginState, { maxItems: 50 })),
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

/** The milestone of its step the AI is at (06 §5.1), as the template names it. */
const Milestone = Type.String({ minLength: 1, maxLength: 80 });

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
  /** where the AI steps it holds got to since the last heartbeat */
  progress: Type.Optional(
    Type.Array(
      Type.Object({ work_item_id: Type.String({ format: 'uuid' }), milestone: Milestone }),
      { maxItems: 64 },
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
  /**
   * the repository's credential (06 §2.10): never handed out for git, which goes through the Git proxy
   * (fetchGitAccess); none: public or local
   */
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
  /**
   * The runner's keys are older than the workspace allows (CC_RUNNER_KEY_DAYS): it is handed nothing
   * new, and once it holds no lease it is told to replace them with rotateKeys.
   */
  rotate_keys: Type.Optional(Type.Boolean()),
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
  /** the plugin services it is to run (M3t); left out by the release executor, which runs none */
  plugins: Type.Optional(Type.Array(RunnerPluginSpec)),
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
  /** the last milestone the step reported */
  milestone: Type.Optional(Milestone),
  /**
   * Ed25519 signature (base64) with the runner's attest key over sha256 of attestedBytes(request):
   * a result whose signature does not match is refused (06 §5.7).
   */
  attestation: Type.Object({ signature: Type.String({ minLength: 60, maxLength: 200 }) }),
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
  badSignature: 'runner.bad_signature',
} as const;

/** JSON with object keys sorted at every level: the same value always gives the same bytes. */
export function canonicalJson(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map((x) => canonicalJson(x ?? null)).join(',')}]`;
  if (v && typeof v === 'object')
    return `{${Object.keys(v)
      .filter((k) => (v as Record<string, unknown>)[k] !== undefined)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${canonicalJson((v as Record<string, unknown>)[k])}`)
      .join(',')}}`;
  return JSON.stringify(v);
}

/** What a write-back's attestation signs (its sha256): the request without the attestation. */
export function attestedBytes(req: Omit<CompleteStepRequest, 'attestation'>): string {
  return canonicalJson({ ...req, attestation: undefined });
}

/**
 * New keys and secret for the runner (rotation, 06 §2.10): the old ones stop working in the same
 * transaction. Sent only while it holds no lease.
 */
export const RotateKeysRequest = Type.Object({
  /** the runner's own key domain: X25519, base64 SPKI DER */
  exec_public_key: Type.String({ minLength: 40, maxLength: 200 }),
  attest_public_key: Type.String({ minLength: 40, maxLength: 200 }),
  secret_sha256: Type.String({ pattern: '^[0-9a-f]{64}$' }),
  /**
   * End-to-end tier (06 §2.10): the runner moves what is sealed to its old key to the new one itself —
   * its copy of the workspace key (with the workspace key's mark on the new key) and the personal
   * accounts sealed to it. Nobody else could: the old private key never left the runner.
   */
  workspace_key: Type.Optional(
    Type.Object({
      id: Type.String({ format: 'uuid' }),
      envelope: CredentialEnvelope,
      vouch: Type.String(),
    }),
  ),
  personal: Type.Optional(
    Type.Array(
      Type.Object({ secret_id: Type.String({ format: 'uuid' }), envelope: CredentialEnvelope }),
    ),
  ),
});
export type RotateKeysRequest = Static<typeof RotateKeysRequest>;
export const RotateKeysResponse = Type.Object({ epoch: Type.Integer() });
export type RotateKeysResponse = Static<typeof RotateKeysResponse>;

/** The credential of one repo of a step the runner holds, sealed to the runner's bot_exec key. */
export const FetchCredentialRequest = Type.Object({
  work_item_id: Type.String({ format: 'uuid' }),
  lease_token: Type.String({ format: 'uuid' }),
  fence: Type.Integer(),
  secret_id: Type.String({ format: 'uuid' }),
});
export type FetchCredentialRequest = Static<typeof FetchCredentialRequest>;

/** How a step's pushes are limited (06 §16.13): the Git proxy applies it, or the executor itself (direct). */
export const GitPushPolicy = Type.Object({
  /** the branches this step may push to, fast-forward only */
  branches: Type.Array(Type.String()),
  /** a first round may create `<numbered>-<n>` instead when its branch is taken */
  numbered: Type.Optional(Type.String()),
  /** paths a pushed commit may not change (git glob pathspecs, risk.ci_paths) */
  ci_paths: Type.Array(Type.String()),
});
export type GitPushPolicy = Static<typeof GitPushPolicy>;

/** git for a repository of the step this runner holds (AC4d-2). */
export const GitAccessRequest = Type.Object({
  work_item_id: Type.String({ format: 'uuid' }),
  lease_token: Type.String({ format: 'uuid' }),
  fence: Type.Integer(),
  repo_id: Type.String({ format: 'uuid' }),
});
export type GitAccessRequest = Static<typeof GitAccessRequest>;

/**
 * proxy: through `RUNNER_PATHS.git/<repo_id>` on the server with this header, good until expires_at.
 * direct (数据加密: the server cannot open the credential): the envelope as before, and the rules to
 * check before each push, which is then reported. none: a repository with no credential and no
 * connector (local drills).
 */
export const RunnerGitAccess = Type.Union([
  Type.Object({
    mode: Type.Literal('proxy'),
    path: Type.String(),
    header: Type.String(),
    expires_at: Type.String(),
  }),
  Type.Object({
    mode: Type.Literal('direct'),
    envelope: CredentialEnvelope,
    policy: GitPushPolicy,
  }),
  Type.Object({ mode: Type.Literal('none') }),
]);
export type RunnerGitAccess = Static<typeof RunnerGitAccess>;

/** A push made directly (RunnerGitAccess direct), checked against its policy on the executor. */
export const ReportPushRequest = Type.Object({
  work_item_id: Type.String({ format: 'uuid' }),
  lease_token: Type.String({ format: 'uuid' }),
  fence: Type.Integer(),
  repo_id: Type.String({ format: 'uuid' }),
  ref: Type.String(),
  old_sha: Type.String({ pattern: '^[0-9a-f]{40,64}$' }),
  new_sha: Type.String({ pattern: '^[0-9a-f]{40,64}$' }),
});
export type ReportPushRequest = Static<typeof ReportPushRequest>;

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

/**
 * A model round of an executor on another machine (M3j): registered with the server's model proxy
 * while the executor holds the AI step's lease. The round token is the executor's own (64 hex), the
 * one its sandbox then sends with every model request.
 */
export const OpenModelRoundRequest = Type.Object({
  ...HeldLease.properties,
  token: Type.String({ pattern: '^[0-9a-f]{64}$' }),
  max_requests: Type.Optional(Type.Integer({ minimum: 1 })),
  max_tokens: Type.Optional(Type.Union([Type.Integer({ minimum: 1 }), Type.Null()])),
  /** the workspace's own model, sealed to the server's model proxy (the step carried it) */
  gateway: Type.Optional(Type.Object({ envelope: CredentialEnvelope, model: Type.String() })),
  /** another model of the server's own upstream */
  model: Type.Optional(Type.String()),
});
export type OpenModelRoundRequest = Static<typeof OpenModelRoundRequest>;
export const OpenModelRoundResponse = Type.Object({ api: Type.String(), model: Type.String() });
export type OpenModelRoundResponse = Static<typeof OpenModelRoundResponse>;

export const CloseModelRoundRequest = Type.Object({
  token: Type.String({ pattern: '^[0-9a-f]{64}$' }),
});
export type CloseModelRoundRequest = Static<typeof CloseModelRoundRequest>;
/** What the proxy counted for the round; null when it was not open. */
export const ModelRoundUsage = Type.Union([
  Type.Object({
    requests: Type.Integer(),
    failed: Type.Integer(),
    last_failed: Type.Optional(Type.Boolean()),
    ms: Type.Number(),
    input: Type.Integer(),
    output: Type.Integer(),
    cacheRead: Type.Integer(),
  }),
  Type.Null(),
]);
export type ModelRoundUsage = Static<typeof ModelRoundUsage>;
