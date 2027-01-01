// The delivery segment end to end (docs/06 §3.3, §6.3, §6.4, §7.1–§7.4; 05 steps 5–12; 07 P6): an
// approved ticket goes to the test environment, is retested, merged back to main and released to
// production. Both executors are played over the real RunnerTransport (the Bot executor builds, the
// release executor merges and releases with the person's own account, opened with its release_exec
// key); cc-sys opens the MRs and notifies. A release step that dies mid-way is marked interrupted,
// waits for a person, and its retry reads back first. No Docker, no network.
import crypto from 'node:crypto';
import path from 'node:path';
import {
  RUNNER_PATHS,
  type CodeSourceConnector,
  type DeliveryCard,
  type DeliveryView,
  type HeartbeatResponse,
  type HostEvent,
  type McpToolResult,
  type MergeRequestInfo,
  type ReleaseList,
  type ReleaseProviderConnector,
  type ReleaseSettingsView,
  type StepAssignment,
  type StepSecrets,
  type TicketSourceConnector,
  type WorkflowGraph,
  type AiTaskResult,
} from '@cloudcraft/core-protocol';
import { openFromServer } from '@cloudcraft/core-protocol/envelope';
import pg from 'pg';
import { Type } from 'typebox';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.ts';
import { createDb, withWorkspaceTx, type Db } from '../src/db/client.ts';
import { projects, roleBindings, roles } from '../src/db/schema/index.ts';
import { insertRow } from '../src/db/write.ts';
import { reapExpiredLeases } from '../src/orchestrator/effects.ts';
import { PLAN_SCHEMA_VERSION, type Plan } from '../src/orchestrator/advance.ts';
import { pgOrchestrator } from '../src/orchestrator/flow.ts';
import { signAccessToken } from '../src/service/auth-crypto.ts';
import { readEvalCases } from '../src/service/eval-replay-service.ts';
import type { PluginSettings } from '../src/service/plugin-event-service.ts';
import { deliveryStepInterrupted } from '../src/service/release-step-service.ts';
import { issueEnrollToken } from '../src/service/runner-service.ts';
import { ensureDigests, runDigests } from '../src/service/platform-digest-service.ts';
import { createCollectedTicket } from '../src/service/ticket-service.ts';
import { startSysLoop, type SysLoop } from '../src/sys.ts';
import * as aiStep from './ai-step.ts';
import type { TaskPlay } from './ai-step.ts';
import { createTestDb, type TestDb } from './db.ts';
import { seedSpace, testAccounts, testSources, type Space, servePlugins } from './fixtures.ts';
import { runnerKeys, viaGitProxy } from './runner-rpc.ts';
import { newTicket } from './new-ticket.ts';

const sha = () => crypto.randomBytes(20).toString('hex');

// ---- the code platform: branch heads, MRs, ancestry (remote id 31) ----
const heads = new Map<string, string>();
const mrs = new Map<
  string,
  MergeRequestInfo & { source: string; target: string; remote: string }
>();
/** repos other than demo-web (remote 31): a library and an app linking to it (P8e bundles) */
const remoteRepos: Record<string, { name: string; pkg: Record<string, unknown> }> = {
  '41': {
    name: 'demo-lib',
    pkg: { scripts: { build: 'tsc' }, devDependencies: { typescript: '6' } },
  },
  '42': {
    name: 'demo-app',
    pkg: {
      scripts: { build: 'vite build' },
      dependencies: { react: '19', '@demo/lib': 'link:../demo-lib' },
      devDependencies: { vite: '8', vitest: '5', typescript: '6' },
    },
  },
  // M2j: a component package and two apps depending on it by version
  '43': {
    name: 'demo-kit',
    pkg: { name: '@demo/kit', version: '1.4.2', scripts: { build: 'tsc' } },
  },
  '44': {
    name: 'demo-site',
    pkg: { scripts: { build: 'vite build' }, dependencies: { '@demo/kit': '^1.4.2' } },
  },
  '45': {
    name: 'demo-admin',
    pkg: { scripts: { build: 'vite build' }, dependencies: { '@demo/kit': '~1.4.2' } },
  },
};
/** commits known to contain another (descendant → ancestors) */
const ancestry = new Map<string, Set<string>>();
const merged: { iid: string; token: string; expected: string }[] = [];
/** what the clean-up after a delivery did on the platform (06 §6.5): close:<iid>, delete:<branch> */
const cleaned: string[] = [];
const code: CodeSourceConnector = {
  manifest: {
    id: 'connector-code',
    name: 'Code',
    category: 'code_source',
    configSchema: {} as never,
    authSchema: {} as never,
    personalAuthSchema: {} as never,
  },
  verify: async (_c, cred) => ({
    ok: String(cred.token).startsWith('tok-'),
    latency_ms: 1,
    identity: `@${String(cred.token)}`,
    scopes: [],
    has_merge_perm: true,
    visible_repo_count: 1,
  }),
  listRepos: async () => ({ items: [], has_more: false }),
  getRepo: async (_c, _k, id) => {
    const name = remoteRepos[id]?.name ?? 'demo-web';
    return {
      remote_id: id,
      path: `demo/${name}`,
      name,
      description: null,
      default_branch: 'main',
      clone_url: `http://git.test/demo/${name}.git`,
      web_url: null,
    };
  },
  readFile: async (_c, _k, id, p) =>
    ({
      'package.json': JSON.stringify(
        remoteRepos[id]?.pkg ?? {
          scripts: { build: 'vite build' },
          dependencies: { react: '19' },
          devDependencies: { vite: '8', vitest: '5', typescript: '6' },
        },
      ),
      'pnpm-lock.yaml': 'x',
      'tsconfig.json': '{}',
      'index.html': '<div id="root"></div>',
    })[p] ?? null,
  listBranches: async () => [],
  branchHead: async (_c, _k, id, branch) => heads.get(`${id}:${branch}`) ?? null,
  gitAuth: () => ({ header: 'Authorization', value: 'Bearer x' }),
  openMergeRequest: async (_c, _k, id, mr) => {
    const open = [...mrs.values()].find(
      (m) =>
        m.state === 'open' && m.remote === id && m.source === mr.source && m.target === mr.target,
    );
    if (open) return { ...open, head_sha: heads.get(`${id}:${mr.source}`) ?? null };
    const iid = String(mrs.size + 1);
    const m = {
      iid,
      state: 'open' as const,
      head_sha: heads.get(`${id}:${mr.source}`) ?? null,
      merge_sha: null,
      web_url: `http://git.test/mr/${iid}`,
      source: mr.source,
      target: mr.target,
      remote: id,
    };
    mrs.set(iid, m);
    return m;
  },
  getMergeRequest: async (_c, _k, _id, iid) => mrs.get(iid)!,
  mergeMergeRequest: async () => {
    throw new Error('merges run in the release executor, not here');
  },
  closeMergeRequest: async (_c, _k, _id, iid) => {
    cleaned.push(`close:${iid}`);
    Object.assign(mrs.get(iid)!, { state: 'closed' });
  },
  deleteBranch: async (_c, _k, id, branch) => {
    cleaned.push(`delete:${branch}`);
    heads.delete(`${id}:${branch}`);
  },
  isAncestor: async (_c, _k, _id, a, d) => a === d || !!ancestry.get(d)?.has(a),
};
const release: ReleaseProviderConnector = {
  manifest: {
    id: 'connector-release',
    name: 'Release',
    category: 'release',
    configSchema: {} as never,
    authSchema: {} as never,
    personalAuthSchema: {} as never,
    targetSchema: Type.Object({
      app_id: Type.String({ minLength: 1 }),
      cluster: Type.Optional(Type.String({ minLength: 1, default: 'default' })),
    }),
  },
  verify: async () => ({
    ok: true,
    latency_ms: 1,
    identity: null,
    scopes: [],
    has_merge_perm: null,
    visible_repo_count: null,
  }),
  verifyPersonal: async (_c, p) => ({
    ok: p.password === 'right',
    latency_ms: 1,
    identity: String(p.username),
    scopes: [],
    has_merge_perm: null,
    visible_repo_count: null,
    ...(p.password === 'right' ? {} : { error_raw: 'Bad credentials' }),
  }),
  publish: async () => {
    throw new Error('runs in the release executor');
  },
  release: async () => {
    throw new Error('runs in the release executor');
  },
  current: async () => null,
  // only where a target's version lives is asked of the server; the rest runs in the executor
  rollback: {
    scopeOf: (target) => ({ scope: String(target.app_id), keys: ['demo-web'] }),
    history: async () => [],
    snapshot: async () => null,
    rollback: async () => {
      throw new Error('runs in the release executor');
    },
  },
};

let t: TestDb;
let db: Db;
let su: pg.Client;
/** the executor here pushes through the Git proxy to a fake platform (06 §16.13) */
const rpc = viaGitProxy({ query: (q, v) => su.query(q, v) });
let A: Space;
let sys: SysLoop;
let server: ReturnType<typeof buildApp>;
const plugins: PluginSettings = {
  hostUrl: '',
  timeoutMs: 5000,
  attempts: 2,
  retrySeconds: 1,
  concurrency: 4,
  stepTimeoutMs: 20_000,
  stepAttempts: 2,
};
let owner = '';
/** ticket sources: one whose tickets are closed on the platform by a person, one that needs nothing */
const ticketSource = (id: string, confirm: boolean): TicketSourceConnector => ({
  manifest: {
    id,
    name: id,
    category: 'ticket_source',
    configSchema: {} as never,
    authSchema: {} as never,
    triggerSchema: Type.Object({}),
    ...(confirm ? { capabilities: { requires_external_confirm: true } } : {}),
  },
  verify: code.verify,
  listRemoteProjects: async () => [],
  queryText: () => '',
  collect: async () => ({ items: [], total: 0 }),
});

let botAuth = '';
let relAuth = '';
let relKey = '';
let codeConn = '';
let relConn = '';
let repoId = '';
const { settings } = testAccounts();
const sources = testSources(
  new Map<string, CodeSourceConnector | ReleaseProviderConnector | TicketSourceConnector>([
    ['connector-code', code],
    ['connector-release', release],
    ['connector-confirm-src', ticketSource('connector-confirm-src', true)],
    ['connector-plain-src', ticketSource('connector-plain-src', false)],
  ]) as never,
);

async function call(method: string, url: string, payload?: unknown, auth = `Bearer ${owner}`) {
  const res = await server.inject({
    method: method as 'GET',
    url,
    payload: payload as object,
    headers: { authorization: auth },
  });
  return { status: res.statusCode, body: res.json() as Record<string, unknown> };
}
const ws = () => `/v1/workspaces/${A.workspaceId}`;

async function enroll(roles: string[]) {
  const { token } = await withWorkspaceTx(
    db,
    { userId: A.userId, workspaceId: A.workspaceId },
    (tx, ctx) => issueEnrollToken(tx, ctx, { name: roles.join('+'), roles }),
  );
  const keys = runnerKeys(roles.includes('release') ? 'release_exec' : 'bot_exec');
  const reg = await call(
    'POST',
    RUNNER_PATHS.registerRunner,
    { enroll_token: token, ...keys.fields },
    '',
  );
  expect(reg.status).toBe(200);
  return { auth: `Runner ${reg.body.runner_id as string}:${keys.secret}`, key: keys.execKey };
}

beforeAll(async () => {
  t = await createTestDb();
  db = createDb(t.appUrl, { max: 8 });
  su = new pg.Client({ connectionString: t.superUrl });
  await su.connect();
  A = await seedSpace(db, 'dl-a');
  server = buildApp({
    db,
    runner: { leaseSeconds: 30, pollMs: 100 },
    accounts: settings,
    sources,
    plugins,
  });
  // plugins run in their own threads and call back over the network
  plugins.hostUrl = `${await server.listen({ port: 0, host: '127.0.0.1' })}/v1/host`;
  sys = startSysLoop(db, {
    stepIntervalMs: 50,
    reapIntervalMs: 60_000,
    streamIntervalMs: 50,
    sources,
    checker: createDb(t.checkerUrl, { max: 2 }),
  });
  owner = signAccessToken(settings, A.userId);

  const conn = await call('POST', `${ws()}/connectors`, {
    plugin_id: 'connector-code',
    name: 'GL',
    config: { base_url: 'http://git.test' },
    credential: { token: 'tok-bot' },
  });
  codeConn = conn.body.id as string;
  const att = await call('POST', `${ws()}/repos/batch-attach`, {
    connector_id: codeConn,
    remote_ids: ['31'],
  });
  repoId = (att.body.items as { id: string }[])[0]!.id;
  await call('PATCH', `${ws()}/repos/${repoId}`, {
    access_mode: 'read_write',
    project_id: A.projectId,
  });
  for (const [code_, tier] of [
    ['test', 'test_gate'],
    ['prod', 'production'],
  ])
    await call('POST', `${ws()}/projects/${A.projectId}/environments`, {
      env_code: code_,
      name: code_,
      env_tier: tier,
      entry_url: `http://${code_}.env.test/`,
    });
  const rel = await call('POST', `${ws()}/connectors`, {
    plugin_id: 'connector-release',
    name: 'Apollo',
    config: { apollo_url: 'http://apollo.test' },
    credential: { oss_access_key: 'oss-shared-key' },
  });
  relConn = rel.body.id as string;
  const rc = await call('PUT', `${ws()}/projects/${A.projectId}/release-config`, {
    repo_id: repoId,
    provider_connector_id: relConn,
    target_ref: { app_id: 'demo-web', env_map: { test: 'TEST', prod: 'PRO' } },
    test_branch: 'test',
  });
  expect(rc.status).toBe(200);
  botAuth = (await enroll(['bot'])).auth;
  ({ auth: relAuth, key: relKey } = await enroll(['release']));
});
afterAll(async () => {
  await sys?.stop();
  await server?.close();
  await su?.end();
  await db?.close();
  await t?.drop();
});

const lease = (s: StepAssignment) => ({
  work_item_id: s.work_item_id,
  lease_token: s.lease_token,
  fence: s.fence,
});

/** Polls a runner until it gets a step of the flow (cc-sys and the lock may take a moment). */
async function take(auth: string, flowId: string) {
  for (let i = 0; i < 100; i++) {
    const hb = (await rpc(server, auth, 'heartbeatAndPoll', { free_slots: 1, leases: [] }))
      .body as unknown as HeartbeatResponse;
    const s = hb.assigned.find((x) => x.flow_instance_id === flowId);
    if (s) return s;
    await new Promise((r) => setTimeout(r, 50));
  }
  throw new Error('no step handed out');
}

async function complete(
  auth: string,
  s: StepAssignment,
  output: Record<string, unknown>,
  error?: string,
) {
  const r = await rpc(server, auth, 'completeRoundStep', {
    ...lease(s),
    outcome: error ? 'failed' : 'done',
    output,
    ...(error ? { error } : {}),
  });
  expect(r.status).toBe(200);
}

async function view(ticketId: string) {
  return (await call('GET', `${ws()}/tickets/${ticketId}/delivery`))
    .body as unknown as DeliveryView;
}

async function waitNode(ticketId: string, key: string, status: string) {
  for (let i = 0; i < 100; i++) {
    const v = await view(ticketId);
    if (v.nodes.find((n) => n.key === key)?.status === status) return v;
    await new Promise((r) => setTimeout(r, 50));
  }
  throw new Error(`${key} never ${status}: ${JSON.stringify((await view(ticketId)).nodes)}`);
}

/**
 * Plays a round from `first`: the executor's steps with `out` (prepare reports the plan's branch,
 * the replay reads what the task pushed), the AI step's task with `fix` (06 §16.2 D6).
 */
async function playSteps(
  /** the executor's first step, or the flow when the AI step is next */
  first: StepAssignment | string,
  fix: TaskPlay,
  out: (s: StepAssignment) => Record<string, unknown> = () => ({}),
) {
  const flowId = typeof first === 'string' ? first : first.flow_instance_id;
  const read = fix.diagnosis
    ? {}
    : {
        delivery: fix.delivery,
        changes: fix.changes ?? [],
        touched_tests: fix.touched_tests ?? [],
      };
  let step = typeof first === 'string' ? undefined : first;
  for (;;) {
    while (step) {
      const output =
        step.node_key === 'prepare'
          ? { branch: step.config.branch, ...out(step) }
          : step.config.action === 'replay'
            ? { ...read, ...out(step) }
            : out(step);
      const r = await rpc(server, botAuth, 'completeRoundStep', {
        ...lease(step),
        outcome: 'done',
        output,
        take_next: true,
      });
      expect(r.status).toBe(200);
      step = r.body.next as StepAssignment | undefined;
    }
    if (!(await aiStep.aiStepRunning(su, flowId))) return;
    await aiStep.playTask(su, db, flowId, fix);
    step = await take(botAuth, flowId);
  }
}

/**
 * Plays the Bot executor's trial merge before an MR (06 §6.5) — by default it merges cleanly — and
 * waits for the MR's review.
 */
async function atReview(
  ticketId: string,
  key: string,
  out: Record<string, unknown> = { conflict: false },
) {
  const s = await take(botAuth, (await view(ticketId)).flow!.id);
  expect([s.node_key, s.config.action]).toEqual([
    key.replace('_mr_review', '_mr_trial'),
    'trial_merge',
  ]);
  await complete(botAuth, s, out);
  return waitNode(ticketId, key, 'waiting_human');
}

/**
 * Plays the Bot executor through a round from this step: the delivered commit lands on fix/. A round
 * that keeps the earlier round's AI step pushes the commit already on the branch (`head`).
 */
async function finishRound(
  first: StepAssignment | string,
  branch: string,
  head = sha(),
  checked: object = {},
) {
  await playSteps(
    first,
    {
      delivery: { root_cause: 'r', summary: 's', verification: 'v' },
      changes: [
        {
          repo: 'demo-web',
          base_sha: sha(),
          head_sha: head,
          files: ['M a.ts'],
          added: 1,
          deleted: 0,
        },
      ],
      touched_tests: [],
    },
    (step) =>
      step.node_key === 'verify'
        ? (heads.set(`31:${branch}`, head),
          {
            verdict: { repro_fails_before: true, repro_passes_after: true },
            pushed: [{ repo: 'demo-web', branch, head_sha: head }],
            ...checked,
          })
        : {},
  );
  return head;
}

/**
 * The assignee approves the delivered round once it is up for review: its delivery starts by itself
 * when they may start it. held: the report is withdrawn while they do, so it waits for a click (U9).
 */
async function approve(ticketId: string, roundNo: number, o: { held?: true } = {}) {
  const recall = (on: boolean) =>
    su.query(
      `update tickets set source_recalled_at = case when $2 then now() end,
              source_recall_kind = case when $2 then 'closed' end where id = $1`,
      [ticketId, on],
    );
  for (let i = 0; i < 100; i++) {
    const d = await call('GET', `${ws()}/tickets/${ticketId}`);
    if (d.body.status === 'in_review') {
      const r = (d.body.rounds as { delivery: { delivery_digest: string } }[])[roundNo - 1]!;
      if (o.held) await recall(true);
      const ok = await call('POST', `${ws()}/tickets/${ticketId}/review`, {
        decision: 'approve',
        round_no: roundNo,
        delivery_digest: r.delivery.delivery_digest,
        review_rev: 0,
      });
      expect(ok.status).toBe(200);
      if (o.held) await recall(false);
      return;
    }
    await new Promise((r) => setTimeout(r, 50));
  }
  throw new Error('never in review');
}

/** A ticket whose round 1 is approved: fix/ head on the platform is the delivered commit. */
/** the task's result card, 接下来: how far the round is and the stages it goes through */
async function railOf(id: string) {
  const { rows } = await su.query<{ id: string }>(
    `select s.id from ai_sessions s join ai_tasks t on t.id = s.task_id
      where t.work_item_id = $1 and t.kind = 'code'`,
    [id],
  );
  const { result } = (await call('GET', `${ws()}/ai/sessions/${rows[0]!.id}/task`))
    .body as unknown as { result: AiTaskResult };
  return { stage: result.stage, stages: result.stages };
}

async function approvedTicket(title: string, o: { held?: true } = {}) {
  const created = await newTicket(db, A, {
    title,
    body: 'x',
  });
  const id = created.id as string;
  const branch = `fix/main/${created.no as string}`;
  const head = await finishRound(await take(botAuth, created.flow_id as string), branch);
  await approve(id, 1, o);
  return { id, branch, head };
}

/** A second person in workspace A with the plain member role, signed in. */
async function invitedMember(slug: string, projectIds: string[] = []) {
  const person = await seedSpace(db, slug);
  const auth = `Bearer ${signAccessToken(settings, person.userId)}`;
  const inv = await call('POST', `${ws()}/invitations`, {
    role_key: 'member',
    project_ids: projectIds,
  });
  expect(inv.status).toBe(201);
  const ok = await call('POST', '/v1/invitations/accept', { invitation: inv.body.token }, auth);
  expect(ok.status).toBe(200);
  return auth;
}

/** The ticket's delivery flow once it reached this status. */
async function waitFlow(ticketId: string, status: string) {
  for (let i = 0; i < 100; i++) {
    if ((await view(ticketId)).flow?.status === status) return;
    await new Promise((r) => setTimeout(r, 50));
  }
  throw new Error(`flow never ${status}: ${JSON.stringify((await view(ticketId)).nodes)}`);
}

/** A member of the project with their own code account, to review merges. */
async function reviewerOf(slug: string, projectId: string) {
  const auth = await invitedMember(slug, [projectId]);
  expect(
    (
      await call(
        'PUT',
        `${ws()}/me/accounts/${codeConn}`,
        { credential: { token: 'tok-owner' } },
        auth,
      )
    ).status,
  ).toBe(200);
  const me = await call('GET', '/v1/me', undefined, auth);
  return { auth, userId: me.body.id as string };
}

/** Publishes a preset as a project's workflow: tickets created from now on run it. */
async function usePreset(preset: string, projectId = A.projectId) {
  const url = `${ws()}/projects/${projectId}/workflow`;
  const w = (await call('GET', url)).body as { rev: number };
  const d = (await call('POST', `${url}/preset`, { preset_key: preset, rev: w.rev })).body as {
    rev: number;
    draft_issues: unknown[];
  };
  expect(d.draft_issues).toEqual([]);
  expect((await call('POST', `${url}/publish`, { rev: d.rev })).status).toBe(200);
}

/** The Dock「发布」rows of one ticket, as one signed-in person sees them. */
async function releaseList(ticketId: string, auth?: string) {
  const r = await call('GET', `${ws()}/releases`, undefined, auth);
  expect(r.status).toBe(200);
  return (r.body as unknown as ReleaseList).items.filter((x) => x.ticket_id === ticketId);
}

/** The same, as [stage, state, group, mine] with the test stage first. */
async function releaseRows(ticketId: string, auth?: string) {
  return (await releaseList(ticketId, auth))
    .map((x) => [x.stage, x.state, x.group, x.mine] as const)
    .sort((a, b) => b[0].localeCompare(a[0]));
}

/** What the ticket list says the release waits on the caller for: the same as its row in the Dock list. */
const waitsOnMe = async (id: string, auth?: string) =>
  (
    (await call('GET', `${ws()}/tickets`, undefined, auth)).body.items as {
      id: string;
      waiting_on_me: string | null;
    }[]
  ).find((x) => x.id === id)!.waiting_on_me;

/** Which of the four phases it is in: the detail, the list and the list's filter say the same, whoever asks. */
async function phaseOf(id: string, auth?: string) {
  const { phase } = (await call('GET', `${ws()}/tickets/${id}`, undefined, auth)).body as {
    phase: string;
  };
  for (const p of ['todo', 'doing', 'waiting', 'done']) {
    const { items } = (await call('GET', `${ws()}/tickets?phase=${p}`, undefined, auth)).body as {
      items: { id: string; phase: string }[];
    };
    expect(items.every((x) => x.phase === p)).toBe(true);
    expect(items.some((x) => x.id === id)).toBe(p === phase);
  }
  return phase;
}

/** The release executor merges: it opens the step's accounts with its release_exec key. */
async function playMerge(flowId: string, branchHead: (target: string) => void) {
  const s = await take(relAuth, flowId);
  expect(s.config.action).toBe('merge');
  const env = await rpc(server, relAuth, 'fetchStepSecrets', lease(s));
  const secrets = openFromServer(relKey, env.body as never) as unknown as StepSecrets;
  const mr = mrs.get(String(s.config.mr_iid))!;
  merged.push({
    iid: mr.iid,
    token: String(secrets.personal.token),
    expected: String(s.config.expected_sha),
  });
  const mergeSha = sha();
  ancestry.set(mergeSha, new Set([String(s.config.expected_sha)]));
  Object.assign(mr, { state: 'merged', merge_sha: mergeSha, head_sha: null });
  branchHead(mr.target);
  heads.set(`${mr.remote}:${mr.target}`, mergeSha);
  await complete(relAuth, s, { merge_sha: mergeSha });
  return mergeSha;
}

/** build (Bot executor) → publish → release → verify (release executor), all succeeding. */
async function playRelease(flowId: string, ref: string, mergeSha: string, target = 'demo-web') {
  const build = await take(botAuth, flowId);
  expect(build.config).toMatchObject({ action: 'build', ref, target_repo: target });
  // the build sandbox gets no account: step secrets are for the release executor only
  expect((await rpc(server, botAuth, 'fetchStepSecrets', lease(build))).status).toBe(403);
  const commit = sha();
  ancestry.set(commit, new Set([mergeSha, ...(ancestry.get(mergeSha) ?? [])]));
  const file = Buffer.from(`<h1>${commit}</h1>`);
  const fileSha = crypto.createHash('sha256').update(file).digest('hex');
  const version = `1.0.0-${commit.slice(0, 7)}`;
  const up = await call(
    'POST',
    RUNNER_PATHS.uploadArtifact,
    {
      ...lease(build),
      version,
      commit,
      files: [{ path: 'index.html', sha256: fileSha, data_base64: file.toString('base64') }],
    },
    botAuth,
  );
  expect(up.status).toBe(200);
  await complete(botAuth, build, { version, commit });

  const pub = await take(relAuth, flowId);
  expect(pub.config).toMatchObject({ action: 'publish', version, commit, read_back_first: false });
  const got = await call(
    'POST',
    RUNNER_PATHS.fetchArtifact,
    { ...lease(pub), sha256: fileSha },
    relAuth,
  );
  expect(Buffer.from(got.body.data_base64 as string, 'base64').equals(file)).toBe(true);
  await complete(relAuth, pub, {
    location: { prefix: `demo-web/${version}/` },
    command: 'craft publish',
  });

  const rel = await take(relAuth, flowId);
  const secrets = openFromServer(
    relKey,
    (await rpc(server, relAuth, 'fetchStepSecrets', lease(rel))).body as never,
  ) as unknown as StepSecrets;
  return { build, rel, secrets, version, commit };
}

/** What a ticket still asks of people, by event (06 §3.7 D10): gone once anyone did it */
const asks = async (id: string) =>
  (
    await su.query<{ event_type: string }>(
      `select event_type from notifications where ref_id = $1 and read_at is null and event_type in
        ('round_needs_help', 'round_delivered', 'merge_review', 'approval_waiting', 'retest_ready')
        order by 1`,
      [id],
    )
  ).rows.map((r) => r.event_type);

describe('交付段（P6）：合入测试分支 → 发测试 → 复测 → 合回主分支 → 发正式', () => {
  it('demo 单走到正式环境：本人账号合 MR 和发布、三项前置现算、发布中途中断后人点重试先回读', async () => {
    const { id, branch, head } = await approvedTicket('审批列表排序反了');

    // 5 发起发测试: the clicker's own Apollo account first (01 PC-第一次发布-配账号)
    const start = () => call('POST', `${ws()}/tickets/${id}/delivery/test`, { round_no: 1 });
    expect(start).toBeTruthy();
    let r = await start();
    expect(r.body).toMatchObject({
      code: 'delivery.account_missing',
      data: { connector_ids: [relConn] },
    });
    expect((await view(id)).missing_accounts).toEqual([relConn]);
    // 我的账号 「你能做什么」: allowed by the project, the own accounts are missing
    const can = async () =>
      (
        (await call('GET', `${ws()}/me/capabilities`)).body.items as {
          project_id: string;
          can: Record<string, string>;
        }[]
      ).find((x) => x.project_id === A.projectId)!.can;
    expect(await can()).toEqual({
      merge_test: 'no_account',
      merge_main: 'no_account',
      release_test: 'no_account',
      release_production: 'no_account',
    });
    // the core's own Git and command release run with nobody's own account: none is missing there
    const { rows: plugins } = await su.query(
      `select id, plugin_id from connectors where id = any($1)`,
      [[codeConn, relConn]],
    );
    const setPlugin = (cid: string, plugin: string) =>
      su.query(`update connectors set plugin_id = $2 where id = $1`, [cid, plugin]);
    await setPlugin(codeConn, 'kernel.git');
    await setPlugin(relConn, 'kernel.command');
    expect(Object.values(await can())).not.toContain('no_account');
    expect((await view(id)).missing_accounts).toEqual([]);
    for (const x of plugins) await setPlugin(x.id as string, x.plugin_id as string);
    expect((await view(id)).missing_accounts).toEqual([relConn]);
    expect((await call('POST', `${ws()}/me/accounts/${relConn}/verify`)).body.code).toBe(
      'account.not_set',
    );
    r = await call('PUT', `${ws()}/me/accounts/${relConn}`, {
      credential: { username: 'lin.x', password: 'wrong' },
    });
    expect(r.body.code).toBe('account.verify_failed');
    r = await call('PUT', `${ws()}/me/accounts/${relConn}`, {
      credential: { username: 'lin.x', password: 'right' },
    });
    expect(r.status).toBe(200);
    expect((await call('POST', `${ws()}/me/accounts/${relConn}/verify`)).body).toEqual({
      ok: true,
      identity: 'lin.x',
      error: null,
    });
    expect(await can()).toMatchObject({ merge_test: 'no_account', release_production: 'yes' });
    // removed: gone with its password, set up again from scratch
    expect((await call('DELETE', `${ws()}/me/accounts/${relConn}`)).status).toBe(200);
    expect(await can()).toMatchObject({ release_production: 'no_account' });
    const mine = (await call('GET', `${ws()}/me/accounts`)).body.items as {
      connector_id: string;
      account: unknown;
    }[];
    expect(mine.find((x) => x.connector_id === relConn)!.account).toBeNull();
    r = await call('PUT', `${ws()}/me/accounts/${relConn}`, {
      credential: { username: 'lin.x', password: 'right' },
    });
    expect(r.status).toBe(200);
    // personal accounts are listed under 我的账号, never with the shared connectors
    const listed = (await call('GET', `${ws()}/connectors`)).body.items as {
      id: string;
      usage: object;
      auth_failed: boolean;
    }[];
    expect(listed.find((c) => c.id === relConn)).toMatchObject({
      usage: { projects: 1, repos: 0, release_configs: 1, triggers: 0 },
      auth_failed: false,
    });
    expect(listed.map((c) => c.id).sort()).toEqual([codeConn, relConn].sort());
    // approved and not released yet: already a release, waiting for its starter
    expect(await releaseRows(id)).toEqual([['test', 'before', 'waiting', true]]);
    expect(await waitsOnMe(id)).toBe('test_request');
    expect(await phaseOf(id)).toBe('waiting');
    // 原单撤回提醒 (M2k-1): the report was closed on its platform; the release waits for a fixer
    await su.query(
      `update tickets set source_recalled_at = now(), source_recall_kind = 'closed' where id = $1`,
      [id],
    );
    expect((await start()).body).toMatchObject({
      code: 'ticket.source_recalled',
      data: { kind: 'closed' },
    });
    expect(
      (await call('POST', `${ws()}/tickets/${id}/source-recall`, { decision: 'keep' })).status,
    ).toBe(200);
    r = await start();
    expect(r.status).toBe(200);
    const flowId = r.body.flow_id as string;
    // the same click again lands on the same task
    expect((await start()).body.flow_id).toBe(flowId);

    // 6 MR → test branch: cc-sys opens it with the workspace connector; the reviewer needs their token
    let v = await atReview(id, 'test_mr_review');
    const mr = v.merge_requests[0]!;
    expect(mr).toMatchObject({
      direction: 'to_env',
      source_branch: branch,
      target_branch: 'test',
      head_sha: head,
    });
    expect(v.can.review_mr).toBe(true);
    expect(v.missing_accounts).toEqual([codeConn]);
    // the assignee reviews the test MR: it is "mine" in the list with what waits on them
    expect(await waitsOnMe(id)).toBe('merge_review');
    expect(await releaseRows(id)).toEqual([['test', 'merge_review', 'waiting', true]]);
    // the code review is done: only the MR is left to do
    expect(await asks(id)).toEqual(['merge_review']);
    const review = (body: Record<string, unknown>) =>
      call('POST', `${ws()}/tickets/${id}/delivery/merge-review`, body);
    expect((await review({ decision: 'approve', expected_head_sha: sha() })).body.code).toBe(
      'merge.head_changed',
    );
    expect((await review({ decision: 'approve', expected_head_sha: head })).body.code).toBe(
      'delivery.account_missing',
    );
    await call('PUT', `${ws()}/me/accounts/${codeConn}`, { credential: { token: 'tok-owner' } });
    expect((await review({ decision: 'approve', expected_head_sha: head })).status).toBe(200);
    expect(await asks(id)).toEqual([]);
    // the copy of the repository's code that is searched is fetched again when its default branch moved
    const codeMoved = async () =>
      (
        await su.query(
          `select count(*)::int as n from work_items where kind = 'code_fetch' and payload ? 'again'`,
        )
      ).rows[0].n as number;
    const testMerge = await playMerge(flowId, () => {});
    expect(await codeMoved()).toBe(0);
    // merged with the reviewer's own token, at the head they approved
    expect(merged.at(-1)).toMatchObject({ token: 'tok-owner', expected: head });

    // 7 build on the test branch → publish → release (no regression: nothing live yet) → verify
    let p = await playRelease(flowId, 'test', testMerge);
    expect(p.rel.config).toMatchObject({
      action: 'release',
      provider_env: 'TEST',
      version: p.version,
    });
    // the release runs with the clicker's account; the shared key comes along
    expect(p.secrets).toMatchObject({
      plugin_id: 'connector-release',
      personal: { username: 'lin.x', password: 'right' },
      credential: { oss_access_key: 'oss-shared-key' },
    });
    // the serial lock: this task runs, nobody else may release demo-web to test meanwhile
    expect((await view(id)).release_tasks[0]!.status).toBe('running');
    expect(await releaseRows(id)).toEqual([['test', 'releasing', 'running', true]]);
    expect(await phaseOf(id)).toBe('doing');
    // the report closed while a release is on its way: 取消这张单 waits until it ends
    expect(
      (await call('POST', `${ws()}/tickets/${id}/source-recall`, { decision: 'cancel' })).body.code,
    ).toBe('ticket.cancel_releasing');
    // another member of the project sees the same release, under 全部 only and waiting on someone else
    const other = await invitedMember('dl-viewer', [A.projectId]);
    expect(await releaseRows(id, other)).toEqual([['test', 'releasing', 'running', false]]);
    // without access to the project there is nothing to list
    expect(await releaseRows(id, await invitedMember('dl-outsider'))).toEqual([]);
    await complete(relAuth, p.rel, {
      revision: '11',
      command: 'tita release --app demo-web --env TEST',
    });
    let vs = await take(relAuth, flowId);
    expect(vs.config).toMatchObject({
      action: 'verify',
      provider_env: 'TEST',
      expect_commit: p.commit,
    });
    await complete(relAuth, vs, { version: p.version, commit: p.commit, revision: '11' });

    // 8 → 9 the tester (the reporter) retests
    v = await waitNode(id, 'retest', 'waiting_human');
    expect(await railOf(id)).toEqual({ stage: 'retest', stages: { test: true, production: true } });
    const testTask = v.release_tasks[0]!;
    expect(testTask).toMatchObject({
      status: 'effective_pending_retest',
      version: p.version,
      verified_revision: '11',
    });
    expect(testTask.steps.map((s) => [s.slot, s.status])).toEqual([
      ['build', 'succeeded'],
      ['publish', 'succeeded'],
      ['release', 'succeeded'],
      ['verify', 'succeeded'],
      ['notify', 'succeeded'],
    ]);
    expect(v.test_records[0]).toMatchObject({
      result: 'pending',
      version: p.version,
      tester_id: A.userId,
    });
    // the release tab's facts: the test environment now runs this version, names resolved
    expect(v.environments.find((e) => e.tier === 'test_gate')?.live_version).toBe(p.version);
    expect(v.tester_id).toBe(A.userId);
    expect(v.people[A.userId]).toBeTruthy();
    expect(v.config).toMatchObject({ provider_connector_id: relConn, test_branch: 'test' });
    expect(await waitsOnMe(id)).toBe('retest');
    expect(await releaseRows(id)).toEqual([['test', 'pending_retest', 'waiting', true]]);
    expect(await releaseRows(id, other)).toEqual([['test', 'pending_retest', 'running', false]]);
    // it waits for a person, whoever that is: the same for someone it does not wait on
    expect(await phaseOf(id)).toBe('waiting');
    expect(await phaseOf(id, other)).toBe('waiting');
    expect(
      ((await call('GET', `${ws()}/tickets/${id}/rounds/1`)).body as { retest: unknown }).retest,
    ).toMatchObject({ outcome: 'pending', version: p.version, decided_at: null });
    expect(v.prod_gates).toEqual({ code_review: true, retest: false, main_merged: false });
    expect((await call('POST', `${ws()}/tickets/${id}/delivery/production`)).body.code).toBe(
      'delivery.prod_gates_open',
    );
    expect(
      (
        await call('POST', `${ws()}/tickets/${id}/delivery/retest`, {
          decision: 'pass',
          release_task_id: testTask.id,
        })
      ).status,
    ).toBe(200);
    // the round's 证据 tab: the repo can be checked on a page, and it was sent to test and retested
    const retestOf = async () =>
      (await call('GET', `${ws()}/tickets/${id}/rounds/1`)).body as {
        browser_repos: string[];
        retest_planned: boolean;
        retest: { outcome: string; version: string | null; decided_at: string | null } | null;
      };
    expect(await retestOf()).toMatchObject({
      browser_repos: ['demo-web'],
      retest_planned: true,
    });
    expect((await retestOf()).retest).toMatchObject({ outcome: 'passed', version: p.version });
    expect((await retestOf()).retest?.decided_at).toBeTruthy();

    // 10 one click releases to production (06 §16.20.1 U9): it asks for the merge back too
    v = await waitNode(id, 'prod_request', 'waiting_human');
    expect(v.nodes.map((n) => n.key)).not.toContain('main_request');
    expect(v.can).toMatchObject({ request_main: false, release_prod: true });
    expect(v.prod_gates).toEqual({ code_review: true, retest: true, main_merged: false });
    // the retest passed: what is left is the release, the change itself is fixed
    expect((await railOf(id)).stage).toBe('fixed');
    // the test release is finished; the production one appears, waiting for the click
    expect(await releaseRows(id)).toEqual([
      ['test', 'retest_passed', 'done', true],
      ['production', 'release_ready', 'waiting', true],
    ]);
    expect(await waitsOnMe(id)).toBe('prod_request');
    expect((await call('POST', `${ws()}/tickets/${id}/delivery/production`)).status).toBe(200);
    v = await atReview(id, 'main_mr_review');
    expect(v.merge_requests[1]).toMatchObject({
      direction: 'to_main',
      target_branch: 'main',
      head_sha: head,
    });
    expect((await review({ decision: 'approve', expected_head_sha: head })).status).toBe(200);
    const mainMerge = await playMerge(flowId, () => {});
    expect(await codeMoved()).toBe(1);

    // 11 merged: nobody is asked again
    expect((await view(id)).prod_gates).toEqual({
      code_review: true,
      retest: true,
      main_merged: true,
    });

    // 12 rebuilt on main (never the test package) → publish → release … and the executor dies
    p = await playRelease(flowId, 'main', mainMerge);
    expect(p.rel.config).toMatchObject({
      action: 'release',
      provider_env: 'PRO',
      read_back_first: false,
    });
    await su.query(
      `update work_items set lease_expires_at = now() - interval '1 second' where id = $1`,
      [p.rel.work_item_id],
    );
    expect(
      await reapExpiredLeases(db, { owner: 'test', onInterrupted: deliveryStepInterrupted }),
    ).toBe(1);
    v = await view(id);
    expect(v.nodes.find((n) => n.key === 'prod_release')).toMatchObject({
      status: 'failed',
      error: 'interrupted',
    });
    expect(v.can.retry).toBe('prod_release');
    // a failed release is still in progress: it waits for a retry
    expect((await releaseRows(id))[1]).toEqual(['production', 'failed', 'running', true]);
    const prodTask = v.release_tasks.find((x) => x.environment.tier === 'production')!;
    expect(prodTask.status).toBe('failed');
    expect(prodTask.steps.find((s) => s.slot === 'release')).toMatchObject({
      status: 'failed',
      error: 'interrupted',
    });
    // the late write-back of the dead attempt is refused
    expect(
      (
        await rpc(server, relAuth, 'completeRoundStep', {
          ...lease(p.rel),
          outcome: 'done',
          output: {},
        })
      ).status,
    ).toBe(409);

    // 「从这一步重试」: the retry is told to read back first (the release may have happened)
    expect(
      (await call('POST', `${ws()}/tickets/${id}/delivery/retry`, { node_key: 'prod_release' }))
        .status,
    ).toBe(200);
    const retry = await take(relAuth, flowId);
    expect(retry.config).toMatchObject({
      action: 'release',
      provider_env: 'PRO',
      read_back_first: true,
    });
    await complete(relAuth, retry, { revision: '12', read_back: true });
    vs = await take(relAuth, flowId);
    await complete(relAuth, vs, { version: p.version, commit: p.commit, revision: '12' });

    for (let i = 0; i < 100 && (await view(id)).flow?.status !== 'done'; i++)
      await new Promise((res) => setTimeout(res, 50));
    v = await view(id);
    expect(v.flow?.status).toBe('done');
    // released: the approved round is a pass in the eval set
    expect(
      (
        await su.query(
          `select round_no, label, reject_cause, repos->0->>'head_sha' as head from eval_cases where ticket_id = $1`,
          [id],
        )
      ).rows,
    ).toEqual([{ round_no: 1, label: 'approved', reject_cause: null, head }]);
    expect(await releaseRows(id)).toEqual([
      ['test', 'retest_passed', 'done', true],
      ['production', 'effective', 'done', true],
    ]);
    expect(v.release_tasks.map((x) => [x.environment.tier, x.status, x.version])).toEqual([
      ['test_gate', 'effective', expect.stringMatching(/^1\.0\.0-/)],
      ['production', 'effective', p.version],
    ]);
    // the release effect ran once and its retry was recorded as read back
    const eff = await su.query(
      `select status, verified_at is not null as read_back from effects where effect_key like 'release:%' order by created_at`,
    );
    expect(eff.rows).toEqual([
      { status: 'succeeded', read_back: false },
      { status: 'succeeded', read_back: true },
    ]);
    const notes = (await call('GET', `${ws()}/notifications`)).body.items as {
      event_type: string;
    }[];
    expect(notes.map((n) => n.event_type)).toEqual(
      expect.arrayContaining([
        'merge_review',
        'retest_ready',
        'retest_passed',
        'released_to_production',
        'delivery_failed',
      ]),
    );

    // every step that moved said so on the change stream, so an open screen knows to read again
    const silent = await su.query(
      `select n.node_key, n.status from node_runs n
        where n.flow_instance_id = $1 and not exists (
          select 1 from change_stream c
           where c.entity = 'node_run' and c.entity_id = n.id
             and c.row->>'status' = n.status and c.row->>'ticket_id' = $2)`,
      [flowId, id],
    );
    expect(silent.rows).toEqual([]);

    // 修复完成 (05 step 14): the card sees production live; the ticket still waits for the click
    const before = (await call('GET', `${ws()}/tickets/${id}`)).body;
    expect(before.status).toBe('approved');
    expect(before.completion).toEqual({
      prod_live: true,
      delivered: true,
      releasing: false,
      platform_confirmed: null,
      can: true,
      stages: { test: true, production: true },
    });

    // the view is one moment in time: a release that commits while it is being read shows up in all
    // of it or in none of it. Holding release_configs parks the read between the live versions and
    // the release list, which both come from release_tasks.
    const prodVersion = p.version;
    await su.query('begin');
    await su.query('lock table release_configs in access exclusive mode');
    const reading = view(id);
    let parked = false;
    for (let i = 0; i < 100 && !parked; i++) {
      await new Promise((res) => setTimeout(res, 20));
      const w = await su.query(
        `select 1 from pg_locks where relation = 'release_configs'::regclass and not granted`,
      );
      parked = !!w.rowCount;
    }
    expect(parked).toBe(true);
    await su.query(`update release_tasks set status = 'superseded' where version = $1`, [
      prodVersion,
    ]);
    await su.query('commit');
    v = await reading;
    const seen = () => ({
      live: v.environments.find((e) => e.tier === 'production')?.live_version,
      task: v.release_tasks.find((x) => x.environment.tier === 'production')?.status,
    });
    expect(seen()).toEqual({ live: prodVersion, task: 'effective' });
    v = await view(id);
    expect(seen()).toEqual({ live: null, task: 'superseded' });
  }, 60_000);

  it('修复完成：没发正式先提醒一次，确认后照样完成，等人点的发布一并取消；完成后不能再点', async () => {
    const { id } = await approvedTicket('只修测试环境的单');
    const d = (await call('GET', `${ws()}/tickets/${id}`)).body;
    expect(d.completion).toEqual({
      prod_live: false,
      delivered: false,
      releasing: false,
      platform_confirmed: null,
      can: true,
      stages: { test: true, production: true },
    });
    const complete = (body: Record<string, unknown>) =>
      call('POST', `${ws()}/tickets/${id}/complete`, body);
    const reminded = await complete({});
    expect(reminded.status).toBe(409);
    expect(reminded.body).toMatchObject({
      code: 'ticket.complete_unfinished',
      data: { prod_live: false },
    });
    const done = await complete({ confirm_unfinished: true });
    expect(done.status).toBe(200);
    expect(done.body).toMatchObject({ status: 'done', completion: null });
    const row = await su.query('select close_reason from tickets where id = $1', [id]);
    expect(row.rows).toEqual([{ close_reason: 'completed' }]);
    expect((await complete({ confirm_unfinished: true })).body.code).toBe(
      'ticket.complete_not_approved',
    );
  });

  it('MR 被打回：发布流程结束，本单回「打回重修」开第 2 轮，在同一分支上带着意见修', async () => {
    const { id, branch, head } = await approvedTicket('导出没反应');
    expect(
      (await call('POST', `${ws()}/tickets/${id}/delivery/test`, { round_no: 1 })).status,
    ).toBe(200);
    await atReview(id, 'test_mr_review');
    const back = await call('POST', `${ws()}/tickets/${id}/delivery/merge-review`, {
      decision: 'reject',
      expected_head_sha: head,
      comment: '测试分支上冲突的写法不对',
    });
    expect(back.status).toBe(200);
    expect(await asks(id)).toEqual([]);
    const v = await view(id);
    expect(v.flow?.status).toBe('cancelled');
    expect(v.merge_requests[0]!.state).toBe('rejected');
    expect(v.release_tasks[0]!.status).toBe('cancelled');
    const d = await call('GET', `${ws()}/tickets/${id}`);
    expect(d.body).toMatchObject({ status: 'fixing', current_round: 2 });
    const r2 = (d.body.rounds as { cause: string; flow_id: string }[])[1]!;
    expect(r2.cause).toBe('mr_rejected');
    expect(
      (
        await su.query(
          `select round_no, label, reject_cause, review->>'comment' as comment from eval_cases where ticket_id = $1`,
          [id],
        )
      ).rows,
    ).toEqual([
      {
        round_no: 1,
        label: 'rejected',
        reject_cause: 'mr_rejected',
        comment: '测试分支上冲突的写法不对',
      },
    ]);
    const s = await take(botAuth, r2.flow_id);
    expect(s.config.branch).toBe(branch);
    await complete(botAuth, s, { branch });
    // the task of the AI step is given the comment (06 §16.2 D6)
    await aiStep.nodeTask(su, r2.flow_id);
    expect((await aiStep.nodeMaterial(su, r2.flow_id)).review).toEqual({
      round_no: 1,
      comment: '测试分支上冲突的写法不对',
      category: 'mr_rejected',
      location: null,
    });
    expect(await releaseRows(id)).toEqual([['test', 'review_rejected', 'done', true]]);

    // round 2 approved: the release now shown is the new round's, not started yet; round 1 stays
    // readable as it ended, and offers nothing to do
    await finishRound(r2.flow_id, branch);
    await approve(id, 2, { held: true });
    const now = await view(id);
    expect([now.flow, now.can.start_test]).toEqual([null, true]);
    // 角色策略 (M2p-2): a deny on this project wins over the owner's every-core-key role; the
    // button goes off and the API refuses, and taking the rule away gives both back
    const deny = await withWorkspaceTx(
      db,
      { userId: A.userId, workspaceId: A.workspaceId },
      (tx, ctx) =>
        insertRow(tx, ctx, roleBindings, {
          userId: A.userId,
          permissionKey: 'core:releases:run',
          scopeType: 'project',
          scopeId: A.projectId,
          effect: 'deny',
        }),
    );
    expect((await view(id)).can.start_test).toBe(false);
    expect(
      (await call('POST', `${ws()}/tickets/${id}/delivery/test`, { round_no: 2 })).body.code,
    ).toBe('delivery.not_allowed');
    await su.query(`update role_bindings set deleted_at = now() where id = $1`, [deny.id]);
    expect((await view(id)).can.start_test).toBe(true);
    // the project's setup lacks something the release needs: the tab names it and offers no button,
    // and the start refuses for the first of the same
    const lacks = async (gaps: string[]) => {
      const x = await view(id);
      expect([x.setup_gaps, x.can.start_test]).toEqual([gaps, !gaps.length]);
      if (gaps.length)
        expect(
          (await call('POST', `${ws()}/tickets/${id}/delivery/test`, { round_no: 2 })).body.code,
        ).toBe(`delivery.${gaps[0]}`);
    };
    const { rows: was } = await su.query(
      `select id, test_branch from repo_targets where project_id = $1 and test_branch is not null`,
      [A.projectId],
    );
    const testEnvs = (
      await su.query(
        `update environments set deleted_at = now()
          where project_id = $1 and env_tier = 'test_gate' and deleted_at is null returning id`,
        [A.projectId],
      )
    ).rows.map((x) => x.id as string);
    await lacks(['no_test_environment']);
    await su.query(`update repo_targets set test_branch = null where id = any($1)`, [
      was.map((x) => x.id),
    ]);
    await lacks(['no_test_branch', 'no_test_environment']);
    await su.query(`update environments set deleted_at = null where id = any($1)`, [testEnvs]);
    await lacks(['no_test_branch']);
    for (const x of was)
      await su.query(`update repo_targets set test_branch = $2 where id = $1`, [
        x.id,
        x.test_branch,
      ]);
    await lacks([]);
    // what the earlier round released is still this ticket's history
    expect(now.release_tasks.map((x) => x.status)).toEqual(['cancelled']);
    const first = (await call('GET', `${ws()}/tickets/${id}/delivery?round_no=1`))
      .body as unknown as DeliveryView;
    expect(first.flow).toMatchObject({ round_no: 1, status: 'cancelled' });
    expect(first.can).toMatchObject({ start_test: false, review_mr: false, retry: null });
    expect((await releaseList(id)).map((x) => [x.round_no, x.state]).sort()).toEqual([
      [1, 'review_rejected'],
      [2, 'before'],
    ]);
  });
});

describe('发布配置（P6d）：「设置 → 项目」里读写，插件字段和「谁来做」都校验', () => {
  it('读出项目里可修改仓库的发布配置；写入时校验发布目标、连接器和策略；复测默认人跟着策略走', async () => {
    const url = `${ws()}/projects/${A.projectId}/release-config`;
    const read = async (auth?: string) =>
      (await call('GET', url, undefined, auth)).body as unknown as ReleaseSettingsView;
    let g = await read();
    expect(g.can_manage).toBe(true);
    const item = g.items.find((x) => x.repo_id === repoId)!;
    // set up without policies: the defaults; the plugin's defaults were filled in
    expect(item).toMatchObject({
      test_branch: 'test',
      config: {
        provider_connector_id: relConn,
        target_ref: {
          app_id: 'demo-web',
          cluster: 'default',
          env_map: { test: 'TEST', prod: 'PRO' },
        },
      },
      policies: {
        test_reviewers: { type: 'assignee' },
        main_reviewers: { type: 'assignee' },
        test_deployers: { type: 'assignee' },
        prod_deployers: { type: 'anyone' },
        retest_policy: { type: 'reporter' },
      },
      release_missing: false,
    });
    expect(g.stages).toEqual({ test: true, production: true });
    const base = {
      repo_id: repoId,
      provider_connector_id: relConn,
      target_ref: item.config!.target_ref,
      test_branch: 'test',
    };
    const put = (body: Record<string, unknown>, auth?: string) =>
      call('PUT', url, { ...base, ...body }, auth);

    // the release connector's own fields, and the env map next to them
    expect((await put({ target_ref: { env_map: { test: 'TEST' } } })).body).toMatchObject({
      code: 'release_config.target_invalid',
      data: { fields: ['app_id'] },
    });
    expect(
      (await put({ target_ref: { ...base.target_ref, env_map: { test: ' ' } } })).body.code,
    ).toBe('release_config.target_invalid');
    // a code connector is not a release platform
    expect((await put({ provider_connector_id: codeConn })).body.code).toBe(
      'connector.not_release_provider',
    );
    // retest picks one person; named people must be in the workspace
    expect((await put({ retest_policy: { type: 'anyone' } })).body.code).toBe(
      'release_config.policy_invalid',
    );
    expect(
      (await put({ main_reviewers: { type: 'users', users: [crypto.randomUUID()] } })).body.code,
    ).toBe('release_config.policy_invalid');
    expect((await put({ main_reviewers: { type: 'users', users: [] } })).body.code).toBe(
      'release_config.policy_invalid',
    );

    // a plain member reads (to see why a release is not possible) but cannot change
    const memberAuth = await invitedMember('rc-member', [A.projectId]);
    const memberId = (await call('GET', '/v1/me', undefined, memberAuth)).body.id as string;
    expect((await read(memberAuth)).can_manage).toBe(false);
    expect((await put({}, memberAuth)).status).toBe(403);

    // the member retests by default; the owner reviews the merge back to main
    const { id } = await approvedTicket('导出按钮在窄屏下换行', { held: true });
    expect((await view(id)).tester_id).toBe(A.userId);
    const saved = await put({
      retest_policy: { type: 'users', users: [memberId] },
      main_reviewers: { type: 'users', users: [A.userId] },
    });
    expect(saved.status).toBe(200);
    expect((await view(id)).tester_id).toBe(memberId);
    g = await read();
    expect(g.items.find((x) => x.repo_id === repoId)!.policies).toMatchObject({
      main_reviewers: { type: 'users', users: [A.userId] },
      retest_policy: { type: 'users', users: [memberId] },
      // left out: kept
      prod_deployers: { type: 'anyone' },
    });
    // back to the defaults for whatever runs next
    expect(
      (
        await put({
          retest_policy: { type: 'reporter' },
          main_reviewers: { type: 'assignee' },
        })
      ).status,
    ).toBe(200);
  });
});

describe('回退与条件（P8b）：打回选节点、过审后原地重跑、交付段按模板裁剪', () => {
  const wfUrl = () => `${ws()}/projects/${A.projectId}/workflow`;
  /** The latest run of each step of a flow: key → status. */
  async function stepStatus(flowId: string) {
    const r = await su.query<{ node_key: string; status: string }>(
      `select node_key, status from node_runs where flow_instance_id = $1 order by attempt_no`,
      [flowId],
    );
    return Object.fromEntries(r.rows.map((x) => [x.node_key, x.status]));
  }
  async function detail(id: string, status?: string) {
    for (let i = 0; i < 100; i++) {
      const d = (await call('GET', `${ws()}/tickets/${id}`)).body;
      if (!status || d.status === status) return d;
      await new Promise((r) => setTimeout(r, 50));
    }
    throw new Error(`never ${status}`);
  }
  const selectable = (r: { nodes: { key: string; selectable: boolean }[] } | null | undefined) =>
    r?.nodes.filter((n) => n.selectable).map((n) => n.key);
  /** The test branch build → publish → release → verify, all succeeding. */
  async function shipTest(flowId: string, testMerge: string) {
    const p = await playRelease(flowId, 'test', testMerge);
    await complete(relAuth, p.rel, { revision: '21' });
    const vs = await take(relAuth, flowId);
    await complete(relAuth, vs, { version: p.version, commit: p.commit, revision: '21' });
    return p.version;
  }
  /** Starts the release and merges the fix branch into the test branch. */
  async function toTestBranch(id: string, head: string, tester?: string) {
    const r = await call('POST', `${ws()}/tickets/${id}/delivery/test`, {
      round_no: 1,
      ...(tester ? { tester_id: tester } : {}),
    });
    expect(r.status).toBe(200);
    const flowId = r.body.flow_id as string;
    await atReview(id, 'test_mr_review');
    const ok = await call('POST', `${ws()}/tickets/${id}/delivery/merge-review`, {
      decision: 'approve',
      expected_head_sha: head,
    });
    expect(ok.status).toBe(200);
    return { flowId, testMerge: await playMerge(flowId, () => {}) };
  }

  beforeAll(async () => {
    // the releases below run with the owner's own accounts
    await call('PUT', `${ws()}/me/accounts/${relConn}`, {
      credential: { username: 'lin.x', password: 'right' },
    });
    await call('PUT', `${ws()}/me/accounts/${codeConn}`, { credential: { token: 'tok-owner' } });
  });

  it('代码审查打回选「修后检查」：第 2 轮只重跑准备和检查，AI 修复沿用第 1 轮的交付', async () => {
    const created = await newTicket(db, A, {
      title: '筛选条件刷新后丢了',
      body: 'x',
    });
    const id = created.id as string;
    const branch = `fix/main/${created.no as string}`;
    const head = await finishRound(await take(botAuth, created.flow_id as string), branch);
    const d = await detail(id, 'in_review');
    // the dropdown lists every step; the fix steps may be picked, retry_routing preselects one
    const restart = d.restart as { default: string; nodes: { key: string; selectable: boolean }[] };
    expect(restart.nodes.map((n) => n.key)).toEqual([
      'prepare',
      'acceptance',
      'fix',
      'verify',
      'review',
      'test_release',
      'prod_release',
    ]);
    expect(selectable(restart)).toEqual(['prepare', 'fix', 'verify']);
    expect(restart.default).toBe('fix');
    const r1 = (d.rounds as { delivery: { delivery_digest: string } }[])[0]!;
    const reject = (restart_from: string) =>
      call('POST', `${ws()}/tickets/${id}/review`, {
        decision: 'reject',
        round_no: 1,
        delivery_digest: r1.delivery.delivery_digest,
        review_rev: 0,
        comment: '验证没覆盖刷新后的场景',
        restart_from,
      });
    expect((await reject('test_release')).body.code).toBe('review.restart_invalid');
    expect((await reject('verify')).status).toBe(200);

    const d2 = await detail(id);
    expect(d2).toMatchObject({ status: 'fixing', current_round: 2 });
    const r2 = (d2.rounds as { cause: string; flow_id: string }[])[1]!;
    expect(r2.cause).toBe('code_rejected');
    const prep = await take(botAuth, r2.flow_id);
    expect(prep.node_key).toBe('prepare');
    const after = await rpc(server, botAuth, 'completeRoundStep', {
      ...lease(prep),
      outcome: 'done',
      output: {},
      take_next: true,
    });
    // the AI step is not run again: the check replays what round 1 delivered
    const check =
      (after.body.next as StepAssignment | undefined) ?? (await take(botAuth, r2.flow_id));
    expect(check.node_key).toBe('verify');
    expect(check.config.task_delivery).toMatchObject({ root_cause: 'r' });
    // round 2 prepared from fix/, which already has round 1's commit: the check pushes that head
    await finishRound(check, branch, head);
    expect(await stepStatus(r2.flow_id)).toMatchObject({
      prepare: 'done',
      acceptance: 'skipped_inherited',
      fix: 'skipped_inherited',
      verify: 'done',
    });
    // round 2 is reviewed with the delivery it kept
    await approve(id, 2);
    expect((await detail(id)).status).toBe('approved');
  }, 60_000);

  it('审核通过、没开始交付时重新开一轮（DP16）：沿用改动换成新流程，或打回再改；交付一开始就不能了', async () => {
    type Reopen = {
      outdated: boolean;
      restart: { default: string; nodes: { key: string; selectable: boolean }[] };
      keep: { from: string } | null;
      keep_blocked: { reason: string; steps: string[] } | null;
    } | null;
    const reopenOf = async (id: string, auth?: string) =>
      (await call('GET', `${ws()}/tickets/${id}`, undefined, auth)).body.reopen as Reopen;
    const reopen = (id: string, body: object, auth?: string) =>
      call('POST', `${ws()}/tickets/${id}/reopen`, body, auth);
    const evalCases = async (id: string) =>
      (
        await su.query<{ n: string }>(
          `select count(*) n from eval_cases e join rounds r on r.id = e.round_id
            where r.ticket_id = $1`,
          [id],
        )
      ).rows[0]!.n;
    const keep = { round_no: 1, mode: 'keep' };

    const kept = await approvedTicket('流程换了的单', { held: true });
    const redone = await approvedTicket('想再改一次的单', { held: true });
    const blocked = await approvedTicket('流程多了一步的单', { held: true });
    // the workflow is still the one the round ran: nothing to change over to
    expect(await reopenOf(kept.id)).toMatchObject({
      outdated: false,
      keep: null,
      keep_blocked: null,
    });
    expect((await reopen(kept.id, keep)).body.code).toBe('ticket.reopen_keep_blocked');

    await usePreset('main_only');
    expect(await reopenOf(kept.id)).toMatchObject({ outdated: true, keep: { from: 'verify' } });
    // only the fixer: another member neither sees it nor gets through
    const member = await invitedMember('dl-reopen-member', [A.projectId]);
    expect(await reopenOf(kept.id, member)).toBeNull();
    expect((await reopen(kept.id, keep, member)).status).toBe(403);
    expect((await reopen(kept.id, { ...keep, round_no: 2 })).status).toBe(409);

    // keep: the AI step is inherited, the check replays the change, and it is reviewed anew
    expect((await reopen(kept.id, keep)).status).toBe(200);
    let d = await detail(kept.id);
    expect(d).toMatchObject({ status: 'fixing', current_round: 2, reopen: null });
    type Round = { cause: string; flow_id: string; review: { result: string; comment: string } };
    let rs = d.rounds as Round[];
    expect(rs[0]!.review.result).toBe('approved');
    expect(rs[1]!.cause).toBe('manual_restart');
    expect(await evalCases(kept.id)).toBe('0');
    const prep = await take(botAuth, rs[1]!.flow_id);
    expect(prep.node_key).toBe('prepare');
    const next = await rpc(server, botAuth, 'completeRoundStep', {
      ...lease(prep),
      outcome: 'done',
      output: {},
      take_next: true,
    });
    const check =
      (next.body.next as StepAssignment | undefined) ?? (await take(botAuth, rs[1]!.flow_id));
    expect(check.node_key).toBe('verify');
    await finishRound(check, kept.branch, kept.head);
    expect(await stepStatus(rs[1]!.flow_id)).toMatchObject({
      fix: 'skipped_inherited',
      verify: 'done',
    });
    await approve(kept.id, 2);
    // the delivery follows the new workflow and started by itself: no new round any more
    const start = await call('POST', `${ws()}/tickets/${kept.id}/delivery/test`, { round_no: 2 });
    expect(start.status).toBe(200);
    expect((await view(kept.id)).nodes.every((n) => n.stage === 'main')).toBe(true);
    expect(await reopenOf(kept.id)).toBeNull();
    const late = await reopen(kept.id, { round_no: 2, mode: 'redo', comment: 'x' });
    expect([late.status, late.body.code]).toEqual([409, 'ticket.reopen_not_here']);

    // redo: a reason is needed; the approval becomes a send-back and the Bot gets the words
    expect((await reopen(redone.id, { round_no: 1, mode: 'redo' })).body.code).toBe(
      'review.comment_required',
    );
    const words = '空列表的时候说明文字还是会闪一下';
    const again = await reopen(redone.id, { round_no: 1, mode: 'redo', comment: words });
    expect(again.status).toBe(200);
    d = await detail(redone.id);
    expect(d).toMatchObject({ status: 'fixing', current_round: 2 });
    rs = d.rounds as Round[];
    expect(rs[0]!.review).toMatchObject({ result: 'rejected', comment: words });
    expect(rs[1]!.cause).toBe('code_rejected');
    expect(await evalCases(redone.id)).toBe('1');

    // the workflow gets one more AI step: the change has no result of it
    const wfUrl = `${ws()}/projects/${A.projectId}/workflow`;
    const w = (await call('GET', wfUrl)).body as unknown as { rev: number; graph: WorkflowGraph };
    const g = structuredClone(w.graph);
    const fix = g.nodes.find((n) => n.key === 'fix')!;
    g.nodes.push({ ...structuredClone(fix), key: 'polish', title: '整理代码' });
    const edge = g.edges.find((e) => e.from === 'fix' && e.to === 'verify')!;
    g.edges.push({ ...edge, from: 'polish' });
    edge.to = 'polish';
    const draft = await call('PUT', `${wfUrl}/draft`, { graph: g, rev: w.rev });
    expect(draft.body.draft_issues).toEqual([]);
    expect((await call('POST', `${wfUrl}/publish`, { rev: draft.body.rev })).status).toBe(200);
    expect(await reopenOf(blocked.id)).toMatchObject({
      outdated: true,
      keep: null,
      keep_blocked: { reason: 'new_ai_step', steps: ['整理代码'] },
    });
    expect((await reopen(blocked.id, keep)).body.code).toBe('ticket.reopen_keep_blocked');
    await usePreset('standard_frontend');
  }, 60_000);

  it('复测不通过选「发测试」：不开新一轮，同一流程重新构建发布，再等复测', async () => {
    const { id, head } = await approvedTicket('导入后列表不刷新');
    const { flowId, testMerge } = await toTestBranch(id, head);
    await shipTest(flowId, testMerge);
    let v = await waitNode(id, 'retest', 'waiting_human');
    // after the release the test release that ran may also be picked: rerun in place
    expect(selectable(v.restart)).toEqual(['prepare', 'fix', 'verify', 'test_release']);
    expect(v.restart?.default).toBe('fix');
    const first = v.release_tasks.at(-1)!;
    const back = await call('POST', `${ws()}/tickets/${id}/delivery/retest`, {
      decision: 'reject',
      release_task_id: first.id,
      comment: '测试环境还是旧的缓存',
      restart_from: 'test_release',
    });
    expect(back.status).toBe(200);
    expect(await detail(id)).toMatchObject({ status: 'approved', current_round: 1 });
    expect(await asks(id)).toEqual([]);

    const again = await shipTest(flowId, testMerge);
    v = await waitNode(id, 'retest', 'waiting_human');
    expect(await asks(id)).toEqual(['retest_ready']);
    expect(v.flow).toMatchObject({ id: flowId, status: 'running' });
    expect(v.release_tasks.map((x) => [x.status, x.version])).toEqual([
      ['retest_rejected', first.version],
      ['effective_pending_retest', again],
    ]);
    expect(v.test_records.map((x) => x.result).sort()).toEqual(['pending', 'rejected']);
    expect(await releaseRows(id)).toEqual([['test', 'pending_retest', 'waiting', true]]);
    const pass = await call('POST', `${ws()}/tickets/${id}/delivery/retest`, {
      decision: 'pass',
      release_task_id: v.release_tasks.at(-1)!.id,
    });
    expect(pass.status).toBe(200);
    expect(await asks(id)).toEqual([]);
    await waitNode(id, 'prod_request', 'waiting_human');
  }, 60_000);

  it('插件（M2b-2）：复测通过发出事件；插件在 MR 审核、复测两步打回，不留人的结论，原来的发布作废', async () => {
    const probe = path.resolve(
      import.meta.dirname,
      '../../../fixtures/plugins/host-probe/index.ts',
    );
    await servePlugins(db, sources, [probe]);
    const scopes = ['tickets:read', 'tickets.triggerRework'];
    const inst = await call('POST', `${ws()}/modules/host-probe/install`, { host_scopes: scopes });
    expect(inst.status).toBe(201);
    /** The latest delivery of a topic about the ticket, claimed as cc-sys would: its credential. */
    const topicOf = async (id: string, topic: string) => {
      const r = await su.query<{ event: HostEvent; token: string }>(
        `with mine as (
           update work_items w
              set status = 'leased', lease_token = gen_random_uuid(),
                  lease_expires_at = now() + interval '1 minute'
             from outbox o
            where w.kind = 'outbox_deliver' and (w.payload->>'outbox_id')::uuid = o.id
              and o.topic = $2 and o.payload->'event'->>'ticket_id' = $1
            returning w.id, w.lease_token, o.payload->'event' as event)
         select event, id || '.' || lease_token as token from mine`,
        [id, topic],
      );
      return r.rows[0];
    };
    const rework = async (id: string, token: string, reason_code: string) =>
      call(
        'POST',
        `/v1/host/tickets/${id}/rework`,
        { reason_code, note: '接口返回 500' },
        `Bearer ${token}`,
      );
    const verdicts = async (id: string) =>
      (
        await su.query(
          `select r.result from reviews r join rounds x on x.id = r.round_id
            where x.ticket_id = $1 and r.result = 'rejected'
           union all select label from eval_cases where ticket_id = $1 and label = 'rejected'`,
          [id],
        )
      ).rows;

    // sent back while the MR into the test branch waits for its reviewer
    const a = await approvedTicket('详情页打不开');
    const ta = (await topicOf(a.id, 'ticket.code_approved'))!;
    expect(ta.event.repos).toMatchObject([{ branch: a.branch, commit_sha: a.head }]);
    expect((await rework(a.id, ta.token, 'mr_rejected')).body.code).toBe('host.rework_not_here');
    await call('POST', `${ws()}/tickets/${a.id}/delivery/test`, { round_no: 1 });
    await atReview(a.id, 'test_mr_review');
    expect((await rework(a.id, ta.token, 'mr_rejected')).status).toBe(200);
    expect(await detail(a.id)).toMatchObject({ status: 'fixing', current_round: 2 });
    const va = (await call('GET', `${ws()}/tickets/${a.id}/delivery?round_no=1`))
      .body as unknown as DeliveryView;
    expect(va.flow?.status).toBe('cancelled');
    expect(va.release_tasks.map((x) => x.status)).toEqual(['cancelled']);
    expect(await verdicts(a.id)).toEqual([]);

    // sent back while it waits for the retest
    const b = await approvedTicket('搜索结果重复');
    const tb = (await topicOf(b.id, 'ticket.code_approved'))!;
    const onTest = await toTestBranch(b.id, b.head);
    await shipTest(onTest.flowId, onTest.testMerge);
    await waitNode(b.id, 'retest', 'waiting_human');
    expect((await rework(b.id, tb.token, 'code_rejected')).body.code).toBe('host.rework_not_here');
    expect((await rework(b.id, tb.token, 'test_rejected')).status).toBe(200);
    const db2 = (await detail(b.id)) as { rounds: { cause: string }[] };
    expect(db2).toMatchObject({ status: 'fixing', current_round: 2 });
    expect(db2.rounds[1]!.cause).toBe('test_rejected');
    const vb = (await call('GET', `${ws()}/tickets/${b.id}/delivery?round_no=1`))
      .body as unknown as DeliveryView;
    expect(vb.test_records).toEqual([]);
    expect(vb.release_tasks.map((x) => x.status)).toEqual(['cancelled']);
    expect(await verdicts(b.id)).toEqual([]);
    expect((await rework(b.id, tb.token, 'test_rejected')).body.code).toBe('host.rework_not_here');

    // a pass tells the plugin what passed, and who said so
    const c = await approvedTicket('分页跳错');
    const onTestC = await toTestBranch(c.id, c.head);
    await shipTest(onTestC.flowId, onTestC.testMerge);
    const vc = await waitNode(c.id, 'retest', 'waiting_human');
    expect(await topicOf(c.id, 'test.passed')).toBeUndefined();
    const pass = await call('POST', `${ws()}/tickets/${c.id}/delivery/retest`, {
      decision: 'pass',
      release_task_id: vc.release_tasks.at(-1)!.id,
    });
    expect(pass.status).toBe(200);
    expect((await topicOf(c.id, 'test.passed'))!.event).toMatchObject({
      topic: 'test.passed',
      ticket_id: c.id,
      round_no: 1,
      repos: [{ branch: c.branch, commit_sha: c.head }],
      actor: { user_id: A.userId, module_id: null },
    });
    expect(
      (await call('PUT', `${ws()}/modules/host-probe/state`, { state: 'disabled' })).status,
    ).toBe(200);
  }, 60_000);

  it('极简单主干：不发测试、不复测，修复分支一个 MR 合进主干，再发到正式环境', async () => {
    await usePreset('single_trunk');
    const { id, head } = await approvedTicket('首页标题有错别字');
    const r = await call('POST', `${ws()}/tickets/${id}/delivery/test`, { round_no: 1 });
    expect(r.status).toBe(200);
    const flowId = r.body.flow_id as string;
    let v = await atReview(id, 'main_mr_review');
    expect(v.nodes.map((n) => n.key)).toEqual([
      'main_mr_trial',
      'main_mr_open',
      'main_mr_review',
      'main_mr_merge',
      'prod_request',
      'prod_build',
      'prod_publish',
      'prod_release',
      'prod_verify',
      'prod_notify',
    ]);
    expect(v.merge_requests[0]).toMatchObject({
      direction: 'to_main',
      source_branch: `fix/main/${(await detail(id)).no as string}`,
      target_branch: 'main',
      head_sha: head,
    });
    expect((await releaseRows(id)).map((x) => x.slice(0, 2))).toEqual([
      ['production', 'merge_review'],
    ]);
    const ok = await call('POST', `${ws()}/tickets/${id}/delivery/merge-review`, {
      decision: 'approve',
      expected_head_sha: head,
    });
    expect(ok.status).toBe(200);
    const mainMerge = await playMerge(flowId, () => {});
    v = await waitNode(id, 'prod_request', 'waiting_human');
    // no retest step in the template: that gate is not one
    expect(v.prod_gates).toEqual({ code_review: true, retest: true, main_merged: true });
    expect((await call('POST', `${ws()}/tickets/${id}/delivery/production`)).status).toBe(200);
    const p = await playRelease(flowId, 'main', mainMerge);
    expect(p.rel.config).toMatchObject({ action: 'release', provider_env: 'PRO' });
    await complete(relAuth, p.rel, { revision: '31' });
    const vs = await take(relAuth, flowId);
    await complete(relAuth, vs, { version: p.version, commit: p.commit, revision: '31' });
    for (let i = 0; i < 100 && (await view(id)).flow?.status !== 'done'; i++)
      await new Promise((res) => setTimeout(res, 50));
    v = await view(id);
    expect(v.flow?.status).toBe('done');
    expect(v.release_tasks.map((x) => [x.environment.tier, x.status])).toEqual([
      ['production', 'effective'],
    ]);
    expect(await releaseRows(id)).toEqual([['production', 'effective', 'done', true]]);
  }, 60_000);

  /** Publishes the standard preset with a machine check that only reminds; cut: the review ends it. */
  async function useSoftGate(cut = false) {
    await usePreset('standard_frontend');
    const { rev, graph } = (await call('GET', wfUrl())).body as unknown as {
      rev: number;
      graph: WorkflowGraph;
    };
    const kept = cut
      ? graph.nodes.slice(0, graph.nodes.findIndex((n) => n.key === 'review') + 1)
      : graph.nodes;
    const keys = new Set(kept.map((n) => n.key));
    const d = await call('PUT', `${wfUrl()}/draft`, {
      rev,
      graph: {
        ...graph,
        nodes: kept.map((n) =>
          n.node_kind === 'deterministic_verify'
            ? { ...n, config: { ...n.config, gate: 'soft' } }
            : n,
        ),
        edges: graph.edges.filter((e) => keys.has(e.from) && keys.has(e.to)),
      },
    });
    expect(d.body.draft_issues).toEqual([]);
    expect((await call('POST', `${wfUrl()}/publish`, { rev: d.body.rev })).status).toBe(200);
  }

  it('机审设成只提醒：没过照样进审核，没勾选确认的通过被拒，没过的项写进复测通知', async () => {
    await useSoftGate();

    const created = await newTicket(db, A, {
      title: '金额千分位不对',
      body: 'x',
    });
    const id = created.id as string;
    const flowId = created.flow_id as string;
    const frozen = await su.query<{ plan: { nodes: { key: string; on_fail?: unknown }[] } }>(
      'select plan from flow_instances where id = $1',
      [flowId],
    );
    // going back to the AI by itself is for the check that stops the round
    expect(frozen.rows[0]!.plan.nodes.filter((n) => n.on_fail)).toEqual([]);
    const branch = `fix/main/${created.no as string}`;
    const failed = [{ key: 'typecheck', repo: 'demo-web', line: 'a.ts(1,1): error TS2322' }];
    const head = await finishRound(await take(botAuth, flowId), branch, sha(), {
      verdict: { repro_fails_before: true, repro_passes_after: true, typecheck: false },
      failed_checks: failed,
    });
    const t = (await detail(id, 'in_review')) as unknown as {
      rounds: { delivery: DeliveryCard }[];
    };
    const card = t.rounds[0]!.delivery;
    expect(card).toMatchObject({
      failed_checks: failed,
      risk_level: 'L1',
      risk_reasons: ['checks_failed'],
    });
    // 列表里 30 分钟内的合成一条；这里看这张单自己的那条
    const noted = async (event: string) =>
      (
        await su.query<{ title: string; body: string }>(
          'select title, body from notifications where event_type = $1 and ref_id = $2',
          [event, id],
        )
      ).rows[0];
    expect((await noted('round_delivered'))!.title).toContain('有 1 项检查没过');

    const review = (more: object) =>
      call('POST', `${ws()}/tickets/${id}/review`, {
        decision: 'approve',
        round_no: 1,
        delivery_digest: card.delivery_digest,
        review_rev: 0,
        ...more,
      });
    for (const more of [{}, { accept_failed_checks: false }])
      expect(await review(more)).toMatchObject({
        status: 409,
        body: { code: 'review.failed_checks' },
      });
    expect((await detail(id)).status).toBe('in_review');
    expect((await review({ accept_failed_checks: true })).status).toBe(200);

    const on = await toTestBranch(id, head);
    await shipTest(on.flowId, on.testMerge);
    await waitNode(id, 'retest', 'waiting_human');
    expect((await noted('retest_ready'))!.body).toContain(
      '重点测：类型检查没过（demo-web），审核人已知道',
    );
  }, 60_000);

  it('机审只提醒时的评测用例：没过、勾选通过的轮次不收，打回的照收；检查全过的照旧收成通过', async () => {
    await useSoftGate(true);
    /** Plays round 1 with what the checks found, reviews it and returns the ticket's eval cases. */
    const reviewed = async (title: string, checked: object, decision: object) => {
      const body = await newTicket(db, A, {
        title,
        body: 'x',
      });
      const id = body.id as string;
      const first = await take(botAuth, body.flow_id as string);
      await finishRound(first, `fix/main/${body.no as string}`, sha(), checked);
      const t = (await detail(id, 'in_review')) as unknown as {
        rounds: { delivery: DeliveryCard }[];
      };
      const done = await call('POST', `${ws()}/tickets/${id}/review`, {
        round_no: 1,
        delivery_digest: t.rounds[0]!.delivery.delivery_digest,
        review_rev: 0,
        ...decision,
      });
      expect(done.status).toBe(200);
      const cases = await withWorkspaceTx(
        db,
        { userId: A.userId, workspaceId: A.workspaceId },
        (tx) => readEvalCases(tx),
      );
      return { status: done.body.status, cases: cases.filter((c) => c.ticket_id === id) };
    };
    const notHeld = {
      verdict: { repro_fails_before: true, repro_passes_after: false },
      failed_checks: [{ key: 'repro_passes_after', repo: 'demo-web', line: null }],
    };

    const accepted = { decision: 'approve', accept_failed_checks: true };
    expect(await reviewed('合计少一行', notHeld, accepted)).toEqual({ status: 'done', cases: [] });
    expect(
      await reviewed('筛选没生效', notHeld, { decision: 'reject', comment: '还是没生效' }),
    ).toMatchObject({
      status: 'fixing',
      cases: [{ label: 'rejected', reject_cause: 'code_rejected' }],
    });

    const held = await reviewed('日期差一天', {}, { decision: 'approve' });
    expect(held).toMatchObject({ status: 'done', cases: [{ label: 'approved', round_no: 1 }] });
    const gateOf = (p: Plan) =>
      p.nodes.find((n) => n.node_kind === 'deterministic_verify')!.config!.gate;
    const frozen = held.cases[0]!;
    expect(gateOf(frozen.plan!)).toBe('soft');
  }, 60_000);

  it('高合规：复测通过后等人工确认，确认了才去合主干；打回要写原因', async () => {
    await usePreset('high_compliance');
    const { id, head } = await approvedTicket('审批人看不到附件');
    // another tester retests: the reporter (who works on it too) does not come up and is refused
    const otherAuth = await invitedMember('other-tester', [A.projectId]);
    const other = (await call('GET', '/v1/me', undefined, otherAuth)).body.id as string;
    expect(await view(id)).toMatchObject({ tester_id: null, barred_testers: [A.userId] });
    for (const extra of [{}, { tester_id: A.userId }])
      expect(
        (await call('POST', `${ws()}/tickets/${id}/delivery/test`, { round_no: 1, ...extra })).body
          .code,
      ).toBe('delivery.other_tester');
    const { flowId, testMerge } = await toTestBranch(id, head, other);
    await shipTest(flowId, testMerge);
    let v = await waitNode(id, 'retest', 'waiting_human');
    const decision = { decision: 'pass', release_task_id: v.release_tasks.at(-1)!.id };
    const retest = (auth?: string) =>
      call('POST', `${ws()}/tickets/${id}/delivery/retest`, decision, auth);
    expect((await retest()).body.code).toBe('retest.not_tester');
    // put on the ticket since: no longer another tester
    await su.query(
      `insert into ticket_assignees (workspace_id, project_id, ticket_id, user_id, source)
         select workspace_id, project_id, id, $2, 'manual' from tickets where id = $1`,
      [id, other],
    );
    expect((await retest(otherAuth)).body.code).toBe('retest.other_tester');
    await su.query('delete from ticket_assignees where ticket_id = $1 and user_id = $2', [
      id,
      other,
    ]);
    expect((await retest(otherAuth)).status).toBe(200);
    v = await waitNode(id, 'gate_approval', 'waiting_human');
    expect(v.nodes.find((n) => n.key === 'gate_approval')).toMatchObject({
      stage: 'approval',
      template_key: 'approval',
    });
    expect(v.can.approve).toBe(true);
    expect(selectable(v.restart)).toEqual(['prepare', 'fix', 'verify', 'test_release']);
    // what the card shows: the step's own words, who may decide, nobody has yet
    expect(v.nodes.find((n) => n.key === 'gate_approval')).toMatchObject({
      title: expect.any(String),
      description: expect.any(String),
      approvers: expect.objectContaining({ type: expect.any(String) }),
    });
    expect(v.approval_records).toEqual([]);
    // it holds production up in Dock「发布」, and whoever works on the ticket is told
    expect(await releaseRows(id)).toEqual([
      ['test', 'retest_passed', 'done', true],
      ['production', 'approval', 'waiting', true],
    ]);
    expect(await waitsOnMe(id)).toBe('approval');
    expect(await waitsOnMe(id, otherAuth)).toBeNull();
    const told = async (event: string) =>
      (
        await su.query<{ user_id: string; title: string }>(
          'select user_id, title from notifications where ref_id = $1 and event_type = $2',
          [id, event],
        )
      ).rows;
    expect(await told('approval_waiting')).toMatchObject([{ user_id: A.userId }]);
    const decide = (body: Record<string, unknown>) =>
      call('POST', `${ws()}/tickets/${id}/delivery/approval`, body);
    expect((await decide({ decision: 'reject' })).body.code).toBe('review.comment_required');
    // sent back: the reason stays on record, and the ticket starts over from the step picked
    const no = await decide({ decision: 'reject', comment: '附件权限要再改', restart_from: 'fix' });
    expect(no.status).toBe(200);
    v = await view(id);
    expect(v.can.approve).toBe(false);
    expect(v.approval_records).toMatchObject([
      {
        node_key: 'gate_approval',
        user_id: A.userId,
        result: 'rejected',
        comment: '附件权限要再改',
      },
    ]);
    expect((await decide({ decision: 'approve' })).body.code).toBe('delivery.not_running');

    // approved: the merge back can be asked for
    const next = await approvedTicket('审批人看不到备注');
    const again = await toTestBranch(next.id, next.head, other);
    await shipTest(again.flowId, again.testMerge);
    v = await waitNode(next.id, 'retest', 'waiting_human');
    const pass = { decision: 'pass', release_task_id: v.release_tasks.at(-1)!.id };
    expect(
      (await call('POST', `${ws()}/tickets/${next.id}/delivery/retest`, pass, otherAuth)).status,
    ).toBe(200);
    await waitNode(next.id, 'gate_approval', 'waiting_human');
    const yes = () =>
      call('POST', `${ws()}/tickets/${next.id}/delivery/approval`, { decision: 'approve' });
    expect(await asks(next.id)).toEqual(['approval_waiting']);
    expect((await yes()).status).toBe(200);
    expect(await asks(next.id)).toEqual([]);
    v = await waitNode(next.id, 'main_request', 'waiting_human');
    expect(await waitsOnMe(next.id)).toBe('main_request');
    expect(v.approval_records).toMatchObject([{ result: 'approved', user_id: A.userId }]);
    expect((await yes()).body.code).toBe('approval.not_waiting');
    // the tests below release with the reporter retesting
    await usePreset('standard_frontend');
  }, 60_000);

  it('画布上打开、关掉「由另一位测试复测」：存进草稿并发布后，下一张单按它来；没开复测时不算', async () => {
    /** Publishes the test release step's config changed, and returns it as the version in use has it. */
    const setRetest = async (edit: (c: Record<string, unknown>) => void) => {
      interface Graph {
        nodes: { key: string; config: Record<string, unknown> }[];
      }
      const read = async () =>
        (await call('GET', wfUrl())).body as unknown as { rev: number; graph: Graph };
      const step = (g: Graph) => g.nodes.find((n) => n.key === 'test_release')!;
      const w = await read();
      const graph = structuredClone(w.graph);
      edit(step(graph).config);
      const d = await call('PUT', `${wfUrl()}/draft`, { graph, rev: w.rev });
      expect(d.status).toBe(200);
      expect((await call('POST', `${wfUrl()}/publish`, { rev: d.body.rev })).status).toBe(200);
      return step((await read()).graph).config;
    };
    const release = (id: string) =>
      call('POST', `${ws()}/tickets/${id}/delivery/test`, { round_no: 1 });

    expect(await setRetest((c) => (c.retest_by = 'other_tester'))).toMatchObject({
      retest: true,
      retest_by: 'other_tester',
    });
    const on = (await approvedTicket('导出按钮点两次')).id;
    expect(await view(on)).toMatchObject({ tester_id: null, barred_testers: [A.userId] });
    expect((await release(on)).body.code).toBe('delivery.other_tester');

    // no retest at all: the choice stays in the template but bars nobody
    await setRetest((c) => (c.retest = false));
    const none = (await approvedTicket('列表页空白')).id;
    expect((await view(none)).barred_testers).toBeNull();

    expect(
      await setRetest((c) => {
        c.retest = true;
        delete c.retest_by;
      }),
    ).not.toHaveProperty('retest_by');
    const off = (await approvedTicket('筛选条件丢了')).id;
    expect(await view(off)).toMatchObject({ tester_id: A.userId, barred_testers: null });
    expect((await release(off)).status).toBe(200);
  }, 60_000);

  /** The release executor's merge, refused by the platform for a conflict that came in meanwhile. */
  async function refuseMerge(flowId: string) {
    const m = await take(relAuth, flowId);
    expect(m.config.action).toBe('merge');
    await complete(relAuth, m, { refusal: 'conflict' }, 'merge refused (conflict): conflicts');
    return m;
  }
  const until = async (ok: () => Promise<boolean> | boolean, what: string) => {
    for (let i = 0; i < 200; i++) {
      if (await ok()) return;
      await new Promise((r) => setTimeout(r, 50));
    }
    throw new Error(`never: ${what}`);
  };

  it('合并冲突（06 §6.5）：和测试分支冲突时在 port/ 分支上解，修复分支不动；合入时才冲突就作废 MR、换新的 port/ 分支再试；合入后清掉 port/ 分支', async () => {
    await usePreset('standard_frontend');
    const { id, branch, head } = await approvedTicket('审批分组排序乱了');
    const r = await call('POST', `${ws()}/tickets/${id}/delivery/test`, { round_no: 1 });
    const flowId = r.body.flow_id as string;
    cleaned.length = 0;

    // the trial merge gets the reviewed head, the test branch and a port/ branch
    let s = await take(botAuth, flowId);
    expect(s.config).toMatchObject({
      action: 'trial_merge',
      target_repo: 'demo-web',
      fix_branch: branch,
      expect_head: head,
      target_branch: 'test',
    });
    expect(s.config).not.toHaveProperty('port_head');
    const port1 = String(s.config.port_branch);
    expect(port1).toBe(`port/${(await detail(id)).no as string}-r1-1-test`);
    const files = ['src/approval/useApprovalGroups.ts'];
    const found = (port: string) => ({
      conflict: true,
      head_sha: head,
      files,
      resolve: true,
      port_branch: port,
      fix_branch: branch,
      target_branch: 'test',
    });
    const trialOut = (port: string, portHead: string) => ({
      conflict: true,
      head_sha: head,
      files,
      port_branch: port,
      port_head: portHead,
      resolution: '- return list.sort(byName)\n+ return list.filter(visible).sort(byName)\n',
    });
    // in conflict: the ticket's task resolves it on the port/ branch, cut from fix/, and pushes it;
    // the trial merge runs again to check and build what it pushed
    const resolved = async (port: string) => {
      await complete(botAuth, s, found(port));
      expect((await view(id)).nodes.find((n) => n.key === 'test_mr_trial')!.status).toBe('running');
      const at = sha();
      heads.set(`31:${port}`, at);
      const task = await aiStep.playPort(su, db, flowId, at);
      expect(task).toMatchObject({ kind: 'code', branch: port });
      const msg = await su.query<{ text: string }>(
        `select payload->>'text' as text from ai_inbox where client_msg_id = $1`,
        [`port:${task.node_run_id}`],
      );
      expect(msg.rows[0]!.text).toContain(`git merge --no-ff origin/test`);
      s = await take(botAuth, flowId);
      expect(s.node_key).toBe('test_mr_trial');
      expect(s.config).toMatchObject({ port_branch: port, port_head: at, conflict_files: files });
      await complete(botAuth, s, trialOut(port, at));
      return at;
    };
    const head1 = await resolved(port1);

    // the MR merges the port/ branch at the head the task pushed; fix/ is where the review left it
    let v = await waitNode(id, 'test_mr_review', 'waiting_human');
    expect(v.merge_requests).toMatchObject([
      { source_branch: port1, target_branch: 'test', head_sha: head1, state: 'open' },
    ]);
    expect(heads.get(`31:${branch}`)).toBe(head);
    // the release tab shows what resolving changed; the Dock row says it is a conflict
    expect(v.nodes.find((n) => n.key === 'test_mr_trial')!.conflict).toEqual({
      files: ['src/approval/useApprovalGroups.ts'],
      port_branch: port1,
      resolution: trialOut(port1, head1).resolution,
    });
    expect(await releaseList(id)).toMatchObject([
      { stage: 'test', state: 'merge_review', conflict: true },
    ]);
    const approve = (at: string) =>
      call('POST', `${ws()}/tickets/${id}/delivery/merge-review`, {
        decision: 'approve',
        expected_head_sha: at,
      });
    expect((await approve(head1)).status).toBe(200);

    // someone merged a conflicting change into the test branch meanwhile: the platform refuses
    expect((await refuseMerge(flowId)).config.expected_sha).toBe(head1);
    s = await take(botAuth, flowId);
    expect(s.node_key).toBe('test_mr_trial');
    const port2 = String(s.config.port_branch);
    expect(port2).toBe(port1.replace('-r1-1-', '-r1-2-'));
    expect(s.config).not.toHaveProperty('port_head');
    const head2 = await resolved(port2);
    v = await waitNode(id, 'test_mr_review', 'waiting_human');
    expect(v.merge_requests.map((m) => [m.source_branch, m.state]).sort()).toEqual([
      [port1, 'superseded'],
      [port2, 'open'],
    ]);
    expect((await approve(head2)).status).toBe(200);
    const testMerge = await playMerge(flowId, () => {});
    expect(merged.at(-1)?.expected).toBe(head2);

    // the superseded MR is closed on the platform, both port/ branches deleted; fix/ stays
    const first = v.merge_requests.find((m) => m.source_branch === port1)!;
    await until(() => cleaned.length === 3, 'cleaned up');
    expect(cleaned.sort()).toEqual(
      [`close:${first.external_iid}`, `delete:${port1}`, `delete:${port2}`].sort(),
    );
    expect(heads.get(`31:${branch}`)).toBe(head);
    // out of the test environment: the next release to it waits for this one
    await shipTest(flowId, testMerge);
  }, 60_000);

  it('合回主分支有冲突（main_conflict）：试合并发现就关掉这次发布、开第 2 轮在修复分支上合入主分支再修；合入时才冲突一样；已在主分支的不再开 MR', async () => {
    await usePreset('single_trunk');
    cleaned.length = 0;

    // found by the trial merge: no MR opens, round 2 merges main into fix/ and resolves it
    const a = await approvedTicket('首页标题和主分支冲突');
    let r = await call('POST', `${ws()}/tickets/${a.id}/delivery/test`, { round_no: 1 });
    let flowId = r.body.flow_id as string;
    let s = await take(botAuth, flowId);
    expect(s.config).toMatchObject({ action: 'trial_merge', target_branch: 'main' });
    expect(s.config).not.toHaveProperty('port_branch');
    await complete(botAuth, s, { conflict: true, head_sha: a.head, files: ['src/title.ts'] });
    await until(async () => (await view(a.id)).flow?.status === 'cancelled', 'flow cancelled');
    expect((await view(a.id)).merge_requests).toEqual([]);
    const d = await detail(a.id);
    expect(d).toMatchObject({ status: 'fixing', current_round: 2 });
    const r2 = (d.rounds as { cause: string; flow_id: string }[])[1]!;
    expect(r2.cause).toBe('main_conflict');
    // the Dock keeps the ended release as 主分支有冲突
    expect(await releaseList(a.id)).toMatchObject([
      { stage: 'production', state: 'main_conflict', group: 'done', conflict: true },
    ]);
    const prep = await take(botAuth, r2.flow_id);
    expect(prep.config.branch).toBe(a.branch);
    await complete(botAuth, prep, { branch: a.branch });
    await aiStep.nodeTask(su, r2.flow_id);
    const material = (await aiStep.nodeMaterial(su, r2.flow_id)) as {
      merge: Record<string, string>;
      review: { category: string; comment: string };
    };
    expect(material.merge).toEqual({ 'demo-web': 'main' });
    expect(material.review.category).toBe('main_conflict');
    expect(material.review.comment).toContain('src/title.ts');
    // nobody judged the fix: no rejected sample for the eval set
    expect((await su.query(`select 1 from eval_cases where ticket_id = $1`, [a.id])).rows).toEqual(
      [],
    );

    // found only when merging: the MR is superseded and closed on the platform, round 2 the same
    const b = await approvedTicket('页脚链接和主分支冲突');
    r = await call('POST', `${ws()}/tickets/${b.id}/delivery/test`, { round_no: 1 });
    flowId = r.body.flow_id as string;
    await atReview(b.id, 'main_mr_review');
    const iid = (await view(b.id)).merge_requests[0]!.external_iid;
    expect(
      (
        await call('POST', `${ws()}/tickets/${b.id}/delivery/merge-review`, {
          decision: 'approve',
          expected_head_sha: b.head,
        })
      ).status,
    ).toBe(200);
    await refuseMerge(flowId);
    await until(async () => (await view(b.id)).flow?.status === 'cancelled', 'flow cancelled');
    // a refused merge is no failure to retry
    expect((await view(b.id)).can.retry).toBeNull();
    expect((await view(b.id)).nodes.find((n) => n.key === 'main_mr_merge')!.conflict).toMatchObject(
      { files: [] },
    );
    expect((await view(b.id)).merge_requests.map((m) => m.state)).toEqual(['superseded']);
    expect((await detail(b.id)).rounds as { cause: string }[]).toMatchObject([
      {},
      { cause: 'main_conflict' },
    ]);
    await until(() => cleaned.includes(`close:${iid}`), 'MR closed');

    // already in main (merged by hand before): no MR, no review, the merge step only reads back
    const c = await approvedTicket('图标已在主分支修好');
    r = await call('POST', `${ws()}/tickets/${c.id}/delivery/test`, { round_no: 1 });
    flowId = r.body.flow_id as string;
    s = await take(botAuth, flowId);
    const mainHead = sha();
    await complete(botAuth, s, {
      conflict: false,
      already_in: true,
      head_sha: c.head,
      target_head: mainHead,
    });
    const m = await take(relAuth, flowId);
    expect(m.config).toMatchObject({ action: 'merge', already_merged: true, merge_sha: mainHead });
    await complete(relAuth, m, { merge_sha: mainHead, read_back: true, already_merged: true });
    const v = await waitNode(c.id, 'prod_request', 'waiting_human');
    expect(v.merge_requests).toMatchObject([
      { direction: 'to_main', state: 'merged', external_iid: null, head_sha: c.head },
    ]);
    expect(v.prod_gates.main_merged).toBe(true);
    await usePreset('standard_frontend');
  }, 90_000);
});

describe('跨仓大包（P8e）：多仓按依赖逐层放行，上游失败下游不放', () => {
  let P2 = '';
  let libId = '';
  let appId = '';
  const REMOTE: Record<string, string> = { 'demo-lib': '41', 'demo-app': '42' };

  beforeAll(async () => {
    P2 = (
      await withWorkspaceTx(db, { userId: A.userId, workspaceId: A.workspaceId }, (tx, ctx) =>
        insertRow(tx, ctx, projects, { name: 'bundle project', slug: 'bundle' }),
      )
    ).id;
    const att = await call('POST', `${ws()}/repos/batch-attach`, {
      connector_id: codeConn,
      remote_ids: ['41', '42'],
    });
    const items = att.body.items as { id: string; path: string }[];
    libId = items.find((x) => x.path === 'demo/demo-lib')!.id;
    appId = items.find((x) => x.path === 'demo/demo-app')!.id;
    for (const id of [libId, appId])
      await call('PATCH', `${ws()}/repos/${id}`, { access_mode: 'read_write', project_id: P2 });
    for (const [code_, tier] of [
      ['test', 'test_gate'],
      ['prod', 'production'],
    ])
      await call('POST', `${ws()}/projects/${P2}/environments`, {
        env_code: code_,
        name: code_,
        env_tier: tier,
        entry_url: `http://${code_}.bundle.test/`,
      });
    // only the app is released; the library is built into it (no release settings of its own)
    const rc = await call('PUT', `${ws()}/projects/${P2}/release-config`, {
      repo_id: appId,
      provider_connector_id: relConn,
      target_ref: { app_id: 'demo-app', env_map: { test: 'TEST', prod: 'PRO' } },
      test_branch: 'test',
    });
    expect(rc.status).toBe(200);
    await call('PUT', `${ws()}/me/accounts/${relConn}`, {
      credential: { username: 'lin.x', password: 'right' },
    });
    await call('PUT', `${ws()}/me/accounts/${codeConn}`, { credential: { token: 'tok-owner' } });
  });

  /** An approved ticket of the bundle project whose round changed these repos on fix/. */
  async function approvedBundle(title: string, changed: string[]) {
    const created = await newTicket(db, { ...A, projectId: P2 }, { title });
    const id = created.id as string;
    const branch = `fix/main/${created.no as string}`;
    const head: Record<string, string> = Object.fromEntries(changed.map((r) => [r, sha()]));
    await playSteps(
      await take(botAuth, created.flow_id as string),
      {
        delivery: { root_cause: 'r', summary: 's', verification: 'v' },
        changes: changed.map((repo) => ({
          repo,
          base_sha: sha(),
          head_sha: head[repo]!,
          files: ['M a.ts'],
          added: 1,
          deleted: 0,
        })),
        touched_tests: [],
      },
      (step) =>
        step.node_key === 'verify'
          ? (changed.forEach((repo) => heads.set(`${REMOTE[repo]}:${branch}`, head[repo]!)),
            {
              verdict: { repro_fails_before: true, repro_passes_after: true },
              pushed: changed.map((repo) => ({ repo, branch, head_sha: head[repo] })),
            })
          : {},
    );
    await approve(id, 1);
    return { id, branch, head };
  }

  const review = (id: string, head: string) =>
    call('POST', `${ws()}/tickets/${id}/delivery/merge-review`, {
      decision: 'approve',
      expected_head_sha: head,
    });

  /** release → verify (release executor) after playRelease's build and publish. */
  async function releaseAndVerify(flowId: string, p: Awaited<ReturnType<typeof playRelease>>) {
    await complete(relAuth, p.rel, { revision: '21', command: 'tita release' });
    const vs = await take(relAuth, flowId);
    expect(vs.config).toMatchObject({ action: 'verify', expect_commit: p.commit });
    await complete(relAuth, vs, { version: p.version, commit: p.commit, revision: '21' });
  }

  it('组件库和子项目都改了：组件库先合入，合入失败时子项目不放；重试后子项目带着组件库的测试分支打包，整包一次通知，复测、合回主分支、发正式', async () => {
    const { id, branch, head } = await approvedBundle('撤回的单显示成已拒绝', [
      'demo-lib',
      'demo-app',
    ]);
    const r = await call('POST', `${ws()}/tickets/${id}/delivery/test`, { round_no: 1 });
    expect(r.status).toBe(200);
    const flowId = r.body.flow_id as string;

    // the bundle: the library first, the app after it; only the app has a release task
    let v = await atReview(id, `test_mr_review@${libId}`);
    expect(v.bundles).toHaveLength(1);
    expect(v.bundles[0]!.no).toMatch(/^B-\d+$/);
    expect(v.bundles[0]!.units.map((u) => [u.repo, u.role, u.after])).toEqual([
      ['demo/demo-lib', 'library', []],
      ['demo/demo-app', 'changed', [libId]],
    ]);
    expect(v.release_tasks.filter((x) => x.flow_id === flowId).map((x) => x.repo)).toEqual([
      'demo/demo-app',
    ]);
    expect(v.merge_requests.map((m) => [m.repo, m.target_branch, m.head_sha])).toEqual([
      ['demo/demo-lib', 'test', head['demo-lib']],
    ]);
    expect(v.bundles[0]!.units.map((u) => [u.status, u.waiting_for])).toEqual([
      ['waiting_human', null],
      ['pending', 'demo/demo-lib'],
    ]);
    expect(v.nodes.find((n) => n.key === `test_mr_open@${appId}`)).toMatchObject({
      status: 'pending',
      repo: 'demo/demo-app',
    });

    // the library's merge fails: the flow holds on it and the app never starts
    expect((await review(id, head['demo-lib']!)).status).toBe(200);
    const s = await take(relAuth, flowId);
    expect(s.config).toMatchObject({ action: 'merge' });
    await complete(relAuth, s, {}, 'merge conflict on test');
    v = await waitNode(id, `test_mr_merge@${libId}`, 'failed');
    expect(v.can.retry).toBe(`test_mr_merge@${libId}`);
    expect(v.bundles[0]!.units.map((u) => u.status)).toEqual(['failed', 'pending']);
    expect(v.nodes.find((n) => n.key === `test_mr_open@${appId}`)?.status).toBe('pending');
    expect((await releaseRows(id))[0]?.[1]).toBe('failed');
    // the Dock list names the package
    expect((await releaseList(id)).map((x) => x.bundle_no)).toEqual([v.bundles[0]!.no]);

    // retried: the library merges, then the app's MR opens
    expect(
      (
        await call('POST', `${ws()}/tickets/${id}/delivery/retry`, {
          node_key: `test_mr_merge@${libId}`,
        })
      ).status,
    ).toBe(200);
    await playMerge(flowId, () => {});
    v = await atReview(id, `test_mr_review@${appId}`);
    expect(v.merge_requests.map((m) => [m.repo, m.state])).toEqual([
      ['demo/demo-lib', 'merged'],
      ['demo/demo-app', 'open'],
    ]);
    expect((await review(id, head['demo-app']!)).status).toBe(200);
    const appMerge = await playMerge(flowId, () => {});

    // the app builds on its test branch with the library at the branch it was merged to
    const p = await playRelease(flowId, 'test', appMerge, 'demo-app');
    expect(p.build.config.repo_refs).toEqual({ 'demo-lib': 'test' });
    await releaseAndVerify(flowId, p);

    // one notice for the whole bundle, then the retest
    v = await waitNode(id, 'retest', 'waiting_human');
    expect(v.bundles[0]!.notify_sent_at).toBeTruthy();
    expect(v.bundles[0]!.units.map((u) => [u.status, u.version])).toEqual([
      ['done', null],
      ['done', p.version],
    ]);
    const rec = v.test_records.find((x) => x.result === 'pending')!;
    expect(
      (
        await call('POST', `${ws()}/tickets/${id}/delivery/retest`, {
          decision: 'pass',
          release_task_id: rec.release_task_id,
        })
      ).status,
    ).toBe(200);

    // the one click to production merges back first: each changed repo has its MR, the library first
    await waitNode(id, 'prod_request', 'waiting_human');
    expect((await call('POST', `${ws()}/tickets/${id}/delivery/production`)).status).toBe(200);
    v = await atReview(id, `main_mr_review@${libId}`);
    expect(v.bundles.map((b) => b.units.map((u) => u.role))).toEqual([
      ['library', 'changed'],
      ['library', 'changed'],
    ]);
    expect((await review(id, head['demo-lib']!)).status).toBe(200);
    await playMerge(flowId, () => {});
    v = await atReview(id, `main_mr_review@${appId}`);
    // one repo merged back is not enough to release production
    expect(v.prod_gates.main_merged).toBe(false);
    expect((await review(id, head['demo-app']!)).status).toBe(200);
    const mainMerge = await playMerge(flowId, () => {});
    expect((await view(id)).prod_gates.main_merged).toBe(true);

    // production: the app is rebuilt on main, every repo at main
    const q = await playRelease(flowId, 'main', mainMerge, 'demo-app');
    expect(q.build.config.repo_refs).toBeUndefined();
    await releaseAndVerify(flowId, q);
    v = await waitNode(id, 'prod_notify', 'done');
    expect(v.bundles[1]!.notify_sent_at).toBeTruthy();
    expect(
      v.release_tasks
        .filter((x) => x.flow_id === flowId)
        .map((x) => [x.environment.tier, x.repo, x.status]),
    ).toEqual([
      ['test_gate', 'demo/demo-app', 'effective'],
      ['production', 'demo/demo-app', 'effective'],
    ]);
    expect(branch).toMatch(/^fix\//);
  }, 60_000);

  it('只改了组件库：链接它的子项目不改代码也重新打包发布，它自己没有合入也照样放行', async () => {
    const { id, head } = await approvedBundle('状态标签颜色不对', ['demo-lib']);
    const r = await call('POST', `${ws()}/tickets/${id}/delivery/test`, { round_no: 1 });
    expect(r.status).toBe(200);
    const flowId = r.body.flow_id as string;
    let v = await atReview(id, `test_mr_review@${libId}`);
    expect(v.bundles[0]!.units.map((u) => [u.repo, u.role])).toEqual([
      ['demo/demo-lib', 'library'],
      ['demo/demo-app', 'rebuild'],
    ]);
    // the app has no MR of its own
    expect(v.nodes.some((n) => n.key === `test_mr_open@${appId}`)).toBe(false);
    expect((await review(id, head['demo-lib']!)).status).toBe(200);
    const libMerge = await playMerge(flowId, () => {});
    const p = await playRelease(flowId, 'test', libMerge, 'demo-app');
    expect(p.build.config.repo_refs).toEqual({ 'demo-lib': 'test' });
    await releaseAndVerify(flowId, p);
    v = await waitNode(id, 'retest', 'waiting_human');
    expect(v.bundles[0]!.units.map((u) => u.status)).toEqual(['done', 'done']);
  }, 60_000);

  it('只合回主分支的流程：两个仓按依赖顺序各自合入，合并请求由各仓自己的审核人审，不发布也不带进没改的仓', async () => {
    await usePreset('main_only', P2);
    const libPerson = await reviewerOf('bundle-lib', P2);
    const appPerson = await reviewerOf('bundle-app', P2);
    // only who reviews is saved: the release settings the app has stay as they are
    for (const [repo, who] of [
      [libId, libPerson],
      [appId, appPerson],
    ] as const)
      expect(
        (
          await call('PUT', `${ws()}/projects/${P2}/release-config`, {
            repo_id: repo,
            main_reviewers: { type: 'users', users: [who.userId] },
          })
        ).status,
      ).toBe(200);
    const waitingOn = async (id: string, auth: string) => ({
      ticket: await waitsOnMe(id, auth),
      release: (await releaseRows(id, auth)).map((x) => x[3]),
    });
    const reviewAs = (auth: string, id: string, head: string) =>
      call(
        'POST',
        `${ws()}/tickets/${id}/delivery/merge-review`,
        { decision: 'approve', expected_head_sha: head },
        auth,
      );

    const { id, head } = await approvedBundle('两个仓只合代码', ['demo-lib', 'demo-app']);
    const r = await call('POST', `${ws()}/tickets/${id}/delivery/test`, { round_no: 1 });
    expect(r.status).toBe(200);
    const flowId = r.body.flow_id as string;
    let v = await atReview(id, `main_mr_review@${libId}`);
    expect(v.nodes.every((n) => n.stage === 'main')).toBe(true);
    const approvers = (repoId: string) =>
      v.nodes.find((n) => n.key === `main_mr_review@${repoId}`)!.approvers;
    expect(approvers(libId)).toEqual({ type: 'users', users: [libPerson.userId] });
    expect(approvers(appId)).toEqual({ type: 'users', users: [appPerson.userId] });

    // the library's MR waits for its own reviewer, nobody else's
    expect(await waitingOn(id, libPerson.auth)).toEqual({
      ticket: 'merge_review',
      release: [true],
    });
    expect(await waitingOn(id, appPerson.auth)).toEqual({ ticket: null, release: [false] });
    expect((await reviewAs(appPerson.auth, id, head['demo-lib']!)).status).toBe(403);
    expect((await reviewAs(libPerson.auth, id, head['demo-lib']!)).status).toBe(200);
    await playMerge(flowId, () => {});

    // then the app's
    v = await atReview(id, `main_mr_review@${appId}`);
    expect(await waitingOn(id, libPerson.auth)).toEqual({ ticket: null, release: [false] });
    expect(await waitingOn(id, appPerson.auth)).toEqual({
      ticket: 'merge_review',
      release: [true],
    });
    expect((await reviewAs(libPerson.auth, id, head['demo-app']!)).status).toBe(403);
    expect((await reviewAs(appPerson.auth, id, head['demo-app']!)).status).toBe(200);
    await playMerge(flowId, () => {});
    await waitFlow(id, 'done');
    v = await view(id);
    expect(v.merge_requests.map((m) => [m.repo, m.target_branch, m.state])).toEqual([
      ['demo/demo-lib', 'main', 'merged'],
      ['demo/demo-app', 'main', 'merged'],
    ]);
    expect(v.release_tasks).toEqual([]);
    // the list tells when the last repo was merged, not the first
    const { rows: ended } = await su.query<{ at: Date }>(
      'select max(finished_at) as at from node_runs where flow_instance_id = $1',
      [flowId],
    );
    expect((await releaseList(id))[0]!.at).toBe(ended[0]!.at.toISOString());
    const done = await call('POST', `${ws()}/tickets/${id}/complete`, {});
    expect(done.status).toBe(200);

    // only the library changed: the app that links to it is not built or merged along
    const one = await approvedBundle('只改组件库', ['demo-lib']);
    const r1 = await call('POST', `${ws()}/tickets/${one.id}/delivery/test`, { round_no: 1 });
    expect(r1.status).toBe(200);
    v = await atReview(one.id, 'main_mr_review');
    expect(v.nodes.map((n) => n.key)).toEqual([
      'main_mr_trial',
      'main_mr_open',
      'main_mr_review',
      'main_mr_merge',
    ]);
    expect(v.merge_requests.map((m) => m.repo)).toEqual(['demo/demo-lib']);
    expect(await waitingOn(one.id, libPerson.auth)).toMatchObject({ ticket: 'merge_review' });
    expect((await reviewAs(appPerson.auth, one.id, one.head['demo-lib']!)).status).toBe(403);
  }, 60_000);
});

describe('跨仓升版（M2j）：组件包发新版，下游在自己的修复分支上出纯升级提交；没权的仓挂起等人接力', () => {
  let P3 = '';
  let kitId = '';
  let siteId = '';
  let adminId = '';
  let lead = { auth: '', userId: '' };
  const REMOTE: Record<string, string> = {
    'demo-kit': '43',
    'demo-site': '44',
    'demo-admin': '45',
  };

  beforeAll(async () => {
    P3 = (
      await withWorkspaceTx(db, { userId: A.userId, workspaceId: A.workspaceId }, (tx, ctx) =>
        insertRow(tx, ctx, projects, { name: 'pin project', slug: 'pins' }),
      )
    ).id;
    const att = await call('POST', `${ws()}/repos/batch-attach`, {
      connector_id: codeConn,
      remote_ids: ['43', '44', '45'],
    });
    const items = att.body.items as { id: string; path: string }[];
    const idOf = (name: string) => items.find((x) => x.path === `demo/${name}`)!.id;
    [kitId, siteId, adminId] = [idOf('demo-kit'), idOf('demo-site'), idOf('demo-admin')];
    for (const id of [kitId, siteId, adminId])
      await call('PATCH', `${ws()}/repos/${id}`, { access_mode: 'read_write', project_id: P3 });
    for (const [code_, tier] of [
      ['test', 'test_gate'],
      ['prod', 'production'],
    ])
      await call('POST', `${ws()}/projects/${P3}/environments`, {
        env_code: code_,
        name: code_,
        env_tier: tier,
        entry_url: `http://${code_}.pins.test/`,
      });
    // a project lead who alone may release the admin app to test
    const person = await seedSpace(db, 'm2j-lead');
    lead = { auth: `Bearer ${signAccessToken(settings, person.userId)}`, userId: person.userId };
    const inv = await call('POST', `${ws()}/invitations`, {
      role_key: 'proj_lead',
      project_ids: [P3],
    });
    expect(
      (await call('POST', '/v1/invitations/accept', { invitation: inv.body.token }, lead.auth))
        .status,
    ).toBe(200);
    // the package has no release settings: it reaches the apps through the registry
    for (const [repo, app] of [
      [siteId, 'demo-site'],
      [adminId, 'demo-admin'],
    ] as const) {
      const rc = await call('PUT', `${ws()}/projects/${P3}/release-config`, {
        repo_id: repo,
        provider_connector_id: relConn,
        target_ref: { app_id: app, env_map: { test: 'TEST', prod: 'PRO' } },
        test_branch: 'test',
        ...(repo === adminId
          ? { test_deployers: { type: 'users', users: [lead.userId] } }
          : { test_deployers: { type: 'anyone' } }),
      });
      expect(rc.status).toBe(200);
    }
    for (const auth of [`Bearer ${owner}`, lead.auth])
      await call(
        'PUT',
        `${ws()}/me/accounts/${relConn}`,
        { credential: { username: 'lin.x', password: 'right' } },
        auth,
      );
    await call('PUT', `${ws()}/me/accounts/${codeConn}`, { credential: { token: 'tok-owner' } });
  });

  /** An approved ticket of the project whose round changed the package (and `site`) on fix/. */
  async function approvedKit(title: string, site?: string) {
    const created = await newTicket(db, { ...A, projectId: P3 }, { title });
    const id = created.id as string;
    const branch = `fix/main/${created.no as string}`;
    const head = sha();
    await playSteps(
      await take(botAuth, created.flow_id as string),
      {
        delivery: { root_cause: 'r', summary: 's', verification: 'v' },
        changes: [
          {
            repo: 'demo-kit',
            base_sha: sha(),
            head_sha: head,
            files: ['M a.ts'],
            added: 1,
            deleted: 0,
          },
          ...(site
            ? [
                {
                  repo: 'demo-site',
                  base_sha: sha(),
                  head_sha: site,
                  files: ['M b.ts'],
                  added: 1,
                  deleted: 0,
                },
              ]
            : []),
        ],
        touched_tests: [],
      },
      (step) =>
        step.node_key === 'verify'
          ? (heads.set(`${REMOTE['demo-kit']}:${branch}`, head),
            site && heads.set(`${REMOTE['demo-site']}:${branch}`, site),
            {
              verdict: { repro_fails_before: true, repro_passes_after: true },
              pushed: [
                { repo: 'demo-kit', branch, head_sha: head },
                ...(site ? [{ repo: 'demo-site', branch, head_sha: site }] : []),
              ],
            })
          : {},
    );
    await approve(id, 1);
    return { id, branch, head };
  }

  const review = (id: string, head: string) =>
    call('POST', `${ws()}/tickets/${id}/delivery/merge-review`, {
      decision: 'approve',
      expected_head_sha: head,
    });
  async function releaseAndVerify(flowId: string, p: Awaited<ReturnType<typeof playRelease>>) {
    await complete(relAuth, p.rel, { revision: '21', command: 'tita release' });
    const vs = await take(relAuth, flowId);
    await complete(relAuth, vs, { version: p.version, commit: p.commit, revision: '21' });
  }

  /** The Bot publishes the package, then each app gets its upgrade commit on its fix/ branch. */
  async function publishAndUpgrade(flowId: string, branch: string, head: string) {
    const pub = await take(botAuth, flowId);
    expect(pub.config).toMatchObject({
      action: 'package_publish',
      target_repo: 'demo-kit',
      ref: branch,
      expect_head: head,
      package: '@demo/kit',
    });
    await complete(botAuth, pub, {
      package: '@demo/kit',
      version: '1.4.3',
      from: '1.4.2',
      commit: head,
    });
    const range: Record<string, string> = { 'demo-site': '^1.4.2', 'demo-admin': '~1.4.2' };
    const up: Record<string, string> = {};
    const order: string[] = [];
    for (let i = 0; i < 2; i++) {
      const s = await take(botAuth, flowId);
      const app = String(s.config.target_repo);
      expect(s.config).toMatchObject({
        action: 'dep_upgrade',
        branch,
        base_ref: 'main',
        bumps: [{ repo: kitId, package: '@demo/kit', version: '1.4.3' }],
      });
      expect(String(s.config.message)).toMatch(/^chore\(deps\): @demo\/kit@1\.4\.3\n\n/);
      order.push(app);
      up[app] = sha();
      heads.set(`${REMOTE[app]}:${branch}`, up[app]!);
      await complete(botAuth, s, {
        head_sha: up[app],
        base_sha: sha(),
        changed: true,
        bumps: [{ repo: kitId, package: '@demo/kit', from: range[app], to: '1.4.3' }],
      });
    }
    expect([...order].sort()).toEqual(['demo-admin', 'demo-site']);
    return { up, order: order };
  }

  it('上游组件包发 1.4.3，两个子项目各出纯升级提交、直进 MR 审；没权发的子项目挂起，有权的人接力后整包一次通知', async () => {
    const { id, branch, head } = await approvedKit('按钮圆角不对');
    const r = await call('POST', `${ws()}/tickets/${id}/delivery/test`, { round_no: 1 });
    expect(r.status).toBe(200);
    const flowId = r.body.flow_id as string;
    const { up, order } = await publishAndUpgrade(flowId, branch, head);
    const idOf: Record<string, string> = { 'demo-site': siteId, 'demo-admin': adminId };
    // the units the starter may release go first, the held one last (rule 4)
    expect(order).toEqual(['demo-site', 'demo-admin']);

    // the upgrades go straight to MR review: no code-review gate, the package itself has no MR
    let v = await atReview(id, `test_mr_review@${idOf[order[0]!]}`);
    expect(v.nodes.some((n) => n.key.startsWith('gate_test_upgrade'))).toBe(false);
    expect(v.nodes.some((n) => n.key === `test_mr_open@${kitId}`)).toBe(false);
    const units = (x: typeof v) => Object.fromEntries(x.bundles[0]!.units.map((u) => [u.repo, u]));
    let u = units(v);
    expect(Object.values(u).map((x) => [x.repo, x.role])).toEqual(
      expect.arrayContaining([
        ['demo/demo-kit', 'package'],
        ['demo/demo-site', 'upgrade'],
        ['demo/demo-admin', 'upgrade'],
      ]),
    );
    expect(u['demo/demo-kit']!.published).toEqual({ from: '1.4.2', to: '1.4.3' });
    expect(u['demo/demo-site']!.after).toEqual([kitId]);
    expect(u['demo/demo-site']!.upgrades).toEqual([
      { repo: 'demo/demo-kit', package: '@demo/kit', from: '^1.4.2', to: '1.4.3' },
    ]);
    expect(u['demo/demo-site']!.upgrade_commit).toBe(up['demo-site']);
    expect(v.merge_requests.map((m) => [m.repo, m.target_branch, m.head_sha])).toEqual([
      [`demo/${order[0]}`, 'test', up[order[0]!]],
    ]);

    // each upgrade commit is reviewed and merged to the test branch like any MR
    const mergeOf: Record<string, string> = {};
    for (const app of order) {
      // the first one is there already
      if (app === order[0]) await waitNode(id, `test_mr_review@${idOf[app]}`, 'waiting_human');
      else await atReview(id, `test_mr_review@${idOf[app]}`);
      expect((await review(id, up[app]!)).status).toBe(200);
      mergeOf[app] = await playMerge(flowId, () => {});
    }

    // releases in the same order: whoever started may release the site; only the lead the admin app
    for (const app of order) {
      if (app === 'demo-site') {
        const p = await playRelease(flowId, 'test', mergeOf[app]!, 'demo-site');
        await releaseAndVerify(flowId, p);
        continue;
      }
      // held for the lead; the bundle is not announced while a unit waits
      v = await waitNode(id, `test_relay@${adminId}`, 'failed');
      u = units(v);
      expect(u['demo/demo-admin']).toMatchObject({ status: 'waiting_human', needs_relay: true });
      // the button is only for who may carry it on: the lead, not the starter
      expect(v.can.retry).toBeNull();
      const seen = await call('GET', `${ws()}/tickets/${id}/delivery`, undefined, lead.auth);
      expect((seen.body as unknown as DeliveryView).can.retry).toBe(`test_relay@${adminId}`);
      expect(v.bundles[0]!.notify_sent_at).toBeNull();
      // the site, which the starter may release, went first and is done
      expect(u['demo/demo-site']).toMatchObject({ status: 'done', needs_relay: false });
      // the starter may not carry it on themselves
      const retry = (auth?: string) =>
        call(
          'POST',
          `${ws()}/tickets/${id}/delivery/retry`,
          { node_key: `test_relay@${adminId}` },
          auth,
        );
      expect((await retry()).body.code).toBe('delivery.not_allowed');
      // the lead carries it on with their own account
      expect((await retry(lead.auth)).status).toBe(200);
      const q = await playRelease(flowId, 'test', mergeOf[app]!, 'demo-admin');
      await releaseAndVerify(flowId, q);
    }
    v = await waitNode(id, 'retest', 'waiting_human');
    expect(v.bundles[0]!.notify_sent_at).toBeTruthy();
    expect(Object.values(units(v)).map((x) => x.status)).toEqual(['done', 'done', 'done']);
  }, 60_000);

  it('模板把升级提交配回代码审查：升级后先等审查人通过，再开 MR', async () => {
    const wfUrl = `${ws()}/projects/${P3}/workflow`;
    const w = (await call('GET', wfUrl)).body as {
      rev: number;
      graph: { nodes: { node_kind: string; config: Record<string, unknown> }[] };
    };
    const graph = structuredClone(w.graph);
    const rel = graph.nodes.find(
      (n) => n.node_kind === 'release_deploy' && n.config.stage === 'test',
    )!;
    rel.config.upgrade_review = 'code_review';
    const d = await call('PUT', `${wfUrl}/draft`, { graph, rev: w.rev });
    expect(d.status).toBe(200);
    expect((await call('POST', `${wfUrl}/publish`, { rev: d.body.rev })).status).toBe(200);

    const { id, branch, head } = await approvedKit('下拉框被遮住');
    const r = await call('POST', `${ws()}/tickets/${id}/delivery/test`, { round_no: 1 });
    const flowId = r.body.flow_id as string;
    const pub = await take(botAuth, flowId);
    expect(pub.config.action).toBe('package_publish');
    await complete(botAuth, pub, {
      package: '@demo/kit',
      version: '1.4.4',
      from: '1.4.3',
      commit: head,
    });
    const s = await take(botAuth, flowId);
    expect(s.config).toMatchObject({ action: 'dep_upgrade', branch });
    const first = String(s.config.target_repo);
    const firstId = first === 'demo-site' ? siteId : adminId;
    const upHead = sha();
    heads.set(`${REMOTE[first]}:${branch}`, upHead);
    await complete(botAuth, s, {
      head_sha: upHead,
      base_sha: sha(),
      changed: true,
      bumps: [{ repo: kitId, package: '@demo/kit', from: '^1.4.3', to: '1.4.4' }],
    });
    const v = await waitNode(id, `gate_test_upgrade@${firstId}`, 'waiting_human');
    expect(v.nodes.find((n) => n.key === `gate_test_upgrade@${firstId}`)).toMatchObject({
      stage: 'approval',
    });
    expect(v.can.approve).toBe(true);
    expect(
      (await call('POST', `${ws()}/tickets/${id}/delivery/approval`, { decision: 'approve' }))
        .status,
    ).toBe(200);
    // next the admin app is upgraded, then held at its own gate
    const s2 = await take(botAuth, flowId);
    expect(s2.config).toMatchObject({ action: 'dep_upgrade' });
    expect(s2.config.target_repo).not.toBe(first);
  }, 60_000);

  it('只合回主分支的流程：组件包和用它的子项目都改了，仍先发包、再升级，然后各自合回主分支', async () => {
    await usePreset('main_only', P3);
    const { id, branch, head } = await approvedKit('组件和页面一起改', sha());
    const r = await call('POST', `${ws()}/tickets/${id}/delivery/test`, { round_no: 1 });
    expect(r.status).toBe(200);
    const flowId = r.body.flow_id as string;
    // the admin app depends on the package too, but the round did not change it
    expect((await view(id)).nodes.map((n) => n.key)).toEqual([
      `main_pkg_publish@${kitId}`,
      `main_dep_upgrade@${siteId}`,
      ...[kitId, siteId].flatMap((u) =>
        ['trial', 'open', 'review', 'merge'].map((step) => `main_mr_${step}@${u}`),
      ),
    ]);
    const pub = await take(botAuth, flowId);
    expect(pub.config).toMatchObject({ action: 'package_publish', target_repo: 'demo-kit' });
    await complete(botAuth, pub, {
      package: '@demo/kit',
      version: '1.5.0',
      from: '1.4.4',
      commit: head,
    });
    const up = await take(botAuth, flowId);
    expect(up.config).toMatchObject({
      action: 'dep_upgrade',
      target_repo: 'demo-site',
      bumps: [{ repo: kitId, package: '@demo/kit', version: '1.5.0' }],
    });
    const upHead = sha();
    heads.set(`${REMOTE['demo-site']}:${branch}`, upHead);
    await complete(botAuth, up, {
      head_sha: upHead,
      base_sha: sha(),
      changed: true,
      bumps: [{ repo: kitId, package: '@demo/kit', from: '^1.4.4', to: '1.5.0' }],
    });
    for (const [repo, at] of [
      [kitId, head],
      [siteId, upHead],
    ] as const) {
      await atReview(id, `main_mr_review@${repo}`);
      expect((await review(id, at)).status).toBe(200);
      await playMerge(flowId, () => {});
    }
    await waitFlow(id, 'done');
  }, 60_000);
});

describe('待原平台确认（M1a，05 第 13 步）', () => {
  /** A ticket collected from `connectorId`, fixed by the owner: its round 1 is waiting to be taken. */
  async function collected(connectorId: string, key: string) {
    const { ticket, flowId } = await withWorkspaceTx(
      db,
      { userId: A.userId, workspaceId: A.workspaceId },
      (tx, ctx) =>
        createCollectedTicket(tx, ctx, {
          projectId: A.projectId,
          connectorId,
          triggerId: null,
          reopenSeq: 0,
          item: {
            external_id: key,
            key,
            url: `http://platform.test/${key}`,
            title: `采集来的 ${key}`,
            delivery_key: key,
            entered_at: new Date().toISOString(),
            still_in_target: true,
            priority_raw: null,
            env_raw: null,
            fixers: [],
            testers: [],
            matched: [],
            snapshot: {
              body: 'x',
              environment: null,
              affected_version: null,
              comments: [],
              attachments: [],
            },
          },
          priority: 'P2',
          envCode: null,
          assignees: [A.userId],
          reporterId: null,
        }),
    );
    return { id: ticket.id, branch: `fix/main/M-${ticket.seqNo}`, flowId: flowId! };
  }
  const source = async (plugin_id: string, name: string) =>
    (
      await call('POST', `${ws()}/connectors`, {
        plugin_id,
        name,
        config: {},
        credential: { token: 'tok-src' },
      })
    ).body.id as string;
  const detail = async (id: string) => (await call('GET', `${ws()}/tickets/${id}`)).body;
  const listed = async (id: string) =>
    ((await call('GET', `${ws()}/tickets`)).body.items as Record<string, unknown>[]).find(
      (x) => x.id === id,
    )!;

  it('两张原单合到一张上：各等各的确认，都点了才算（§16.22 第 38 条）', async () => {
    const tita = await source('connector-confirm-src', 'Tita 2');
    const a = await collected(tita, 'OKR-501');
    const b = await collected(tita, 'OKR-502');
    // as the collection keeps them
    for (const [id, key] of [
      [a.id, 'OKR-501'],
      [b.id, 'OKR-502'],
    ] as const)
      await su.query(
        `insert into ticket_requests (workspace_id, origin, status, ticket_id, connector_id, external_id, scope_user_id, delivery_key, item)
         select workspace_id, 'collect', 'ticketed', id, connector_id, external_id, $2, delivery_key,
                jsonb_build_object('external_id', $3::text, 'key', $3::text, 'title', title,
                  'url', 'http://platform.test/' || $3::text, 'snapshot', source_snapshot,
                  'fixers', '[]'::jsonb, 'testers', '[]'::jsonb)
           from tickets where id = $1`,
        [id, A.userId, key],
      );
    const merged = await call('POST', `${ws()}/tickets/${b.id}/merge`, {
      into: a.id,
      rev: (await detail(b.id)).rev,
    });
    expect(merged).toMatchObject({ status: 200 });
    await finishRound(await take(botAuth, a.flowId), a.branch);
    await approve(a.id, 1, { held: true });
    const confirms = async () =>
      ((await detail(a.id)).platform_confirms as { key: string; status: string }[])
        .map((x) => [x.key, x.status])
        .sort();
    expect(await confirms()).toEqual([
      ['OKR-501', 'pending'],
      ['OKR-502', 'pending'],
    ]);
    const confirm = (external_id: string) =>
      call('POST', `${ws()}/tickets/${a.id}/platform-confirm`, { external_id });
    expect((await confirm('OKR-502')).status).toBe(200);
    expect(await confirms()).toEqual([
      ['OKR-501', 'pending'],
      ['OKR-502', 'confirmed'],
    ]);
    expect((await detail(a.id)).completion).toMatchObject({ platform_confirmed: false });
    expect(await listed(a.id)).toMatchObject({ platform_pending: true });
    expect((await confirm('OKR-501')).status).toBe(200);
    expect((await detail(a.id)).completion).toMatchObject({ platform_confirmed: true });
    expect(await listed(a.id)).toMatchObject({ platform_pending: false });
  });

  it('外部单审核通过生成一条待确认，只有修复人点「我已在原单确认」才算；打回再通过不重复生成；没确认时修复完成先提醒', async () => {
    const tita = await source('connector-confirm-src', 'Tita');
    const plain = await source('connector-plain-src', 'Plain');

    // the platform wants it: approving leaves one pending item, and the list groups it there
    const c = await collected(tita, 'OKR-412');
    const head = await finishRound(await take(botAuth, c.flowId), c.branch);
    await approve(c.id, 1, { held: true });
    let d = await detail(c.id);
    expect(d.status).toBe('approved');
    expect(d.platform_confirms).toEqual([
      {
        connector_id: tita,
        external_id: expect.any(String),
        key: 'OKR-412',
        url: 'http://platform.test/OKR-412',
        handler_name: null,
        recalled: false,
        can: true,
        status: 'pending',
        confirmed_by_name: null,
        confirmed_at: null,
        platform: 'Tita',
      },
    ]);
    const which = {
      external_id: (d.platform_confirms as { external_id: string }[])[0]!.external_id,
    };
    expect(d.completion).toMatchObject({ prod_live: false, platform_confirmed: false });
    expect(await listed(c.id)).toMatchObject({ status: 'approved', platform_pending: true });

    // a manual ticket and a platform that closes its own tickets: nothing to confirm
    const manual = await approvedTicket('手动单不用回原平台');
    const p = await collected(plain, 'PLAIN-1');
    await finishRound(await take(botAuth, p.flowId), p.branch);
    await approve(p.id, 1);
    for (const id of [manual.id, p.id]) {
      d = await detail(id);
      expect(d.platform_confirms).toEqual([]);
      expect(d.completion).toMatchObject({ platform_confirmed: null });
      expect(await listed(id)).toMatchObject({ platform_pending: false });
    }
    // closed without a change (M1d): nothing to confirm either, and nothing to release
    const q = await collected(tita, 'OKR-413');
    await playSteps(
      await take(botAuth, q.flowId),
      {
        diagnosis: { category: 'third_party', root_cause: 'r', summary: 's', attempts: ['a'] },
      },
      (step) => (step.node_key === 'verify' ? { diagnosis: true, verdict: {} } : {}),
    );
    await approve(q.id, 1);
    d = await detail(q.id);
    expect(d).toMatchObject({
      status: 'done',
      close_reason: 'no_code_fix',
      platform_confirms: [],
      completion: null,
    });
    expect(
      (await call('POST', `${ws()}/tickets/${q.id}/delivery/test`, { round_no: 1 })).status,
    ).toBe(409);
    const none = await call('POST', `${ws()}/tickets/${manual.id}/platform-confirm`, which);
    expect(none.status).toBe(409);
    expect(none.body.code).toBe('ticket.platform_confirm_none');

    // sent back at the MR review, fixed and approved again: still the one item, still pending
    expect(
      (await call('POST', `${ws()}/tickets/${c.id}/delivery/test`, { round_no: 1 })).status,
    ).toBe(200);
    await atReview(c.id, 'test_mr_review');
    const back = await call('POST', `${ws()}/tickets/${c.id}/delivery/merge-review`, {
      decision: 'reject',
      expected_head_sha: head,
      comment: '写法不对',
    });
    expect(back.status).toBe(200);
    const r2 = ((await detail(c.id)).rounds as { flow_id: string }[])[1]!;
    await finishRound(await take(botAuth, r2.flow_id), c.branch);
    await approve(c.id, 2);
    const rows = await su.query(
      'select status, confirmed_by from platform_confirms where ticket_id = $1',
      [c.id],
    );
    expect(rows.rows).toEqual([{ status: 'pending', confirmed_by: null }]);

    // not confirmed: 修复完成 reminds once, naming what is left
    const reminded = await call('POST', `${ws()}/tickets/${c.id}/complete`, {});
    expect(reminded.status).toBe(409);
    expect(reminded.body).toMatchObject({
      code: 'ticket.complete_unfinished',
      data: { prod_live: false, platform_confirmed: false },
    });

    // the daily digest: approved after today's digest hour waits for tomorrow's; one notice a day
    const digest = async () => {
      await ensureDigests(db);
      await su.query("update work_items set run_after = now() where kind = 'digest'");
      await runDigests(db, 'test');
      const r = await su.query(
        "select title, body, ref_id from notifications where user_id = $1 and event_type = 'platform_confirm'",
        [A.userId],
      );
      return r.rows as { title: string; body: string; ref_id: string }[];
    };
    const prefs = await call('PUT', `${ws()}/notify-settings`, { digest_hour: 0 });
    expect(prefs.status).toBe(200);
    // a run that crosses midnight must not turn today's approval into yesterday's
    await su.query(
      "update platform_confirms set created_at = now() + interval '1 minute' where ticket_id = $1",
      [c.id],
    );
    expect(await digest()).toEqual([]);
    await su.query(
      "update platform_confirms set created_at = created_at - interval '2 days' where ticket_id = $1",
      [c.id],
    );
    const told = await digest();
    expect(told).toEqual([
      {
        title: '有 1 张单等你回原平台确认',
        body: 'Tita OKR-412 采集来的 OKR-412',
        ref_id: c.id,
      },
    ]);
    expect(await digest()).toEqual(told);

    // only a fixer confirms; who and when are kept; confirming again changes nothing
    const member = await invitedMember('dl-pc-member', [A.projectId]);
    const denied = await call('POST', `${ws()}/tickets/${c.id}/platform-confirm`, which, member);
    expect(denied.status).toBe(403);
    expect(denied.body.code).toBe('review.not_assignee');
    const ok = await call('POST', `${ws()}/tickets/${c.id}/platform-confirm`, which);
    expect(ok.status).toBe(200);
    const [pc] = ok.body.platform_confirms as Record<string, unknown>[];
    expect(pc).toMatchObject({ status: 'confirmed', confirmed_by_name: expect.any(String) });
    expect(pc!.confirmed_at).toEqual(expect.any(String));
    expect(ok.body.completion).toMatchObject({ platform_confirmed: true });
    const again = await call('POST', `${ws()}/tickets/${c.id}/platform-confirm`, which);
    expect(again.status).toBe(200);
    expect(again.body.platform_confirms).toEqual([pc]);
    expect(await listed(c.id)).toMatchObject({ platform_pending: false });
    // confirmed: nothing left to remind about
    await su.query("delete from notifications where event_type = 'platform_confirm'");
    expect(await digest()).toEqual([]);
    const by = await su.query('select confirmed_by from platform_confirms where ticket_id = $1', [
      c.id,
    ]);
    expect(by.rows).toEqual([{ confirmed_by: A.userId }]);

    // confirmed but production not live: still one reminder, then it completes
    const left = await call('POST', `${ws()}/tickets/${c.id}/complete`, {});
    expect(left.body).toMatchObject({ data: { prod_live: false, platform_confirmed: true } });
    const done = await call('POST', `${ws()}/tickets/${c.id}/complete`, {
      confirm_unfinished: true,
    });
    expect(done.status).toBe(200);
    expect(done.body).toMatchObject({ status: 'done', completion: null });
    expect(done.body.platform_confirms).toMatchObject([{ status: 'confirmed' }]);
  }, 60_000);
});

describe('紧急回滚（M2c-1，06 §7.4 第 4 项）', () => {
  let stopPlugins: (() => Promise<void>) | undefined;
  afterAll(async () => {
    await stopPlugins?.();
  });
  const PLUGIN = 'rollback-probe';
  const scopes = ['releases:read', 'releases.rollback'];
  let place = {} as { repo_id: string; environment_id: string };
  /** production versions shipped below, newest first */
  const shipped: { version: string; commit: string; revision: string }[] = [];
  /** the ticket each production version came from */
  const ticketOf = new Map<string, string>();
  let seq = 60;

  const press = async (tool: string, args: object = {}, auth = `Bearer ${owner}`) => {
    const r = await call(
      'POST',
      `${ws()}/modules/${PLUGIN}/tools/${tool}/call`,
      { project_id: A.projectId, arguments: args },
      auth,
    );
    return { status: r.status, code: r.body.code, result: r.body as unknown as McpToolResult };
  };
  const data = (r: { result: McpToolResult }) => {
    expect(r.result.structuredContent, JSON.stringify(r)).toBeTruthy();
    return r.result.structuredContent as Record<string, unknown>;
  };
  /** what a refused Host API call answered, as the plugin passes it on */
  const refusal = (r: { result: McpToolResult }) => {
    const { code, data: d } = r.result as unknown as { code: string; data: { error: string } };
    expect(code, JSON.stringify(r)).toBe('capability.failed');
    return d.error.split(':')[0];
  };
  async function rollbackFlow(done: string[]) {
    for (let i = 0; i < 100; i++) {
      const r = await su.query<{ id: string }>(
        `select id from flow_instances where kind = 'rollback' and not (id = any($1)) limit 1`,
        [done],
      );
      if (r.rows[0]) return r.rows[0].id;
      await new Promise((ok) => setTimeout(ok, 50));
    }
    throw new Error('no rollback flow');
  }
  const flows = async () =>
    (
      await su.query<{ id: string }>(`select id from flow_instances where kind = 'rollback'`)
    ).rows.map((x) => x.id);
  /** Presses a tool that reads the provider and plays the release executor's answer. */
  async function reading(tool: string, args: object, output: Record<string, unknown>) {
    const before = await flows();
    const pressed = press(tool, args);
    const s = await take(relAuth, await rollbackFlow(before));
    const secrets = openFromServer(
      relKey,
      (await rpc(server, relAuth, 'fetchStepSecrets', lease(s))).body as never,
    ) as unknown as StepSecrets;
    await complete(relAuth, s, output);
    return { r: await pressed, s, secrets };
  }
  const point = (x: { version: string; commit: string; revision: string }) => ({ ...x });
  async function previewed(to = shipped[1]!, live = shipped[0]!) {
    const { r, s, secrets } = await reading(
      'preview',
      { ...place, target_revision: to.revision },
      {
        live: point(live),
        target: point(to),
        rows: [
          { key: 'demo-web', kind: 'own', now: live.version, target: to.version },
          { key: 'feature.x', kind: 'with_it', now: 'on', target: 'off' },
        ],
        more: 0,
        unpublished: [],
        changed_keys: ['demo-web', 'feature.x'],
      },
    );
    return { preview: data(r) as { preview_id: string; affected_repos: string[] }, s, secrets };
  }
  const key = () => `req-${crypto.randomUUID()}`;
  const confirm = (preview_id: string, over: object = {}) =>
    press('rollback', {
      preview_id,
      env_code: 'prod',
      reason: '登录页白屏',
      request_key: key(),
      ...over,
    });
  const docked = async () =>
    ((await call('GET', `${ws()}/views`)).body.items as { module_id: string; ui: string }[])
      .filter((x) => x.module_id === PLUGIN)
      .map((x) => x.ui);
  /** what people were told about a rollback */
  const told = async (id: string) =>
    (
      await su.query<{ event_type: string; user_id: string; severity: string; title: string }>(
        `select event_type, user_id, severity, title from notifications
          where ref_type = 'rollback' and ref_id = $1`,
        [id],
      )
    ).rows;
  const rowOf = async (id: string) => data(await press('status', { rollback_id: id }));
  const flowOf = async (id: string) =>
    (await su.query(`select flow_instance_id from rollbacks where id = $1`, [id])).rows[0]
      .flow_instance_id as string;
  const matched = { method: 'rollback', command: 'PUT rollback', readback: 'matched' };
  async function finish(id: string) {
    const s = await take(relAuth, await flowOf(id));
    await complete(relAuth, s, matched);
    return s;
  }

  /** A ticket merged into main, its production release asked for and not built yet. */
  async function toProduction(title: string) {
    const { id, head } = await approvedTicket(title);
    const r = await call('POST', `${ws()}/tickets/${id}/delivery/test`, { round_no: 1 });
    expect(r.status).toBe(200);
    const flowId = r.body.flow_id as string;
    await atReview(id, 'main_mr_review');
    await call('POST', `${ws()}/tickets/${id}/delivery/merge-review`, {
      decision: 'approve',
      expected_head_sha: head,
    });
    const merge = await playMerge(flowId, () => {});
    await waitNode(id, 'prod_request', 'waiting_human');
    expect((await call('POST', `${ws()}/tickets/${id}/delivery/production`)).status).toBe(200);
    return { id, flowId, merge };
  }
  async function verified(
    x: { id: string; flowId: string },
    p: { version: string; commit: string },
  ) {
    const revision = String(++seq);
    const vs = await take(relAuth, x.flowId);
    await complete(relAuth, vs, { version: p.version, commit: p.commit, revision });
    for (let i = 0; i < 100 && (await view(x.id)).flow?.status !== 'done'; i++)
      await new Promise((ok) => setTimeout(ok, 50));
    expect((await view(x.id)).flow?.status).toBe('done');
    shipped.unshift({ version: p.version, commit: p.commit, revision });
    ticketOf.set(p.version, x.id);
  }
  async function ship(title: string) {
    const x = await toProduction(title);
    const p = await playRelease(x.flowId, 'main', x.merge);
    await complete(relAuth, p.rel, { revision: String(seq + 1) });
    await verified(x, p);
  }

  beforeAll(async () => {
    const url = `${ws()}/projects/${A.projectId}/workflow`;
    const w = (await call('GET', url)).body as { rev: number };
    const d = await call('POST', `${url}/preset`, { preset_key: 'single_trunk', rev: w.rev });
    await call('POST', `${url}/publish`, { rev: d.body.rev });
    await call('PUT', `${ws()}/me/accounts/${relConn}`, {
      credential: { username: 'lin.x', password: 'right' },
    });
    await call('PUT', `${ws()}/me/accounts/${codeConn}`, { credential: { token: 'tok-owner' } });
    const entry = path.resolve(
      import.meta.dirname,
      '../../../fixtures/plugins/rollback-probe/index.ts',
    );
    stopPlugins = await servePlugins(db, sources, [entry]);
    const inst = await call('POST', `${ws()}/modules/${PLUGIN}/install`, { host_scopes: scopes });
    expect(inst.status).toBe(201);
    // no role has the plugin's keys until someone grants them, the owner's included
    expect((await press('targets')).status).toBe(403);
    await withWorkspaceTx(db, { userId: A.userId, workspaceId: A.workspaceId }, async (tx, ctx) => {
      const role = await insertRow(tx, ctx, roles, {
        key: 'rollback',
        name: '回滚',
        permissions: [`ext:${PLUGIN}:view`, `ext:${PLUGIN}:run`],
      });
      await insertRow(tx, ctx, roleBindings, {
        userId: A.userId,
        roleId: role.id,
        scopeType: 'project',
        scopeId: A.projectId,
      });
    });
    const env = await su.query<{ id: string }>(
      `select id from environments where project_id = $1 and env_code = 'prod'`,
      [A.projectId],
    );
    place = { repo_id: repoId, environment_id: env.rows[0]!.id };
    // its Dock page shows to who holds its key in a project only, too
    expect(await docked()).toEqual(['ui://rollback-probe/rollback']);
    await ship('回滚之前的上一版');
    await ship('有问题的这一版');
  }, 120_000);

  it('发两次正式后回滚到上一次：历史带发布单号，预览是本人账号读的，确认码不对和没看过预览被拒，回读和业务验证分开记', async () => {
    const targets = data(await press('targets')).items as Record<string, unknown>[];
    expect(targets.find((x) => x.environment_id === place.environment_id)).toMatchObject({
      account_ready: true,
      env_code: 'prod',
      running_rollback_id: null,
    });
    const record = (x: (typeof shipped)[0], active: boolean) => ({
      ...point(x),
      title: x.version,
      by: 'lin.x',
      at: new Date().toISOString(),
      active,
      withdrawn: false,
    });
    const h = await reading('history', place, {
      items: [record(shipped[0]!, true), record(shipped[1]!, false)],
    });
    expect(h.s.config).toMatchObject({ action: 'rollback_history', provider_env: 'PRO' });
    expect(h.secrets.personal).toEqual({ username: 'lin.x', password: 'right' });
    const items = data(h.r).items as Record<string, unknown>[];
    expect(items.map((x) => [x.version, x.active, x.verified])).toEqual([
      [shipped[0]!.version, true, true],
      [shipped[1]!.version, false, true],
    ]);
    expect(items.every((x) => /^R-\d+$/.test(String(x.release_no)))).toBe(true);

    const { preview } = await previewed();
    expect(preview.affected_repos).toEqual(['demo/demo-web']);
    expect(refusal(await confirm(crypto.randomUUID()))).toBe('rollback.preview_missing');
    expect(refusal(await confirm(preview.preview_id, { env_code: 'test' }))).toBe(
      'rollback.env_code_mismatch',
    );
    expect(refusal(await confirm(preview.preview_id, { reason: undefined }))).toBe(
      'rollback.reason_required',
    );
    expect((await su.query(`select 1 from rollbacks`)).rows).toEqual([]);

    const request_key = key();
    const row = data(await confirm(preview.preview_id, { request_key }));
    expect(row).toMatchObject({
      status: 'queued',
      from: { version: shipped[0]!.version },
      to: { version: shipped[1]!.version },
      paused_releases: [],
    });
    // the answer was lost and the person pressed again: the same rollback
    expect(data(await confirm(preview.preview_id, { request_key })).id).toBe(row.id);
    expect(refusal(await confirm(preview.preview_id))).toBe('rollback.already_running');
    const s = await finish(String(row.id));
    expect(s.config).toMatchObject({
      action: 'rollback_run',
      target_revision: shipped[1]!.revision,
      live_revision: shipped[0]!.revision,
      provider_env: 'PRO',
    });
    expect(await rowOf(String(row.id))).toMatchObject({
      status: 'done',
      method: 'rollback',
      verification: { readback: 'matched', business: 'pending' },
    });
    expect(await told(String(row.id))).toEqual([
      expect.objectContaining({
        event_type: `ext:${PLUGIN}:result`,
        user_id: A.userId,
        severity: 'normal',
      }),
    ]);
    const checked = data(await press('verify', { rollback_id: row.id, result: 'passed' }));
    expect(checked.verification).toMatchObject({ readback: 'matched', business: 'passed' });
    // published again instead of rolled back there: the version taken off is still marked, and last
    const after = await reading('history', place, {
      items: [
        { ...record(shipped[1]!, true), revision: 'again' },
        record(shipped[0]!, false),
        record(shipped[1]!, false),
      ],
    });
    expect(
      (data(after.r).items as Record<string, unknown>[]).map((x) => [x.version, x.withdrawn]),
    ).toEqual([
      [shipped[1]!.version, false],
      [shipped[1]!.version, false],
      [shipped[0]!.version, true],
    ]);
    const seen = await su.query(
      `select 1 from events where entity_type = 'rollbacks' and event_category = 'security_audit'`,
    );
    expect(seen.rows.length).toBe(1);
  }, 60_000);

  it('回滚后工单发布标签写明正式回滚到了哪一版；回到的那一版的单不算被撤下；再发正式恢复', async () => {
    const prodOf = async (id: string) =>
      (await view(id)).environments.find((e) => e.id === place.environment_id)!;
    const [bad, kept] = [ticketOf.get(shipped[0]!.version)!, ticketOf.get(shipped[1]!.version)!];
    const backTo = shipped[1]!.version;
    expect(await prodOf(bad)).toMatchObject({
      live_version: shipped[1]!.version,
      previous_version: shipped[0]!.version,
      rolled_back: {
        from_version: shipped[0]!.version,
        to_version: shipped[1]!.version,
        operator_id: A.userId,
        reason: '登录页白屏',
        readback: 'matched',
        business: 'passed',
        covers_ticket: true,
      },
    });
    expect((await view(bad)).people[A.userId]).toBeTruthy();
    expect(await prodOf(kept)).toMatchObject({
      live_version: shipped[1]!.version,
      rolled_back: { covers_ticket: false },
    });
    // the list says the same (「正式已回滚」), by the same rule
    const rolledInList = async () =>
      Object.fromEntries(
        ((await call('GET', `${ws()}/tickets`)).body.items as Record<string, unknown>[])
          .filter((x) => x.id === bad || x.id === kept)
          .map((x) => [x.id, x.prod_rolled_back]),
      );
    expect(await rolledInList()).toEqual({ [bad]: true, [kept]: false });
    // Dock「发布」: the effective production row says where it went back to, who and when
    const prodRow = async (id: string) =>
      (await releaseList(id)).find((x) => x.stage === 'production' && x.state === 'effective');
    expect((await prodRow(bad))!.rolled_back).toMatchObject({
      version: backTo,
      operator_id: A.userId,
      at: expect.any(String),
    });
    expect((await prodRow(kept))!.rolled_back).toBeNull();

    await ship('回滚后再发一次正式');
    for (const id of [bad, ticketOf.get(shipped[0]!.version)!])
      expect(await prodOf(id)).toMatchObject({
        live_version: shipped[0]!.version,
        // what this release replaced is the rolled-back-to version, not the release before it
        previous_version: backTo,
        rolled_back: null,
      });
    expect(await rolledInList()).toEqual({ [bad]: false, [kept]: false });
    expect((await prodRow(bad))?.rolled_back ?? null).toBeNull();
  }, 60_000);

  it('没有在线的发布执行器：读发布历史马上拒绝，回滚页知道最后在线的是哪台；执行器回来后重试能读', async () => {
    await su.query(
      `update runners set last_heartbeat_at = now() - interval '5 minutes'
        where 'release' = any(runner_roles)`,
    );
    expect(data(await press('targets')).release_executor).toMatchObject({
      online: false,
      last_name: expect.any(String),
      last_seen_at: expect.any(String),
    });
    const before = await flows();
    expect(refusal(await press('history', place))).toBe('rollback.no_executor');
    expect(await flows()).toEqual(before);

    await rpc(server, relAuth, 'heartbeatAndPoll', { free_slots: 0, leases: [] });
    expect(data(await press('targets')).release_executor).toMatchObject({ online: true });
    const h = await reading('history', place, { items: [] });
    expect(data(h.r).items).toEqual([]);
  }, 60_000);

  it('进行中的发布做完这一步就停、排队的马上停，回滚先走；点重试才继续', async () => {
    const running = await toProduction('正在发的单');
    const p = await playRelease(running.flowId, 'main', running.merge);
    const queued = await toProduction('排在后面的单');

    const { preview } = await previewed();
    const row = data(await confirm(preview.preview_id));
    expect((row.paused_releases as string[]).length).toBe(2);
    expect((await view(queued.id)).release_tasks[0]!.status).toBe('paused');
    // the executor is publishing: the rollback waits for that step to end
    const flowId = await flowOf(String(row.id));
    const hb = (await rpc(server, relAuth, 'heartbeatAndPoll', { free_slots: 1, leases: [] }))
      .body as unknown as HeartbeatResponse;
    expect(hb.assigned.map((x) => x.flow_instance_id)).not.toContain(flowId);
    await complete(relAuth, p.rel, { revision: String(seq + 1) });
    const v = await view(running.id);
    expect(v.release_tasks[0]!.status).toBe('paused');
    expect(v.nodes.find((n) => n.key === 'prod_verify')).toMatchObject({ status: 'failed' });
    await finish(String(row.id));

    // nothing goes on by itself; a person's retry continues from where it stopped
    const retry = (id: string, node_key: string) =>
      call('POST', `${ws()}/tickets/${id}/delivery/retry`, { node_key });
    expect((await retry(running.id, 'prod_verify')).status).toBe(200);
    await verified(running, p);
    expect((await retry(queued.id, 'prod_build')).status).toBe(200);
    const q = await playRelease(queued.flowId, 'main', queued.merge);
    await complete(relAuth, q.rel, { revision: String(seq + 1) });
    await verified(queued, q);
  }, 90_000);

  it('线上已经不是确认时的版本：不回滚；执行器中途没了标「执行中断」；还没开始的可以取消', async () => {
    const changed = data(await confirm((await previewed()).preview.preview_id));
    const s = await take(relAuth, await flowOf(String(changed.id)));
    await complete(relAuth, s, { failure: 'live_changed' }, 'PRO runs something else now');
    expect(await rowOf(String(changed.id))).toMatchObject({
      status: 'failed',
      failure: 'live_changed',
    });

    const cut = data(await confirm((await previewed()).preview.preview_id));
    const died = await take(relAuth, await flowOf(String(cut.id)));
    await su.query(
      `update work_items set lease_expires_at = now() - interval '1 second' where id = $1`,
      [died.work_item_id],
    );
    await reapExpiredLeases(db, { owner: 'test', onInterrupted: deliveryStepInterrupted });
    expect(await rowOf(String(cut.id))).toMatchObject({
      status: 'interrupted',
      verification: { readback: 'unknown' },
    });
    // a rollback that did not work goes through do-not-disturb
    for (const x of [changed, cut])
      expect(await told(String(x.id))).toEqual([
        expect.objectContaining({ user_id: A.userId, severity: 'critical' }),
      ]);

    const waiting = data(await confirm((await previewed()).preview.preview_id));
    expect(data(await press('cancel', { rollback_id: waiting.id })).status).toBe('cancelled');
    expect(refusal(await press('cancel', { rollback_id: cut.id }))).toBe(
      'rollback.already_started',
    );
  }, 60_000);

  it('回滚期间新发起的发布等回滚结束再走', async () => {
    const row = data(await confirm((await previewed()).preview.preview_id));
    const s = await take(relAuth, await flowOf(String(row.id)));
    const late = await toProduction('回滚期间发起的单');
    const hb = (await rpc(server, botAuth, 'heartbeatAndPoll', { free_slots: 1, leases: [] }))
      .body as unknown as HeartbeatResponse;
    expect(hb.assigned.map((x) => x.flow_instance_id)).not.toContain(late.flowId);
    expect((await view(late.id)).release_tasks[0]!.status).toBe('waiting_lock');
    await complete(relAuth, s, matched);
    // looks again in a few seconds; the test does not wait for it
    await su.query(
      `update work_items w set run_after = now() from node_runs n
        where w.singleton_key = 'node_run:' || n.id and n.flow_instance_id = $1`,
      [late.flowId],
    );
    const p = await playRelease(late.flowId, 'main', late.merge);
    await complete(relAuth, p.rel, { revision: String(seq + 1) });
    await verified(late, p);
  }, 60_000);

  it('没有权限、没有本人账号、不是人点的都拒绝；插件停用后回滚 403，内置发布照常', async () => {
    const { preview } = await previewed();
    const member = await invitedMember('rb-member', [A.projectId]);
    expect((await press('rollback', { ...place }, member)).status).toBe(403);

    await call('DELETE', `${ws()}/me/accounts/${relConn}`);
    expect(refusal(await confirm(preview.preview_id))).toBe('delivery.account_missing');
    expect(refusal(await press('preview', { ...place, target_revision: '1' }))).toBe(
      'delivery.account_missing',
    );
    await call('PUT', `${ws()}/me/accounts/${relConn}`, {
      credential: { username: 'lin.x', password: 'right' },
    });

    // a step of a flow has nobody's click behind it
    const runsPlugins = startSysLoop(db, {
      stepIntervalMs: 50,
      reapIntervalMs: 60_000,
      streamIntervalMs: 50,
      sources,
      checker: createDb(t.checkerUrl, { max: 2 }),
      plugins,
    });
    const flowId = await withWorkspaceTx(
      db,
      { userId: A.userId, workspaceId: A.workspaceId },
      (tx, ctx) =>
        pgOrchestrator.startFlow(tx, ctx, {
          projectId: A.projectId,
          kind: 'round',
          plan: {
            plan_schema_version: PLAN_SCHEMA_VERSION,
            nodes: [
              {
                key: 'plugin_rollback',
                kind: 'auto',
                node_kind: 'plugin_step',
                config: {
                  plugin_id: PLUGIN,
                  step_id: 'rollback',
                  arguments: {
                    preview_id: preview.preview_id,
                    env_code: 'prod',
                    reason: 'x',
                    request_key: key(),
                  },
                },
                hold_on_fail: true,
              },
            ],
          },
        }),
    );
    // a step that changes something is asked about first (06 §12.7 第 4 条); a yes still is nobody's own click
    type Note = { confirm?: { id: string; state: string } };
    let card: Note | undefined;
    for (let i = 0; i < 200 && !card; i++) {
      const list = (await call('GET', `${ws()}/notifications`)).body.items as Note[];
      card = list.find((n) => n.confirm?.state === 'pending');
      if (!card) await new Promise((ok) => setTimeout(ok, 50));
    }
    expect(
      (await call('POST', `${ws()}/confirmations/${card!.confirm!.id}/decide`, { approve: true }))
        .status,
    ).toBe(200);
    let run: { status: string; error_raw: string | null } | undefined;
    for (let i = 0; i < 200 && run?.status !== 'failed'; i++) {
      run = (
        await su.query(`select status, error_raw from node_runs where flow_instance_id = $1`, [
          flowId,
        ])
      ).rows[0];
      await new Promise((ok) => setTimeout(ok, 50));
    }
    await runsPlugins.stop();
    expect(run?.error_raw).toContain('rollback.person_only');

    const off = await call('PUT', `${ws()}/modules/${PLUGIN}/state`, { state: 'disabled' });
    expect(off.status).toBe(200);
    expect((await confirm(preview.preview_id)).status).toBe(403);
    expect(await docked()).toEqual([]);
    await ship('停用插件后照常发布');
  }, 90_000);
});

describe('看一次结果就够（SE1a，06 §16.20.1 U8）', () => {
  it('改两处「替你定的」只再做一轮；「通过」同时确认验收检查，版本旧了被拒', async () => {
    const created = await newTicket(db, A, {
      title: '看一次结果',
      body: 'x',
    });
    const id = created.id as string;
    const branch = `fix/main/${created.no as string}`;
    type Round = {
      status: string;
      flow_id: string;
      delivery: { delivery_digest: string };
      review_rev: number;
      acceptance: { version: number; confirmed_by: string | null; need_confirm: boolean } | null;
    };
    const rounds = async () =>
      (await call('GET', `${ws()}/tickets/${id}`)).body.rounds as unknown as Round[];
    const inReview = async (n: number) => {
      for (let i = 0; i < 100; i++) {
        const d = (await call('GET', `${ws()}/tickets/${id}`)).body;
        if (d.status === 'in_review' && d.current_round === n) return (await rounds())[n - 1]!;
        await new Promise((r) => setTimeout(r, 50));
      }
      throw new Error(`never in review: ${JSON.stringify((await rounds())[n - 1])}`);
    };
    const play = async (flowId: string, acceptance?: aiStep.TaskPlay['acceptance']) => {
      const head = sha();
      heads.set(`31:${branch}`, head);
      const change = {
        repo: 'demo-web',
        base_sha: sha(),
        head_sha: head,
        files: ['M src/a.ts'],
        added: 1,
        deleted: 0,
      };
      await playSteps(
        await take(botAuth, flowId),
        {
          ...(acceptance ? { acceptance } : {}),
          delivery: { root_cause: 'r', summary: 's', verification: 'v' },
          changes: [change],
        },
        (step) =>
          step.node_key === 'verify'
            ? {
                verdict: { repro_fails_before: true, repro_passes_after: true },
                pushed: [{ repo: 'demo-web', branch, head_sha: head }],
              }
            : {},
      );
    };
    const review = (n: number, r: Round, body: object) =>
      call('POST', `${ws()}/tickets/${id}/review`, {
        round_no: n,
        delivery_digest: r.delivery.delivery_digest,
        review_rev: r.review_rev,
        ...body,
      });

    await play(created.flow_id as string, {
      tests: ['demo-web/src/a.acceptance.test.ts'],
      expected_failure: 'not called',
    });
    const first = await inReview(1);
    expect(first.acceptance).toMatchObject({ confirmed_by: null, need_confirm: true });

    // 改了两处：合成一次打回，只多一轮；同一份结果再发一次不会又多一轮
    const comment =
      '替我定的这几处要改：\n- 改哪个页面：考勤页，改成两个都改\n- 提示语：用现在的，改成新的';
    expect((await review(1, first, { decision: 'reject', comment })).status).toBe(200);
    expect((await review(1, first, { decision: 'reject', comment })).status).toBe(409);
    expect(await rounds()).toHaveLength(2);

    await play((await rounds())[1]!.flow_id);
    const second = await inReview(2);
    const { version } = second.acceptance!;
    const stale = await review(2, second, { decision: 'approve', acceptance_version: version + 1 });
    expect([stale.status, stale.body.code]).toEqual([409, 'review.acceptance_unconfirmed']);
    expect((await rounds())[1]!.acceptance).toMatchObject({ version, confirmed_by: null });
    const ok = await review(2, second, { decision: 'approve', acceptance_version: version });
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);
    expect((await rounds())[1]!.acceptance).toMatchObject({
      version,
      confirmed_by: expect.any(String),
    });
    expect(await rounds()).toHaveLength(2);
  }, 60_000);
});

describe('通过以后自动走（SE1b，06 §16.20.1 U9）', () => {
  const same = { conflict: false, same_diff: true };
  const detail = async (id: string) => (await call('GET', `${ws()}/tickets/${id}`)).body;
  const reviewsMain = (users: string[] | null) =>
    policies({ main_reviewers: users ? { type: 'users', users } : { type: 'assignee' } });
  const policies = async (body: Record<string, unknown>) => {
    const url = `${ws()}/projects/${A.projectId}/release-config`;
    const { items } = (await call('GET', url)).body as unknown as ReleaseSettingsView;
    const { config } = items.find((x) => x.repo_id === repoId)!;
    const r = await call('PUT', url, {
      repo_id: repoId,
      provider_connector_id: relConn,
      target_ref: config!.target_ref,
      test_branch: 'test',
      ...body,
    });
    expect(r.status).toBe(200);
  };
  /** The trial merge says whether the MR's diff is the reviewed one; then the flow goes on by itself. */
  const trialed = async (id: string, out: Record<string, unknown>) => {
    const s = await take(botAuth, (await view(id)).flow!.id);
    expect(s.config.action).toBe('trial_merge');
    // what the reviewer read started here: the executor compares the MR with it
    expect(s.config.reviewed_base).toEqual(expect.any(String));
    await complete(botAuth, s, out);
  };
  const mr = (v: DeliveryView, direction: string) =>
    v.merge_requests.filter((m) => m.direction === direction).at(-1);
  const releaseTest = async (id: string) => {
    const flowId = (await view(id)).flow!.id;
    const merge = await playMerge(flowId, () => {});
    const p = await playRelease(flowId, 'test', merge);
    await complete(relAuth, p.rel, { revision: '71' });
    await complete(relAuth, await take(relAuth, flowId), {
      version: p.version,
      commit: p.commit,
      revision: '71',
    });
    const v = await waitNode(id, 'retest', 'waiting_human');
    const pass = await call('POST', `${ws()}/tickets/${id}/delivery/retest`, {
      decision: 'pass',
      release_task_id: v.release_tasks.at(-1)!.id,
    });
    expect(pass.status).toBe(200);
    return flowId;
  };
  /** A round up for review: what its reviewer is told passing it leads to. */
  const told = async (title: string) => {
    const created = await newTicket(db, A, { title, body: 'x' });
    const id = created.id as string;
    await finishRound(
      await take(botAuth, created.flow_id as string),
      `fix/main/${created.no as string}`,
    );
    for (let i = 0; i < 100; i++) {
      const d = await detail(id);
      if (d.status === 'in_review') return { id, after: d.after_approve };
      await new Promise((r) => setTimeout(r, 50));
    }
    throw new Error('never in review');
  };
  /** Nothing moves without a person: the step still waits a while later. */
  const stays = async (id: string, key: string) => {
    await waitNode(id, key, 'waiting_human');
    await new Promise((r) => setTimeout(r, 400));
    expect((await view(id)).nodes.find((n) => n.key === key)?.status).toBe('waiting_human');
  };

  beforeAll(async () => {
    await call('PUT', `${ws()}/me/accounts/${relConn}`, {
      credential: { username: 'lin.x', password: 'right' },
    });
    await call('PUT', `${ws()}/me/accounts/${codeConn}`, { credential: { token: 'tok-owner' } });
    await usePreset('standard_frontend');
    await policies({ retest_policy: { type: 'reporter' }, main_reviewers: { type: 'assignee' } });
  });

  it('一共点 3 次：通过后自动发测试，同一个人不再审合并请求，发正式点一次就到底；不点不会自己进主分支、自己发正式', async () => {
    const { id, after } = await told('通过一次就到测试环境');
    expect(after).toEqual({ goes: 'test', tester_name: expect.any(String), releases: true });

    // 1 通过: the delivery runs in the reviewer's name, and the MR to test is not reviewed again
    await approve(id, 1);
    let v = await view(id);
    expect(v.flow).toMatchObject({ round_no: 1, status: 'running' });
    expect(v.release_tasks[0]).toMatchObject({ triggered_by: A.userId });
    await trialed(id, same);
    // 2 复测通过
    const flowId = await releaseTest(id);
    v = await view(id);
    expect(mr(v, 'to_env')).toMatchObject({ state: 'merged', reviewer_id: A.userId });
    expect(merged.at(-1)).toMatchObject({ token: 'tok-owner' });
    expect(await asks(id)).toEqual([]);

    // nothing goes to main or production by itself, whoever passed what
    await stays(id, 'prod_request');
    v = await view(id);
    expect(mr(v, 'to_main')).toBeUndefined();
    expect(v.release_tasks.map((x) => x.environment.tier)).toEqual(['test_gate']);
    const notes = await su.query<{ title: string }>(
      `select title from notifications where ref_id = $1 and event_type = 'retest_passed'`,
      [id],
    );
    expect(notes.rows.map((n) => n.title)).toEqual([expect.stringContaining('可以发布到正式环境')]);

    // 3 发布到正式环境: merged back, built and released with this one click
    expect((await call('POST', `${ws()}/tickets/${id}/delivery/production`)).status).toBe(200);
    await trialed(id, same);
    const mainMerge = await playMerge(flowId, () => {});
    const p = await playRelease(flowId, 'main', mainMerge);
    expect(p.rel.config).toMatchObject({ provider_env: 'PRO' });
    await complete(relAuth, p.rel, { revision: '72' });
    await complete(relAuth, await take(relAuth, flowId), {
      version: p.version,
      commit: p.commit,
      revision: '72',
    });
    await waitFlow(id, 'done');
    expect(mr(await view(id), 'to_main')).toMatchObject({
      state: 'merged',
      reviewer_id: A.userId,
    });
  }, 60_000);

  it('差异变了、换了审核人、没有个人凭据的合并请求都等人看', async () => {
    // someone else's change is in the MR's diff
    const changed = await approvedTicket('合并请求里多了别人的改动');
    await trialed(changed.id, { conflict: false, same_diff: false });
    await stays(changed.id, 'test_mr_review');
    expect(await asks(changed.id)).toEqual(['merge_review']);

    // the main branch has another reviewer: the test MR passes, the one to main waits for them
    const other = await reviewerOf('se1b-reviewer', A.projectId);
    await reviewsMain([other.userId]);
    const { id } = await approvedTicket('主分支由别人审');
    await trialed(id, same);
    await releaseTest(id);
    expect((await call('POST', `${ws()}/tickets/${id}/delivery/production`)).status).toBe(200);
    await trialed(id, same);
    await stays(id, 'main_mr_review');
    expect(mr(await view(id), 'to_main')).toMatchObject({ state: 'open', reviewer_id: null });
    await reviewsMain(null);

    // no account of their own on the code platform: nobody merges in their place
    expect((await call('DELETE', `${ws()}/me/accounts/${codeConn}`)).status).toBe(200);
    const bare = await told('没有配代码平台账号');
    expect(bare.after).toMatchObject({ goes: 'test_review' });
    await approve(bare.id, 1);
    await trialed(bare.id, same);
    await stays(bare.id, 'test_mr_review');
    await call('PUT', `${ws()}/me/accounts/${codeConn}`, { credential: { token: 'tok-owner' } });

    // the test branch has another reviewer: the reviewer is told somebody looks first, and they do
    await policies({ test_reviewers: { type: 'users', users: [other.userId] } });
    const seen = await told('测试分支由别人审');
    expect(seen.after).toMatchObject({ goes: 'test_review', tester_name: expect.any(String) });
    await approve(seen.id, 1);
    await trialed(seen.id, same);
    await stays(seen.id, 'test_mr_review');
    await policies({ test_reviewers: { type: 'assignee' } });

    // no account on the release platform, or not one of who releases to test: the click waits for one
    expect((await call('DELETE', `${ws()}/me/accounts/${relConn}`)).status).toBe(200);
    const unset = await told('没有配发布平台账号');
    expect(unset.after).toMatchObject({ goes: 'click' });
    await approve(unset.id, 1);
    expect((await view(unset.id)).flow).toBeNull();
    await call('PUT', `${ws()}/me/accounts/${relConn}`, {
      credential: { username: 'lin.x', password: 'right' },
    });
    await policies({ test_deployers: { type: 'users', users: [other.userId] } });
    const listedOnly = await told('发测试的人是别人');
    expect(listedOnly.after).toMatchObject({ goes: 'click' });
    await approve(listedOnly.id, 1);
    expect(await detail(listedOnly.id)).toMatchObject({ status: 'approved' });
    expect((await view(listedOnly.id)).flow).toBeNull();
    await policies({ test_deployers: { type: 'anyone' } });
  }, 60_000);

  it('高合规照旧一步一点；没有测试段时「通过」就是合进主分支，发正式仍等人点', async () => {
    await usePreset('high_compliance');
    const { id, after } = await told('高合规的单');
    expect(after).toMatchObject({ goes: 'click' });
    await approve(id, 1);
    expect((await view(id)).flow).toBeNull();
    const other = await invitedMember('se1b-tester', [A.projectId]);
    const testerId = (await call('GET', '/v1/me', undefined, other)).body.id as string;
    const start = await call('POST', `${ws()}/tickets/${id}/delivery/test`, {
      round_no: 1,
      tester_id: testerId,
    });
    expect(start.status).toBe(200);
    // the very same diff, the same reviewer: still looked at
    await trialed(id, same);
    await stays(id, 'test_mr_review');
    expect((await view(id)).nodes.map((n) => n.key)).toEqual(
      expect.arrayContaining(['main_request', 'prod_request']),
    );

    await usePreset('single_trunk');
    const trunk = await told('没有测试段的单');
    expect(trunk.after).toEqual({ goes: 'main', tester_name: null, releases: true });
    await approve(trunk.id, 1);
    await trialed(trunk.id, same);
    await playMerge((await view(trunk.id)).flow!.id, () => {});
    await stays(trunk.id, 'prod_request');
    // someone else reviews main: the MR waits for them, and the reviewer is told so beforehand
    await reviewsMain([testerId]);
    const held = await told('主分支由别人审的单主干');
    expect(held.after).toMatchObject({ goes: 'main_review' });
    await approve(held.id, 1);
    await trialed(held.id, same);
    await stays(held.id, 'main_mr_review');
    await reviewsMain(null);
    await usePreset('standard_frontend');
  }, 60_000);
});
