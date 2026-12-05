// The official Token cost plugin (06 §12, M2o-2): it reads what the project's AI steps and the
// workspace's assistant counted through the Host API (usage:read), prices it with the price in
// force when each step ran, and keeps the price history in its own storage. Who lacks its keys is
// refused; another project's steps are never in the sums. Its top-bar capsule (M2s-4) sums today
// across the projects its viewer sees and holds its key in, and nothing else.
import type { McpToolResult, RenderViewResult, TokenCostSummary } from '@cloudcraft/core-protocol';
import { eq } from 'drizzle-orm';
import path from 'node:path';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.ts';
import { createDb, withWorkspaceTx, type Db } from '../src/db/client.ts';
import {
  assistantMessages,
  assistantSessions,
  nodeRuns,
  projects,
  roleBindings,
  roles,
  rounds,
  tickets,
  users,
  workspaceMembers,
} from '../src/db/schema/index.ts';
import { insertRow } from '../src/db/write.ts';
import { pgOrchestrator } from '../src/orchestrator/flow.ts';
import { signAccessToken } from '../src/service/auth-crypto.ts';
import type { PluginSettings } from '../src/service/plugin-event-service.ts';
import { loadModules } from '../src/service/plugins.ts';
import { createTestDb, type TestDb } from './db.ts';
import { PLAN, seedSpace, testAccounts, testSources, type Space } from './fixtures.ts';

const ID = 'module-token-cost';
const ENTRY = path.resolve(import.meta.dirname, '../../../plugins/module-token-cost/src/index.ts');

let t: TestDb;
let db: Db;
let su: pg.Client;
let A: Space;
let other = '';
let server: ReturnType<typeof buildApp>;
let owner = '';
const { settings } = testAccounts();
const sources = testSources(new Map());
const plugins: PluginSettings = {
  hostUrl: '',
  timeoutMs: 5000,
  attempts: 1,
  retrySeconds: 1,
  concurrency: 4,
  memoryMb: 64,
  stepTimeoutMs: 5000,
  stepAttempts: 1,
};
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
const press = async (tool: string, args: object, project = A.projectId) => {
  const r = await call('POST', `${ws()}/modules/${ID}/tools/${tool}/call`, {
    project_id: project,
    arguments: args,
  });
  return { status: r.status, result: r.body as unknown as McpToolResult };
};
const summary = async (days = 7) => {
  const r = await press('summary', { days });
  expect(r.status, JSON.stringify(r)).toBe(200);
  return r.result.structuredContent as unknown as TokenCostSummary;
};

/** A ticket of a project with one round whose AI step counted `usage` with `model`. */
async function spent(projectId: string, no: number, usage: object, model = 'fix-model') {
  await withWorkspaceTx(db, { userId: A.userId, workspaceId: A.workspaceId }, async (tx, ctx) => {
    const flowId = await pgOrchestrator.startFlow(tx, ctx, {
      projectId,
      kind: 'round',
      plan: PLAN,
    });
    const tk = await insertRow(tx, ctx, tickets, {
      projectId,
      title: `单 ${no}`,
      seqNo: no,
      status: 'in_review',
      currentRound: 1,
    });
    await insertRow(tx, ctx, rounds, {
      projectId,
      ticketId: tk.id,
      roundNo: 1,
      status: 'delivered',
      flowInstanceId: flowId,
    });
    await insertRow(tx, ctx, nodeRuns, {
      projectId,
      flowInstanceId: flowId,
      nodeKey: `ai-${no}`,
      nodeKind: 'ai_fix',
      attemptNo: 1,
      status: 'done',
      finishedAt: new Date(),
      structuredOutput: { model, usage },
    });
  });
}

beforeAll(async () => {
  t = await createTestDb();
  db = createDb(t.appUrl, { max: 8 });
  su = new pg.Client({ connectionString: t.superUrl });
  await su.connect();
  A = await seedSpace(db, 'cost-a');
  const loaded = await loadModules([ENTRY]);
  sources.modules = loaded.manifests;
  sources.moduleEntries = loaded.entries;
  server = buildApp({
    db,
    runner: { leaseSeconds: 30, pollMs: 100 },
    accounts: settings,
    sources,
    plugins,
  });
  plugins.hostUrl = `${await server.listen({ port: 0, host: '127.0.0.1' })}/v1/host`;
  owner = signAccessToken(settings, A.userId);
  await withWorkspaceTx(db, { userId: A.userId, workspaceId: A.workspaceId }, async (tx, ctx) => {
    other = (await insertRow(tx, ctx, projects, { name: 'P2', slug: 'p2' })).id;
    const s = await insertRow(tx, ctx, assistantSessions, { userId: A.userId, scope: 'global' });
    await insertRow(tx, ctx, assistantMessages, {
      sessionId: s.id,
      userId: A.userId,
      role: 'assistant',
      model: 'fix-model',
      usage: { input: 1_000_000, output: 0, cacheRead: 0 },
    });
  });
});
afterAll(async () => {
  await server?.close();
  await su?.end();
  await db?.close();
  await t?.drop();
});

describe('Token 费用插件（M2o-2）', () => {
  it('按当时的单价算每张单和每天；没单价的模型按 ¥0 并列出来；别的项目不算进来', async () => {
    const inst = await call('POST', `${ws()}/modules/${ID}/install`, {
      host_scopes: ['usage:read', 'storage.get', 'storage.put'],
    });
    expect(inst.status, JSON.stringify(inst.body)).toBe(201);
    // nobody holds the plugin's keys until a role is given them, the owner included
    expect((await press('summary', { days: 7 })).status).toBe(403);
    await withWorkspaceTx(db, { userId: A.userId, workspaceId: A.workspaceId }, async (tx, ctx) => {
      const role = await insertRow(tx, ctx, roles, {
        key: 'cost',
        name: '费用',
        permissions: [`ext:${ID}:view`],
      });
      for (const scopeId of [A.projectId, other])
        await insertRow(tx, ctx, roleBindings, {
          userId: A.userId,
          roleId: role.id,
          scopeType: 'project',
          scopeId,
        });
    });

    await spent(A.projectId, 1, { input: 2_000_000, output: 100_000, cacheRead: 1_000_000 });
    await spent(other, 2, { input: 9_000_000, output: 9_000_000, cacheRead: 0 });
    const before = await summary();
    expect(before.top.map((x) => x.ticket_no)).toEqual(['M-1']);
    expect(before.top[0]!.input).toBe(3_000_000);
    expect(before.period.cost).toBe(0);
    expect(before.unpriced).toEqual(['fix-model']);
    expect(before.daily).toHaveLength(7);

    // only who may manage it sets a price
    expect((await press('set-price', { model: 'fix-model', input: 2, output: 10 })).status).toBe(
      403,
    );
    await su.query(
      `update roles set permissions = permissions || array['ext:${ID}:manage'] where key = 'cost'`,
    );
    const set = await press('set-price', { model: 'fix-model', input: 2, output: 10 });
    expect(set.status, JSON.stringify(set)).toBe(200);
    // a step that ran before the price is still at ¥0; one after it is charged
    expect((await summary()).period.cost).toBe(0);
    await spent(A.projectId, 3, { input: 1_000_000, output: 200_000, cacheRead: 500_000 });
    const after = await summary();
    // (1M + 0.5M) × ¥2 + 0.2M × ¥10 = ¥5; M-1 ran today too, at ¥0
    expect(after.today).toMatchObject({ cost: 5, tickets: 2, rounds: 2 });
    expect(after.top[0]).toMatchObject({ ticket_no: 'M-3', cost: 5, rounds: 1 });
    expect(after.prices).toMatchObject([{ model: 'fix-model', input: 2, output: 10 }]);
    expect(after.unpriced).toEqual([]);
    // the assistant's answer of today, priced at the day's price: 1M × ¥2
    expect(after.assistant).toEqual({ cost: 2, today: 2 });
    expect(after.period.cost).toBe(5);
  }, 40_000);

  it('顶栏胶囊只汇总看的人能看、也有权限看费用的项目', async () => {
    const capsule = (auth = owner) =>
      call('POST', `${ws()}/modules/${ID}/views/today/render`, {}, auth);
    let third = '';
    let viewer = '';
    let stranger = '';
    await withWorkspaceTx(db, { userId: A.userId, workspaceId: A.workspaceId }, async (tx, ctx) => {
      // a project the owner sees but holds no cost key in
      third = (await insertRow(tx, ctx, projects, { name: 'P3', slug: 'p3' })).id;
      const [role] = await tx.select().from(roles).where(eq(roles.key, 'cost'));
      for (const [who, bound] of [
        ['viewer', [A.projectId]],
        ['stranger', []],
      ] as const) {
        const [u] = await db.orm
          .insert(users)
          .values({ email: `${who}@cost.test`, displayName: who })
          .returning();
        await insertRow(tx, ctx, workspaceMembers, { userId: u!.id });
        for (const scopeId of bound)
          await insertRow(tx, ctx, roleBindings, {
            userId: u!.id,
            roleId: role!.id,
            scopeType: 'project',
            scopeId,
          });
        if (who === 'viewer') viewer = signAccessToken(settings, u!.id);
        else stranger = signAccessToken(settings, u!.id);
      }
    });
    // ¥2 in the other project the owner may look at; ¥10 in the one they may not
    await spent(other, 4, { input: 1_000_000, output: 0, cacheRead: 0 });
    await spent(third, 5, { input: 5_000_000, output: 0, cacheRead: 0 });

    const text = async (auth: string) => {
      const r = await capsule(auth);
      expect(r.status, JSON.stringify(r.body)).toBe(200);
      return (r.body as unknown as RenderViewResult).content?.text;
    };
    // A ¥5 + P2 ¥2 + the assistant's ¥2; P3 is not in it
    expect(await text(owner)).toBe('今日费用 ¥9.0');
    // only A, and the assistant's (it is the workspace's)
    expect(await text(viewer)).toBe('今日费用 ¥7.0');
    // who holds the key nowhere has no capsule
    expect((await capsule(stranger)).body.code).toBe('auth.forbidden');
  }, 40_000);
});
