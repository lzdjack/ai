// DP11c 测试 1（06 §17.1 第 7 条、第 16 条第 5 项）：
// 全程使用演练假模型（fauxProvider），绝不调用真实模型。
// - read_ticket 返回 labels_catalog（只含本空间配置的标签，上限 TRIAGE_LABEL_CATALOG_MAX = 200）
// - 内置 Skill「收单分诊」升级到 v2，第 5 步写明从 read_ticket.labels_catalog 挑标签
// - 脚本模型按目录建议标签（同时夹带一个目录外标签）→ 目录内标签保留并生效，目录外标签丢掉
// - triage_results.model 在跟随主模型（settings.model = null）时也写成实际模型名（非 null），usage 有 input / output token 数
import os from 'node:os';
import {
  defaultTeamAgentSettings,
  type AiGuardView,
  type CodeSourceConnector,
  type TicketDetail,
  type TicketTriageView,
} from '@cloudcraft/core-protocol';
import {
  fauxAssistantMessage,
  fauxProvider,
  fauxText,
  fauxToolCall,
} from '@cloudcraft/durable-session/testing';
import pg from 'pg';
import { Type } from 'typebox';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { AI_WORKER_DEFAULTS } from '../src/ai/settings.ts';
import { TRIAGE_LABEL_CATALOG_MAX, triageTools } from '../src/ai/triage-tools.ts';
import { aiWaker, type AiWaker } from '../src/ai/wake.ts';
import { startAiWorker, type AiWorker } from '../src/ai/worker.ts';
import { workTools } from '../src/ai/work-tools.ts';
import { buildApp } from '../src/app.ts';
import { createDb, withWorkspaceTx, type Db } from '../src/db/client.ts';
import {
  notifications as pgNotifications,
  type Notifications,
} from '../src/realtime/notifications.ts';
import { signAccessToken } from '../src/service/auth-crypto.ts';
import { resolveStageSkill } from '../src/service/skill-stages.ts';
import {
  DEFAULT_TRIAGE_SETTINGS,
  runTriage,
  type TriageSettings,
} from '../src/service/triage-service.ts';
import { localVault } from '../src/service/vault.ts';
import { createTestDb, type TestDb } from './db.ts';
import { seedSpace, testAccounts, testSources, type Space } from './fixtures.ts';
import { newTicket } from './new-ticket.ts';

const faux = fauxProvider({ tokensPerSecond: 2000 });
type FauxResponse = Parameters<typeof faux.setResponses>[0][number];
type FauxFn = Extract<FauxResponse, (...a: never[]) => unknown>;
type FauxContext = Parameters<FauxFn>[0];
type FauxMsg = FauxContext['messages'][number];

const msgText = (m: FauxMsg) =>
  typeof m.content === 'string'
    ? m.content
    : m.content.map((b) => ('text' in b ? b.text : '')).join('\n');

let modelHandler: ((ctx: FauxContext) => ReturnType<FauxFn>) | null = null;
const dispatchModel: FauxFn = (context) => {
  faux.appendResponses([dispatchModel]);
  const sysMsgs = context.messages.filter((m) => m.role === 'system');
  const systemPrompt = sysMsgs
    .map((m) => [msgText(m), ...Object.values(m.sections ?? {}).filter(Boolean)].join('\n'))
    .join('\n');
  if (!systemPrompt.includes('team intake-triage colleague')) {
    return fauxAssistantMessage([fauxText('idle')]);
  }
  if (!modelHandler) return fauxAssistantMessage([fauxText('idle')]);
  return modelHandler(context);
};
faux.setResponses([dispatchModel]);

function currentTurnCalls(context: FauxContext) {
  const start = context.messages.findLastIndex((m) => m.role === 'user');
  const slice = start >= 0 ? context.messages.slice(start + 1) : context.messages;
  return slice
    .filter((m) => m.role === 'toolResult')
    .map((m) => ({ id: m.toolCallId, name: m.toolName, ok: !m.isError, text: msgText(m) }));
}

const fakeCodeConnector: CodeSourceConnector = {
  manifest: {
    id: 'code-fake-dp11c',
    name: 'FakeGit',
    category: 'code_source',
    configSchema: Type.Object({}),
    authSchema: Type.Object({ token: Type.String() }),
  },
  verify: async () => ({
    ok: true,
    latency_ms: 1,
    identity: 'bot',
    scopes: ['api'],
    has_merge_perm: true,
    visible_repo_count: 1,
  }),
  listRepos: async () => ({ items: [], has_more: false }),
  getRepo: async (_c, _k, id) => ({
    remote_id: id,
    path: 'acme/web',
    name: 'web',
    description: null,
    default_branch: 'main',
    clone_url: 'https://git.test/acme/web.git',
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

let t: TestDb;
let db: Db;
let workerDb: Db;
let su: pg.Pool;
let notes: Notifications;
let waker: AiWaker;
let worker: AiWorker;
let app: ReturnType<typeof buildApp>;
let A: Space;

const TRIAGE_CFG: TriageSettings = { ...DEFAULT_TRIAGE_SETTINGS, maxResubmit: 3 };
const accounts = testAccounts().settings;
const sources = testSources(new Map([[fakeCodeConnector.manifest.id, fakeCodeConnector]]));
const wsA = () => `/v1/workspaces/${A.workspaceId}`;
const tokenOf = (userId: string) => signAccessToken(accounts, userId);

async function call(
  method: 'GET' | 'POST' | 'PATCH' | 'PUT',
  url: string,
  userId: string,
  body?: Record<string, unknown>,
) {
  const res = await app.inject({
    method,
    url,
    headers: {
      authorization: `Bearer ${tokenOf(userId)}`,
      ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
    },
    ...(body !== undefined ? { payload: body } : {}),
  });
  return { status: res.statusCode, body: res.json() as Record<string, unknown> };
}

async function pumpTriageUntil(
  ticketId: string,
  predicate: (v: TicketTriageView) => boolean,
  timeoutMs = 15_000,
): Promise<TicketTriageView> {
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    await runTriage(db, TRIAGE_CFG, 'test-sys', waker);
    const res = await call('GET', `${wsA()}/tickets/${ticketId}/triage`, A.userId);
    const view = res.body as unknown as TicketTriageView;
    if (predicate(view)) return view;
    if (view.latest?.status === 'failed') {
      const ed = (
        await su.query<{ error_detail: string | null }>(
          `select error_detail from triage_results where id = $1`,
          [view.latest.id],
        )
      ).rows[0]?.error_detail;
      throw new Error(`triage failed: ${view.latest.error_code} ${ed ?? ''}`);
    }
    await new Promise((r) => setTimeout(r, 120));
  }
  throw new Error('pumpTriageUntil timeout');
}

beforeAll(async () => {
  t = await createTestDb();
  db = createDb(t.appUrl, { max: 12 });
  workerDb = createDb(`${t.appUrl}?application_name=dp11c-triage-worker`, { max: 16 });
  su = new pg.Pool({ connectionString: t.superUrl, max: 6 });
  waker = aiWaker(db);

  A = await seedSpace(db, 'dp11c-a', { triage: true });

  app = buildApp({
    db,
    runner: { leaseSeconds: 30, pollMs: 100 },
    accounts,
    sources,
    evidenceDir: os.tmpdir(),
  });
  await app.ready();

  // 挂仓库以便手动建单
  const codeConn = await call('POST', `${wsA()}/connectors`, A.userId, {
    plugin_id: 'code-fake-dp11c',
    name: 'FakeGit',
    config: {},
    credential: { token: 'x' },
  });
  expect(codeConn.status).toBe(201);
  const att = await call('POST', `${wsA()}/repos/batch-attach`, A.userId, {
    connector_id: codeConn.body.id,
    remote_ids: ['repo-1'],
  });
  expect(att.status).toBe(201);
  const repoId = (att.body.items as { id: string }[])[0]!.id;
  await call('PATCH', `${wsA()}/repos/${repoId}`, A.userId, {
    access_mode: 'read_write',
    project_id: A.projectId,
  });

  notes = pgNotifications(workerDb);
  const workDeps = {
    db: workerDb,
    vault: localVault(workerDb, sources, undefined),
    plugins: undefined,
    evidenceDir: os.tmpdir(),
  };
  worker = await startAiWorker({
    db: workerDb,
    settings: {
      ...AI_WORKER_DEFAULTS,
      pollMs: 60,
      modelRetryMs: 50,
      failureBackoffMs: 100,
      triageTurnMs: 30_000,
      triageMaxModelCalls: 12,
    },
    name: 'dp11c-worker',
    notifications: notes,
    tools: [...workTools(workDeps), ...triageTools({ db: workerDb, triage: TRIAGE_CFG })],
    reviewer: null,
    streams: () => faux.provider,
    onError: (e) => {
      throw e;
    },
  });
}, 60_000);

afterEach(() => {
  modelHandler = null;
});

afterAll(async () => {
  await worker?.stop();
  await notes?.close();
  await app?.close();
  await su?.end();
  await workerDb?.close();
  await db?.close();
  await t?.drop();
});

describe('DP11c 分诊标签目录、内置 Skill 与模型/用量入库（06 §17.1 第 7 条）', () => {
  it('read_ticket 返回 labels_catalog；目录内标签写上、目录外标签丢掉；triage_results 记模型与 token 用量', async () => {
    expect(TRIAGE_LABEL_CATALOG_MAX).toBe(200);

    // 确认内置「收单分诊」Skill 是第 3 版（SE3b 加了找代码的做法）且指向 read_ticket 的 labels_catalog
    const skill = await withWorkspaceTx(
      db,
      { userId: A.userId, workspaceId: A.workspaceId },
      (tx, ctx) => resolveStageSkill(tx, ctx, 'triage'),
    );
    expect(skill.version).toBe(4);
    expect(skill.body).toContain('read_ticket');
    expect(skill.body).toContain('labels_catalog');

    // 配置团队同事：model 留空（跟随主模型），labels 自动生效，目录含「前端」「性能」「权限」
    const cur = (await call('GET', `${wsA()}/team-agent`, A.userId)).body as { rev: number };
    const upd = await call('PATCH', `${wsA()}/team-agent`, A.userId, {
      rev: cur.rev,
      enabled: true,
      model: null,
      labels: ['前端', '性能', '权限'],
      apply: {
        ...defaultTeamAgentSettings().apply,
        labels: 'auto',
      },
    });
    expect(upd.status).toBe(200);

    // 捕获 read_ticket 返回的 labels_catalog
    let seenCatalog: Array<{ key: string; name: string }> | null = null;
    modelHandler = (ctx) => {
      const calls = currentTurnCalls(ctx);
      const withUsage = (
        msg: ReturnType<typeof fauxAssistantMessage>,
        input: number,
        output: number,
      ) => ({
        ...msg,
        model: 'triage-script-model',
        usage: {
          input,
          output,
          cacheRead: 0,
          cacheWrite: 0,
          totalTokens: input + output,
          cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
        },
      });
      const readRes = calls.find((c) => c.name === 'read_ticket');
      if (!readRes) {
        return withUsage(
          fauxAssistantMessage([fauxToolCall('read_ticket', {})], { stopReason: 'toolUse' }),
          110,
          25,
        );
      }
      const jsonMatch = readRes.text.match(/\{[\s\S]*\}/);
      if (jsonMatch) {
        const parsed = JSON.parse(jsonMatch[0]) as {
          labels_catalog?: Array<{ key: string; name: string }>;
        };
        seenCatalog = parsed.labels_catalog ?? null;
      }
      const submitted = calls.find((c) => c.name === 'submit_triage');
      if (!submitted) {
        return withUsage(
          fauxAssistantMessage(
            [
              fauxToolCall('submit_triage', {
                summary: '前端页面导出卡顿，按标签目录标为前端与性能',
                fields: [
                  {
                    key: 'labels',
                    value: ['前端', '目录外乱编的标签', '性能'],
                    reason: '命中标签目录里的前端和性能',
                    confidence: 'high',
                    source: readRes.id,
                  },
                ],
                similar: [],
                missing: [],
              }),
            ],
            { stopReason: 'toolUse' },
          ),
          240,
          85,
        );
      }
      return withUsage(fauxAssistantMessage([fauxText('已完成分诊。')]), 180, 20);
    };

    const created = await newTicket(db, A, {
      title: '大数据量导出页面卡顿',
      body: '前端表格渲染 5000 行时明显掉帧',
    });
    const ticketId = created.id as string;

    const view = await pumpTriageUntil(ticketId, (v) => v.latest?.status === 'done');
    expect(seenCatalog).toEqual([
      { key: '前端', name: '前端' },
      { key: '性能', name: '性能' },
      { key: '权限', name: '权限' },
    ]);

    // 目录内的标签写上，目录外的丢掉
    const detail = (await call('GET', `${wsA()}/tickets/${ticketId}`, A.userId))
      .body as unknown as TicketDetail;
    expect(detail.labels).toEqual(['前端', '性能']);

    // triage_results.model 非空、usage 有 token 数（fauxProvider 带 sessionId 时输入记入 cacheRead/cacheWrite）
    const row = (
      await su.query<{
        model: string | null;
        usage: {
          requests: number;
          input: number;
          output: number;
          cacheRead: number;
          cacheWrite: number;
        } | null;
      }>(`select model, usage from triage_results where id = $1`, [view.latest!.id])
    ).rows[0];
    expect(row).toBeTruthy();
    expect(row!.model).toBeTruthy();
    expect(view.latest!.model).toBe(row!.model);
    expect(row!.usage).toBeTruthy();
    expect(row!.usage!.requests).toBeGreaterThanOrEqual(2);
    expect(row!.usage!.input + row!.usage!.cacheRead + row!.usage!.cacheWrite).toBeGreaterThan(0);
    expect(row!.usage!.output).toBeGreaterThan(0);

    // 管理员打开「AI 只能看、不能改」：建议照样留下，不自动生效，由人点采用
    const g = (await call('GET', `${wsA()}/ai-guard`, A.userId)).body as unknown as AiGuardView;
    const on = await call('PUT', `${wsA()}/ai-guard`, A.userId, {
      rev: g.rev,
      guard: { ...g.guard, read_only: true },
    });
    expect(on.status).toBe(200);
    const second = await newTicket(db, A, { title: '又一张导出很慢的单', body: '导出卡住' });
    const kept = await pumpTriageUntil(second.id, (v) => v.latest?.status === 'done');
    expect(kept.latest!.suggestions.map((f) => f.key)).toEqual(['labels']);
    const after = (await call('GET', `${wsA()}/tickets/${second.id}`, A.userId))
      .body as unknown as TicketDetail;
    expect(after.labels).toEqual([]);
  }, 30_000);
});
