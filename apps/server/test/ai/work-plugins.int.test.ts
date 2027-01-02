// AI 同事用插件的功能（docs/06 §16.16、docs/10 §4.3）：先找到本人能用的和它要的参数；管理员放行的只读功能马上跑，
// 别的要先出确认卡、批准后才调插件，没有卡的那次做不了。工作进程是正式代码，模型是假的，插件是测试插件。
import os from 'node:os';
import path from 'node:path';
import type { AiCommand, AiSessionView } from '@cloudcraft/core-protocol';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import pg from 'pg';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { decideAiApproval } from '../../src/ai/approvals.ts';
import { AI_WORKER_DEFAULTS } from '../../src/ai/settings.ts';
import { aiWaker, type AiWaker } from '../../src/ai/wake.ts';
import { startAiWorker, type AiWorker } from '../../src/ai/worker.ts';
import { workTools } from '../../src/ai/work-tools.ts';
import { buildApp } from '../../src/app.ts';
import { createDb, withWorkspaceTx, type Db } from '../../src/db/client.ts';
import { roleBindings, roles, tickets, workItems } from '../../src/db/schema/index.ts';
import { insertRow } from '../../src/db/write.ts';
import { notifications, type Notifications } from '../../src/realtime/notifications.ts';
import {
  aiCommand,
  createAiTopic,
  decideAiCard,
  openProjectSession,
  readAiSession,
  type Who,
} from '../../src/service/ai-colleague-service.ts';
import { getAiGuard } from '../../src/service/ai-guard-service.ts';
import { layoutPreview } from '../../src/service/layout-service.ts';
import { signAccessToken } from '../../src/service/auth-crypto.ts';
import type { PluginSettings } from '../../src/service/plugin-event-service.ts';
import { localVault, type Vault } from '../../src/service/vault.ts';
import { serveVault, vaultClient } from '../../src/service/vault-socket.ts';
import { createTestDb, type TestDb } from '../db.ts';
import { seedSpace, servePlugins, testAccounts, testSources } from '../fixtures.ts';
import { saveGuard } from './guard-setting.ts';
import { asked, scriptedModel, type Script } from './model.ts';

const ID = 'test-plugin';
const PLUGIN = path.resolve(
  import.meta.dirname,
  '../../../../fixtures/plugins/test-plugin/index.ts',
);
const STATUS = `${ID}.status`;
const ASK = `${ID}.ask`;

let t: TestDb;
let db: Db;
let su: pg.Pool;
let waker: AiWaker;
let A: Who;
let worker: AiWorker;
let workerDb: Db;
let notes: Notifications;
let server: ReturnType<typeof buildApp>;
let stopPlugins: (() => Promise<void>) | undefined;
let token = '';
const errors: unknown[] = [];
const sources = testSources();
let vaultServer: Server | undefined;
let projectId = '';
let vault: Vault;
const { settings } = testAccounts();
const plugins: PluginSettings = {
  hostUrl: 'http://127.0.0.1:9/v1/host',
  timeoutMs: 2000,
  attempts: 2,
  retrySeconds: 1,
  concurrency: 4,
  stepTimeoutMs: 4000,
  stepAttempts: 2,
  // 正式的是 10 秒
  chatWaitMs: 600,
};

async function ok(method: string, url: string, payload?: unknown) {
  const res = await server.inject({
    method: method as 'GET',
    url: `/v1/workspaces/${A.workspaceId}${url}`,
    payload: payload as object,
    headers: { authorization: `Bearer ${token}` },
  });
  if (res.statusCode >= 300) throw new Error(`${method} ${url}: ${res.statusCode} ${res.body}`);
  return (res.body ? res.json() : {}) as Record<string, unknown>;
}

beforeAll(async () => {
  t = await createTestDb();
  db = createDb(t.appUrl);
  waker = aiWaker(db);
  su = new pg.Pool({ connectionString: t.superUrl, max: 2 });
  const S = await seedSpace(db, 'work-plugins');
  A = { userId: S.userId, workspaceId: S.workspaceId };
  projectId = S.projectId;
  stopPlugins = await servePlugins(db, sources, [PLUGIN]);
  server = buildApp({
    db,
    runner: { leaseSeconds: 30, pollMs: 100 },
    accounts: settings,
    sources,
    plugins,
  });
  await server.listen({ host: '127.0.0.1', port: 0 });
  plugins.hostUrl = `http://127.0.0.1:${(server.server.address() as AddressInfo).port}/v1/host`;
  token = signAccessToken(settings, A.userId);
  await withWorkspaceTx(db, A, async (tx, ctx) => {
    await insertRow(tx, ctx, tickets, { projectId: S.projectId, title: 'Alarm', seqNo: 7 });
    const asker = await insertRow(tx, ctx, roles, {
      key: 'asker',
      name: '发起人',
      permissions: ['core:tickets:view'],
    });
    for (const at of [
      { scopeType: 'workspace' },
      { scopeType: 'project', scopeId: S.projectId },
    ] as const)
      await insertRow(tx, ctx, roleBindings, { userId: A.userId, roleId: asker.id, ...at });
  });
  await ok('POST', `/modules/${ID}/install`, {
    host_scopes: ['tickets:read', 'storage.get', 'tickets.requestConfirm'],
  });
  // 插件自己的权限装上时谁都没有，给了角色才有
  const asker = (
    (await ok('GET', '/roles')).items as { id: string; key: string; rev: number }[]
  ).find((r) => r.key === 'asker')!;
  await ok('PATCH', `/roles/${asker.id}`, {
    rev: asker.rev,
    permissions: ['core:tickets:view', `ext:${ID}:records:write`],
  });
  await ok('PUT', `/modules/${ID}/ai-tools`, { tools: { status: 'direct', ask: 'ask' } });

  // 回合进程经本机 socket 找凭据宿主，和部署时一样（§16.2 D9）
  const socket = path.join(os.tmpdir(), `cc-vault-${process.pid}.sock`);
  vaultServer = await serveVault(socket, localVault(db, sources, plugins));
  vault = vaultClient(socket);
  workerDb = createDb(`${t.appUrl}?application_name=worker`, { max: 20 });
  notes = notifications(workerDb);
  worker = await startAiWorker({
    db: workerDb,
    settings: { ...AI_WORKER_DEFAULTS, modelRetryMs: 100, failureBackoffMs: 200 },
    name: 'worker',
    notifications: notes,
    tools: workTools({ db: workerDb, vault, plugins, evidenceDir: os.tmpdir() }),
    reviewer: null,
    streams: () => scriptedModel,
    onError: (e) => errors.push(e),
  });
}, 120_000);
afterEach(() => {
  expect(errors.splice(0).slice(0, 3)).toEqual([]);
});
afterAll(async () => {
  await worker?.stop(1000);
  vaultServer?.close();
  await notes?.close();
  await workerDb?.close();
  await stopPlugins?.();
  await server?.close();
  await db?.close();
  await su?.end();
  await t?.drop();
});

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function until<T>(
  what: string,
  get: () => Promise<T | undefined | false | null>,
  ms = 15_000,
) {
  for (const end = Date.now() + ms; ; await wait(20)) {
    const x = await get();
    if (x) return x;
    if (Date.now() > end)
      throw new Error(`${what}: timed out; errors: ${errors.map(String).join()}`);
  }
}
let n = 0;
const say = (sessionId: string, script: Script) =>
  aiCommand(
    db,
    A,
    {
      type: 'send',
      session_id: sessionId,
      mode: 'auto',
      text: JSON.stringify(script),
      client_msg_id: `p${++n}`,
    } as AiCommand,
    waker,
  );
const ended = (id: string, k: number) =>
  until(`${k} answers`, async () => {
    const d = await readAiSession(db, A, id, {});
    const answers = d.items.filter((x) => x.kind === 'assistant' && !x.aborted).length;
    return !d.turn && !d.queued.length && answers >= k && d;
  });
const lastAsked = () => asked.at(-1)!.messages.join('\n');
const callsMade = () =>
  withWorkspaceTx(db, A, async (tx) =>
    (await tx.select().from(workItems)).filter((w) => w.kind === 'plugin_call'),
  );

describe('AI 同事用插件的功能', () => {
  it('找到功能和参数，放行的只读功能马上跑，会改东西的先确认', async () => {
    // 会改东西的功能在项目对话里才能用（docs/10 §17.16 第 8 条）
    const talk = await openProjectSession(db, A, projectId);
    await say(talk.id, {
      calls: [
        [{ name: 'find_action', args: { text: '查看状态，请人确认' } }],
        [{ name: 'do_action', args: { action: STATUS, ticket: 'M-7' } }],
        // 做不成的在出卡前就说清楚
        [{ name: 'do_action', args: { action: ASK, ticket: 'M-999' } }],
        [{ name: 'do_action', args: { action: `${ID}.nope`, ticket: 'M-7' } }],
      ],
    });
    await ended(talk.id, 1);
    const seen = lastAsked();
    expect(seen).toContain(STATUS);
    expect(seen).toContain('"confirms_first":true');
    expect(seen).toContain('确认编号');
    expect(seen).toContain('状态正常 M-7');
    expect(seen).toContain('Not done: no such ticket: M-999');
    expect(seen).toContain('Not done: capability.not_found');
    const before = (await callsMade()).length;

    // 流程里免确认只管流程：AI 同事用同一个工具，照样先出卡
    await ok('PUT', `/modules/${ID}/no-confirm`, { tools: { ask: true } });
    await say(talk.id, {
      calls: [
        [{ name: 'do_action', args: { action: ASK, ticket: 'M-7', arguments: { key: 'k1' } } }],
      ],
    });
    const card = await until('a card', async () => {
      const { rows } = await su.query<{ view: AiSessionView }>(
        'select view from ai_session_views where session_id = $1',
        [talk.id],
      );
      const v = rows[0]?.view;
      return v?.turn?.state === 'waiting' && v.approvals[0];
    });
    expect(card.description).toBe('用「测试插件」的「请人确认部署」，关于 M-7');
    expect(card.fields[0]!.value).toContain('"key": "k1"');
    expect(await callsMade()).toHaveLength(before);
    await withWorkspaceTx(db, A, (tx) =>
      decideAiApproval(tx, {
        approvalId: card.id,
        decision: 'approved',
        userId: A.userId,
        via: 'pc',
      }),
    );
    waker.wake(
      (await su.query('select durable_session_id from ai_sessions where id = $1', [talk.id]))
        .rows[0].durable_session_id,
    );
    await ended(talk.id, 2);
    expect(lastAsked()).toContain('已请人确认');
    expect(await callsMade()).toHaveLength(before + 1);
  });

  it('「以后都允许」只放行一模一样的那件事：换了参数、换了别的功能照样问', async () => {
    const guard = await getAiGuard(db, A.userId, A.workspaceId);
    const set = async (read: 'direct' | 'ask') => {
      const g = await getAiGuard(db, A.userId, A.workspaceId);
      await saveGuard(db, A.userId, A.workspaceId, {
        rev: g.rev,
        guard: { ...g.guard, tiers: { ...g.guard.tiers, read } },
      });
    };
    expect(guard.guard.tiers.read).toBe('direct');
    await set('ask');
    const topic = await createAiTopic(db, A, {});
    let answers = 0;
    /** 做一次；问了就按 `remember` 同意，返回问没问 */
    const act = async (args: object, remember = false) => {
      await say(topic.id, { calls: [[{ name: 'do_action', args: args as never }]] });
      const d = await until('a card or the answer', async () => {
        const x = await readAiSession(db, A, topic.id, {});
        const said = x.items.filter((i) => i.kind === 'assistant' && !i.aborted).length;
        return x.turn?.state === 'waiting'
          ? { card: x.approvals[0]! }
          : !x.turn && !x.queued.length && said > answers && { card: null };
      });
      if (d.card) {
        expect(d.card.can_remember).toBe(true);
        await decideAiCard(db, A, d.card.id, { decision: 'approved', remember }, 'pc', waker);
      }
      await ended(topic.id, ++answers);
      expect(lastAsked()).toContain('状态正常');
      return d.card !== null;
    };
    const same = { action: STATUS, ticket: 'M-7' };
    expect(await act(same, true)).toBe(true);
    expect(await act(same)).toBe(false);
    expect(await act({ action: STATUS, ticket: 'M-7', arguments: { deep: true } })).toBe(true);
    await set('direct');
  });

  /** 不经过模型，直接跑一个工具 */
  const run = (name: string, args: object, approved = false) =>
    workTools({ db, vault, plugins, evidenceDir: os.tmpdir() })
      .find((x) => x.name === name)!
      .run(args, {
        sessionId: A.workspaceId,
        userId: A.userId,
        workspaceId: A.workspaceId,
        idempotencyKey: 'direct',
        approved,
        outlet: { durableSessionId: A.workspaceId, token: 1, callKey: 'direct' },
        signal: new AbortController().signal,
      });

  it('插件返回的密码先遮住再给 AI：正文、结构化内容、出错信息都是，单号和提交号不动', async () => {
    const kept = '单号 TK-20915，提交 479f6f31b3b4b6c3018d85727c86dce888f375ba';
    const topic = await createAiTopic(db, A, {});
    const login = { login: true };
    await say(topic.id, {
      calls: [
        [{ name: 'do_action', args: { action: STATUS, ticket: 'M-7', arguments: login } }],
        [
          {
            name: 'do_action',
            args: { action: STATUS, ticket: 'M-7', arguments: { ...login, fail: true } },
          },
        ],
      ],
    });
    await ended(topic.id, 1);
    const seen = lastAsked();
    expect(seen).toContain(`测试账号 test01 / ********，${kept}`);
    expect(seen).toContain('"password":"********","build":20915');
    expect(seen).toContain('capability.failed');
    expect(seen).toContain('登录失败：测试账号 test01 / ********');

    // 要人确认的那种（确认以后跑的就是这一段）
    const act = { action: ASK, ticket: 'M-7', arguments: login };
    expect((await run('do_action', act, true)).text).toContain(`test01 / ********，${kept}`);
    const failed = await run('do_action', { ...act, arguments: { ...login, fail: true } }, true);
    expect(failed.text).toContain('登录失败：测试账号 test01 / ********');

    const stored = await su.query<{ row: string }>(
      `select t::text as row from ai_record_entries t
       union all select t::text from ai_session_views t
       union all select t::text from work_items t`,
    );
    expect(stored.rows.some((x) => x.row.includes('test01 / ********'))).toBe(true);
    for (const text of [JSON.stringify(asked), ...stored.rows.map((x) => x.row)])
      expect(text).not.toContain('Plug-9Qx7');
  });

  it('等久了放到后台接着等，做完自己来说；会改东西的没有回话，说不确定，不再做一次', async () => {
    const topic = await createAiTopic(db, A, {});
    const shown = async () =>
      (await readAiSession(db, A, topic.id, {})).items.findLast((x) => x.kind === 'tool')?.tool
        ?.outcome;
    const made = async () => (await callsMade()).length;
    const n = await made();
    await say(topic.id, {
      calls: [
        [
          {
            name: 'do_action',
            args: { action: STATUS, ticket: 'M-7', arguments: { wait_ms: 1800 } },
          },
        ],
      ],
    });
    // 先答了「还在做」，对话没有一直占着；做完以后自己又说了一次
    await ended(topic.id, 1);
    expect(lastAsked()).toContain('Still running');
    expect(lastAsked()).not.toContain('has ended');
    expect(await shown()).toBe('working');
    await ended(topic.id, 2);
    expect(lastAsked()).toContain('has ended. It is done.');
    expect(lastAsked()).toContain('状态正常 M-7');
    expect(await made()).toBe(n + 1);
    expect(await shown()).toBe('done');

    await say(topic.id, {
      calls: [
        [{ name: 'do_action', args: { action: ASK, ticket: 'M-7', arguments: { hang: true } } }],
      ],
    });
    const card = await until(
      'a card',
      async () => (await readAiSession(db, A, topic.id, {})).approvals[0],
    );
    await decideAiCard(db, A, card.id, { decision: 'approved' }, 'pc', waker);
    await ended(topic.id, 4);
    expect(lastAsked()).toContain('nobody knows whether this was done');
    expect(await made()).toBe(n + 2);
    const { rows } = await su.query<{ status: string }>(
      `select c.status from ai_outlet_claims c join ai_sessions s using (durable_session_id)
        where s.id = $1 order by c.created_at desc limit 1`,
      [topic.id],
    );
    expect(rows[0]!.status).toBe('in_doubt');
    expect(await shown()).toBe('in_doubt');
  }, 30_000);

  it('没有插件权限的人搜不到也调不了；插件停用后谁都用不了', async () => {
    const read = { action: STATUS, ticket: 'M-7' };
    const write = { action: ASK, ticket: 'M-7', arguments: { key: 'k2' } };
    expect((await run('do_action', read)).text).toContain('状态正常');
    const keys = async (permissions: string[]) => {
      const r = (
        (await ok('GET', '/roles')).items as { id: string; key: string; rev: number }[]
      ).find((x) => x.key === 'asker')!;
      await ok('PATCH', `/roles/${r.id}`, { rev: r.rev, permissions });
    };
    await keys(['core:tickets:view']);
    expect((await run('find_action', { text: '请人确认部署' })).text).not.toContain(ASK);
    expect((await run('do_action', write, true)).text).toContain('capability.not_found');
    await keys(['core:tickets:view', `ext:${ID}:records:write`]);
    // 没有确认过的那次做不了
    expect((await run('do_action', write)).text).toContain('capability.needs_confirmation');
    expect((await run('do_action', read)).text).toContain('状态正常');
    const rev = ((await ok('GET', '/modules')).items as { id: string; rev: number }[]).find(
      (x) => x.id === ID,
    )!.rev;
    await ok('PUT', `/modules/${ID}/state`, { state: 'disabled', rev });
    expect((await run('do_action', read)).text).toContain('capability.not_found');
  });
});

it('插件绑定按本人的项目现查，区块另查插件权限，停用只影响插件卡', async () => {
  const state = async (status: 'enabled' | 'disabled') => {
    const m = (
      (await ok('GET', '/modules')).items as { id: string; rev: number; state: string }[]
    ).find((x) => x.id === ID)!;
    if (m.state !== status)
      await ok('PUT', '/modules/' + ID + '/state', { state: status, rev: m.rev });
  };
  await state('enabled');
  const other = (await seedSpace(db, 'layout-plugin-viewer')).userId;
  await su.query('insert into workspace_members(workspace_id,user_id) values ($1,$2)', [
    A.workspaceId,
    other,
  ]);
  await su.query(
    "insert into role_bindings(workspace_id,user_id,permission_key) values ($1,$2,'core:tickets:view')",
    [A.workspaceId, other],
  );
  await su.query(
    "insert into role_bindings(workspace_id,user_id,role_id,scope_type,scope_id) select $1,$2,r.id,'project',p.id from roles r join projects p on p.workspace_id=r.workspace_id where r.workspace_id=$1 and r.key='member'",
    [A.workspaceId, other],
  );
  await su.query("insert into projects(workspace_id,name,slug) values ($1,'其他','hidden')", [
    A.workspaceId,
  ]);
  const q = ID + '.status';
  const catalog = async () => (await ok('GET', '/layouts/catalog?slot=board')).queries;
  expect(await catalog()).toContainEqual(
    expect.objectContaining({ name: q, title: '查看状态', shapes: ['count'] }),
  );
  const bind = { query: q, args: {} };
  const spec = {
    root: 'p',
    elements: {
      p: { type: 'page', props: {}, children: ['a', 'b'] },
      a: { type: 'card', props: {}, children: ['s'] },
      s: {
        type: 'stats',
        props: {
          items: [
            { bind, label: '项目' },
            { bind, label: '正常' },
          ],
        },
      },
      b: { type: 'card', props: {}, children: ['t'] },
      t: { type: 'text', props: { text: '提示' } },
    },
  };
  const body = { spec, base_version_no: null };
  const slot = '/layouts/ext:' + ID + ':summary';
  await expect(ok('PUT', slot, body)).rejects.toThrow('403');
  const r = ((await ok('GET', '/roles')).items as { key: string; id: string; rev: number }[]).find(
    (x) => x.key === 'asker',
  )!;
  await ok('PATCH', '/roles/' + r.id, {
    rev: r.rev,
    permissions: [
      'core:tickets:view',
      'ext:' + ID + ':records:view',
      'ext:' + ID + ':records:write',
    ],
  });
  await ok('PUT', slot, body);
  await ok('PUT', '/layouts/board', body);
  const view = async (id: string) => {
    const res = await server.inject({
      method: 'GET',
      url: '/v1/workspaces/' + A.workspaceId + '/layouts/board/view',
      headers: { authorization: 'Bearer ' + signAccessToken(settings, id) },
    });
    return res.json().spec.elements;
  };
  expect((await view(A.userId)).s.props.items[0].value).toBe(2);
  expect((await view(other)).s.props.items[0].value).toBe(1);
  // 旧逻辑只拦总数。再用带逐行引用的声明验证同一个入口也不会动用他人凭据。
  const rowSpec = {
    ...spec,
    elements: {
      ...spec.elements,
      s: { type: 'list', props: { bind, title_fields: ['title'], sub_fields: [], limit: 5 } },
    },
  };
  let invoked = 0;
  const previewAs = (spec: typeof body.spec | typeof rowSpec) =>
    layoutPreview(
      {
        db,
        plugins,
        ws: A.workspaceId,
        userId: A.userId,
        evidenceDir: os.tmpdir(),
        vault: {
          ...vault,
          pluginCall: (req) => {
            invoked++;
            return vault.pluginCall(req);
          },
        },
      },
      'board',
      { spec, as_user: other },
    );
  const preview = await previewAs(spec);
  expect(invoked).toBe(0);
  expect(preview.spec!.elements.a!.props.state).toBe('failed');
  expect(preview.spec!.elements.b!.props.state).toBe('ok');
  const {
    rows: [{ manifest_json: manifest }],
  } = await su.query(
    'select manifest_json from workspace_modules where workspace_id=$1 and module_id=$2',
    [A.workspaceId, ID],
  );
  const replaceManifest = (value: object) =>
    su.query(
      'update workspace_modules set manifest_json=$3 where workspace_id=$1 and module_id=$2',
      [A.workspaceId, ID, value],
    );
  const rows = structuredClone(manifest);
  rows.contributes.capabilities.find((x: { name: string }) => x.name === 'status').layout_output = {
    shape: 'rows',
    fields: { title: '标题' },
    ref: 'id',
  };
  try {
    await replaceManifest(rows);
    const list = await previewAs(rowSpec);
    expect(invoked).toBe(0);
    expect(list.spec!.elements.a!.props.state).toBe('failed');
    expect(list.spec!.elements.b!.props.state).toBe('ok');
  } finally {
    await replaceManifest(manifest);
  }
  await state('disabled');
  expect(await catalog()).not.toContainEqual(expect.objectContaining({ name: q }));
  const disabled = await view(A.userId);
  expect(disabled.a.props.state).toBe('failed');
  expect(disabled.b.props.state).toBe('ok');
});
