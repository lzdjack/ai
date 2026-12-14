// What the Host API tells of AI usage (06 §12 usage:read, M2o-2), tried with fixtures/plugins/usage-probe
// (the Token cost plugin itself, which prices it, is served by the official integrations and tested
// there, M2u-4): a call reads the AI steps of its own project's tickets and the workspace's assistant
// answers; who lacks the plugin's keys is refused; another project's steps are never in it. A top-bar
// capsule (M2s-4) reads across the projects its viewer sees and holds the key in, and nothing else.
import type { HostUsage, McpToolResult, RenderViewResult } from '@cloudcraft/core-protocol';
import { eq } from 'drizzle-orm';
import path from 'node:path';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.ts';
import { createDb, withWorkspaceTx, type Db } from '../src/db/client.ts';
import {
  aiRecordEntries,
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
import { newAiSession } from './ai/seed.ts';
import { createTestDb, type TestDb } from './db.ts';
import {
  PLAN,
  seedSpace,
  servePlugins,
  testAccounts,
  testSources,
  type Space,
} from './fixtures.ts';

const ID = 'usage-probe';
const ENTRY = path.resolve(import.meta.dirname, '../../../fixtures/plugins/usage-probe/index.ts');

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
const usage = async () => {
  const r = await press('usage', {});
  expect(r.status, JSON.stringify(r)).toBe(200);
  return r.result.structuredContent as unknown as HostUsage;
};
let stopPlugins: (() => Promise<void>) | undefined;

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
  stopPlugins = await servePlugins(db, sources, [ENTRY]);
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
  });
  const { durableSessionId } = await newAiSession(db, A);
  await withWorkspaceTx(db, { userId: A.userId, workspaceId: A.workspaceId }, (tx) =>
    tx.insert(aiRecordEntries).values({
      workspaceId: A.workspaceId,
      durableSessionId,
      id: 1,
      conversationId: 1,
      commitSeq: 1,
      record: {
        kind: 'pi.assistant',
        model: [
          {
            role: 'assistant',
            content: [],
            model: 'fix-model',
            usage: { input: 1_000_000, output: 0, cacheRead: 0 },
            timestamp: Date.now(),
          },
        ],
      },
    }),
  );
});
afterAll(async () => {
  await stopPlugins?.();
  await server?.close();
  await su?.end();
  await db?.close();
  await t?.drop();
});

describe('用量接口（M2o-2）', () => {
  it('只读到本项目的单和工作空间的助手用量；没有插件权限的被拒', async () => {
    const inst = await call('POST', `${ws()}/modules/${ID}/install`, {
      host_scopes: ['usage:read'],
    });
    expect(inst.status, JSON.stringify(inst.body)).toBe(201);
    // nobody holds the plugin's keys until a role is given them, the owner included
    expect((await press('usage', {})).status).toBe(403);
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
    const u = await usage();
    expect(u.runs).toMatchObject([
      {
        ticket_no: 'M-1',
        round_no: 1,
        model: 'fix-model',
        input: 2_000_000,
        output: 100_000,
        cache_read: 1_000_000,
      },
    ]);
    expect(u.assistant).toMatchObject([{ model: 'fix-model', input: 1_000_000, output: 0 }]);
    expect((await press('usage', {}, other)).result.structuredContent).toMatchObject({
      runs: [{ ticket_no: 'M-2' }],
    });
  }, 40_000);

  it('顶栏胶囊只读看的人能看、也有插件权限的项目', async () => {
    const capsule = (auth = owner) =>
      call('POST', `${ws()}/modules/${ID}/views/today/render`, {}, auth);
    let third = '';
    let viewer = '';
    let stranger = '';
    await withWorkspaceTx(db, { userId: A.userId, workspaceId: A.workspaceId }, async (tx, ctx) => {
      // a project the owner sees but holds no key of the plugin in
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
    await spent(third, 3, { input: 5_000_000, output: 0, cacheRead: 0 });

    const text = async (auth: string) => {
      const r = await capsule(auth);
      expect(r.status, JSON.stringify(r.body)).toBe(200);
      return (r.body as unknown as RenderViewResult).content?.text;
    };
    // A and P2, not P3; the assistant's answers are the workspace's
    expect(await text(owner)).toBe('M-1,M-2 · 助手 1');
    expect(await text(viewer)).toBe('M-1 · 助手 1');
    // who holds the key nowhere has no capsule
    expect((await capsule(stranger)).body.code).toBe('auth.forbidden');
  }, 40_000);
});
