// Scenario test of intake (docs/06 §4; 07 P7): a ticket-source plugin in memory, the real collection
// loop in cc-sys. One run through: collected → skipped as the same hand-over → 原单有更新 → handed
// over again while open → handed over again after closing → several projects / entered and left →
// nobody found and the three ways out → a dead credential and a flaky platform → the report closed or
// withdrawn on the platform while the ticket is still open (M2k-1).
import { told } from '../../../fixtures/plugins/told.ts';
import type {
  CodeSourceConnector,
  CollectStatus,
  IdentityIssueRow,
  IntakeItem,
  RecentIntake,
  RequestView,
  TicketSourceConnector,
} from '@cloudcraft/core-protocol';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import pg from 'pg';
import { Type } from 'typebox';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { buildApp } from '../src/app.ts';
import { createDb, withWorkspaceTx, type Db } from '../src/db/client.ts';
import { projects } from '../src/db/schema/index.ts';
import { insertRow } from '../src/db/write.ts';
import { signAccessToken } from '../src/service/auth-crypto.ts';
import { DEFAULT_FIND_SETTINGS } from '../src/service/find-code-service.ts';
import { startSysLoop, type SysLoop } from '../src/sys.ts';
import { createTestDb, type TestDb } from './db.ts';
import { seedSpace, testAccounts, testSources, type Space } from './fixtures.ts';

const code: CodeSourceConnector = {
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
    p === 'package.json' ? JSON.stringify({ scripts: { build: 'vite build' } }) : null,
  listBranches: async () => [],
  branchHead: async () => null,
  gitAuth: () => ({ header: 'Authorization', value: 'Bearer x' }),
  openMergeRequest: () => Promise.reject(new Error('not used')),
  getMergeRequest: () => Promise.reject(new Error('not used')),
  mergeMergeRequest: () => Promise.reject(new Error('not used')),
  closeMergeRequest: () => Promise.resolve(),
  deleteBranch: () => Promise.resolve(),
  isAncestor: () => Promise.resolve(false),
};

/** the platform: reports carry tags; a condition { tag } matches the reports with that tag */
type Report = Omit<IntakeItem, 'matched'> & { tags: string[] };
const platform: {
  reports: Report[];
  fail: string | null;
  calls: number;
  /** a pull that has read the reports answers only once this resolves */
  answer: Promise<void> | null;
  /** where a report stands now when it is not open (M2k-1) */
  states: Map<string, 'recalled' | 'closed'>;
} = {
  reports: [],
  fail: null,
  calls: 0,
  answer: null,
  states: new Map(),
};
const source: TicketSourceConnector = {
  manifest: {
    id: 'connector-fake-src',
    name: 'Fake tickets',
    category: 'ticket_source',
    configSchema: {} as never,
    authSchema: {} as never,
    triggerSchema: Type.Object({ tag: Type.String({ minLength: 1 }) }),
  },
  verify: code.verify,
  listRemoteProjects: async () => [{ key: 'DEMO', name: 'Demo' }],
  queryText: (c) => `tag = ${String(c.tag)}`,
  collect: async (_c, _k, q) => {
    platform.calls += 1;
    if (platform.fail) throw new Error(platform.fail);
    const items = platform.reports
      .map(({ tags, ...r }) => ({
        ...structuredClone(r),
        matched: q.conditions
          .filter((c) => tags.includes(String(c.condition.tag)))
          .map((c) => c.id),
      }))
      .filter((i) => i.matched.length);
    await platform.answer;
    return { items: items.slice(0, q.limit), total: items.length };
  },
  states: async (_c, _k, ids) =>
    ids.flatMap((id) => {
      const state = platform.states.get(id);
      return state ? [{ external_id: id, state }] : [];
    }),
};

let n = 0;
function report(o: Partial<Report> & { tags: string[] }): Report {
  n += 1;
  return {
    external_id: `ext-${n}`,
    key: `DEMO-${n}`,
    url: `http://jira.test/browse/DEMO-${n}`,
    title: `Report ${n}`,
    delivery_key: `h-${n}`,
    entered_at: new Date().toISOString(),
    still_in_target: true,
    priority_raw: 'Highest',
    env_raw: null,
    fixers: [],
    testers: [],
    snapshot: {
      body: `body ${n}`,
      environment: null,
      affected_version: null,
      comments: [],
      attachments: [],
    },
    ...o,
  };
}

let t: TestDb;
let db: Db;
let su: pg.Client;
let A: Space;
let sys: SysLoop;
let server: ReturnType<typeof buildApp>;
let owner = '';
let src = '';
let project2 = '';
const { settings } = testAccounts();
const sources = testSources(
  new Map<string, CodeSourceConnector | TicketSourceConnector>([
    ['connector-fake', code],
    ['connector-fake-src', source],
  ]),
);

async function call(method: string, url: string, payload?: unknown) {
  const res = await server.inject({
    method: method as 'GET',
    url,
    payload: payload as object,
    headers: { authorization: `Bearer ${owner}` },
  });
  return { status: res.statusCode, body: res.json() as Record<string, unknown> };
}
const ws = () => `/v1/workspaces/${A.workspaceId}`;

async function status(): Promise<CollectStatus> {
  return ((await call('GET', `${ws()}/intake/sources`)).body.items as CollectStatus[]).find(
    (x) => x.connector_id === src,
  )!;
}

/**
 * Saving a rule pulls by itself: wait until that pull has ended and the next one is a while off. Else 立即采集
 * can land in it, and one more pull follows right after the one a test looks at.
 */
const settled = (connectorId: string) =>
  vi.waitFor(async () => {
    const items = (await call('GET', `${ws()}/intake/sources`)).body.items as CollectStatus[];
    const next = items.find((x) => x.connector_id === connectorId)?.next_run_at;
    expect(next && Date.parse(next) - Date.now()).toBeGreaterThan(5000);
  }, 10_000);

/** asks for a pull now and waits until it finished */
async function collect(): Promise<CollectStatus> {
  const before = (await status()).last_run?.started_at ?? '';
  await call('POST', `${ws()}/connectors/${src}/collect`);
  for (let i = 0; i < 200; i += 1) {
    const s = await status();
    if (s.last_run && s.last_run.started_at !== before && s.last_run.finished_at) return s;
    await new Promise((r) => setTimeout(r, 50));
  }
  throw new Error('collection did not run');
}
const recent = async () =>
  (await call('GET', `${ws()}/intake/recent`)).body.items as RecentIntake[];
const ticketsOf = async (externalId: string) =>
  (
    await su.query(
      `select id, project_id, status, close_reason, delivery_key, priority, title, created_by
       from tickets where external_id = $1 order by created_at`,
      [externalId],
    )
  ).rows as {
    id: string;
    project_id: string;
    status: string;
    close_reason: string | null;
    delivery_key: string;
    priority: string;
    title: string;
    created_by: string | null;
  }[];
const assignees = async (ticketId: string) =>
  (await su.query('select user_id, source from ticket_assignees where ticket_id = $1', [ticketId]))
    .rows as { user_id: string; source: string }[];
const issues = async () =>
  (await call('GET', `${ws()}/identity-issues`)).body.items as IdentityIssueRow[];

beforeAll(async () => {
  t = await createTestDb();
  db = createDb(t.appUrl, { max: 8 });
  su = new pg.Client({ connectionString: t.superUrl });
  await su.connect();
  A = await seedSpace(db, 'ik-a');
  server = buildApp({ db, runner: { leaseSeconds: 30, pollMs: 100 }, accounts: settings, sources });
  sys = startSysLoop(db, {
    stepIntervalMs: 50,
    reapIntervalMs: 60_000,
    streamIntervalMs: 50,
    collectIntervalMs: 50,
    // no AI here: with nothing left to spend, a report whose place is not known waits for a person at once
    find: { ...DEFAULT_FIND_SETTINGS, dailyTokens: 0 },
    sources,
    checker: createDb(t.checkerUrl, { max: 2 }),
  });
  owner = signAccessToken(settings, A.userId);

  // project 1 can be fixed in (a writable repo, a test environment); project 2 is not ready yet
  const conn = await call('POST', `${ws()}/connectors`, {
    plugin_id: 'connector-fake',
    name: 'GL',
    config: {},
    credential: { token: 'glpat-intake-0001' },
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
  project2 = await withWorkspaceTx(
    db,
    { userId: A.userId, workspaceId: A.workspaceId },
    async (tx, ctx) => (await insertRow(tx, ctx, projects, { name: 'second', slug: 'second' })).id,
  );
  const s = await call('POST', `${ws()}/connectors`, {
    plugin_id: 'connector-fake-src',
    name: 'Jira',
    config: {},
    credential: { token: 'jira-pat-intake-0001' },
  });
  src = s.body.id as string;
  // 这份测试看「等人补上再修」：没负责人先算给谁由 unattended.int.test.ts 测
  await su.query(`update projects set no_owner_policy = 'wait'`);
});
afterAll(async () => {
  await sys?.stop();
  await server?.close();
  await su?.end();
  await db?.close();
  await t?.drop();
});

describe('intake (06 §4)', () => {
  it('collects, dedups, finds people and settles who is missing', async () => {
    // the owner is lin on the platform
    const bound = await call('POST', `${ws()}/identities`, {
      user_id: A.userId,
      connector_id: src,
      external_id: 'u-lin',
      external_display: 'Lin',
    });
    expect(bound.status).toBe(200);

    // a wrong condition is refused; preview creates nothing
    expect(
      (
        await call('PUT', `${ws()}/connectors/${src}/triggers`, {
          project_id: A.projectId,
          condition: {},
        })
      ).body.code,
    ).toBe('trigger.condition_invalid');
    // a project that is not this workspace's is not collected into
    expect(
      (
        await call('PUT', `${ws()}/connectors/${src}/triggers`, {
          project_id: crypto.randomUUID(),
          condition: { tag: 'a' },
        })
      ).body.code,
    ).toBe('project.not_found');
    const old = report({ tags: ['a'], entered_at: new Date(Date.now() - 3600_000).toISOString() });
    platform.reports.push(old);
    const pv = await call('POST', `${ws()}/connectors/${src}/triggers/preview`, {
      condition: { tag: 'a' },
    });
    expect(pv.body).toMatchObject({ total: 1, query_text: 'tag = a' });
    expect(
      (
        await su.query('select count(*)::int as n from tickets where source_type = $1', [
          'connector',
        ])
      ).rows[0].n,
    ).toBe(0);

    const saved = await call('PUT', `${ws()}/connectors/${src}/triggers`, {
      project_id: A.projectId,
      condition: { tag: 'a' },
      retry_count: 1,
      priority_mapping: { default: 'P2', values: { Highest: 'P0' } },
    });
    expect(saved.status).toBe(200);
    await settled(src);

    const mine = report({
      tags: ['a'],
      snapshot: {
        body: 'mine',
        reporter: 'Wang',
        environment: null,
        affected_version: null,
        comments: [],
        attachments: [],
      },
      fixers: [{ external_id: 'u-lin', display: 'Lin' }],
      testers: [{ external_id: 'u-lin', display: 'Lin' }],
    });
    const ghost = report({
      tags: ['a'],
      fixers: [{ external_id: 'u-ghost', display: 'Ghost' }],
      priority_raw: 'Low',
    });
    platform.reports.push(mine, ghost);
    let s = await collect();
    expect(s.last_run).toMatchObject({ ok: true, created: 2 });

    // reports from before the trigger was saved are never taken in
    expect(await ticketsOf(old.external_id)).toHaveLength(0);
    const [tMine] = await ticketsOf(mine.external_id);
    expect(tMine).toMatchObject({ status: 'fixing', priority: 'P0', created_by: A.userId });
    expect(await assignees(tMine!.id)).toEqual([{ user_id: A.userId, source: 'auto' }]);
    const note = await su.query(
      `select title from notifications where user_id = $1 and event_type = 'ticket_assigned' and ref_id = $2`,
      [A.userId, tMine!.id],
    );
    expect(note.rows[0].title).toContain(mine.key);
    const [tGhost] = await ticketsOf(ghost.external_id);
    expect(tGhost).toMatchObject({ priority: 'P2', created_by: null });
    expect(await assignees(tGhost!.id)).toEqual([]);
    // the list names who reported it on the platform, not the fixer found; unknown stays empty
    const listed = (await call('GET', `${ws()}/tickets`)).body.items as {
      id: string;
      reporter_name: string | null;
    }[];
    expect(listed.find((x) => x.id === tMine!.id)?.reporter_name).toBe('Wang');
    expect(listed.find((x) => x.id === tGhost!.id)?.reporter_name).toBeNull();
    const r1 = await recent();
    expect(r1.find((x) => x.key === mine.key)).toMatchObject({
      result: 'created',
      missing_people: false,
    });
    expect(r1.find((x) => x.key === ghost.key)).toMatchObject({
      result: 'created',
      missing_people: true,
    });
    const open = (await issues()).find((i) => i.ticket_id === tGhost!.id)!;
    expect(open).toMatchObject({ external_id: 'u-ghost', status: 'open' });

    // the same hand-over again: skipped, nothing new
    s = await collect();
    expect(s.last_run?.created).toBe(0);
    expect(await ticketsOf(mine.external_id)).toHaveLength(1);
    expect((await recent()).filter((x) => x.key === mine.key).map((x) => x.result)).toContain(
      'duplicate',
    );

    // 原单有更新: the same ticket, the new report
    mine.snapshot.body = 'body changed';
    await collect();
    expect((await recent())[0]).toMatchObject({ key: mine.key, result: 'updated' });
    expect(
      (await su.query('select body from tickets where id = $1', [tMine!.id])).rows[0].body,
    ).toBe('body changed');

    // handed over again while still open: the same ticket goes on, with the new delivery key
    mine.delivery_key = 'h-again';
    await collect();
    expect((await recent()).find((x) => x.key === mine.key)).toMatchObject({
      result: 'reentered',
      ticket_id: tMine!.id,
    });
    expect((await ticketsOf(mine.external_id)).map((x) => x.delivery_key)).toEqual(['h-again']);

    // handed over again after the ticket closed: a new ticket
    await su.query(`update tickets set status = 'done' where id = $1`, [tMine!.id]);
    mine.delivery_key = 'h-third';
    await collect();
    expect(await ticketsOf(mine.external_id)).toHaveLength(2);
    // 「第 2 次交给 AI」: the new ticket knows the earlier one, and which trigger took it in
    const again = await su.query(
      `select reopen_seq, trigger_id from tickets where external_id = $1 order by created_at`,
      [mine.external_id],
    );
    expect(again.rows.map((r) => r.reopen_seq)).toEqual([0, 1]);
    expect(again.rows[1].trigger_id).toBe(saved.body.id);

    // way out ①: binding ghost settles the issue; ghost's member becomes the fixer and is told
    const resolved = await call('POST', `${ws()}/identity-issues/${open.id}/resolve`, {
      action: 'bind',
      user_id: A.userId,
    });
    expect(resolved.body).toMatchObject({ status: 'resolved', resolution: 'identity' });
    expect(await assignees(tGhost!.id)).toEqual([{ user_id: A.userId, source: 'auto' }]);
    expect(
      (await su.query(`select count(*)::int as n from identities where external_id = 'u-ghost'`))
        .rows[0].n,
    ).toBe(1);

    // nobody named: way out ② (this ticket only) leaves identities alone
    const nobody = report({ tags: ['a'] });
    const nobody2 = report({ tags: ['a'] });
    platform.reports.push(nobody, nobody2);
    await collect();
    const [tNobody] = await ticketsOf(nobody.external_id);
    const [tNobody2] = await ticketsOf(nobody2.external_id);
    const i1 = (await issues()).find((i) => i.ticket_id === tNobody!.id)!;
    expect(i1.external_id).toBeNull();
    expect(
      (
        await call('POST', `${ws()}/identity-issues/${i1.id}/resolve`, {
          action: 'bind',
          user_id: A.userId,
        })
      ).body.code,
    ).toBe('identity_issue.nobody_to_bind');
    await call('POST', `${ws()}/identity-issues/${i1.id}/resolve`, {
      action: 'temp_override',
      user_id: A.userId,
    });
    expect(await assignees(tNobody!.id)).toEqual([{ user_id: A.userId, source: 'temp_override' }]);

    // way out ③: give the ticket back — its round stops, the ticket closes as cancelled
    const i2 = (await issues()).find((i) => i.ticket_id === tNobody2!.id)!;
    const cancelled = await call('POST', `${ws()}/identity-issues/${i2.id}/resolve`, {
      action: 'cancel',
    });
    expect(cancelled.body).toMatchObject({ status: 'cancelled', resolution: 'cancelled' });
    expect((await ticketsOf(nobody2.external_id))[0]).toMatchObject({
      status: 'done',
      close_reason: 'cancelled',
    });
    expect(
      (await su.query(`select status from rounds where ticket_id = $1`, [tNobody2!.id])).rows[0]
        .status,
    ).toBe('stopped');
    // every fixer added on the way left its own record (the leak probe finds an event for each row;
    // the raw ticket update above is this test's own and is left out)
    const leaks = await su.query(
      `select p.table_name from audit_probe p
        where p.table_name = 'ticket_assignees'
          and not exists (select 1 from events e where e.entity_id = p.row_id and e.txid = p.txid)`,
    );
    expect(leaks.rows).toEqual([]);
  });

  it('keeps what no single project takes as a request, and makes its ticket once a person says where', async () => {
    await call('PUT', `${ws()}/connectors/${src}/triggers`, {
      project_id: project2,
      condition: { tag: 'b' },
      retry_count: 1,
    });
    await settled(src);
    const both = report({ tags: ['a', 'b'] });
    const gone = report({ tags: ['a'], still_in_target: false });
    platform.reports.push(both, gone);
    await collect();
    expect(await ticketsOf(both.external_id)).toHaveLength(0);
    expect(await ticketsOf(gone.external_id)).toHaveLength(0);
    const waiting = async () =>
      (await call('GET', `${ws()}/requests?status=waiting`)).body.items as RequestView[];
    await vi.waitFor(async () => expect(await waiting()).toHaveLength(2), 5000);
    const list = await waiting();
    const multi = list.find((x) => x.source?.key === both.key)!;
    expect(multi).toMatchObject({ origin: 'collect', reason: 'quota', ticket: null });
    expect(multi.candidate_project_ids.sort()).toEqual([A.projectId, project2].sort());
    const left = list.find((x) => x.source?.key === gone.key)!;
    expect(left.reason).toBe('skipped_transient');

    // collected again: still one row each
    await collect();
    expect((await waiting()).map((x) => x.id).sort()).toEqual(list.map((x) => x.id).sort());

    const answer = (r: RequestView, place: string) =>
      call('POST', `${ws()}/requests/${r.id}/answer`, { place, rev: r.rev });
    expect((await answer(multi, crypto.randomUUID())).body.code).toBe('request.place_unavailable');
    // project 2 has no repository yet, so round 1 waits for it
    const answered = await answer(multi, project2);
    const [tb] = await ticketsOf(both.external_id);
    expect(answered.body).toMatchObject({
      status: 'ticketed',
      place: { project_id: project2, by: 'person' },
      ticket: { id: tb!.id },
    });
    expect(tb).toMatchObject({ project_id: project2, status: 'pending' });
    expect(
      (await su.query(`select status, queue_reason from rounds where ticket_id = $1`, [tb!.id]))
        .rows[0],
    ).toEqual({ status: 'queued', queue_reason: 'waiting_onboard' });
    // 最近收单 says what became of it; the one nobody answered still waits
    const seen = await recent();
    expect(seen.filter((x) => x.external_id === both.external_id && x.request_id)).toContainEqual(
      expect.objectContaining({ result: 'created', ticket_id: tb!.id, project_id: project2 }),
    );
    expect(seen.filter((x) => x.external_id === gone.external_id && x.request_id)).toContainEqual(
      expect.objectContaining({ result: 'waiting', ticket_id: null, project_id: null }),
    );
    expect((await answer(multi, A.projectId)).body.code).toBe('request.already_ticketed');

    // 不修了; and collected again neither is anything new
    expect((await call('DELETE', `${ws()}/requests/${left.id}?rev=${left.rev}`)).status).toBe(200);
    await collect();
    expect(await ticketsOf(both.external_id)).toHaveLength(1);
    expect(await waiting()).toEqual([]);
  });

  it.each([
    ['being fixed', 'fixing', 'fixing'],
    ['handed in', 'delivered', 'in_review'],
  ])(
    '「不是这里」 of a collected ticket %s: a new one takes its number and its report, collected again it is not made twice',
    async (_name, round, status) => {
      const r = report({ tags: ['a'] });
      platform.reports.push(r);
      await collect();
      const [old] = await ticketsOf(r.external_id);
      await su.query(`update rounds set status = $2 where ticket_id = $1`, [old!.id, round]);
      await su.query(`update tickets set status = $2 where id = $1`, [old!.id, status]);
      const of = async (ticketId: string) =>
        (await call('GET', `${ws()}/requests?ticket_id=${ticketId}`)).body.items as RequestView[];
      const [req] = await of(old!.id as string);
      const moved = await call('POST', `${ws()}/requests/${req!.id}/not-here`, {
        place: project2,
        rev: req!.rev,
      });
      expect(moved.body).toMatchObject({
        status: 'ticketed',
        place: { project_id: project2, by: 'person' },
        ticket: { no: req!.ticket!.no },
      });
      const now = await ticketsOf(r.external_id);
      expect(now).toHaveLength(1);
      expect(now[0]).toMatchObject({ project_id: project2 });
      expect(now[0]!.id).not.toBe(old!.id);
      const rounds = await su.query(
        `select id, status, round_no from rounds where ticket_id = $1`,
        [now[0]!.id],
      );
      expect(rounds.rows).toMatchObject([{ status: 'queued', round_no: 1 }]);
      const page = await call('GET', `${ws()}/tickets/${now[0]!.id as string}`);
      expect(JSON.stringify(page.body)).not.toContain(old!.id);
      // the same hand-over again, twice
      await collect();
      await collect();
      expect((await ticketsOf(r.external_id)).map((x) => x.id)).toEqual([now[0]!.id]);
      expect(await of(old!.id as string)).toEqual([]);
    },
  );

  it('a rule that names no project: its reports wait while there are several, one that names a project goes first', async () => {
    const saved = await call('PUT', `${ws()}/connectors/${src}/triggers`, {
      project_id: null,
      condition: { tag: 'any' },
      retry_count: 0,
    });
    expect(saved.body).toMatchObject({ project_id: null });
    await settled(src);
    const lost = report({ tags: ['any'] });
    const known = report({ tags: ['any', 'a'] });
    platform.reports.push(lost, known);
    await collect();
    expect((await ticketsOf(known.external_id))[0]).toMatchObject({ project_id: A.projectId });
    // one project has a repository, so it is the only place there is
    const [t1] = await ticketsOf(lost.external_id);
    expect(t1).toMatchObject({ project_id: A.projectId });
    expect(
      (await su.query(`select place from ticket_requests where ticket_id = $1`, [t1!.id])).rows,
    ).toEqual([{ place: { project_id: A.projectId, by: 'only', sure: true } }]);

    // a second place: nobody knows which one any more
    await su.query(
      `insert into repo_targets (workspace_id, project_id, repo_id, probe_state, auto_detected_meta)
       select workspace_id, $1, repo_id, probe_state, auto_detected_meta from repo_targets where project_id = $2 limit 1`,
      [project2, A.projectId],
    );
    const unsure = report({ tags: ['any'] });
    platform.reports.push(unsure);
    await collect();
    await collect();
    expect(await ticketsOf(unsure.external_id)).toEqual([]);
    const rows = await vi.waitFor(async () => {
      const found = (
        (await call('GET', `${ws()}/requests?status=waiting`)).body.items as RequestView[]
      ).filter((x) => x.source?.key === unsure.key);
      expect(found).toMatchObject([{ reason: 'quota', candidate_project_ids: [] }]);
      return found;
    }, 5000);

    // nobody was named to fix it: once a person says where, the project picks someone and starts at once
    await su.query(`update projects set no_owner_policy = 'auto' where id = $1`, [A.projectId]);
    const said = await call('POST', `${ws()}/requests/${rows[0]!.id}/answer`, {
      place: A.projectId,
      rev: rows[0]!.rev,
    });
    expect(said.body).toMatchObject({ status: 'ticketed' });
    const [t2] = await ticketsOf(unsure.external_id);
    expect(t2).toMatchObject({ project_id: A.projectId, status: 'fixing' });
    expect(
      (await su.query(`select source from ticket_assignees where ticket_id = $1`, [t2!.id])).rows,
    ).toEqual([{ source: 'likely' }]);
    await su.query(`update projects set no_owner_policy = 'wait' where id = $1`, [A.projectId]);
    await su.query(`delete from repo_targets where project_id = $1`, [project2]);
  });

  it('stops retrying a dead credential, retries a flaky platform, and catches up afterwards', async () => {
    platform.fail = '401 token expired';
    let calls = platform.calls;
    let s = await collect();
    expect(s.last_run).toMatchObject({ ok: false, attempts: 1, error: '401 token expired' });
    expect(s.auth_failed).toBe(true);
    expect(platform.calls - calls).toBe(1);
    // whoever manages connectors is told once per streak, through do-not-disturb (06 §3.7 D10)
    const authNotices = async () =>
      (
        await su.query(
          `select user_id, severity, push from notifications where event_type = 'collect_auth_failed'`,
        )
      ).rows;
    expect(await authNotices()).toEqual([{ user_id: A.userId, severity: 'critical', push: true }]);
    await collect();
    expect(await authNotices()).toHaveLength(1);

    platform.fail = '500 boom';
    calls = platform.calls;
    const noticesBefore = (await su.query('select count(*)::int as n from notifications')).rows[0]
      .n;
    s = await collect();
    // retry_count 1 on both triggers (the pull retries as often as the most patient one): two attempts
    expect(s.last_run).toMatchObject({ ok: false, attempts: 2 });
    expect(s.auth_failed).toBe(false);
    expect(platform.calls - calls).toBe(2);
    // retries inside a run, and a run that failed for another reason, write no notice
    expect((await su.query('select count(*)::int as n from notifications')).rows[0].n).toBe(
      noticesBefore,
    );

    // what came in meanwhile is collected once it works again
    const meanwhile = report({ tags: ['a'] });
    platform.reports.push(meanwhile);
    platform.fail = null;
    s = await collect();
    expect(s.last_run?.ok).toBe(true);
    expect(s.stale).toBe(false);
    expect(await ticketsOf(meanwhile.external_id)).toHaveLength(1);
  });

  it('asked for a pull while one is running: pulls once more right after it, then at the usual interval', async () => {
    await collect();
    let answer = () => {};
    platform.answer = new Promise((r) => (answer = r));
    const calls = platform.calls;
    const ask = () => call('POST', `${ws()}/connectors/${src}/collect`);
    await ask();
    await vi.waitFor(() => expect(platform.calls).toBe(calls + 1), 5000);

    // the running pull has read the platform already: this one is not in what it brings
    const late = report({ tags: ['a'] });
    platform.reports.push(late);
    expect((await ask()).status).toBe(200);
    expect((await ask()).status).toBe(200);
    platform.answer = null;
    answer();

    await vi.waitFor(async () => expect(await ticketsOf(late.external_id)).toHaveLength(1), 5000);
    // one more, however often it was asked for
    await vi.waitFor(async () => {
      const next = (await status()).next_run_at;
      expect(next && Date.parse(next) - Date.now()).toBeGreaterThan(30_000);
    }, 5000);
    expect(platform.calls).toBe(calls + 2);
  });

  it('warns when the report is closed or withdrawn, locks releases, lets a fixer decide (M2k-1)', async () => {
    const r = report({ tags: ['a'], fixers: [{ external_id: 'u-lin', display: 'Lin' }] });
    platform.reports.push(r);
    await collect();
    const [tk] = await ticketsOf(r.external_id);
    expect(tk).toMatchObject({ project_id: A.projectId });
    const detail = async () =>
      (await call('GET', `${ws()}/tickets/${tk!.id}`)).body.source_recall as Record<
        string,
        unknown
      > | null;
    const told = async () =>
      (
        await su.query(
          `select title from notifications where event_type = 'source_recalled' and ref_id = $1
           and user_id = $2 order by created_at`,
          [tk!.id, A.userId],
        )
      ).rows.map((x: { title: string }) => x.title);
    expect(await detail()).toBeNull();

    // closed on the platform: the next collection warns once and tells the fixer
    platform.states.set(r.external_id, 'closed');
    await collect();
    expect(await detail()).toMatchObject({ kind: 'closed', kept_at: null, platform: 'Jira' });
    expect(await told()).toEqual([`Jira 原单 ${r.key} 被关闭了：${r.title}`]);
    await collect();
    expect(await told()).toHaveLength(1);
    // the Bot is not stopped: the ticket stays where it was
    expect((await ticketsOf(r.external_id))[0]!.status).not.toBe('done');

    // 仍然继续修: the warning folds (a second click changes nothing)
    const keep = await call('POST', `${ws()}/tickets/${tk!.id}/source-recall`, {
      decision: 'keep',
    });
    expect(keep.status).toBe(200);
    expect(keep.body.source_recall).toMatchObject({
      kind: 'closed',
      kept_by_name: expect.any(String),
    });
    expect(
      (await call('POST', `${ws()}/tickets/${tk!.id}/source-recall`, { decision: 'keep' })).status,
    ).toBe(200);

    // open again on the platform: nothing left to decide
    platform.states.delete(r.external_id);
    await collect();
    expect(await detail()).toBeNull();
    expect(
      (await call('POST', `${ws()}/tickets/${tk!.id}/source-recall`, { decision: 'keep' })).body
        .code,
    ).toBe('ticket.source_recall_none');

    // withdrawn this time: warned afresh, and 取消这张单 closes the ticket
    platform.states.set(r.external_id, 'recalled');
    await collect();
    expect(await detail()).toMatchObject({ kind: 'recalled', kept_at: null });
    expect(await told()).toHaveLength(2);
    expect((await told())[1]).toContain('被撤回了');
    const cancel = await call('POST', `${ws()}/tickets/${tk!.id}/source-recall`, {
      decision: 'cancel',
    });
    expect(cancel.status).toBe(200);
    expect((await ticketsOf(r.external_id))[0]).toMatchObject({
      status: 'done',
      close_reason: 'cancelled',
    });
    // a closed ticket is no longer asked about
    platform.states.clear();
    await collect();
    expect(await detail()).toMatchObject({ kind: 'recalled' });
  });

  it('两张原单合到一张上：再推送只更新自己那条，撤回一张照常修，都撤回了才提醒（§16.22 第 35～37 条）', async () => {
    const fixers = [{ external_id: 'u-lin', display: 'Lin' }];
    const [a, b] = [report({ tags: ['a'], fixers }), report({ tags: ['a'], fixers })];
    platform.reports.push(a, b);
    await collect();
    const [first] = await ticketsOf(a.external_id);
    const [second] = await ticketsOf(b.external_id);
    const { rev } = (await call('GET', `${ws()}/tickets/${second!.id}`)).body;
    const merged = await call('POST', `${ws()}/tickets/${second!.id}/merge`, {
      into: first!.id,
      rev,
    });
    expect(merged.status).toBe(200);
    const reports = async () =>
      (
        await su.query(
          `select external_id, status, item->'snapshot'->>'body' as body, same->>'recalled_at' as recalled
             from ticket_requests where external_id = any($1) and deleted_at is null order by external_id`,
          [[a.external_id, b.external_id]],
        )
      ).rows as { external_id: string; status: string; body: string; recalled: string | null }[];
    const open = async () =>
      (
        await su.query(
          `select id from tickets where deleted_at is null and external_id = any($1)`,
          [[a.external_id, b.external_id]],
        )
      ).rows;
    expect((await reports()).map((x) => x.status).sort()).toEqual(['joined', 'ticketed']);

    // the same report again, its words changed since: no other ticket, and only its own request changes
    b.snapshot = { ...b.snapshot, body: 'it also happens on a phone' };
    await collect();
    expect(await open()).toEqual([{ id: first!.id }]);
    expect((await reports()).map((x) => x.body).sort()).toEqual(
      [a.snapshot.body, 'it also happens on a phone'].sort(),
    );

    const recall = async () =>
      (await call('GET', `${ws()}/tickets/${first!.id}`)).body.source_recall;
    const told = async () =>
      (
        await su.query(
          `select 1 from notifications where event_type = 'source_recalled' and ref_id = $1`,
          [first!.id],
        )
      ).rowCount;
    // the one whose words the ticket has is withdrawn; the other still waits for the fix
    platform.states.set(a.external_id, 'recalled');
    await collect();
    expect((await reports()).filter((x) => x.recalled).map((x) => x.external_id)).toEqual([
      a.external_id,
    ]);
    expect(await recall()).toBeNull();
    expect(await told()).toBe(0);
    platform.states.set(b.external_id, 'recalled');
    await collect();
    expect(await recall()).toMatchObject({ kind: 'recalled' });
    expect(await told()).toBe(1);
    platform.states.clear();
  });

  it('keeps another workspace out', async () => {
    const B = await seedSpace(db, 'ik-b');
    const other = signAccessToken(settings, B.userId);
    const res = await server.inject({
      method: 'GET',
      url: `${ws()}/intake/recent`,
      headers: { authorization: `Bearer ${other}` },
    });
    // not a member: the workspace does not exist for them
    expect(res.statusCode).toBe(404);
    const mineFromB = await server.inject({
      method: 'GET',
      url: `/v1/workspaces/${B.workspaceId}/identity-issues`,
      headers: { authorization: `Bearer ${other}` },
    });
    expect(mineFromB.json().items).toEqual([]);
  });
});

// A connector type a plugin declares in its manifest (06 §12.7 第 6 条, M2w-3): a workspace's own
// plugin, registered by the address of its service, brings a kind of ticket source people connect in
// 「设置 → 连接器」 as many times as they like; its calls go to the plugin's service with a credential
// signed for the plugin and the workspace, the connection's settings in `_meta`.
describe('a plugin declaring a connector type (M2w-3)', () => {
  const TYPE = 'helpdesk';
  const manifest = told({
    id: TYPE,
    name: '服务台',
    version: '1.0.0',
    contributes: {
      connectors: [
        {
          id: TYPE,
          category: 'ticket_source',
          configSchema: { type: 'object', properties: { base_url: { type: 'string' } } },
          authSchema: {
            type: 'object',
            properties: { token: { type: 'string' } },
            required: ['token'],
          },
          triggerSchema: {
            type: 'object',
            properties: { queue: { type: 'string', minLength: 1 } },
            required: ['queue'],
          },
        },
      ],
    },
  });
  const slots = ['verify', 'list_projects', 'query_text', 'pull'];
  const tools = slots.map((x) => ({
    name: `${TYPE}__${x}`,
    description: x,
    inputSchema: { type: 'object' },
    _meta: { 'cloudcraft/slot': `tickets.${x}@1`, 'cloudcraft/connector': TYPE },
  }));
  const seen: { bearer: string; name: string; connection: Record<string, unknown> }[] = [];
  let svc: http.Server;
  let url = '';
  let pending: Report[] = [];
  const answer = (name: string, args: Record<string, unknown>): Record<string, unknown> => {
    const slot = name.split('__')[1];
    if (slot === 'verify')
      return {
        ok: true,
        latency_ms: 1,
        identity: 'bot',
        scopes: [],
        has_merge_perm: null,
        visible_repo_count: null,
      };
    if (slot === 'list_projects') return { items: [{ key: 'HD', name: 'Helpdesk' }] };
    if (slot === 'query_text')
      return { text: `queue = ${String((args.condition as { queue: string }).queue)}` };
    const conds = args.conditions as { id: string; condition: { queue: string } }[];
    const items = pending.flatMap(({ tags, ...r }) => {
      const matched = conds.filter((c) => tags.includes(c.condition.queue)).map((c) => c.id);
      return matched.length ? [{ ...structuredClone(r), matched }] : [];
    });
    return { items, total: items.length };
  };
  const claims = (bearer: string) =>
    JSON.parse(Buffer.from(bearer.split('.')[1] ?? '', 'base64url').toString() || '{}') as Record<
      string,
      unknown
    >;
  const make = async (name: string) =>
    call('POST', `${ws()}/connectors`, {
      plugin_id: TYPE,
      name,
      config: { base_url: `http://${name}.test` },
      credential: { token: `${name}-token` },
    });
  /** 立即采集, or (`due`) the pull already queued made due, as its time comes */
  async function pull(connectorId: string, due = false) {
    const st = async () =>
      ((await call('GET', `${ws()}/intake/sources`)).body.items as CollectStatus[]).find(
        (x) => x.connector_id === connectorId,
      )!;
    const before = (await st()).last_run?.started_at ?? '';
    if (due)
      await su.query(
        "update work_items set run_after = now() where kind = 'intake_collect' and status = 'queued' and payload->>'connector_id' = $1",
        [connectorId],
      );
    else await call('POST', `${ws()}/connectors/${connectorId}/collect`);
    for (let i = 0; i < 200; i += 1) {
      const s = await st();
      if (s.last_run && s.last_run.started_at !== before && s.last_run.finished_at) return s;
      await new Promise((r) => setTimeout(r, 50));
    }
    throw new Error('collection did not run');
  }

  beforeAll(async () => {
    svc = http.createServer((req, res) => {
      let body = '';
      req.on('data', (c: Buffer) => (body += c.toString()));
      req.on('end', () => {
        const m = JSON.parse(body) as {
          id?: number;
          method: string;
          params?: {
            name?: string;
            uri?: string;
            arguments?: Record<string, unknown>;
            _meta?: unknown;
          };
        };
        if (m.id === undefined) return void res.writeHead(202).end();
        const p = m.params ?? {};
        const bearer = /^Bearer (.+)$/.exec(req.headers.authorization ?? '')?.[1] ?? '';
        let result: unknown;
        if (m.method === 'initialize')
          result = {
            protocolVersion: '2025-06-18',
            capabilities: {},
            serverInfo: { name: 'hd', version: '1' },
          };
        else if (m.method === 'tools/list') result = { tools };
        else if (m.method === 'resources/read')
          result =
            p.uri === 'cloudcraft://manifest'
              ? { contents: [{ uri: p.uri, text: JSON.stringify(manifest) }] }
              : { contents: [] };
        else {
          const meta = (p._meta ?? {}) as Record<string, Record<string, unknown>>;
          seen.push({
            bearer,
            name: p.name ?? '',
            connection: meta['cloudcraft/connection'] ?? {},
          });
          const out = answer(p.name ?? '', p.arguments ?? {});
          result = {
            content: [{ type: 'text', text: JSON.stringify(out) }],
            structuredContent: out,
          };
        }
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ jsonrpc: '2.0', id: m.id, result }));
      });
    });
    await new Promise<void>((r) => svc.listen(0, '127.0.0.1', r));
    url = `http://127.0.0.1:${(svc.address() as AddressInfo).port}/mcp`;
  });
  afterAll(async () => {
    await new Promise((r) => svc?.close(r));
  });

  it('is connected twice, collects through the service, and goes away with the plugin', async () => {
    // before the plugin is there, the workspace has no such kind of connector
    const types = async () =>
      ((await call('GET', `${ws()}/plugins`)).body.items as { id: string }[]).map((x) => x.id);
    expect(await types()).not.toContain(TYPE);
    expect((await make('one')).body.code).toBe('connector.plugin_not_installed');

    const saved = await call('POST', `${ws()}/own-plugins/mcp`, {
      url,
      who: 'shared',
      how: 'token',
      token: 'hd-key',
      name: '服务台',
      look: 'service',
      place: 'both',
    });
    expect([saved.status, saved.body.id]).toEqual([201, TYPE]);
    expect(await types()).toContain(TYPE);

    // two connections of the one type, each with its own settings and credential
    const one = await make('one');
    const two = await make('two');
    expect([one.status, two.status]).toEqual([201, 201]);
    const verifies = seen.filter((x) => x.name === `${TYPE}__verify`);
    expect(verifies.map((x) => x.connection.credential)).toEqual([
      { token: 'one-token' },
      { token: 'two-token' },
    ]);
    // each call carries a credential signed for this workspace and plugin, never the shared key
    for (const v of verifies) {
      expect(v.bearer).not.toBe('hd-key');
      expect(claims(v.bearer)).toMatchObject({ ws: A.workspaceId, plugin: TYPE });
    }

    const id = one.body.id as string;
    expect(
      (
        await call('PUT', `${ws()}/connectors/${id}/triggers`, {
          project_id: A.projectId,
          condition: {},
        })
      ).body.code,
    ).toBe('trigger.condition_invalid');
    const preview = await call('POST', `${ws()}/connectors/${id}/triggers/preview`, {
      condition: { queue: 'web' },
    });
    expect(preview.body).toMatchObject({ total: 0, query_text: 'queue = web' });
    const trig = await call('PUT', `${ws()}/connectors/${id}/triggers`, {
      project_id: A.projectId,
      condition: { queue: 'web' },
    });
    expect(trig.status).toBe(200);
    await settled(id);
    const r = report({ tags: ['web'] });
    pending = [r];
    expect((await pull(id)).last_run).toMatchObject({ ok: true, created: 1 });
    expect(await ticketsOf(r.external_id)).toHaveLength(1);
    const pulls = seen.filter((x) => x.name === `${TYPE}__pull`);
    expect(pulls.at(-1)!.connection).toMatchObject({
      config: { base_url: 'http://one.test' },
      credential: { token: 'one-token' },
    });

    // its plugin gone from under the connection anyway (the deployment's market no longer lists it):
    // the pull is a failed run and the next one stays queued, nothing holds the queue; back, it pulls
    const status = (v: string) =>
      su.query('update workspace_modules set status = $1 where module_id = $2', [v, TYPE]);
    await status('disabled');
    expect((await pull(id, true)).last_run).toMatchObject({ ok: false, created: 0 });
    const queued = await su.query(
      "select status from work_items where kind = 'intake_collect' and payload->>'connector_id' = $1 and status in ('queued', 'leased')",
      [id],
    );
    expect(queued.rows).toEqual([{ status: 'queued' }]);
    await status('enabled');
    expect((await pull(id)).last_run).toMatchObject({ ok: true });

    // a plugin is not turned off under connections in use: they are removed first, then its kind of
    // connector is gone and nothing reaches its service
    const off = () => call('PUT', `${ws()}/modules/${TYPE}/state`, { state: 'disabled' });
    expect((await off()).body.code).toBe('module.in_use');
    for (const c of [one, two])
      expect((await call('DELETE', `${ws()}/connectors/${c.body.id as string}`)).status).toBe(200);
    expect((await off()).status).toBe(200);
    expect(await types()).not.toContain(TYPE);
    const before = seen.length;
    expect((await make('three')).body.code).toBe('module.disabled');
    expect(seen.length).toBe(before);
  });
});
