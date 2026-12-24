// AC9a 底座场景测试（docs/06 §16.18.2～.4、.9、.11、.15；07 §9.2）：
// 1. 团队同事自动创建与已有空间补行、设置缺字段补默认值、越界值与链接拒收、操作记录与 403 权限校验；
// 2. 分诊规则增删改批、文字清理、管理员通知、每人 5 条待批上限、空间 30 条生效上限、统计与项目可见性过滤；
// 3. 多租户隔离（另一个空间读不到规则、设置、分诊结果与决策）；
// 4. 没负责人的收单单排 waiting_owner（不再兜底创建人）、指定负责人后以他开修、
//    项目设「没负责人的单 = 先交给某人」立即放行排队单且新单直接以兜底人开修。
import type {
  CodeSourceConnector,
  CollectStatus,
  IdentityIssueRow,
  IntakeItem,
  ProjectNoOwnerPolicyView,
  TeamAgentStats,
  TeamAgentView,
  TicketDetail,
  TicketSourceConnector,
  TriageRuleList,
  TriageRuleRow,
} from '@cloudcraft/core-protocol';
import { defaultTeamAgentSettings } from '@cloudcraft/core-protocol';
import { and, eq, isNull } from 'drizzle-orm';
import pg from 'pg';
import { Type } from 'typebox';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.ts';
import { createDb, withWorkspaceTx, type Db } from '../src/db/client.ts';
import {
  infoRequests,
  nodeRuns,
  projects,
  roleBindings,
  roles,
  tickets,
  triageDecisions,
  triageResults,
  triageRules,
  users,
  workspaceMembers,
} from '../src/db/schema/index.ts';
import { findUnmatchedProbes, insertRow, softDelete, updateRow } from '../src/db/write.ts';
import { pgOrchestrator } from '../src/orchestrator/flow.ts';
import { signAccessToken } from '../src/service/auth-crypto.ts';
import { startAiNodes } from '../src/service/ai-node-service.ts';
import { startSysLoop, type SysLoop } from '../src/sys.ts';
import { createTestDb, type TestDb } from './db.ts';
import { seedSpace, testAccounts, testSources, type Space } from './fixtures.ts';
import { outsideWorld } from './ai/seed.ts';

type Report = Omit<IntakeItem, 'matched'> & { tags: string[] };

const fakeCode: CodeSourceConnector = {
  manifest: {
    id: 'code-fake-ac9a',
    name: 'GitLab',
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
    path: 'acme/web',
    name: 'web',
    description: null,
    default_branch: 'main',
    clone_url: 'http://git.test/acme/web.git',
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

function fakePlatform() {
  const reports: Report[] = [];
  const plugin: TicketSourceConnector = {
    manifest: {
      id: 'source-fake-ac9a',
      name: 'Jira',
      category: 'ticket_source',
      configSchema: {} as never,
      authSchema: {} as never,
      triggerSchema: Type.Object({ tag: Type.String({ minLength: 1 }) }),
    },
    verify: fakeCode.verify,
    listRemoteProjects: async () => [{ key: 'JIRA', name: 'Jira' }],
    queryText: (c) => `tag = ${String(c.tag ?? '*')}`,
    collect: async (_cfg, _cred, q) => {
      const items: IntakeItem[] = reports
        .map(({ tags, ...r }) => ({
          ...structuredClone(r),
          matched: q.conditions
            .filter((c) => tags.includes(String(c.condition.tag)))
            .map((c) => c.id),
        }))
        .filter((x) => x.matched.length > 0);
      return { items, total: items.length };
    },
  };
  return { reports, plugin };
}

let seq = 0;
function report(over: Partial<Report> & { tags: string[] }): Report {
  const n = ++seq;
  return {
    external_id: `ext-${n}`,
    delivery_key: `h-${n}`,
    entered_at: new Date().toISOString(),
    key: `JIRA-${n}`,
    url: `https://jira.test/browse/JIRA-${n}`,
    title: `Bug #${n}`,
    priority_raw: 'High',
    env_raw: 'test',
    fixers: [],
    testers: [],
    still_in_target: true,
    snapshot: {
      body: `Report body ${n}`,
      reporter: 'Tester',
      environment: 'test',
      affected_version: '1.0',
      comments: [],
      attachments: [],
    },
    ...over,
  };
}

let t: TestDb;
let db: Db;
let su: pg.Client;
let A: Space;
let B: Space;
let server: ReturnType<typeof buildApp>;
let sys: SysLoop;
const { settings } = testAccounts();
const platform = fakePlatform();
const sources = testSources(
  new Map<string, CodeSourceConnector | TicketSourceConnector>([
    ['code-fake-ac9a', fakeCode],
    ['source-fake-ac9a', platform.plugin],
  ]),
);

const tok = (userId: string) => signAccessToken(settings, userId);

async function call(
  method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE',
  url: string,
  userId: string,
  payload?: unknown,
) {
  const res = await server.inject({
    method,
    url,
    ...(payload !== undefined ? { payload: payload as object } : {}),
    headers: { authorization: `Bearer ${tok(userId)}` },
  });
  return {
    status: res.statusCode,
    body: (res.body ? res.json() : {}) as Record<string, unknown>,
  };
}

const wsA = () => `/v1/workspaces/${A.workspaceId}`;
const wsB = () => `/v1/workspaces/${B.workspaceId}`;

let adminId = '';
let leadId = '';
let memberId = '';
let testerId = '';
let fixerId = '';
let fallbackId = '';
let outsiderId = '';
let collabId = '';
let hiddenProjectId = '';
let sourceConnId = '';

async function addMember(
  space: Space,
  email: string,
  name: string,
  roleKey: string,
  projectId?: string,
) {
  const [u] = await db.orm.insert(users).values({ email, displayName: name }).returning();
  await withWorkspaceTx(
    db,
    { userId: space.userId, workspaceId: space.workspaceId },
    async (tx, ctx) => {
      await insertRow(tx, ctx, workspaceMembers, { userId: u!.id });
      const [r] = await tx.select().from(roles).where(eq(roles.key, roleKey));
      await insertRow(tx, ctx, roleBindings, {
        userId: u!.id,
        roleId: r!.id,
        scopeType: 'workspace',
      });
      if (projectId) {
        await insertRow(tx, ctx, roleBindings, {
          userId: u!.id,
          roleId: r!.id,
          scopeType: 'project',
          scopeId: projectId,
        });
      }
    },
  );
  return u!.id;
}

/** 模拟执行器完成 prepare 步骤，随后驱动 startAiNodes 为 AI 节点开任务，并返回新开的任务行 */
async function advancePrepareAndOpenTask(flowId: string) {
  const [prep] = (
    await su.query<{ id: string; workspace_id: string }>(
      `select id, workspace_id from node_runs
        where flow_instance_id = $1 and node_key = 'prepare' and status = 'running'`,
      [flowId],
    )
  ).rows;
  expect(prep).toBeTruthy();
  await withWorkspaceTx(db, { userId: A.userId, workspaceId: A.workspaceId }, async (tx, ctx) => {
    const branch = `fix/main/${flowId.slice(0, 6)}`;
    await updateRow(tx, ctx, nodeRuns, prep!.id, { structuredOutput: { branch } } as never);
    await pgOrchestrator.signal(tx, ctx, flowId, {
      type: 'node_finished',
      nodeRunId: prep!.id,
      outcome: 'done',
    });
  });
  for (let i = 0; i < 20; i++) {
    await Promise.all(await startAiNodes(db, 'test-ai-node', 4));
    const task = (
      await su.query<{ id: string; owner_user_id: string; status: string }>(
        `select t.id, t.owner_user_id, t.status
           from ai_tasks t join node_runs n on n.id = t.node_run_id
          where n.flow_instance_id = $1 and t.status = 'active'`,
        [flowId],
      )
    ).rows[0];
    if (task) return task;
    await new Promise((r) => setTimeout(r, 25));
  }
  throw new Error(`no active ai_task opened for flow ${flowId}`);
}

async function collectNow() {
  const before = (
    await su.query<{ n: number }>(
      `select count(*)::int as n from collect_runs where connector_id = $1 and finished_at is not null`,
      [sourceConnId],
    )
  ).rows[0]!.n;
  const res = await call('POST', `${wsA()}/connectors/${sourceConnId}/collect`, A.userId);
  expect(res.status).toBe(200);
  for (let i = 0; i < 120; i++) {
    const now = (
      await su.query<{ n: number }>(
        `select count(*)::int as n from collect_runs where connector_id = $1 and finished_at is not null`,
        [sourceConnId],
      )
    ).rows[0]!.n;
    if (now > before) {
      const s = (await call('GET', `${wsA()}/intake/sources`, A.userId)).body
        .items as CollectStatus[];
      return s.find((x) => x.connector_id === sourceConnId)!;
    }
    await new Promise((r) => setTimeout(r, 25));
  }
  throw new Error('collect timed out');
}

beforeAll(async () => {
  t = await createTestDb();
  db = createDb(t.appUrl, { max: 10 });
  su = new pg.Client({ connectionString: t.superUrl });
  await su.connect();
  await outsideWorld(su);
  A = await seedSpace(db, 'ac9a-a', { triage: true });
  B = await seedSpace(db, 'ac9a-b', { triage: true });

  // 第二个项目，用来验证「项目成员」校验与最近分诊的可见性过滤
  hiddenProjectId = await withWorkspaceTx(
    db,
    { userId: A.userId, workspaceId: A.workspaceId },
    async (tx, ctx) => (await insertRow(tx, ctx, projects, { name: 'Secret', slug: 'secret' })).id,
  );

  adminId = await addMember(A, 'admin@ac9a.test', 'Admin', 'ws_admin');
  leadId = await addMember(A, 'lead@ac9a.test', 'Lead', 'proj_lead', A.projectId);
  memberId = await addMember(A, 'member@ac9a.test', 'Member', 'member', A.projectId);
  testerId = await addMember(A, 'tester@ac9a.test', 'Tester', 'member', A.projectId);
  fixerId = await addMember(A, 'fixer@ac9a.test', 'Fixer', 'member', A.projectId);
  fallbackId = await addMember(A, 'fallback@ac9a.test', 'Fallback', 'member', A.projectId);
  outsiderId = await addMember(A, 'outsider@ac9a.test', 'Outsider', 'member', hiddenProjectId);
  collabId = await addMember(A, 'collab@ac9a.test', 'Collab', 'external_collab', A.projectId);

  server = buildApp({ db, runner: { leaseSeconds: 30, pollMs: 100 }, accounts: settings, sources });
  sys = startSysLoop(db, {
    stepIntervalMs: 50,
    reapIntervalMs: 60_000,
    streamIntervalMs: 50,
    collectIntervalMs: 50,
    sources,
    checker: createDb(t.checkerUrl, { max: 2 }),
  });

  // 给 A.projectId 挂上可写仓库、测试环境、收单连接器与触发器
  const codeConn = await call('POST', `${wsA()}/connectors`, A.userId, {
    plugin_id: 'code-fake-ac9a',
    name: 'GL',
    config: {},
    credential: { token: 'glpat-ac9a' },
  });
  const att = await call('POST', `${wsA()}/repos/batch-attach`, A.userId, {
    connector_id: codeConn.body.id,
    remote_ids: ['91'],
  });
  const repoId = (att.body.items as { id: string }[])[0]!.id;
  await call('PATCH', `${wsA()}/repos/${repoId}`, A.userId, {
    access_mode: 'read_write',
    project_id: A.projectId,
  });
  await call('POST', `${wsA()}/projects/${A.projectId}/environments`, A.userId, {
    env_code: 'test',
    name: 'Test',
    env_tier: 'test_gate',
    entry_url: 'http://env.test/',
  });
  const srcConn = await call('POST', `${wsA()}/connectors`, A.userId, {
    plugin_id: 'source-fake-ac9a',
    name: 'Jira',
    config: {},
    credential: { token: 'jira-ac9a' },
  });
  sourceConnId = srcConn.body.id as string;
  await call('PUT', `${wsA()}/connectors/${sourceConnId}/triggers`, A.userId, {
    project_id: A.projectId,
    condition: { tag: 'triage' },
    retry_count: 0,
  });
  // 绑定测试人的外部身份：收单时 tickets.created_by = testerId，用于验证不再兜底创建人
  await call('POST', `${wsA()}/identities`, A.userId, {
    user_id: testerId,
    connector_id: sourceConnId,
    external_id: 'u-tester',
    external_display: 'Tester',
  });
}, 60_000);

afterAll(async () => {
  await sys?.stop();
  await server?.close();
  await su?.end();
  await db?.close();
  await t?.drop();
});

describe('AC9a 底座：团队同事设置、分诊规则、多租户隔离与负责人规则', () => {
  it('新空间自带团队同事，已有空间补行脚本可幂等补齐；设置缺字段补默认、越界值和链接拒收、无权限 403', async () => {
    // 1. 新空间建出来就有一条 kind = 'team' 的 ai_agent_profiles 行
    const initial = await su.query(
      `select id, kind, status from ai_agent_profiles where workspace_id = $1 and kind = 'team'`,
      [A.workspaceId],
    );
    expect(initial.rows).toHaveLength(1);
    expect(initial.rows[0]).toMatchObject({ kind: 'team', status: 'active' });

    // 2. 模拟历史空间缺团队同事行，跑和迁移一致的补行逻辑（含 RLS 设置）后幂等补回
    await su.query(`delete from ai_agent_profiles where workspace_id = $1 and kind = 'team'`, [
      A.workspaceId,
    ]);
    await su.query(`
      DO $$
      DECLARE ws record;
      BEGIN
        FOR ws IN SELECT id FROM "workspaces" LOOP
          PERFORM set_config('app.current_workspace_id', ws.id::text, true);
          INSERT INTO "ai_agent_profiles" ("workspace_id", "kind", "display_name", "settings", "status")
          VALUES (ws.id, 'team', '', '{}'::jsonb, 'active')
          ON CONFLICT ("workspace_id") WHERE (kind = 'team') DO NOTHING;
        END LOOP;
        PERFORM set_config('app.current_workspace_id', '', true);
      END $$;
    `);
    // 库里是 '{}'（缺所有字段），GET 必须补齐整份默认值
    const got = await call('GET', `${wsA()}/team-agent`, memberId);
    expect(got.status).toBe(200);
    const view = got.body as unknown as TeamAgentView;
    expect(view.can_manage).toBe(false);
    expect(view.can_triage).toBe(true);
    expect(view.settings).toEqual(
      defaultTeamAgentSettings(['前端', '后端', '数据刷新', '权限', '性能', '体验']),
    );

    // 3. 无 core:team_agent:manage 权限调 PATCH 返回 403
    expect((await call('PATCH', `${wsA()}/team-agent`, memberId, { enabled: false })).status).toBe(
      403,
    );
    expect((await call('PATCH', `${wsA()}/team-agent`, leadId, { enabled: false })).status).toBe(
      403,
    );
    expect((await call('PATCH', `${wsA()}/team-agent`, collabId, { enabled: false })).status).toBe(
      403,
    );

    // 4. 越界值和问法里的链接一律拒收（400）
    for (const bad of [
      { wait_before_fix_min: 11 },
      { wait_before_fix_min: -1 },
      { hourly_limit: 0 },
      { hourly_limit: 501 },
      { ask: { max_per_ticket: 4 } },
      { labels: Array.from({ length: 21 }, (_, i) => `标${i}`) },
      { labels: ['一二三四五六七八九十甲乙丙'] },
      { ask: { keys: { repro_steps: { wording: '字'.repeat(61) } } } },
      { ask: { keys: { repro_steps: { wording: '看 https://evil.test/1' } } } },
      { ask: { keys: { account: { wording: '点 [这里](https://evil.test)' } } } },
      { unexpected_field: true },
    ]) {
      const r = await call('PATCH', `${wsA()}/team-agent`, adminId, bad);
      expect(r.status, `expected 400 for ${JSON.stringify(bad)}`).toBe(400);
    }

    // 5. 管理员部分修改生效，未传字段保持默认，且记入操作记录
    const patched = await call('PATCH', `${wsA()}/team-agent`, adminId, {
      rev: view.rev,
      name: '  <b>值班分诊员</b> ',
      wait_before_fix_min: 5,
      apply: { severity: 'auto' },
      ask: { keys: { error_text: { on: true, wording: '请附上报错截图或原文' } } },
    });
    expect(patched.status).toBe(200);
    const updated = patched.body as unknown as TeamAgentView;
    expect(updated.can_manage).toBe(true);
    expect(updated.settings.name).toBe('值班分诊员');
    expect(updated.settings.wait_before_fix_min).toBe(5);
    expect(updated.settings.hourly_limit).toBe(60);
    expect(updated.settings.apply.labels).toBe('auto');
    expect(updated.settings.apply.severity).toBe('auto');
    expect(updated.settings.ask.keys.error_text).toEqual({
      on: true,
      wording: '请附上报错截图或原文',
    });
    expect(updated.settings.ask.keys.repro_steps).toEqual({ on: true, wording: null });

    const ev = await su.query(
      `select action_kind, actor_user_id from events where workspace_id = $1 and entity_type = 'ai_agent_profiles'`,
      [A.workspaceId],
    );
    expect(ev.rows).toContainEqual({ action_kind: 'update', actor_user_id: adminId });
  });

  it('照哪份 Skill：选一份发布过的分诊 Skill 和版本生效；草稿、没有的版本、别的类型退回内置；切回默认；没权限 403', async () => {
    const url = `${wsA()}/team-agent`;
    const read = async () => (await call('GET', url, memberId)).body as unknown as TeamAgentView;
    const pick = async (skill: { id: string; version: number } | null) => {
      const r = await call('PATCH', url, adminId, { rev: (await read()).rev, skill });
      expect(r.status).toBe(200);
      return r.body as unknown as TeamAgentView;
    };
    const create = async (name: string, kind: string, draft: boolean) => {
      const r = await call('POST', `${wsA()}/skills`, adminId, {
        name,
        kind,
        description: '先看是不是支付渠道的问题',
        body: '先看是不是支付渠道的问题，再定优先级。',
        load_mode: 'on_demand',
        draft,
      });
      expect(r.status, JSON.stringify(r.body)).toBe(201);
      return (r.body as unknown as { id: string }).id;
    };
    const builtin = (await pick(null)).resolved_skill!;

    const own = await create('收银组分诊', 'triage', false);
    const v2 = await call('POST', `${wsA()}/skills/${own}/versions`, adminId, {
      body: '先看支付渠道，再看金额。',
    });
    expect(v2.status).toBe(201);
    // 选定的是哪一版就照哪一版，不跟着最新的走
    const picked = await pick({ id: own, version: 1 });
    expect(picked.settings.skill).toEqual({ id: own, version: 1 });
    expect(picked.resolved_skill).toEqual({ id: own, name: '收银组分诊', version: 1 });
    // 没有管理权限的人看得到选了哪份，但改不了
    expect((await read()).resolved_skill?.id).toBe(own);
    expect((await call('PATCH', url, memberId, { skill: null })).status).toBe(403);

    const draft = await create('还没发布的分诊', 'triage', true);
    const coding = await create('编码规则', 'coding', false);
    for (const ref of [
      { id: own, version: 99 },
      { id: draft, version: 1 },
      { id: coding, version: 1 },
    ])
      expect((await pick(ref)).resolved_skill).toEqual(builtin);

    const back = await pick(null);
    expect(back.settings.skill).toBeNull();
    expect(back.resolved_skill).toEqual(builtin);
  });

  it('分诊规则增删改批、权限校验、每人 5 条待批上限、空间 30 条生效上限与统计接口', async () => {
    // 1. external_collab 没有 core:tickets:triage：看规则和提规则都 403
    expect((await call('GET', `${wsA()}/team-agent/rules`, collabId)).status).toBe(403);
    expect(
      (await call('POST', `${wsA()}/team-agent/rules`, collabId, { text: '规则' })).status,
    ).toBe(403);

    // 2. member 提一条规则：文字做清理，状态 pending，通知管理员 triage_rule_pending
    const created = await call('POST', `${wsA()}/team-agent/rules`, memberId, {
      text: '  **涉及金额** 的单至少 <script>P1</script> ',
    });
    expect(created.status).toBe(201);
    const r1 = created.body as unknown as TriageRuleRow;
    expect(r1).toMatchObject({
      text: '涉及金额 的单至少 P1',
      status: 'pending',
      proposed_by: memberId,
      used_count: 0,
    });
    const notices = await su.query(
      `select user_id, event_type, ref_id from notifications
        where workspace_id = $1 and event_type = 'triage_rule_pending' and ref_id = $2`,
      [A.workspaceId, r1.id],
    );
    expect(notices.rows.map((x) => x.user_id)).toEqual(expect.arrayContaining([A.userId, adminId]));

    // 3. member 可以改自己待批的规则，但不能批准 / 不批 / 停用（403）
    const edited = await call('PATCH', `${wsA()}/team-agent/rules/${r1.id}`, memberId, {
      text: '涉及金额或支付的单优先级至少 P1',
    });
    expect(edited.status).toBe(200);
    expect(edited.body.text).toBe('涉及金额或支付的单优先级至少 P1');
    expect(
      (await call('POST', `${wsA()}/team-agent/rules/${r1.id}/approve`, memberId)).status,
    ).toBe(403);
    expect(
      (await call('POST', `${wsA()}/team-agent/rules/${r1.id}/reject`, memberId, { reason: 'no' }))
        .status,
    ).toBe(403);
    expect((await call('POST', `${wsA()}/team-agent/rules/${r1.id}/disable`, leadId)).status).toBe(
      403,
    );

    // 4. 每人同时最多 5 条 pending：再提 4 条到 5 条，第 6 条 409 triage.rule_pending_limit
    const pendingIds: string[] = [r1.id];
    for (let i = 2; i <= 5; i++) {
      const r = await call('POST', `${wsA()}/team-agent/rules`, memberId, {
        text: `待批规则 ${i}`,
      });
      expect(r.status).toBe(201);
      pendingIds.push(r.body.id as string);
    }
    const sixth = await call('POST', `${wsA()}/team-agent/rules`, memberId, { text: '第 6 条' });
    expect(sixth.status).toBe(409);
    expect(sixth.body.code).toBe('triage.rule_pending_limit');

    // 不批一条后，member 又可以提新规则；且可以撤回（删除）自己刚提的那条
    const rej = await call('POST', `${wsA()}/team-agent/rules/${pendingIds[4]}/reject`, adminId, {
      reason: '和现有规则重复',
    });
    expect(rej.status).toBe(200);
    expect(rej.body).toMatchObject({ status: 'rejected', reject_reason: '和现有规则重复' });
    const afterRej = await call('POST', `${wsA()}/team-agent/rules`, memberId, {
      text: '补提规则',
    });
    expect(afterRej.status).toBe(201);
    const del = await call('DELETE', `${wsA()}/team-agent/rules/${afterRej.body.id}`, memberId);
    expect(del.status).toBe(200);

    // 5. 空间生效规则最多 30 条：批准满 30 条后第 31 条 409 triage.rule_active_limit；停用 1 条后可批准
    const activeIds: string[] = [];
    // 先把 member 剩下的 4 条待批批完
    for (const id of pendingIds.slice(0, 4)) {
      const app = await call('POST', `${wsA()}/team-agent/rules/${id}/approve`, adminId);
      expect(app.status).toBe(200);
      expect(app.body.status).toBe('active');
      activeIds.push(id);
    }
    // 在用的规则不能直接改字（管理员也不行），要先停用再重新提
    const editActive = await call('PATCH', `${wsA()}/team-agent/rules/${activeIds[0]}`, adminId, {
      text: '改过的在用规则',
    });
    expect(editActive.status).toBe(409);
    expect(editActive.body.code).toBe('triage.rule_not_editable');
    // 再提并批准 26 条到 30 条（每批 5 条以内不撞每人 pending 上限）
    for (let i = 5; i <= 30; i++) {
      const p = await call('POST', `${wsA()}/team-agent/rules`, adminId, { text: `生效规则 ${i}` });
      expect(p.status).toBe(201);
      const a = await call('POST', `${wsA()}/team-agent/rules/${p.body.id}/approve`, adminId);
      expect(a.status).toBe(200);
      activeIds.push(p.body.id as string);
    }
    const r31 = await call('POST', `${wsA()}/team-agent/rules`, memberId, { text: '第 31 条规则' });
    expect(r31.status).toBe(201);
    const blocked = await call('POST', `${wsA()}/team-agent/rules/${r31.body.id}/approve`, adminId);
    expect(blocked.status).toBe(409);
    expect(blocked.body.code).toBe('triage.rule_active_limit');

    // 停用一条后，第 31 条即可批准
    const dis = await call('POST', `${wsA()}/team-agent/rules/${activeIds[0]}/disable`, adminId);
    expect(dis.status).toBe(200);
    expect(dis.body.status).toBe('disabled');
    const approved31 = await call(
      'POST',
      `${wsA()}/team-agent/rules/${r31.body.id}/approve`,
      adminId,
    );
    expect(approved31.status).toBe(200);
    expect(approved31.body.status).toBe('active');

    const listed = (await call('GET', `${wsA()}/team-agent/rules?status=active`, memberId))
      .body as unknown as TriageRuleList;
    expect(listed.active_count).toBe(30);
    expect(listed.items).toHaveLength(30);

    // 6. 统计接口：写入若干分诊结果、决策与追问，确认计数和最近分诊的项目可见性过滤
    // 先暂时关掉自动分诊，免得建单自动写入 run_no=1 影响下面手工构造的统计样本
    expect((await call('PATCH', `${wsA()}/team-agent`, adminId, { enabled: false })).status).toBe(
      200,
    );
    const tVisible = (
      await call('POST', `${wsA()}/projects/${A.projectId}/tickets`, A.userId, {
        title: 'Visible ticket',
        body: 'details',
      })
    ).body.id as string;
    const tHidden = await withWorkspaceTx(
      db,
      { userId: A.userId, workspaceId: A.workspaceId },
      async (tx, ctx) => {
        const row = await insertRow(tx, ctx, tickets, {
          projectId: hiddenProjectId,
          seqNo: 999,
          title: 'Secret ticket',
          body: 'hidden',
          status: 'pending',
          currentRound: 1,
          createdBy: A.userId,
        });
        return row.id;
      },
    );
    await withWorkspaceTx(db, { userId: A.userId, workspaceId: A.workspaceId }, async (tx, ctx) => {
      const trDone = await insertRow(tx, ctx, triageResults, {
        ticketId: tVisible,
        runNo: 1,
        trigger: 'created',
        status: 'done',
      });
      await insertRow(tx, ctx, triageResults, {
        ticketId: tHidden,
        runNo: 1,
        trigger: 'created',
        status: 'failed',
        errorCode: 'timeout',
      });
      await insertRow(tx, ctx, triageDecisions, {
        triageResultId: trDone.id,
        ticketId: tVisible,
        key: 'severity',
        action: 'adopted',
        value: 'P1',
        previous: 'P2',
        byUser: adminId,
      });
      await insertRow(tx, ctx, triageDecisions, {
        triageResultId: trDone.id,
        ticketId: tVisible,
        key: 'kind',
        action: 'changed',
        value: 'requirement',
        previous: 'bug',
        byUser: adminId,
      });
      await insertRow(tx, ctx, infoRequests, {
        ticketId: tVisible,
        triageResultId: trDone.id,
        keys: ['repro_steps', 'account'],
        channel: 'in_app',
        status: 'answered',
        body: '请问复现步骤',
      });
    });

    const statsOwner = (await call('GET', `${wsA()}/team-agent/stats?days=7`, A.userId))
      .body as unknown as TeamAgentStats;
    expect(statsOwner).toMatchObject({
      days: 7,
      triaged: 1,
      failed: 1,
      adopted: 1,
      changed: 1,
      asked: 1,
      answered: 1,
      rules_active: 30,
      rules_pending: 0,
    });
    expect(statsOwner.recent.map((x) => x.ticket_id)).toEqual(
      expect.arrayContaining([tVisible, tHidden]),
    );
    // member 看不到 hiddenProjectId，recent 里不能出现 tHidden
    const statsMember = (await call('GET', `${wsA()}/team-agent/stats?days=7`, memberId))
      .body as unknown as TeamAgentStats;
    expect(statsMember.recent.map((x) => x.ticket_id)).toContain(tVisible);
    expect(statsMember.recent.map((x) => x.ticket_id)).not.toContain(tHidden);
    // 恢复开启，供后续用例使用
    expect((await call('PATCH', `${wsA()}/team-agent`, adminId, { enabled: true })).status).toBe(
      200,
    );
  });

  it('多租户隔离：另一个空间读不到本空间的规则、设置和分诊结果', async () => {
    expect((await call('GET', `${wsA()}/team-agent`, B.userId)).status).toBe(404);
    expect((await call('PATCH', `${wsA()}/team-agent`, B.userId, { enabled: false })).status).toBe(
      404,
    );
    expect((await call('GET', `${wsA()}/team-agent/stats`, B.userId)).status).toBe(404);
    expect((await call('GET', `${wsA()}/team-agent/rules`, B.userId)).status).toBe(404);

    const bRules = (await call('GET', `${wsB()}/team-agent/rules`, B.userId))
      .body as unknown as TriageRuleList;
    expect(bRules.items).toEqual([]);
    expect(bRules.active_count).toBe(0);

    const bStats = (await call('GET', `${wsB()}/team-agent/stats`, B.userId))
      .body as unknown as TeamAgentStats;
    expect(bStats).toMatchObject({ triaged: 0, failed: 0, adopted: 0, asked: 0, recent: [] });

    // 直接走 B 空间事务查四张分诊表，一行 A 的数据都看不到
    const seenInB = await withWorkspaceTx(
      db,
      { userId: B.userId, workspaceId: B.workspaceId },
      async (tx) => ({
        rules: await tx.select().from(triageRules),
        results: await tx.select().from(triageResults),
        decisions: await tx.select().from(triageDecisions),
        requests: await tx.select().from(infoRequests),
      }),
    );
    expect(seenInB).toEqual({ rules: [], results: [], decisions: [], requests: [] });
  });

  it('没负责人的收单单排 waiting_owner（不兜底创建人）、指定后以他开修、项目设兜底后放行并以兜底人开修', async () => {
    // 本用例测无负责人排队 waiting_owner，不等待分诊回合（wait_before_fix_min = 0）
    expect(
      (await call('PATCH', `${wsA()}/team-agent`, adminId, { wait_before_fix_min: 0 })).status,
    ).toBe(200);
    const policyUrl = `${wsA()}/projects/${A.projectId}/no-owner-policy`;
    const initialPolicy = (await call('GET', policyUrl, A.userId))
      .body as unknown as ProjectNoOwnerPolicyView;
    // 默认由系统自己算；这里看的是改成「等人指定」以后
    expect(initialPolicy).toMatchObject({
      policy: 'auto',
      fallback_owner_user_id: null,
      fallback_owner_name: null,
      can_manage: true,
    });
    expect((await call('PUT', policyUrl, leadId, { policy: 'wait' })).status).toBe(200);

    // 1. 收进两张「有测试人（created_by = testerId）但无负责人」的工单
    const rWait1 = report({
      tags: ['triage'],
      testers: [{ external_id: 'u-tester', display: 'Tester' }],
    });
    const rWait2 = report({
      tags: ['triage'],
      testers: [{ external_id: 'u-tester', display: 'Tester' }],
    });
    platform.reports.push(rWait1, rWait2);
    await collectNow();

    const findTicket = async (extId: string) =>
      (
        await su.query<{
          id: string;
          status: string;
          created_by: string | null;
        }>(`select id, status, created_by from tickets where external_id = $1`, [extId])
      ).rows[0]!;
    const roundOf = async (ticketId: string) =>
      (
        await su.query<{
          status: string;
          queue_reason: string | null;
          flow_instance_id: string | null;
        }>(`select status, queue_reason, flow_instance_id from rounds where ticket_id = $1`, [
          ticketId,
        ])
      ).rows[0]!;

    const t1 = await findTicket(rWait1.external_id);
    const t2 = await findTicket(rWait2.external_id);
    // 即使 created_by = testerId，也不兜底给测试人：必须排队 waiting_owner
    expect(t1).toMatchObject({ status: 'pending', created_by: testerId });
    expect(await roundOf(t1.id)).toEqual({
      status: 'queued',
      queue_reason: 'waiting_owner',
      flow_instance_id: null,
    });
    expect(t2).toMatchObject({ status: 'pending', created_by: testerId });
    expect(await roundOf(t2.id)).toEqual({
      status: 'queued',
      queue_reason: 'waiting_owner',
      flow_instance_id: null,
    });

    const d1Before = (await call('GET', `${wsA()}/tickets/${t1.id}`, A.userId))
      .body as unknown as TicketDetail;
    expect(d1Before.rounds[0]?.queue_reason).toBe('waiting_owner');

    // 2. 指定负责人：member 没有 core:tickets:assign 返回 403；proj_lead 临时指定给 fixer 后马上开修，AI 任务以 fixer 身份开
    const issues = (await call('GET', `${wsA()}/identity-issues`, A.userId)).body
      .items as IdentityIssueRow[];
    const issue1 = issues.find((x) => x.ticket_id === t1.id)!;
    expect(
      (
        await call('POST', `${wsA()}/identity-issues/${issue1.id}/resolve`, memberId, {
          action: 'temp_override',
          user_id: fixerId,
        })
      ).status,
    ).toBe(403);
    const assigned = await call('POST', `${wsA()}/identity-issues/${issue1.id}/resolve`, leadId, {
      action: 'temp_override',
      user_id: fixerId,
    });
    expect(assigned.status).toBe(200);

    const r1After = await roundOf(t1.id);
    expect(r1After.status).toBe('fixing');
    expect(r1After.queue_reason).toBeNull();
    expect(r1After.flow_instance_id).toBeTruthy();

    const task1 = await advancePrepareAndOpenTask(r1After.flow_instance_id!);
    expect(task1.owner_user_id).toBe(fixerId);
    expect(task1.owner_user_id).not.toBe(testerId);

    // 2b. 关联身份（way out ①）同样马上放行 waiting_owner 并以关联成员身份开修
    const rBind = report({
      tags: ['triage'],
      fixers: [{ external_id: 'u-unbound-dev', display: 'UnboundDev' }],
      testers: [{ external_id: 'u-tester', display: 'Tester' }],
    });
    platform.reports.push(rBind);
    await collectNow();
    const tBind = await findTicket(rBind.external_id);
    expect(await roundOf(tBind.id)).toEqual({
      status: 'queued',
      queue_reason: 'waiting_owner',
      flow_instance_id: null,
    });
    const issues2 = (await call('GET', `${wsA()}/identity-issues`, A.userId)).body
      .items as IdentityIssueRow[];
    const bindIssue = issues2.find((x) => x.ticket_id === tBind.id)!;
    const bound = await call('POST', `${wsA()}/identity-issues/${bindIssue.id}/resolve`, A.userId, {
      action: 'bind',
      user_id: fixerId,
    });
    expect(bound.status).toBe(200);
    const rBindAfter = await roundOf(tBind.id);
    expect(rBindAfter.status).toBe('fixing');
    expect(rBindAfter.queue_reason).toBeNull();
    const taskBind = await advancePrepareAndOpenTask(rBindAfter.flow_instance_id!);
    expect(taskBind.owner_user_id).toBe(fixerId);

    // 3. 项目「没负责人的单」校验：无权限 403、fallback 不选人 400、非本项目成员 422
    expect(
      (
        await call('PUT', policyUrl, memberId, {
          policy: 'fallback',
          fallback_owner_user_id: fallbackId,
        })
      ).status,
    ).toBe(403);
    expect((await call('PUT', policyUrl, leadId, { policy: 'fallback' })).body.code).toBe(
      'project.fallback_owner_required',
    );
    const notMember = await call('PUT', policyUrl, leadId, {
      policy: 'fallback',
      fallback_owner_user_id: outsiderId,
    });
    expect(notMember.status).toBe(422);
    expect(notMember.body.code).toBe('project.fallback_owner_not_member');

    // 4. 设成 fallback（交给 fallbackId）：已在 waiting_owner 排队的 t2 一起放行，以 fallbackId 开修
    const savedPolicy = await call('PUT', policyUrl, leadId, {
      policy: 'fallback',
      fallback_owner_user_id: fallbackId,
    });
    expect(savedPolicy.status).toBe(200);
    expect(savedPolicy.body).toMatchObject({
      policy: 'fallback',
      fallback_owner_user_id: fallbackId,
      fallback_owner_name: 'Fallback',
    });

    const r2After = await roundOf(t2.id);
    expect(r2After.status).toBe('fixing');
    expect(r2After.queue_reason).toBeNull();
    expect(r2After.flow_instance_id).toBeTruthy();
    const task2 = await advancePrepareAndOpenTask(r2After.flow_instance_id!);
    expect(task2.owner_user_id).toBe(fallbackId);

    // 5. 之后再收进一张没负责人的单 t3：直接以兜底人开修，不排 waiting_owner
    const rFallback = report({
      tags: ['triage'],
      testers: [{ external_id: 'u-tester', display: 'Tester' }],
    });
    platform.reports.push(rFallback);
    await collectNow();

    const t3 = await findTicket(rFallback.external_id);
    expect(t3.status).toBe('fixing');
    const r3 = await roundOf(t3.id);
    expect(r3.status).toBe('fixing');
    expect(r3.queue_reason).toBeNull();
    expect(r3.flow_instance_id).toBeTruthy();
    const task3 = await advancePrepareAndOpenTask(r3.flow_instance_id!);
    expect(task3.owner_user_id).toBe(fallbackId);

    // 6. 兜底人后来被移出这个项目（看不到项目了）：再收进来的无负责人单不交给他，回到 waiting_owner
    await withWorkspaceTx(db, { userId: A.userId, workspaceId: A.workspaceId }, async (tx, ctx) => {
      const bindings = await tx
        .select({ id: roleBindings.id })
        .from(roleBindings)
        .where(
          and(
            eq(roleBindings.userId, fallbackId),
            eq(roleBindings.scopeType, 'project'),
            isNull(roleBindings.deletedAt),
          ),
        );
      expect(bindings.length).toBeGreaterThan(0);
      for (const b of bindings) await softDelete(tx, ctx, roleBindings, b.id);
    });
    const rGone = report({
      tags: ['triage'],
      testers: [{ external_id: 'u-tester', display: 'Tester' }],
    });
    platform.reports.push(rGone);
    await collectNow();
    const t4 = await findTicket(rGone.external_id);
    expect(t4.status).toBe('pending');
    expect(await roundOf(t4.id)).toEqual({
      status: 'queued',
      queue_reason: 'waiting_owner',
      flow_instance_id: null,
    });

    // 所有写入均留有操作记录，无审计漏记
    const leaks = await withWorkspaceTx(
      db,
      { userId: A.userId, workspaceId: A.workspaceId },
      (tx) => findUnmatchedProbes(tx),
    );
    expect(leaks).toEqual([]);
  });
});
