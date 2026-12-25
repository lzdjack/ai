// Plugin events and the Host API (docs/06 §12.3, M2b-2). The plugins in fixtures/plugins are served by a
// plugin service, as the official integrations' are (M2u-4), and call a listening server; the refusals are tried with the credential of a claimed
// delivery. A plugin that hangs takes its time limit and nothing of the ticket's.
import crypto from 'node:crypto';
import fs from 'node:fs';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import {
  diffName,
  EVIDENCE_TYPES,
  evidenceFileName,
  type CodeSourceConnector,
  type HostEvent,
  type ModuleRow,
  type NotificationList,
  type TicketDetail,
} from '@cloudcraft/core-protocol';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.ts';
import { createDb, withLeaseTx, withWorkspaceTx, type Db, type Lease } from '../src/db/client.ts';
import {
  evidences,
  moduleRecords,
  nodeRuns,
  projects,
  rounds,
  ticketAssignees,
  tickets,
  users,
  workspaceMembers,
} from '../src/db/schema/index.ts';
import { findUnmatchedProbes, insertRow } from '../src/db/write.ts';
import { claimWork, completeWork } from '../src/orchestrator/queue.ts';
import { signAccessToken } from '../src/service/auth-crypto.ts';
import { startSysLoop, type SysLoop } from '../src/sys.ts';
import { createTestDb, type TestDb } from './db.ts';
import { seedSpace, testAccounts, testSources, type Space, servePlugins } from './fixtures.ts';

const PLUGINS = path.resolve(import.meta.dirname, '../../../fixtures/plugins');
const PROBE = 'host-probe';
const HANG = 'hang-plugin';
const OTHER = 'test-plugin';
const ALL_SCOPES = [
  'tickets:read',
  'git:read_diff',
  'projects:read',
  'members:read',
  'tickets.postCard',
  'tickets.triggerRework',
  'tickets.setBadge',
  'notify.send',
  'storage.put',
  'storage.get',
  'storage.query',
];
const sha = () => crypto.randomBytes(20).toString('hex');

const code = {
  manifest: {
    id: 'connector-fake',
    name: 'Fake',
    category: 'code_source',
    configSchema: {},
    authSchema: {},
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
  getRepo: async (_c: unknown, _k: unknown, id: string) => ({
    remote_id: id,
    path: 'demo/demo-web',
    name: 'demo-web',
    description: null,
    default_branch: 'main',
    clone_url: 'http://git.test/demo/demo-web.git',
    web_url: null,
  }),
  readFile: async (_c: unknown, _k: unknown, _id: string, p: string) =>
    ({
      'package.json': JSON.stringify({
        scripts: { build: 'vite build' },
        devDependencies: { vite: '8', vitest: '5', typescript: '6' },
      }),
      'pnpm-lock.yaml': 'x',
      'tsconfig.json': '{}',
      'index.html': '<div id="root"></div>',
    })[p] ?? null,
  listBranches: async () => [],
  branchHead: async () => null,
} as unknown as CodeSourceConnector;

let t: TestDb;
let db: Db;
let su: pg.Client;
let A: Space;
let B: Space;
let server: ReturnType<typeof buildApp>;
let sys: SysLoop | null = null;
let owner = '';
let otherProject = '';
let evidenceDir = '';
const sysErrors: unknown[] = [];
const { settings } = testAccounts();
const sources = testSources(new Map([['connector-fake', code]]));
const ws = () => `/v1/workspaces/${A.workspaceId}`;

async function call(method: string, url: string, payload?: unknown, auth = owner) {
  const res = await server.inject({
    method: method as 'GET',
    url,
    ...(payload === undefined ? {} : { payload: payload as object }),
    headers: { authorization: `Bearer ${auth}` },
  });
  return { status: res.statusCode, body: res.json() as Record<string, unknown> };
}
const detail = async (id: string) =>
  (await call('GET', `${ws()}/tickets/${id}`)).body as unknown as TicketDetail;
const install = (id: string, host_scopes?: string[]) =>
  call('POST', `${ws()}/modules/${id}/install`, host_scopes ? { host_scopes } : undefined);

let seq = 0;
/** A ticket waiting for its review, with one delivered round and its diff snapshot. */
async function inReview(space = A, projectId = space.projectId) {
  return withWorkspaceTx(
    db,
    { userId: space.userId, workspaceId: space.workspaceId },
    async (tx, ctx) => {
      const head = sha();
      const tk = await insertRow(tx, ctx, tickets, {
        projectId,
        title: `列表排序反了 ${++seq}`,
        seqNo: 900 + seq,
        status: 'in_review',
        currentRound: 1,
      });
      await insertRow(tx, ctx, ticketAssignees, {
        projectId,
        ticketId: tk.id,
        userId: space.userId,
      });
      await insertRow(tx, ctx, rounds, {
        projectId,
        ticketId: tk.id,
        roundNo: 1,
        status: 'delivered',
        flowInstanceId: space.flowId,
        deliveryDigest: `digest-${tk.id}`,
        // a whole card, as the delivery writes it
        deliveryPayload: {
          round_no: 1,
          delivered_at: new Date().toISOString(),
          root_cause: '',
          summary: '',
          verification: '',
          checks: [],
          repro: { tests: [], browser: false, no_page: null },
          screenshots: [],
          videos: [],
          touched_tests: [],
          claims: [],
          decisions: [],
          risk_level: 'L1',
          risk_reasons: [],
          delivery_digest: `digest-${tk.id}`,
          model: null,
          repos: [
            {
              repo: 'demo-web',
              branch: 'fix/main/x',
              base_sha: sha(),
              head_sha: head,
              files: [],
              added: 1,
              deleted: 0,
            },
          ],
        },
      });
      return { id: tk.id, head };
    },
  );
}
const approve = (id: string) =>
  call('POST', `${ws()}/tickets/${id}/review`, {
    decision: 'approve',
    round_no: 1,
    delivery_digest: `digest-${id}`,
    review_rev: 0,
  });

/** The next queued delivery for a plugin, claimed the way cc-sys does. */
async function claimed(moduleId: string): Promise<{ token: string; lease: Lease }> {
  const mine: { token: string; lease: Lease }[] = [];
  for (const lease of await claimWork(db, {
    kinds: ['outbox_deliver'],
    limit: 50,
    owner: 'test',
    leaseSeconds: 60,
  })) {
    const r = await su.query<{ m: string }>(
      `select o.payload->>'module_id' as m from work_items w
         join outbox o on o.id = (w.payload->>'outbox_id')::uuid where w.id = $1`,
      [lease.workItemId],
    );
    if (r.rows[0]?.m === moduleId)
      mine.push({ token: `${lease.workItemId}.${lease.leaseToken}`, lease });
    else await withLeaseTx(db, lease, (tx) => completeWork(tx, lease, 'failed', 'not under test'));
  }
  expect(mine).toHaveLength(1);
  return mine[0]!;
}
const host = (token: string, method: string, url: string, payload?: unknown) =>
  call(method, `/v1/host${url}`, payload, token);

async function until<T>(what: string, look: () => Promise<T | null | undefined | false>) {
  for (let i = 0; i < 150; i++) {
    const x = await look();
    if (x) return x;
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error(`never: ${what}; ${sysErrors.map(String).join('; ')}`);
}

let stopPlugins: (() => Promise<void>) | undefined;

beforeAll(async () => {
  t = await createTestDb();
  db = createDb(t.appUrl, { max: 8 });
  su = new pg.Client({ connectionString: t.superUrl });
  await su.connect();
  A = await seedSpace(db, 'host-a');
  B = await seedSpace(db, 'host-b');
  evidenceDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-host-'));
  stopPlugins = await servePlugins(
    db,
    sources,
    [PROBE, HANG, OTHER].map((id) => path.join(PLUGINS, id, 'index.ts')),
  );
  server = buildApp({
    db,
    runner: { leaseSeconds: 30, pollMs: 100 },
    accounts: settings,
    sources,
    evidenceDir,
  });
  await server.listen({ host: '127.0.0.1', port: 0 });
  owner = signAccessToken(settings, A.userId);

  const conn = await call('POST', `${ws()}/connectors`, {
    plugin_id: 'connector-fake',
    name: 'GL',
    config: {},
    credential: { token: 'glpat-host-test-0001' },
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
  await withWorkspaceTx(db, { userId: A.userId, workspaceId: A.workspaceId }, async (tx, ctx) => {
    otherProject = (await insertRow(tx, ctx, projects, { name: 'P2', slug: 'p2' })).id;
    // a member who sees no project: never told about a ticket there
    const [u] = await db.orm
      .insert(users)
      .values({ email: 'blind@host.test', displayName: 'blind' })
      .returning();
    await insertRow(tx, ctx, workspaceMembers, { userId: u!.id });
    // the diff snapshot the executor uploaded for the round's flow
    const body = JSON.stringify({ files: [{ path: 'a.ts', patch: '+x' }] });
    const hash = crypto.createHash('sha256').update(body).digest('hex');
    const dir = path.join(evidenceDir, A.workspaceId);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, evidenceFileName(hash, EVIDENCE_TYPES.diff)), body);
    const run = await insertRow(tx, ctx, nodeRuns, {
      projectId: A.projectId,
      flowInstanceId: A.flowId,
      nodeKey: 'replay',
      nodeKind: 'deterministic_verify',
      attemptNo: 1,
      status: 'done',
    });
    await insertRow(tx, ctx, evidences, {
      projectId: A.projectId,
      nodeRunId: run.id,
      kind: 'diff',
      name: diffName('base', 0),
      sha256: hash,
      contentType: EVIDENCE_TYPES.diff,
      sizeBytes: body.length,
    });
  });
});
afterAll(async () => {
  await stopPlugins?.();
  await sys?.stop();
  await server?.close();
  await su?.end();
  await db?.close();
  await t?.drop();
  fs.rmSync(evidenceDir, { recursive: true, force: true });
});

describe('Host API 的边界', () => {
  it('安装时只批准点名的范围；没批准的调不了，没有申请的批不了，复核后才能用', async () => {
    const bad = await install(PROBE, ['tickets:read', 'nope']);
    expect(bad.status).toBe(400);
    expect((await install(OTHER, ['notify.send'])).body.code).toBe('module.scope_not_declared');
    const r = await install(PROBE, ['tickets:read', 'storage.put']);
    expect(r.status).toBe(201);
    const scopes = (b: unknown) =>
      (b as ModuleRow).host_scopes.filter((x) => x.approved).map((x) => x.scope);
    expect(scopes(r.body)).toEqual(['tickets:read', 'storage.put']);

    const tk = await inReview();
    expect((await approve(tk.id)).status).toBe(200);
    const { token, lease } = await claimed(PROBE);
    expect((await host(token, 'GET', `/tickets/${tk.id}`)).body).toMatchObject({
      id: tk.id,
      status: 'approved',
      assignee_ids: [A.userId],
      rounds: [{ round_no: 1, repos: [{ repo: 'demo-web', commit_sha: tk.head }] }],
    });
    for (const [method, url, body] of [
      ['GET', `/tickets/${tk.id}/diff`],
      ['GET', '/projects'],
      ['GET', '/members'],
      ['PUT', `/tickets/${tk.id}/cards`, { key: 'k', title: 'x', body: '' }],
      ['PUT', `/tickets/${tk.id}/badge`, { badge: null }],
      ['POST', `/tickets/${tk.id}/rework`, { reason_code: 'code_rejected', note: 'x' }],
      ['POST', '/notify', { kind: 'scan', key: 'k', ticket_id: tk.id, title: 'x' }],
      ['GET', '/storage?entity_type=a&key=b'],
      ['GET', '/storage/query'],
    ] as [string, string, unknown?][]) {
      const x = await host(token, method, url, body);
      expect([url, x.status, x.body.code]).toEqual([url, 403, 'host.scope_denied']);
    }

    const some = await call('POST', `${ws()}/modules/${PROBE}/permissions/approve`, {
      host_scopes: ALL_SCOPES.filter((x) => x !== 'members:read'),
    });
    expect(some.status).toBe(200);
    expect((await host(token, 'GET', '/projects')).status).toBe(200);
    expect((await host(token, 'GET', '/members')).body.code).toBe('host.scope_denied');
    const none = await call('POST', `${ws()}/modules/${PROBE}/permissions/approve`, {});
    expect(none.body.code).toBe('module.nothing_to_approve');
    const rest = await call('POST', `${ws()}/modules/${PROBE}/permissions/approve`, {
      host_scopes: ['members:read'],
    });
    expect(scopes(rest.body)).toEqual(ALL_SCOPES);
    const audit = await su.query(
      `select after_snapshot->'host_scopes' as s from events
        where event_category = 'security_audit' and after_snapshot->>'module_id' = $1
        order by seq desc limit 1`,
      [PROBE],
    );
    expect(audit.rows).toEqual([{ s: ['members:read'] }]);

    // a delivery that is over takes its credential with it
    await withLeaseTx(db, lease, (tx) => completeWork(tx, lease, 'done'));
    expect(await host(token, 'GET', `/tickets/${tk.id}`)).toMatchObject({
      status: 401,
      body: { code: 'host.unauthorized' },
    });
  });

  it('只到事件那个项目：别的空间、别的项目、别的插件的数据都读不到写不到；凭据不能换成别的', async () => {
    const foreign = await inReview(B);
    const elsewhere = await inReview(A, otherProject);
    await withWorkspaceTx(db, { userId: A.userId, workspaceId: A.workspaceId }, (tx) =>
      tx.insert(moduleRecords).values([
        {
          workspaceId: A.workspaceId,
          moduleId: OTHER,
          entityType: 'note',
          recordKey: 'secret',
          data: { of: OTHER },
        },
        {
          workspaceId: A.workspaceId,
          moduleId: PROBE,
          projectId: otherProject,
          ticketId: elsewhere.id,
          entityType: 'note',
          recordKey: 'elsewhere',
          data: {},
        },
      ]),
    );
    const tk = await inReview();
    expect((await approve(tk.id)).status).toBe(200);
    const { token, lease } = await claimed(PROBE);
    const list = (await host(token, 'GET', '/tickets')).body.items as { id: string }[];
    expect(list.map((x) => x.id)).toContain(tk.id);
    const projectsSeen = (await host(token, 'GET', '/projects')).body.items as { id: string }[];
    expect(projectsSeen.map((x) => x.id)).toEqual([A.projectId]);
    // no address, and only who sees the project
    expect((await host(token, 'GET', '/members')).body.items).toEqual([
      { user_id: A.userId, display_name: 'host-a' },
    ]);
    for (const id of [foreign.id, elsewhere.id]) {
      expect(list.map((x) => x.id)).not.toContain(id);
      for (const [method, url, body] of [
        ['GET', `/tickets/${id}`],
        ['GET', `/tickets/${id}/diff`],
        ['PUT', `/tickets/${id}/cards`, { key: 'k', title: 'x', body: '' }],
        ['PUT', `/tickets/${id}/badge`, { badge: { text: 'x', tone: 'info' } }],
        ['POST', `/tickets/${id}/rework`, { reason_code: 'code_rejected', note: 'x' }],
        ['POST', '/notify', { kind: 'scan', key: 'k', ticket_id: id, title: 'x' }],
        ['PUT', '/storage', { entity_type: 'note', key: 'k', ticket_id: id, data: 1 }],
      ] as [string, string, unknown?][]) {
        const x = await host(token, method, url, body);
        expect([url, x.status]).toEqual([url, 404]);
      }
    }
    expect((await host(token, 'GET', '/storage?entity_type=note&key=secret')).status).toBe(404);
    expect((await host(token, 'GET', '/storage/query')).body.items).toEqual([]);
    const q = await host(token, 'GET', `/storage/query?ticket_id=${elsewhere.id}`);
    expect(q.body.items).toEqual([]);
    // writing under the same key as another plugin writes one's own
    const put = (data: unknown) =>
      host(token, 'PUT', '/storage', { entity_type: 'note', key: 'secret', data });
    expect((await put({ n: 1 })).status).toBe(200);
    expect((await put({ n: 2 })).status).toBe(200);
    expect((await host(token, 'GET', '/storage?entity_type=note&key=secret')).body.data).toEqual({
      n: 2,
    });
    const stored = await su.query(
      `select module_id, data from module_records where record_key = 'secret' order by module_id`,
    );
    expect(stored.rows).toEqual([
      { module_id: PROBE, data: { n: 2 } },
      { module_id: OTHER, data: { of: OTHER } },
    ]);
    // the core's own types, oversized data, people who cannot see the ticket, kinds not declared
    expect(
      (await host(token, 'PUT', '/storage', { entity_type: 'core:card', key: 'x', data: {} }))
        .status,
    ).toBe(400);
    expect((await put('x'.repeat(70_000))).body.code).toBe('host.data_too_large');
    const blind = (
      await su.query<{ id: string }>(`select id from users where email = 'blind@host.test'`)
    ).rows[0]!.id;
    const note = (o: object) =>
      host(token, 'POST', '/notify', {
        kind: 'scan',
        key: 'k',
        ticket_id: tk.id,
        title: 'x',
        ...o,
      });
    expect((await note({ user_ids: [blind] })).body.code).toBe('host.recipient_unknown');
    expect((await note({ user_ids: [B.userId] })).body.code).toBe('host.recipient_unknown');
    expect((await note({ kind: 'other' })).body.code).toBe('notify.unknown_kind');
    // not a credential: a person's token, and another kind of lease
    expect((await host(owner, 'GET', '/tickets')).status).toBe(401);
    expect(
      (await host(`${crypto.randomUUID()}.${crypto.randomUUID()}`, 'GET', '/tickets')).status,
    ).toBe(401);
    await withLeaseTx(db, lease, (tx) => completeWork(tx, lease, 'done'));
  });

  it('停用后读写都被拒，卡片留着、徽章收起；停用期间的事件不给它', async () => {
    const tk = await inReview();
    expect((await approve(tk.id)).status).toBe(200);
    const { token, lease } = await claimed(PROBE);
    await host(token, 'PUT', `/tickets/${tk.id}/cards`, { key: 'c', title: '卡', body: 'b' });
    await host(token, 'PUT', `/tickets/${tk.id}/badge`, { badge: { text: '好', tone: 'info' } });
    expect(await detail(tk.id)).toMatchObject({
      plugin_cards: [{ module_name: '探针插件', title: '卡', body: 'b', link: null }],
      plugin_badges: [{ module_id: PROBE, text: '好', tone: 'info' }],
    });
    const state = (s: string) => call('PUT', `${ws()}/modules/${PROBE}/state`, { state: s });
    expect((await state('disabled')).status).toBe(200);
    const write = await host(token, 'PUT', '/storage', { entity_type: 'a', key: 'b', data: 1 });
    expect([write.status, write.body.code]).toEqual([403, 'module.disabled']);
    expect((await host(token, 'GET', '/tickets')).body.code).toBe('module.disabled');
    const d = await detail(tk.id);
    expect(d.plugin_cards).toHaveLength(1);
    expect(d.plugin_badges).toEqual([]);
    const next = await inReview();
    expect((await approve(next.id)).status).toBe(200);
    const q = await su.query(
      `select 1 from outbox where payload->'event'->>'ticket_id' = $1 and payload->>'module_id' = $2`,
      [next.id, PROBE],
    );
    expect(q.rows).toEqual([]);
    expect((await state('enabled')).status).toBe(200);
    await withLeaseTx(db, lease, (tx) => completeWork(tx, lease, 'done'));
  });

  it('打回重修：只在原因对得上的步骤；按模板开下一轮，记插件和原因，不留人的审核结论，不再通知它自己', async () => {
    const tk = await inReview();
    const other = await inReview();
    expect((await approve(other.id)).status).toBe(200);
    const { token, lease } = await claimed(PROBE);
    const rework = (reason_code: string, id = tk.id) =>
      host(token, 'POST', `/tickets/${id}/rework`, { reason_code, note: '缺少空值判断' });
    expect((await rework('contract_updated')).body.code).toBe('host.rework_reason_reserved');
    expect((await rework('status_done')).status).toBe(400);
    expect((await rework('test_rejected')).body.code).toBe('host.rework_not_here');
    expect((await rework('code_rejected', other.id)).body.code).toBe('host.rework_not_here');
    expect(await detail(tk.id)).toMatchObject({ status: 'in_review', current_round: 1 });
    expect((await rework('code_rejected')).status).toBe(200);
    const d = await detail(tk.id);
    expect(d).toMatchObject({ status: 'fixing', current_round: 2 });
    expect(d.rounds.map((r) => [r.cause, r.review])).toEqual([
      ['new', null],
      ['code_rejected', null],
    ]);
    // the Bot reads who sent it back and why
    const plan = await su.query<{ plan: unknown }>(
      `select f.plan from flow_instances f join rounds r on r.flow_instance_id = f.id
        where r.ticket_id = $1 and r.round_no = 2`,
      [tk.id],
    );
    expect(JSON.stringify(plan.rows[0]!.plan)).toContain('插件「探针插件」打回：缺少空值判断');
    const ev = await su.query(
      `select actor_user_id, after_snapshot as a from events
        where entity_id = $1 and after_snapshot->>'change' = 'rework'`,
      [tk.id],
    );
    expect(ev.rows).toEqual([
      {
        actor_user_id: null,
        a: expect.objectContaining({
          module_id: PROBE,
          reason_code: 'code_rejected',
          note: '缺少空值判断',
        }) as unknown,
      },
    ]);
    const told = await su.query(
      `select payload->>'module_id' as m from outbox
        where topic = 'ticket.reworked' and payload->'event'->>'ticket_id' = $1`,
      [tk.id],
    );
    expect(told.rows).toEqual([]);
    const evals = await su.query(`select 1 from eval_cases where ticket_id = $1`, [tk.id]);
    expect(evals.rows).toEqual([]);
    await withLeaseTx(db, lease, (tx) => completeWork(tx, lease, 'done'));
  });
});

describe('插件收到事件', () => {
  it('审核通过 → 插卡、打徽章、发通知（免打扰期间进铃铛不弹，结束时汇总）；同时挂住的插件超时重试有限次，修单照常', async () => {
    expect((await install(HANG, ['tickets:read'])).status).toBe(201);
    // quiet hours around now
    const clock = (min: number) => new Date(Date.now() + min * 60_000).toISOString().slice(11, 16);
    const set = await call('PUT', `${ws()}/notify-settings`, {
      timezone: 'UTC',
      dnd_enabled: true,
      dnd_start: clock(-60),
      dnd_end: clock(60),
    });
    expect(set.status).toBe(200);
    expect(
      (set.body.kinds as { key: string; source: string; name: string }[]).find(
        (k) => k.source === 'plugin',
      ),
    ).toMatchObject({ key: `ext:${PROBE}:scan`, name: '检查结果', locked: false });
    sys = startSysLoop(db, {
      stepIntervalMs: 50,
      reapIntervalMs: 60_000,
      streamIntervalMs: 50,
      sources,
      checker: createDb(t.checkerUrl, { max: 2 }),
      plugins: {
        hostUrl: `http://127.0.0.1:${(server.server.address() as AddressInfo).port}/v1/host`,
        timeoutMs: 2000,
        attempts: 2,
        retrySeconds: 1,
        concurrency: 4,
        stepTimeoutMs: 2000,
        stepAttempts: 2,
      },
      onError: (e) => sysErrors.push(e),
    });

    const tk = await inReview();
    const other = await inReview();
    const at = Date.now();
    expect((await approve(tk.id)).status).toBe(200);
    // the review itself waits for no plugin
    expect(Date.now() - at).toBeLessThan(1500);
    expect((await detail(tk.id)).status).toBe('approved');

    const rec = await until('the probe stored the event', async () => {
      const r = await su.query<{ data: { event: HostEvent } }>(
        `select data from module_records where module_id = $1 and ticket_id = $2 and entity_type = 'event'`,
        [PROBE, tk.id],
      );
      return r.rows[0];
    });
    expect(rec.data.event).toMatchObject({
      topic: 'ticket.code_approved',
      workspace_id: A.workspaceId,
      project_id: A.projectId,
      ticket_id: tk.id,
      round_no: 1,
      repos: [{ repo: 'demo-web', branch: 'fix/main/x', commit_sha: tk.head }],
      actor: { user_id: A.userId, module_id: null },
    });
    const d = await detail(tk.id);
    expect(d.plugin_cards).toMatchObject([
      {
        module_id: PROBE,
        title: `检查 ${d.no}`,
        body: 'demo-web 1',
        link: 'https://example.test/scan',
      },
    ]);
    expect(d.plugin_badges).toMatchObject([{ text: '检查通过', tone: 'success' }]);
    const bell = (await call('GET', `${ws()}/notifications`)).body as unknown as NotificationList;
    expect(bell.items.filter((n) => n.event_type === `ext:${PROBE}:scan`)).toMatchObject([
      { title: `${d.no} 检查通过`, ref_type: 'ticket', ref_id: tk.id, severity: 'normal' },
    ]);
    const held = await su.query(
      `select n.push, n.rule, w.payload->>'user_id' as who, w.run_after > now() as later
         from notifications n left join work_items w on w.kind = 'notify_digest' and w.status = 'queued'
        where n.event_type = $1`,
      [`ext:${PROBE}:scan`],
    );
    expect(held.rows).toEqual([{ push: false, rule: 'plugin', who: A.userId, later: true }]);

    // while the other plugin still hangs, tickets go on: reviews, and the next round after a send-back
    const back = await call('POST', `${ws()}/tickets/${other.id}/review`, {
      decision: 'reject',
      round_no: 1,
      delivery_digest: `digest-${other.id}`,
      review_rev: 0,
      comment: '还是反的',
    });
    expect(back.status).toBe(200);
    expect(await detail(other.id)).toMatchObject({ status: 'fixing', current_round: 2 });
    await until('the probe heard of the send-back', async () => {
      const r = await su.query<{ e: HostEvent }>(
        `select data->'event' as e from module_records where module_id = $1 and ticket_id = $2`,
        [PROBE, other.id],
      );
      return (
        r.rows[0]?.e.topic === 'ticket.reworked' && r.rows[0].e.reason_code === 'code_rejected'
      );
    });
    // two attempts, then no more
    const hung = () =>
      su.query<{ attempts: number; delivered_at: Date | null; live: number; err: string }>(
        `select o.attempts, o.delivered_at,
                (select count(*)::int from work_items w where w.singleton_key = 'outbox:' || o.id
                   and w.status in ('queued', 'leased')) as live,
                (select max(w.last_error) from work_items w where w.singleton_key = 'outbox:' || o.id) as err
           from outbox o where payload->>'module_id' = $1 and payload->'event'->>'ticket_id' = $2`,
        [HANG, tk.id],
      );
    await until('the hanging plugin was given up', async () => {
      const r = (await hung()).rows[0]!;
      return r.attempts === 2 && r.live === 0;
    });
    expect((await hung()).rows).toEqual([
      {
        attempts: 2,
        delivered_at: null,
        live: 0,
        err: expect.stringContaining('太久没有回应') as string,
      },
    ]);
    expect(sysErrors).toEqual([]);
    const unmatched = await withWorkspaceTx(
      db,
      { userId: A.userId, workspaceId: A.workspaceId },
      (tx) => findUnmatchedProbes(tx),
    );
    expect(unmatched).toEqual([]);
  }, 40_000);
});
