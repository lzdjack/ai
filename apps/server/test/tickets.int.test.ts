// End-to-end smoke of a manual ticket's first round (docs/06 §3.1, §3.2, §5.7; 07 P4): create the
// ticket over HTTP, play the executor over the real RunnerTransport (prepare → fix → replay), let
// cc-sys check the facts against the code platform, and read the delivery card. No Docker, no model.
import crypto from 'node:crypto';
import {
  EVIDENCE_TYPES,
  RUNNER_PATHS,
  STEP_LOG_NAME,
  diffName,
  type CodeSourceConnector,
  type DeliveryCard,
  type HeartbeatResponse,
  type RoundRecord,
  type StepAssignment,
} from '@cloudcraft/core-protocol';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.ts';
import { createDb, withWorkspaceTx, type Db } from '../src/db/client.ts';
import { signAccessToken } from '../src/service/auth-crypto.ts';
import { issueEnrollToken } from '../src/service/runner-service.ts';
import { startSysLoop, type SysLoop } from '../src/sys.ts';
import { createTestDb, type TestDb } from './db.ts';
import { seedSpace, testAccounts, testSources, type Space } from './fixtures.ts';

const TOKEN = 'glpat-ticket-test-0001';
/** branch heads the platform reports: remote id + branch → sha */
const heads = new Map<string, string>();
const fake: CodeSourceConnector = {
  manifest: {
    id: 'connector-fake',
    name: 'Fake',
    category: 'code_source',
    configSchema: {} as never,
    authSchema: {} as never,
  },
  verify: async () => ({
    ok: true,
    latency_ms: 1,
    identity: '@bot',
    scopes: [],
    has_merge_perm: false,
    visible_repo_count: 1,
  }),
  listRepos: async () => ({ items: [], has_more: false }),
  getRepo: async (_c, _k, id) => ({
    remote_id: id,
    path: 'demo/demo-web',
    name: 'demo-web',
    description: null,
    default_branch: 'main',
    clone_url: 'http://git.test/demo/demo-web.git',
    web_url: null,
  }),
  readFile: async (_c, _k, _id, p) =>
    ({
      'package.json': JSON.stringify({
        scripts: { build: 'vite build' },
        dependencies: { react: '19' },
        devDependencies: { vite: '8', vitest: '5', typescript: '6' },
      }),
      'pnpm-lock.yaml': 'x',
      'tsconfig.json': '{}',
      'index.html': '<div id="root"></div>',
    })[p] ?? null,
  listBranches: async () => [],
  branchHead: async (_c, _k, id, branch) => heads.get(`${id}:${branch}`) ?? null,
  gitAuth: () => ({ header: 'Authorization', value: 'Bearer x' }),
  // merges and MRs belong to the delivery segment (delivery.int.test.ts)
  openMergeRequest: () => Promise.reject(new Error('not used here')),
  getMergeRequest: () => Promise.reject(new Error('not used here')),
  mergeMergeRequest: () => Promise.reject(new Error('not used here')),
  isAncestor: () => Promise.resolve(false),
};

let t: TestDb;
let db: Db;
let su: pg.Client;
let A: Space;
let sys: SysLoop;
let server: ReturnType<typeof buildApp>;
let owner = '';
let runnerAuth = '';
const { settings } = testAccounts();
const sources = testSources(new Map([['connector-fake', fake]]));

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
const sha = () => crypto.randomBytes(20).toString('hex');

beforeAll(async () => {
  t = await createTestDb();
  db = createDb(t.appUrl, { max: 8 });
  su = new pg.Client({ connectionString: t.superUrl });
  await su.connect();
  A = await seedSpace(db, 'tk-a');
  server = buildApp({ db, runner: { leaseSeconds: 30, pollMs: 100 }, accounts: settings, sources });
  sys = startSysLoop(db, { reapIntervalMs: 60_000, streamIntervalMs: 50, sources });
  owner = signAccessToken(settings, A.userId);

  // a writable repo in A's project, probed, and a test environment
  const conn = await call('POST', `${ws()}/connectors`, {
    plugin_id: 'connector-fake',
    name: 'GL',
    config: {},
    credential: { token: TOKEN },
  });
  const att = await call('POST', `${ws()}/repos/batch-attach`, {
    connector_id: conn.body.id,
    remote_ids: ['21'],
  });
  const repo = (att.body.items as { id: string }[])[0]!;
  await call('PATCH', `${ws()}/repos/${repo.id}`, {
    access_mode: 'read_write',
    project_id: A.projectId,
  });
  await call('POST', `${ws()}/projects/${A.projectId}/environments`, {
    env_code: 'test',
    name: 'Test',
    env_tier: 'test_gate',
    entry_url: 'http://env.test/',
  });

  const { token } = await withWorkspaceTx(
    db,
    { userId: A.userId, workspaceId: A.workspaceId },
    (tx, ctx) => issueEnrollToken(tx, ctx, { name: 'r' }),
  );
  const secret = `cc_run_key_${crypto.randomBytes(16).toString('hex')}`;
  const reg = await call(
    'POST',
    RUNNER_PATHS.registerRunner,
    {
      enroll_token: token,
      bot_exec_public_key: crypto
        .generateKeyPairSync('x25519')
        .publicKey.export({ type: 'spki', format: 'der' })
        .toString('base64'),
      secret_sha256: crypto.createHash('sha256').update(secret).digest('hex'),
    },
    '',
  );
  runnerAuth = `Runner ${reg.body.runner_id}:${secret}`;
});
afterAll(async () => {
  await sys?.stop();
  await server?.close();
  await su?.end();
  await db?.close();
  await t?.drop();
});

/**
 * The executor: takes the ticket's first step, then each next one through take_next. It asks for
 * several steps at once, since tickets other tests left unplayed are queued ahead of this one.
 */
async function playRound(
  flowId: string,
  outputs: {
    fix: Record<string, unknown> | 'fail';
    verify: (s: StepAssignment) => Record<string, unknown> | Promise<Record<string, unknown>>;
  },
) {
  const hb = (
    await call('POST', RUNNER_PATHS.heartbeatAndPoll, { free_slots: 8, leases: [] }, runnerAuth)
  ).body as unknown as HeartbeatResponse;
  let step: StepAssignment | undefined = hb.assigned.find((s) => s.flow_instance_id === flowId);
  const seen: StepAssignment[] = [];
  while (step) {
    seen.push(step);
    const failed = step.node_key === 'fix' && outputs.fix === 'fail';
    const output =
      step.node_key === 'fix'
        ? failed
          ? {}
          : (outputs.fix as Record<string, unknown>)
        : step.node_key === 'verify'
          ? await outputs.verify(step)
          : {};
    const r = await call(
      'POST',
      RUNNER_PATHS.completeRoundStep,
      {
        work_item_id: step.work_item_id,
        lease_token: step.lease_token,
        fence: step.fence,
        outcome: failed ? 'failed' : 'done',
        output,
        ...(failed
          ? { error: 'stopped: tool_errors (failed 3 times in a row: submit_delivery)' }
          : {}),
        take_next: true,
      },
      runnerAuth,
    );
    expect(r.status).toBe(200);
    step = r.body.next as StepAssignment | undefined;
  }
  return seen;
}

async function waitStatus(ticketId: string, want: string) {
  for (let i = 0; i < 100; i++) {
    const d = await call('GET', `${ws()}/tickets/${ticketId}`);
    if (d.body.status === want) return d.body;
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error(`ticket never reached ${want}`);
}

describe('手动建单与第一轮交付（P4 端到端冒烟）', () => {
  it('建单 → 执行器跑完三个节点 → 宿主机核对分支提交 → 待我审核，交付卡上的提交号就是代码平台上 fix/ 分支的头', async () => {
    const created = await call('POST', `${ws()}/projects/${A.projectId}/tickets`, {
      title: '审批列表按提交时间排序反了',
      body: '最新的在最下面',
      repro_steps: ['打开 /#/approvals'],
    });
    expect(created.status).toBe(201);
    expect(created.body).toMatchObject({ no: 'M-1', status: 'fixing', current_round: 1 });
    const head = sha();
    const base = sha();
    const branch = 'fix/main/M-1';
    const seen = await playRound(created.body.flow_id as string, {
      fix: {
        model: 'gpt-x',
        delivery: {
          root_cause: 'sort.ts compared strings',
          summary: 'compare timestamps',
          verification: 'vitest',
          repro_tests: ['demo-web/src/sort.test.ts'],
        },
        changes: [
          {
            repo: 'demo-web',
            base_sha: base,
            head_sha: head,
            files: ['M src/pages/approvals/sort.ts', 'A src/pages/approvals/sort.test.ts'],
            added: 12,
            deleted: 1,
          },
        ],
        touched_tests: [],
      },
      verify: () => {
        heads.set(`21:${branch}`, head);
        return {
          verdict: {
            repro_fails_before: true,
            repro_passes_after: true,
            typecheck: true,
            tests: true,
          },
          pushed: [{ repo: 'demo-web', branch, head_sha: head }],
          digests: {},
        };
      },
    });
    expect(seen.map((s) => s.node_key)).toEqual(['prepare', 'fix', 'verify']);
    expect(seen[0]!.config.branch).toBe('fix/main/M-1');
    // a first round starts a new branch, never continues one already on the platform
    expect(seen[0]!.config.fresh).toBe(true);
    expect(seen[2]!.config.env_url).toBe('http://env.test/');
    expect((seen[1]!.config.material as { body: string }).body).toContain('打开 /#/approvals');

    const d = await waitStatus(created.body.id as string, 'in_review');
    const card = (d.rounds as { delivery: DeliveryCard }[])[0]!.delivery;
    expect(card.repos).toEqual([
      {
        repo: 'demo-web',
        branch: 'fix/main/M-1',
        base_sha: base,
        head_sha: head,
        files: expect.any(Array),
        added: 12,
        deleted: 1,
      },
    ]);
    expect(card).toMatchObject({
      root_cause: 'sort.ts compared strings',
      risk_level: 'L0',
      model: 'gpt-x',
      touched_tests: [],
    });
    expect(card.checks.every((c) => c.ok)).toBe(true);
    expect(card.delivery_digest).toMatch(/^[0-9a-f]{64}$/);
    const slices = await su.query('select head_sha, branch from round_repo_slices');
    expect(slices.rows).toEqual([{ head_sha: head, branch: 'fix/main/M-1' }]);
    const notes = await call('GET', `${ws()}/notifications`);
    expect(
      (notes.body.items as { event_type: string; title: string }[]).find(
        (n) => n.event_type === 'round_delivered',
      )?.title,
    ).toContain('M-1');
  });

  it('事实对不上（平台上分支头不是执行器报的提交）就不进审核，转「需要协助」并写明原因', async () => {
    const created = await call('POST', `${ws()}/projects/${A.projectId}/tickets`, {
      title: 'second',
      body: 'x',
    });
    const head = sha();
    await playRound(created.body.flow_id as string, {
      fix: {
        delivery: { root_cause: 'x', summary: 'y', verification: 'z' },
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
      verify: () => {
        heads.set('21:fix/main/M-2', sha()); // someone else pushed
        return {
          verdict: { repro_fails_before: true, repro_passes_after: true },
          pushed: [{ repo: 'demo-web', branch: 'fix/main/M-2', head_sha: head }],
        };
      },
    });
    const d = await waitStatus(created.body.id as string, 'needs_help');
    expect((d.rounds as { reason: string }[])[0]!.reason).toBe('facts.head_mismatch:demo-web');
  });

  it('AI 节点失败：本轮「需要协助」，原因带上执行器的报错；改了已有测试的交付按门禁拦下', async () => {
    const failed = await call('POST', `${ws()}/projects/${A.projectId}/tickets`, {
      title: 'third',
      body: 'x',
    });
    await playRound(failed.body.flow_id as string, { fix: 'fail', verify: () => ({}) });
    const d = await waitStatus(failed.body.id as string, 'needs_help');
    expect((d.rounds as { reason: string }[])[0]!.reason).toContain('tool_errors');

    const touched = await call('POST', `${ws()}/projects/${A.projectId}/tickets`, {
      title: 'fourth',
      body: 'x',
    });
    const head = sha();
    await playRound(touched.body.flow_id as string, {
      fix: {
        delivery: { root_cause: 'x', summary: 'y', verification: 'z' },
        changes: [
          {
            repo: 'demo-web',
            base_sha: sha(),
            head_sha: head,
            files: ['M src/old.test.ts'],
            added: 1,
            deleted: 3,
          },
        ],
        touched_tests: ['demo-web/src/old.test.ts'],
      },
      verify: () => {
        heads.set('21:fix/main/M-4', head);
        return {
          verdict: { repro_fails_before: true, repro_passes_after: true },
          pushed: [{ repo: 'demo-web', branch: 'fix/main/M-4', head_sha: head }],
        };
      },
    });
    const d2 = await waitStatus(touched.body.id as string, 'needs_help');
    expect((d2.rounds as { reason: string }[])[0]!.reason).toBe('gate.touched_existing_tests');
  });
});

describe('审核（P5）：通过 / 打回开下一轮、证据、项目风险规则', () => {
  it('打回 → 第 2 轮带着意见在同一分支上修 → 再交付 → 通过；只有修复人能审，交付变了旧卡审不了，一轮只审一次', async () => {
    // a second member of A who is not on the ticket
    const other = (
      await su.query<{ id: string }>(
        `insert into users (email, display_name) values ('tk-other@test.local', 'other') returning id`,
      )
    ).rows[0]!.id;
    await su.query(`insert into workspace_members (workspace_id, user_id) values ($1, $2)`, [
      A.workspaceId,
      other,
    ]);
    await su.query(
      `insert into role_bindings (workspace_id, user_id, role_id)
       select $1, $2, id from roles where workspace_id = $1 and is_owner`,
      [A.workspaceId, other],
    );
    const otherAuth = `Bearer ${signAccessToken(settings, other)}`;

    const created = await call('POST', `${ws()}/projects/${A.projectId}/tickets`, {
      title: '导出按钮没反应',
      body: '点了没下载',
    });
    const id = created.body.id as string;
    const branch = `fix/main/${created.body.no as string}`;
    const png = Buffer.from('89504e470d0a1a0a-not-really-a-png');
    const pngSha = crypto.createHash('sha256').update(png).digest('hex');
    const diffData = Buffer.from('{"schema":1,"files":[]}');
    const round = (head: string) => ({
      fix: {
        model: 'gpt-x',
        delivery: { root_cause: 'handler not bound', summary: 's', verification: 'v' },
        changes: [
          {
            repo: 'demo-web',
            base_sha: 'b'.repeat(40),
            head_sha: head,
            files: ['M src/export.ts', 'A src/export.test.ts'],
            added: 8,
            deleted: 2,
          },
        ],
        touched_tests: [],
      },
      verify: async (s: StepAssignment) => {
        heads.set(`21:${branch}`, head);
        // the executor uploads the screenshot under the step's lease before it writes back
        const send = (name: string, type: string, data: Buffer) =>
          call(
            'POST',
            RUNNER_PATHS.uploadEvidence,
            {
              work_item_id: s.work_item_id,
              lease_token: s.lease_token,
              fence: s.fence,
              name,
              sha256: crypto.createHash('sha256').update(data).digest('hex'),
              content_type: type,
              data_base64: data.toString('base64'),
            },
            runnerAuth,
          );
        for (const [name, type, data] of [
          ['head-after', EVIDENCE_TYPES.screenshot, png],
          [diffName('base', 0), EVIDENCE_TYPES.diff, diffData],
          [STEP_LOG_NAME, EVIDENCE_TYPES.log, Buffer.from('{"schema":1,"sections":[]}')],
        ] as const)
          expect((await send(name, type, data)).status).toBe(200);
        expect((await send('x', 'text/html', png)).status).toBe(400);
        return {
          verdict: {
            repro_fails_before: true,
            repro_passes_after: true,
            typecheck: true,
            tests: true,
          },
          pushed: [{ repo: 'demo-web', branch, head_sha: head }],
          browser: { head: { screenshots: [{ name: 'after', sha256: pngSha }] } },
          digests: {},
        };
      },
    });
    const head1 = sha();
    await playRound(created.body.flow_id as string, round(head1));
    let d = await waitStatus(id, 'in_review');
    type Round = {
      round_no: number;
      cause: string;
      review_rev: number;
      delivery: DeliveryCard;
      review: { result: string; comment: string } | null;
    };
    const card1 = (d.rounds as Round[])[0]!.delivery;
    expect(d.is_assignee).toBe(true);

    // the evidence: readable in the workspace, invisible elsewhere
    const shot = card1.screenshots.find((x) => x.name === 'head-after');
    expect(shot?.evidence_id).toBeTruthy();
    const img = await server.inject({
      method: 'GET',
      url: `${ws()}/evidence/${shot!.evidence_id}`,
      headers: { authorization: `Bearer ${owner}` },
    });
    expect(img.statusCode).toBe(200);
    expect(img.rawPayload.equals(png)).toBe(true);
    const B = await seedSpace(db, 'tk-b');
    const fromB = await server.inject({
      method: 'GET',
      url: `/v1/workspaces/${B.workspaceId}/evidence/${shot!.evidence_id}`,
      headers: { authorization: `Bearer ${signAccessToken(settings, B.userId)}` },
    });
    expect(fromB.statusCode).toBe(404);

    // what the round left: the change snapshot, the step logs, the caller's own ticks
    const record = (no: number, auth?: string) =>
      call('GET', `${ws()}/tickets/${id}/rounds/${no}`, undefined, auth);
    const r1 = (await record(1)).body as unknown as RoundRecord;
    expect(r1.repos).toMatchObject([
      { repo: 'demo-web', head_sha: head1, prev_sha: null, prev_diff: null },
    ]);
    const diff = await server.inject({
      method: 'GET',
      url: `${ws()}/evidence/${r1.repos[0]!.base_diff}`,
      headers: { authorization: `Bearer ${owner}` },
    });
    expect(diff.rawPayload.equals(diffData)).toBe(true);
    expect(r1.images).toMatchObject([{ name: 'head-after', side: 'after' }]);
    expect(r1.steps.map((x) => [x.key, x.attempts.length, !!x.attempts[0]?.log_id])).toEqual([
      ['prepare', 1, false],
      ['fix', 1, false],
      ['verify', 1, true],
    ]);
    const mark = (seen: boolean) =>
      call('PUT', `${ws()}/tickets/${id}/rounds/1/marks`, {
        kind: 'file',
        key: 'demo-web/src/export.ts',
        seen,
      });
    await mark(true);
    await mark(true);
    expect((await record(1)).body.seen).toEqual(['file:demo-web/src/export.ts']);
    expect((await record(1, otherAuth)).body.seen).toEqual([]);
    await mark(false);
    expect((await record(1)).body.seen).toEqual([]);
    expect((await record(9)).body.code).toBe('round.not_found');

    const review = (body: Record<string, unknown>, auth?: string) =>
      call('POST', `${ws()}/tickets/${id}/review`, body, auth);
    const base = { round_no: 1, delivery_digest: card1.delivery_digest, review_rev: 0 };
    expect((await review({ ...base, decision: 'approve' }, otherAuth)).status).toBe(403);
    expect(
      (await review({ ...base, delivery_digest: 'stale', decision: 'approve' })).body.code,
    ).toBe('review.stale');
    expect((await review({ ...base, decision: 'reject' })).body.code).toBe(
      'review.comment_required',
    );

    // a stricter project rule: 10 changed lines are no longer L0 for round 2
    await su.query(`update projects set risk_rules = '{"l0_max_lines": 5}' where id = $1`, [
      A.projectId,
    ]);
    const rejected = await review({
      ...base,
      decision: 'reject',
      comment: '管理员账号点了还是没反应',
      reject_category: 'still_broken',
      location: { repo: 'demo-web', path: 'src/export.ts', line: 12 },
    });
    expect(rejected.status).toBe(200);
    expect(rejected.body).toMatchObject({ status: 'fixing', current_round: 2 });
    const rs = rejected.body.rounds as Round[];
    expect(rs[0]!.review).toMatchObject({
      result: 'rejected',
      comment: '管理员账号点了还是没反应',
    });
    expect(rs[1]).toMatchObject({ round_no: 2, cause: 'code_rejected', status: 'fixing' });
    // one review per round
    expect((await review({ ...base, decision: 'approve' })).status).toBe(409);
    // the round sent back is frozen as a negative eval case (06 §8 item 6)
    const negative = await su.query(
      `select round_no, label, reject_cause, review, repos, ticket_snapshot->>'title' as title
         from eval_cases where ticket_id = $1`,
      [id],
    );
    expect(negative.rows).toEqual([
      {
        round_no: 1,
        label: 'rejected',
        reject_cause: 'code_rejected',
        review: {
          comment: '管理员账号点了还是没反应',
          category: 'still_broken',
          location: { repo: 'demo-web', path: 'src/export.ts', line: 12 },
        },
        repos: [expect.objectContaining({ repo: 'demo-web', base_sha: 'b'.repeat(40) })],
        title: '导出按钮没反应',
      },
    ]);

    const flow2 = rs[1] as unknown as { flow_id: string };
    const seen = await playRound(flow2.flow_id, round(sha()));
    // round 2 continues on the branch round 1 pushed
    expect(seen[0]!.config.branch).toBe(branch);
    expect(seen[0]!.config.fresh).toBeUndefined();
    expect((seen[1]!.config.material as { review: unknown }).review).toEqual({
      round_no: 1,
      comment: '管理员账号点了还是没反应',
      category: 'still_broken',
      location: { repo: 'demo-web', path: 'src/export.ts', line: 12 },
    });
    d = await waitStatus(id, 'in_review');
    // the replay is told where round 1 ended, for the "against the last round" snapshot
    expect(seen[2]!.config.prev_heads).toEqual({ 'demo-web': head1 });
    expect((await record(2)).body).toMatchObject({
      prev_round_no: 1,
      repos: [{ prev_sha: head1 }],
    });
    const card2 = (d.rounds as Round[])[1]!.delivery;
    expect(card2.risk_level).toBe('L1');

    const ok = await review({
      decision: 'approve',
      round_no: 2,
      delivery_digest: card2.delivery_digest,
      review_rev: 0,
    });
    expect(ok.status).toBe(200);
    expect(ok.body.status).toBe('approved');
    const flows = await su.query(
      `select f.status from flow_instances f join rounds r on r.flow_instance_id = f.id
        where r.ticket_id = $1 order by r.round_no`,
      [id],
    );
    expect(flows.rows.map((x) => x.status)).toEqual(['done', 'done']);
    // approved but not released yet: a later retest or MR review can still send it back
    expect(
      (await su.query(`select label from eval_cases where ticket_id = $1`, [id])).rows,
    ).toEqual([{ label: 'rejected' }]);
    expect((await su.query('select count(*)::int as n from reviews')).rows[0].n).toBe(2);
  });
});

/** A clean delivery of one AI step and its replay, for the template rounds below. */
const deliver = (branch: string) => {
  const head = sha();
  return {
    fix: {
      delivery: {
        root_cause: 'x',
        summary: 'y',
        verification: 'z',
        repro_tests: ['demo-web/a.test.ts'],
      },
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
    verify: () => {
      heads.set(`21:${branch}`, head);
      return {
        verdict: { repro_fails_before: true, repro_passes_after: true },
        pushed: [{ repo: 'demo-web', branch, head_sha: head }],
        digests: {},
      };
    },
  };
};

describe('流程模板（P8a）：改模板只影响下一轮', () => {
  type Graph = {
    nodes: {
      key: string;
      title: string;
      node_kind: string;
      config: Record<string, unknown>;
      skill_bindings: { node_instructions: string };
    }[];
    edges: { from: string; to: string; kind: string }[];
  };
  type Wf = {
    current: { id: string; version_no: number };
    graph: Graph;
    draft: Graph | null;
    draft_issues: { code: string }[];
    rev: number;
    tickets_on_older: number;
    can_edit: boolean;
  };
  const wfUrl = () => `${ws()}/projects/${A.projectId}/workflow`;
  const boundVersion = async (ticketId: string, roundNo: number) =>
    (
      await su.query(
        `select r.workflow_template_version_id as v, f.workflow_template_version_id as fv
           from rounds r join flow_instances f on f.id = r.flow_instance_id
          where r.ticket_id = $1 and r.round_no = $2`,
        [ticketId, roundNo],
      )
    ).rows[0] as { v: string; fv: string };
  it('发布 v2 后进行中的单继续用 v1，打回后的下一轮和新单用 v2；切回 v1 后新单又用 v1；结构不对不能发布；没有管理权限不能改', async () => {
    const w1 = (await call('GET', wfUrl())).body as unknown as Wf;
    expect(w1.current.version_no).toBe(1);
    expect(w1.graph.nodes.map((n) => n.key)).toEqual([
      'prepare',
      'fix',
      'verify',
      'review',
      'test_release',
      'prod_release',
    ]);
    expect(w1.graph.edges).toContainEqual({
      from: 'verify',
      to: 'fix',
      kind: 'on_fail',
      condition: null,
    });
    expect(w1).toMatchObject({ draft: null, can_edit: true });

    // T1 starts on v1
    const t1 = await call('POST', `${ws()}/projects/${A.projectId}/tickets`, {
      title: 'wf one',
      body: 'x',
    });
    const id1 = t1.body.id as string;
    const branch1 = `fix/main/${t1.body.no as string}`;
    expect(await boundVersion(id1, 1)).toEqual({ v: w1.current.id, fv: w1.current.id });

    // a draft: the AI step gets a new title and extra instructions
    const g2 = structuredClone(w1.graph);
    const fixNode = g2.nodes.find((n) => n.key === 'fix')!;
    fixNode.title = 'AI 修复（先写测试）';
    fixNode.skill_bindings.node_instructions = '先写复现测试再改代码';
    expect((await call('PUT', `${wfUrl()}/draft`, { graph: g2, rev: w1.rev - 1 })).body.code).toBe(
      'workflow.stale',
    );
    const saved = (await call('PUT', `${wfUrl()}/draft`, { graph: g2, rev: w1.rev }))
      .body as unknown as Wf;
    expect(saved.draft?.nodes[1]!.title).toBe('AI 修复（先写测试）');
    expect(saved.draft_issues).toEqual([]);
    expect(saved.current.version_no).toBe(1);

    // someone without project management may read but not edit
    const member = (
      await su.query<{ id: string }>(
        `insert into users (email, display_name) values ('wf-member@test.local', 'm') returning id`,
      )
    ).rows[0]!.id;
    await su.query(`insert into workspace_members (workspace_id, user_id) values ($1, $2)`, [
      A.workspaceId,
      member,
    ]);
    await su.query(
      `insert into role_bindings (workspace_id, user_id, role_id, scope_type, scope_id)
       select $1, $2, id, 'project', $3 from roles where workspace_id = $1 and key = 'member'`,
      [A.workspaceId, member, A.projectId],
    );
    const memberAuth = `Bearer ${signAccessToken(settings, member)}`;
    const asMember = await call('GET', wfUrl(), undefined, memberAuth);
    expect(asMember.status).toBe(200);
    expect(asMember.body.can_edit).toBe(false);
    expect((await call('POST', `${wfUrl()}/publish`, { rev: saved.rev }, memberAuth)).status).toBe(
      403,
    );

    const w2 = (await call('POST', `${wfUrl()}/publish`, { rev: saved.rev, note: '先写测试' }))
      .body as unknown as Wf;
    expect(w2.current.version_no).toBe(2);
    expect(w2.draft).toBeNull();
    expect(w2.tickets_on_older).toBeGreaterThanOrEqual(1);

    // T1's round 1 still runs v1: no extra instructions
    const seen1 = await playRound(t1.body.flow_id as string, deliver(branch1));
    expect(seen1.map((s) => s.node_key)).toEqual(['prepare', 'fix', 'verify']);
    expect(seen1[1]!.config.instructions).toBeUndefined();
    const d = await waitStatus(id1, 'in_review');
    const card = (d.rounds as { delivery: DeliveryCard }[])[0]!.delivery;

    // sent back: round 2 binds v2
    const rejected = await call('POST', `${ws()}/tickets/${id1}/review`, {
      round_no: 1,
      delivery_digest: card.delivery_digest,
      review_rev: 0,
      decision: 'reject',
      comment: '还是不对',
    });
    expect(rejected.status).toBe(200);
    expect(await boundVersion(id1, 2)).toEqual({ v: w2.current.id, fv: w2.current.id });
    const flow2 = (rejected.body.rounds as { flow_id: string }[])[1]!.flow_id;
    const seen2 = await playRound(flow2, deliver(branch1));
    expect(seen2[1]!.config.instructions).toBe('先写复现测试再改代码');
    await waitStatus(id1, 'in_review');

    // a new ticket binds v2 as well
    const t2 = await call('POST', `${ws()}/projects/${A.projectId}/tickets`, {
      title: 'wf two',
      body: 'x',
    });
    expect((await boundVersion(t2.body.id as string, 1)).v).toBe(w2.current.id);
    const plan2 = (
      await su.query(`select plan from flow_instances where id = $1`, [t2.body.flow_id])
    ).rows[0].plan as { nodes: { key: string; title: string }[] };
    expect(plan2.nodes.map((n) => [n.key, n.title])).toEqual([
      ['prepare', '准备环境'],
      ['fix', 'AI 修复（先写测试）'],
      ['verify', '修后检查'],
      ['review', '代码审查'],
    ]);
    const detail2 = await call('GET', `${ws()}/tickets/${t2.body.id as string}`);
    expect(
      (detail2.body.rounds as { steps: { title: string }[] }[])[0]!.steps.map((x) => x.title),
    ).toEqual(['准备环境', 'AI 修复（先写测试）', '修后检查']);

    // structure errors block publishing: no code review, an AI step that cannot submit
    const bad = structuredClone(w2.graph);
    bad.nodes.find((n) => n.key === 'fix')!.config.allowed_tools = ['read_code'];
    bad.nodes = bad.nodes.filter((n) => n.key !== 'review');
    bad.edges = bad.edges
      .filter((e) => e.to !== 'review' && e.from !== 'review')
      .concat({ from: 'verify', to: 'test_release', kind: 'next', condition: null } as never);
    const withBad = (await call('PUT', `${wfUrl()}/draft`, { graph: bad, rev: w2.rev }))
      .body as unknown as Wf;
    expect(withBad.draft_issues.map((i) => i.code)).toEqual(['no_code_review']);
    const refused = await call('POST', `${wfUrl()}/publish`, { rev: withBad.rev });
    expect(refused.status).toBe(422);
    expect(refused.body.code).toBe('workflow.invalid');

    // each preset becomes the draft, and every one is clean
    let rev = withBad.rev;
    for (const [preset, codes] of [
      ['backend_unit', []],
      ['single_trunk', []],
      ['high_compliance', []],
      ['standard_frontend', []],
    ] as const) {
      const r = (await call('POST', `${wfUrl()}/preset`, { preset_key: preset, rev }))
        .body as unknown as Wf;
      expect(r.draft_issues.map((i) => i.code)).toEqual(codes);
      rev = r.rev;
    }

    // back to v1 by pointer: new tickets bind v1 again, the draft stays
    const versions = (await call('GET', `${wfUrl()}/versions`)).body.items as {
      id: string;
      version_no: number;
    }[];
    expect(versions.map((v) => v.version_no)).toEqual([2, 1]);
    const back = (await call('POST', `${wfUrl()}/versions/${w1.current.id}/activate`, { rev }))
      .body as unknown as Wf;
    expect(back.current.version_no).toBe(1);
    expect(back.draft).not.toBeNull();
    const t3 = await call('POST', `${ws()}/projects/${A.projectId}/tickets`, {
      title: 'wf three',
      body: 'x',
    });
    expect((await boundVersion(t3.body.id as string, 1)).v).toBe(w1.current.id);
    const events = await su.query(
      `select count(*)::int as n from events where entity_type = 'workflow_templates' and action_kind = 'version_switch'`,
    );
    expect(events.rows[0].n).toBe(1);
  });
});

describe('节点 Skills（P8d）：挂在哪一步只在哪一步加载，改 Skill 只影响下一轮', () => {
  type Skill = {
    id: string;
    skill_key: string;
    name: string;
    provenance: string;
    applies: boolean;
    editable: boolean;
    latest: { id: string; version_no: number };
  };
  type NodeSkills = {
    rules: { ref: string; name: string; layer: string; body: string }[];
    catalog: { ref: string; name: string; summary: string }[];
  };
  type Used = { name: string; version_no: number };
  const skillsUrl = () => `${ws()}/projects/${A.projectId}/skills`;
  const wfUrl = () => `${ws()}/projects/${A.projectId}/workflow`;
  const cardSkills = (d: Record<string, unknown>, i: number) =>
    ((d.rounds as { delivery: DeliveryCard }[])[i]!.delivery.skills as Used[]).map((u) => [
      u.name,
      u.version_no,
    ]);

  it('平台内置 4 个、项目规则和启用到项目的 Skill 按层叠加，节点挂的只进那一步；挂了不可用的 Skill 不能发布；本轮进行中改 Skill 不影响本轮，下一轮用新版；交付卡列出用到的 Skills', async () => {
    const builtins = (await call('GET', skillsUrl())).body.items as Skill[];
    expect(builtins.map((s) => [s.skill_key, s.provenance, s.applies, s.editable])).toEqual([
      ['api-regression', 'official', false, false],
      ['component-upgrade', 'official', false, false],
      ['minimal-fix', 'official', true, false],
      ['page-regression', 'official', false, false],
    ]);
    const page = builtins.find((s) => s.skill_key === 'page-regression')!;
    const official = await call('POST', `${ws()}/skills/${page.id}/versions`, { body: 'x' });
    expect(official.body.code).toBe('skill.official_read_only');

    // a project rule (P2, always on) and a workspace Skill turned on for the project (on demand)
    const rule = await call('POST', `${ws()}/skills`, {
      name: '接口兼容',
      kind: 'coding',
      project_id: A.projectId,
      load_mode: 'always_on',
      body: '返回值保留旧字段（第 1 版）',
    });
    expect(rule.status).toBe(201);
    const sort = await call('POST', `${ws()}/skills`, {
      name: '排序口径',
      kind: 'coding',
      load_mode: 'on_demand',
      body: '列表按提交时间倒序',
      summary: '列表排序规则',
    });
    expect(
      (
        await call('POST', `${ws()}/skills`, {
          name: '排序口径',
          kind: 'coding',
          load_mode: 'on_demand',
          body: 'x',
        })
      ).body.code,
    ).toBe('skill.key_taken');
    const on = await call('PUT', `${skillsUrl()}/${sort.body.id as string}`, { enabled: true });
    expect(on.body).toMatchObject({ applies: true, pinned_version_id: null });
    expect(
      (await call('PUT', `${skillsUrl()}/${rule.body.id as string}`, { enabled: false })).body.code,
    ).toBe('skill.project_owned');

    // the AI step mounts the page regression; a Skill that does not exist blocks publishing
    const w = (await call('GET', wfUrl())).body as unknown as {
      graph: { nodes: { key: string; skill_bindings: { skills: unknown[] } }[] };
      rev: number;
    };
    const g = structuredClone(w.graph);
    const fixNode = g.nodes.find((n) => n.key === 'fix')!;
    fixNode.skill_bindings.skills = [
      { skill_id: page.id, mode: 'merge' },
      { skill_id: crypto.randomUUID(), mode: 'merge' },
    ];
    const bad = (await call('PUT', `${wfUrl()}/draft`, { graph: g, rev: w.rev })).body;
    expect(bad.draft_issues).toEqual([{ code: 'skill_unavailable', node_key: 'fix' }]);
    expect((await call('POST', `${wfUrl()}/publish`, { rev: bad.rev })).status).toBe(422);
    fixNode.skill_bindings.skills = [{ skill_id: page.id, mode: 'merge' }];
    const good = (await call('PUT', `${wfUrl()}/draft`, { graph: g, rev: bad.rev })).body;
    expect(good.draft_issues).toEqual([]);
    expect((await call('POST', `${wfUrl()}/publish`, { rev: good.rev })).status).toBe(200);

    // round 1 freezes the versions as it starts; editing the rule now reaches round 2 only
    const t = await call('POST', `${ws()}/projects/${A.projectId}/tickets`, {
      title: 'skills',
      body: 'x',
    });
    const id = t.body.id as string;
    const branch = `fix/main/${t.body.no as string}`;
    const v2 = await call('POST', `${ws()}/skills/${rule.body.id as string}/versions`, {
      body: '返回值保留旧字段（第 2 版）',
      note: '补充分页字段',
    });
    expect(v2.status).toBe(201);
    expect((v2.body.versions as { version_no: number }[]).map((v) => v.version_no)).toEqual([2, 1]);

    const r1 = deliver(branch);
    const seen1 = await playRound(t.body.flow_id as string, {
      ...r1,
      // what the step read on demand; a ref the round did not hand it does not count
      fix: { ...r1.fix, skills_read: [(sort.body.latest as { id: string }).id, 'not-a-ref'] },
    });
    const s1 = seen1[1]!.config.skills as NodeSkills;
    expect(s1.rules.map((r) => [r.name, r.layer])).toEqual([
      ['页面交互回归', 'node'],
      ['接口兼容', 'project'],
      ['最小改动修复', 'workspace'],
    ]);
    expect(s1.rules[1]!.body).toBe('返回值保留旧字段（第 1 版）');
    expect(s1.catalog.map((c) => [c.name, c.summary])).toEqual([['排序口径', '列表排序规则']]);
    expect(seen1[0]!.config.skills).toBeUndefined();
    expect(seen1[2]!.config.skills).toBeUndefined();
    let d = await waitStatus(id, 'in_review');
    expect(cardSkills(d, 0)).toEqual([
      ['页面交互回归', 1],
      ['接口兼容', 1],
      ['排序口径', 1],
      ['最小改动修复', 1],
    ]);

    const card = (d.rounds as { delivery: DeliveryCard }[])[0]!.delivery;
    const rejected = await call('POST', `${ws()}/tickets/${id}/review`, {
      round_no: 1,
      delivery_digest: card.delivery_digest,
      review_rev: 0,
      decision: 'reject',
      comment: '再看看',
    });
    expect(rejected.status).toBe(200);
    const flow2 = (rejected.body.rounds as { flow_id: string }[])[1]!.flow_id;
    const seen2 = await playRound(flow2, deliver(branch));
    expect((seen2[1]!.config.skills as NodeSkills).rules[1]!.body).toBe(
      '返回值保留旧字段（第 2 版）',
    );
    d = await waitStatus(id, 'in_review');
    // nothing read on demand this time
    expect(cardSkills(d, 1)).toEqual([
      ['页面交互回归', 1],
      ['接口兼容', 2],
      ['最小改动修复', 1],
    ]);
  });
});
