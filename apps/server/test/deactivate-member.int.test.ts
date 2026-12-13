// Deactivating a member with a successor (docs/06 §2.3 「防自锁与停用交接」, 07 P10b-3): in one
// transaction the successor takes over the unfinished tickets, retests, departments led and release
// settings naming the member; the membership is disabled, sessions and personal executors revoked and
// the open WebSocket closed with 4003. Nobody deactivates themselves, someone holding more than they
// do, or the last owner.
import crypto from 'node:crypto';
import type { AddressInfo } from 'node:net';
import { eq } from 'drizzle-orm';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.ts';
import { createDb, withWorkspaceTx, type Db } from '../src/db/client.ts';
import { roleBindings, roles, users, workspaceMembers } from '../src/db/schema/index.ts';
import { findUnmatchedProbes, insertRow } from '../src/db/write.ts';
import { PLAN_SCHEMA_VERSION } from '../src/orchestrator/advance.ts';
import { hashPassword, signAccessToken } from '../src/service/auth-crypto.ts';
import { startSysLoop, type SysLoop } from '../src/sys.ts';
import { createTestDb, type TestDb } from './db.ts';
import { seedSpace, testAccounts, testSources, type Space } from './fixtures.ts';

let t: TestDb;
let db: Db;
let su: pg.Client;
let sys: SysLoop;
let A: Space;
let base: string;
let close: () => Promise<void>;
const { settings } = testAccounts();
type Who = 'admin' | 'leaver' | 'successor' | 'root';
const id: Record<Who | 'owner', string> = {
  owner: '',
  admin: '',
  leaver: '',
  successor: '',
  root: '',
};
const tok = (w: Who | 'owner') => signAccessToken(settings, id[w]);
const uuid = () => crypto.randomUUID();
/** seeded rows */
const s = {
  fixing: uuid(),
  shared: uuid(),
  done: uuid(),
  retest: uuid(),
  planned: uuid(),
  record: uuid(),
  oldRecord: uuid(),
  flow: uuid(),
  gated: uuid(),
  gateFlow: uuid(),
  reported: uuid(),
  template: uuid(),
  version: uuid(),
  unit: uuid(),
  config: uuid(),
  personal: uuid(),
  team: uuid(),
};

beforeAll(async () => {
  t = await createTestDb();
  db = createDb(t.appUrl, { max: 8 });
  su = new pg.Client({ connectionString: t.superUrl });
  await su.connect();
  A = await seedSpace(db, 'leave-a');
  id.owner = A.userId;
  const app = buildApp({
    db,
    runner: { leaseSeconds: 60, pollMs: 5000 },
    accounts: settings,
    sources: testSources(),
  });
  await app.listen({ host: '127.0.0.1', port: 0 });
  base = `http://127.0.0.1:${(app.server.address() as AddressInfo).port}`;
  close = () => app.close();
  sys = startSysLoop(db, { reapIntervalMs: 60_000, streamIntervalMs: 30 });

  await withWorkspaceTx(db, { userId: A.userId, workspaceId: A.workspaceId }, async (tx, ctx) => {
    const roleId = async (key: string) =>
      (await tx.select().from(roles).where(eq(roles.key, key)))[0]!.id;
    // a custom role spelling out every core key at once: the only way besides the owner role to
    // outrank an owner, used to reach the last-owner guard
    const root = await insertRow(tx, ctx, roles, { key: 'root', permissions: ['core:*'] });
    const of: Record<Who, string> = {
      admin: await roleId('ws_admin'),
      leaver: await roleId('member'),
      successor: await roleId('member'),
      root: root.id,
    };
    for (const [name, rid] of Object.entries(of)) {
      const [u] = await db.orm
        .insert(users)
        .values({ email: `${name}@leave.test`, displayName: name })
        .returning();
      await insertRow(tx, ctx, workspaceMembers, { userId: u!.id });
      await insertRow(tx, ctx, roleBindings, {
        userId: u!.id,
        roleId: rid,
        scopeType: 'workspace',
      });
      id[name as Who] = u!.id;
    }
  });

  // what the leaver holds, written straight into the tables (no foreign rows, no audit probes)
  const ws = A.workspaceId;
  const p = A.projectId;
  const L = id.leaver;
  const q = (sql: string, v: unknown[]) => su.query(sql, v);
  await q(`set session_replication_role = replica`, []);
  for (const [tid, status] of [
    [s.fixing, 'fixing'],
    [s.shared, 'in_review'],
    [s.done, 'done'],
    [s.retest, 'approved'],
    [s.planned, 'approved'],
    [s.gated, 'approved'],
  ])
    await q(
      `insert into tickets (id, workspace_id, project_id, title, status) values ($1, $2, $3, $4, $5)`,
      [tid, ws, p, `ticket ${status}`, status],
    );
  // reported by the leaver: shown, the reporter stays theirs
  await q(
    `insert into tickets (id, workspace_id, project_id, title, status, created_by)
     values ($1, $2, $3, 'reported', 'fixing', $4)`,
    [s.reported, ws, p, L],
  );
  for (const [tid, uid] of [
    [s.fixing, L],
    [s.shared, L],
    [s.shared, id.successor],
    [s.done, L],
  ])
    await q(
      `insert into ticket_assignees (workspace_id, project_id, ticket_id, user_id) values ($1, $2, $3, $4)`,
      [ws, p, tid, uid],
    );
  for (const [seq, [rid, tid, result]] of [
    [s.record, s.retest, 'pending'],
    [s.oldRecord, s.done, 'passed'],
  ].entries()) {
    const task = uuid();
    await q(
      `insert into release_tasks (id, workspace_id, project_id, seq_no, ticket_id, round_id, repo_id,
         environment_id, source_branch) values ($1, $2, $3, $4, $5, $6, $6, $6, 'fix/x')`,
      [task, ws, p, seq + 1, tid, uuid()],
    );
    await q(
      `insert into test_records (id, workspace_id, project_id, release_task_id, tester_id, result)
       values ($1, $2, $3, $4, $5, $6)`,
      [rid, ws, p, task, L, result],
    );
  }
  await q(
    `insert into flow_instances (id, workspace_id, project_id, kind, ticket_id, plan, plan_schema_version)
     values ($1, $2, $3, 'delivery', $4, $5, $6)`,
    [
      s.flow,
      ws,
      p,
      s.planned,
      JSON.stringify({
        plan_schema_version: PLAN_SCHEMA_VERSION,
        nodes: [
          { key: 'test_release', kind: 'auto' },
          { key: 'retest', kind: 'human', config: { stage: 'retest', tester_id: L } },
        ],
      }),
      PLAN_SCHEMA_VERSION,
    ],
  );
  // a running delivery waiting on an approval that names the leaver (and the owner)
  await q(
    `insert into flow_instances (id, workspace_id, project_id, kind, ticket_id, plan, plan_schema_version)
     values ($1, $2, $3, 'delivery', $4, $5, $6)`,
    [
      s.gateFlow,
      ws,
      p,
      s.gated,
      JSON.stringify({
        plan_schema_version: PLAN_SCHEMA_VERSION,
        nodes: [
          {
            key: 'gate_sign',
            kind: 'human',
            config: { stage: 'approval', approvers: { type: 'users', users: [L, id.owner] } },
          },
        ],
      }),
      PLAN_SCHEMA_VERSION,
    ],
  );
  // the project's published workflow names the leaver in an approval step: shown, not changed
  await q(
    `insert into workflow_templates (id, workspace_id, project_id, name, current_version_id)
     values ($1, $2, $3, 'flow', $4)`,
    [s.template, ws, p, s.version],
  );
  await q(
    `insert into workflow_template_versions (id, workspace_id, project_id, template_id, version_no, retry_routing)
     values ($1, $2, $3, $4, 1, '{}')`,
    [s.version, ws, p, s.template],
  );
  await q(
    `insert into workflow_nodes (workspace_id, project_id, version_id, seq_no, node_key, phase, node_kind,
       title, config, skill_bindings, retry_policy, position)
     values ($1, $2, $3, 1, 'sign', 'delivery', 'human_gate', '主管签字', $4, '{}', '{}', '{}')`,
    [ws, p, s.version, { gate: 'approval', approvers: { type: 'users', users: [L] } }],
  );
  await q(
    `insert into org_units (id, workspace_id, name, lead_user_id) values ($1, $2, '前端组', $3)`,
    [s.unit, ws, L],
  );
  await q(
    `insert into release_configs (id, workspace_id, project_id, repo_target_id, provider_connector_id,
       test_branch_reviewers, env_deployer_rules, retest_policy) values ($1, $2, $3, $4, $4, $5, $6, $7)`,
    [
      s.config,
      ws,
      p,
      uuid(),
      { type: 'users', users: [L, id.owner] },
      { test_gate: { type: 'assignee' }, production: { type: 'users', users: [L] } },
      { type: 'users', users: [L] },
    ],
  );
  for (const [rid, scope] of [
    [s.personal, 'personal'],
    [s.team, 'team'],
  ])
    await q(
      `insert into runners (id, workspace_id, name, owner_user_id, scope, status)
       values ($1, $2, $3, $4, $5, 'online')`,
      [rid, ws, `${scope} runner`, L, scope],
    );
  await q(
    `insert into refresh_tokens (user_id, token_hash, expires_at) values ($1, $2, now() + interval '1 day')`,
    [L, uuid()],
  );
  await q(`set session_replication_role = origin`, []);
});
afterAll(async () => {
  await sys?.stop();
  await close?.();
  await su?.end();
  await db?.close();
  await t?.drop();
});

type Json = Record<string, unknown>;
async function call(method: string, path: string, token: string, body?: unknown) {
  const res = await fetch(`${base}${path}`, {
    method,
    headers: {
      authorization: `Bearer ${token}`,
      ...(body ? { 'content-type': 'application/json' } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  return { status: res.status, body: (text ? JSON.parse(text) : null) as Json };
}
const ws = () => `/v1/workspaces/${A.workspaceId}`;
const deactivate = (who: Who | 'owner', user: string, successor: string) =>
  call('POST', `${ws()}/members/${user}/deactivate`, tok(who), { successor_user_id: successor });
const one = async <T>(sql: string, v: unknown[]) => (await su.query(sql, v)).rows[0] as T;

/** An open WebSocket of `token`; resolves `closed` with the close code. */
async function connect(token: string) {
  const tk = await call('POST', '/v1/ws-ticket', token, { workspace_id: A.workspaceId });
  expect(tk.status).toBe(200);
  const sock = new WebSocket(`${base.replace('http', 'ws')}/v1/ws?ticket=${tk.body.ticket}`);
  const closed = new Promise<number>((ok) => (sock.onclose = (e) => ok(e.code)));
  // its hello, not its opening: a socket opens before its ticket is taken
  await new Promise((ok) => (sock.onmessage = ok));
  return { closed, close: () => sock.close() };
}

describe('停用成员与交接（06 §2.3，P10b-3）', () => {
  it('lists what the member holds; only someone outranking them may look', async () => {
    const pre = await call('GET', `${ws()}/members/${id.leaver}/handover`, tok('owner'));
    expect(pre.status).toBe(200);
    const h = pre.body as {
      tickets: { ticket_id: string }[];
      retests: { ticket_id: string }[];
      org_units: { org_unit_id: string }[];
      release_configs: { release_config_id: string; fields: string[] }[];
      runners: { runner_id: string }[];
      approvals: { ticket_id: string }[];
      templates: { project_id: string; steps: string[] }[];
      reported: { ticket_id: string }[];
    };
    expect(h.tickets.map((x) => x.ticket_id).sort()).toEqual([s.fixing, s.shared].sort());
    expect(h.retests.map((x) => x.ticket_id).sort()).toEqual([s.retest, s.planned].sort());
    expect(h.org_units.map((x) => x.org_unit_id)).toEqual([s.unit]);
    expect(h.release_configs).toMatchObject([{ release_config_id: s.config }]);
    expect(h.release_configs[0]!.fields.sort()).toEqual(
      ['prod_deployers', 'retest_policy', 'test_reviewers'].sort(),
    );
    expect(h.runners.map((x) => x.runner_id)).toEqual([s.personal]);
    expect(h.approvals.map((x) => x.ticket_id)).toEqual([s.gated]);
    expect(h.templates).toEqual([{ project_id: A.projectId, steps: ['主管签字'] }]);
    expect(h.reported.map((x) => x.ticket_id)).toEqual([s.reported]);
    // a member cannot manage members
    const asMember = await call('GET', `${ws()}/members/${id.leaver}/handover`, tok('successor'));
    expect([asMember.status, asMember.body.code]).toEqual([403, 'auth.forbidden']);
  });

  it('refuses oneself, an owner for an admin, a bad successor and the last owner', async () => {
    expect((await deactivate('owner', id.owner, id.successor)).body.code).toBe(
      'member.self_deactivate',
    );
    const r = await deactivate('admin', id.owner, id.successor);
    expect([r.status, r.body.code]).toEqual([403, 'member.too_high']);
    expect((await deactivate('owner', id.leaver, id.leaver)).body.code).toBe(
      'member.successor_invalid',
    );
    expect((await deactivate('owner', id.leaver, uuid())).body.code).toBe(
      'member.successor_invalid',
    );
    // someone holding every core key may deactivate the owner, but the workspace keeps one
    const last = await deactivate('root', id.owner, id.root);
    expect([last.status, last.body.code]).toEqual([409, 'role.last_owner']);
    // the successor has to see the project of what moves: a plain member sees none yet
    const blind = await deactivate('owner', id.leaver, id.successor);
    expect([blind.status, blind.body.code, blind.body.data]).toEqual([
      409,
      'member.successor_no_access',
      { project_ids: [A.projectId] },
    ]);
    // nothing moved
    expect(
      await one<{ status: string }>(
        'select status from workspace_members where workspace_id = $1 and user_id = $2',
        [A.workspaceId, id.owner],
      ),
    ).toEqual({ status: 'active' });
    expect(await one('select lead_user_id from org_units where id = $1', [s.unit])).toEqual({
      lead_user_id: id.leaver,
    });
  });

  it('hands everything to the successor, disables the member and cuts their access', async () => {
    // the successor gets the project (a project-level binding of the member role)
    await withWorkspaceTx(db, { userId: A.userId, workspaceId: A.workspaceId }, async (tx, ctx) => {
      const [member] = await tx.select().from(roles).where(eq(roles.key, 'member'));
      await insertRow(tx, ctx, roleBindings, {
        userId: id.successor,
        roleId: member!.id,
        scopeType: 'project',
        scopeId: A.projectId,
      });
    });
    // a retest by another tester does not go to who reported the ticket
    const rule = (on: boolean) =>
      su.query(
        `update flow_instances f set plan = jsonb_set(f.plan, '{nodes}', (
             select jsonb_agg(case when n->>'key' = 'retest'
               then jsonb_set(n, '{config,other_tester}', to_jsonb($2::boolean)) else n end)
             from jsonb_array_elements(f.plan->'nodes') n)) where f.id = $1`,
        [s.flow, on],
      );
    const reporter = await one<{ id: string; u: string }>(
      `select t.id, t.created_by as u from tickets t join flow_instances f on f.ticket_id = t.id
           where f.id = $1`,
      [s.flow],
    );
    const setReporter = (u: string) =>
      su.query('update tickets set created_by = $2 where id = $1', [reporter.id, u]);
    await rule(true);
    await setReporter(id.successor);
    const refused = await deactivate('owner', id.leaver, id.successor);
    expect([refused.status, refused.body.code]).toEqual([409, 'member.successor_own_retest']);
    await rule(false);
    await setReporter(reporter.u);

    const live = await connect(tok('leaver'));
    // signed in on a device before being deactivated
    await su.query(`update users set password_hash = $2 where id = $1`, [
      id.leaver,
      await hashPassword('leaver-pass-1'),
    ]);
    const signIn = async () =>
      (
        await call('POST', '/v1/auth/login', '', {
          email: 'leaver@leave.test',
          password: 'leaver-pass-1',
        })
      ).body.refresh_token as string;
    const oldDevice = await signIn();
    const e0 = await one<{ e: number }>(
      'select authz_epoch as e from workspace_members where workspace_id = $1 and user_id = $2',
      [A.workspaceId, id.leaver],
    );
    const r = await deactivate('owner', id.leaver, id.successor);
    expect(r.status).toBe(200);
    expect((r.body.tickets as unknown[]).length).toBe(2);

    // tickets: the unfinished ones move (once, where the successor already handles it); done stays
    const who = async (ticket: string) =>
      (
        await su.query<{ user_id: string }>(
          'select user_id from ticket_assignees where ticket_id = $1 order by user_id',
          [ticket],
        )
      ).rows.map((x) => x.user_id);
    expect(await who(s.fixing)).toEqual([id.successor]);
    expect(await who(s.shared)).toEqual([id.successor]);
    expect(await who(s.done)).toEqual([id.leaver]);
    // retests: the pending record and the running delivery's tester; decided records keep their tester
    expect(await one('select tester_id from test_records where id = $1', [s.record])).toEqual({
      tester_id: id.successor,
    });
    expect(await one('select tester_id from test_records where id = $1', [s.oldRecord])).toEqual({
      tester_id: id.leaver,
    });
    const plan = await one<{ plan: { nodes: { key: string; config?: Json }[] } }>(
      'select plan from flow_instances where id = $1',
      [s.flow],
    );
    expect(plan.plan.nodes.find((n) => n.key === 'retest')!.config!.tester_id).toBe(id.successor);
    const gate = await one<{ plan: { nodes: { config?: Json }[] } }>(
      'select plan from flow_instances where id = $1',
      [s.gateFlow],
    );
    expect(gate.plan.nodes[0]!.config!.approvers).toEqual({
      type: 'users',
      users: [id.successor, id.owner],
    });
    // shown only: the published workflow and who reported stay as they were
    expect(
      await one<{ c: Json }>('select config as c from workflow_nodes where version_id = $1', [
        s.version,
      ]),
    ).toEqual({ c: { gate: 'approval', approvers: { type: 'users', users: [id.leaver] } } });
    expect(await one('select created_by from tickets where id = $1', [s.reported])).toEqual({
      created_by: id.leaver,
    });
    // the department and the release settings
    expect(await one('select lead_user_id from org_units where id = $1', [s.unit])).toEqual({
      lead_user_id: id.successor,
    });
    expect(
      await one(
        'select test_branch_reviewers, env_deployer_rules, retest_policy from release_configs where id = $1',
        [s.config],
      ),
    ).toEqual({
      test_branch_reviewers: { type: 'users', users: [id.successor, id.owner] },
      env_deployer_rules: {
        test_gate: { type: 'assignee' },
        production: { type: 'users', users: [id.successor] },
      },
      retest_policy: { type: 'users', users: [id.successor] },
    });

    // the member, their sessions and their own executor
    expect(
      await one(
        'select status, authz_epoch from workspace_members where workspace_id = $1 and user_id = $2',
        [A.workspaceId, id.leaver],
      ),
    ).toEqual({ status: 'disabled', authz_epoch: e0.e + 1 });
    expect(
      (
        await su.query('select id, status from runners where id = any($1) order by name', [
          [s.personal, s.team],
        ])
      ).rows,
    ).toEqual([
      { id: s.personal, status: 'revoked' },
      { id: s.team, status: 'online' },
    ]);
    expect(
      await one<{ n: number }>(
        'select count(*)::int as n from refresh_tokens where user_id = $1 and revoked_at is null',
        [id.leaver],
      ),
    ).toEqual({ n: 0 });
    expect(
      await one<{ n: number }>(
        'select count(*)::int as n from ws_tickets where user_id = $1 and used_at is null',
        [id.leaver],
      ),
    ).toEqual({ n: 0 });
    // signing in again works (other workspaces stay theirs); the old device refreshing later is
    // turned away without ending the new session
    const newDevice = await signIn();
    expect((await call('POST', '/v1/auth/refresh', '', { refresh_token: oldDevice })).status).toBe(
      401,
    );
    expect((await call('POST', '/v1/auth/refresh', '', { refresh_token: newDevice })).status).toBe(
      200,
    );
    // the open connection is cut, and the workspace is gone for them
    expect(await live.closed).toBe(4003);
    const after = await call('GET', `${ws()}/members`, tok('leaver'));
    expect([after.status, after.body.code]).toEqual([404, 'workspace.not_found']);
    expect(
      (await call('POST', '/v1/ws-ticket', tok('leaver'), { workspace_id: A.workspaceId })).status,
    ).toBe(404);
    // the member list shows them as deactivated; the successor can no longer be replaced by them
    const list = await call('GET', `${ws()}/members`, tok('owner'));
    expect(
      (list.body.items as { user_id: string; status: string }[]).find(
        (m) => m.user_id === id.leaver,
      )?.status,
    ).toBe('disabled');
    expect((await deactivate('owner', id.successor, id.leaver)).body.code).toBe(
      'member.successor_invalid',
    );

    // recorded, and every write has its event
    const ev = await one<{ n: number }>(
      `select count(*)::int as n from events where workspace_id = $1 and entity_type = 'workspace_members'
         and after_snapshot ->> 'status' = 'disabled'`,
      [A.workspaceId],
    );
    expect(ev.n).toBe(1);
    expect(await findUnmatchedProbes(db.orm as never)).toEqual([]);
  });
});
