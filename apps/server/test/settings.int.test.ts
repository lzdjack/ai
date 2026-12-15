// 设置 → 执行器 / 全局 AI (docs/01 §10; 06 §2.4, §2.10, §5.4; 07 P11b): issuing the one-time token that
// enrolls an executor, renaming and revoking one; the workspace's AI settings, what a round's AI steps
// carry from them, and the model credential that only the model proxy can open.
import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import https from 'node:https';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import {
  RUNNER_PATHS,
  type AiSettingsView,
  type CredentialEnvelope,
  type HeartbeatResponse,
  type RunnerConnectCheck,
  type RunnerConnectInfo,
  type RunnerEnrollment,
  type RunnerHost,
  type RunnerSummary,
} from '@cloudcraft/core-protocol';
import { openFromServer } from '@cloudcraft/core-protocol/envelope';
import { eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.ts';
import { createDb, withWorkspaceTx, type Db } from '../src/db/client.ts';
import { events } from '../src/db/events.ts';
import {
  aiSettings,
  roleBindings,
  roles,
  runnerKeys,
  secretItems,
  users,
  workspaceMembers,
} from '../src/db/schema/index.ts';
import { insertRow } from '../src/db/write.ts';
import { PLAN_SCHEMA_VERSION } from '../src/orchestrator/advance.ts';
import { pgOrchestrator } from '../src/orchestrator/flow.ts';
import { aiStepConfig, autoRetryLimit } from '../src/service/ai-settings-service.ts';
import { signAccessToken } from '../src/service/auth-crypto.ts';
import type { ModelGateway, ModelProxy } from '../src/service/model-proxy.ts';
import { createTestDb, type TestDb } from './db.ts';
import { seedSpace, testAccounts, testSources, type Space } from './fixtures.ts';
import { rpc, runnerKeys as newRunnerKeys } from './runner-rpc.ts';

let t: TestDb;
let db: Db;
let A: Space;
let admin: string;
let member: string;
let server: ReturnType<typeof buildApp>;
const { settings } = testAccounts();

// the proxy's own key pair: the test plays the proxy process
const proxyKeys = crypto.generateKeyPairSync('x25519');
const proxyPem = proxyKeys.privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();
const tried: (ModelGateway | undefined)[] = [];
let proxyUp = true;
const proxy: ModelProxy = {
  info: async () => {
    if (!proxyUp) throw new Error('not running');
    return {
      api: 'openai-responses',
      model: 'server-model',
      port: 0,
      key: {
        public_key: proxyKeys.publicKey.export({ type: 'spki', format: 'der' }).toString('base64'),
        fingerprint: 'f',
      },
    };
  },
  try: async (g) => {
    if (!proxyUp) throw new Error('not running');
    tried.push(g);
    return { ok: true, ms: 1200, error: null };
  },
  // the settings pages send no model traffic
  openRound: () => Promise.reject(new Error('not used')),
  closeRound: async () => null,
};

const ws = () => `/v1/workspaces/${A.workspaceId}`;
const asUser = <T>(fn: Parameters<typeof withWorkspaceTx<T>>[2]) =>
  withWorkspaceTx(db, { userId: A.userId, workspaceId: A.workspaceId }, fn);

async function call<T = Record<string, unknown>>(
  method: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE',
  url: string,
  o: { body?: object; token?: string; runner?: { id: string; secret: string } } = {},
) {
  const res = await server.inject({
    method,
    url,
    ...(o.body ? { payload: o.body } : {}),
    headers: {
      authorization: o.runner
        ? `Runner ${o.runner.id}:${o.runner.secret}`
        : `Bearer ${o.token ?? admin}`,
    },
  });
  return { status: res.statusCode, body: res.json() as T & { code?: string } };
}

async function enroll(token: string, release = false) {
  const keys = newRunnerKeys(release ? 'release_exec' : 'bot_exec');
  const r = await call<{ runner_id: string }>('POST', RUNNER_PATHS.registerRunner, {
    body: { enroll_token: token, ...keys.fields },
  });
  return { status: r.status, runner: { id: r.body.runner_id, secret: keys.secret } };
}

const HOST: RunnerHost = {
  os: 'macOS',
  arch: 'arm64',
  cpus: 10,
  memory_gb: 32,
  cpu_used: 0.25,
  isolation: 'process_sandboxed',
  memory_used: null,
  slots: 2,
  version: '0.0.0',
  engine: { id: 'runtime-x', name: 'X', version: '1.0.0' },
};

const heartbeat = (runner: { id: string; secret: string }, freeSlots = 0) =>
  rpc(server, runner, 'heartbeatAndPoll', {
    free_slots: freeSlots,
    leases: [],
    host: HOST,
  }) as Promise<{
    status: number;
    body: HeartbeatResponse;
  }>;

const list = async () =>
  (await call<{ items: RunnerSummary[] }>('GET', `${ws()}/runners`)).body.items;
const aiView = async () => (await call<AiSettingsView>('GET', `${ws()}/ai-settings`)).body;

beforeAll(async () => {
  t = await createTestDb();
  db = createDb(t.appUrl, { max: 4 });
  A = await seedSpace(db, 'settings');
  server = buildApp({
    db,
    runner: { leaseSeconds: 30, pollMs: 1000 },
    accounts: settings,
    sources: testSources(),
    modelProxy: proxy,
  });
  admin = signAccessToken(settings, A.userId);
  const [u] = await db.orm
    .insert(users)
    .values({ email: 'settings-member@test.local', displayName: 'member' })
    .returning();
  member = signAccessToken(settings, u!.id);
  await asUser(async (tx, ctx) => {
    await insertRow(tx, ctx, workspaceMembers, { userId: u!.id });
    const [role] = await tx.select().from(roles).where(eq(roles.key, 'member'));
    await insertRow(tx, ctx, roleBindings, {
      userId: u!.id,
      roleId: role!.id,
      scopeType: 'workspace',
    });
  });
}, 60_000);

afterAll(async () => {
  await server?.close();
  await db?.close();
  await t?.drop();
});

describe('设置 → 执行器', () => {
  it('签发一次性令牌接入、心跳带回机器信息、改名、看最近步骤、解绑后立刻连不上', async () => {
    expect(
      (await call('POST', `${ws()}/runners`, { body: { name: 'x', role: 'bot' }, token: member }))
        .status,
    ).toBe(403);
    const made = await call<RunnerEnrollment>('POST', `${ws()}/runners`, {
      body: { name: '研发网-01', role: 'bot' },
    });
    expect(made.status).toBe(201);
    expect(made.body.runner).toMatchObject({ status: 'pending', online: false, host: null });
    expect(Date.parse(made.body.expires_at)).toBeGreaterThan(Date.now() + 10 * 60_000);

    const { status, runner } = await enroll(made.body.token);
    expect(status).toBe(200);
    // the token works once
    expect((await enroll(made.body.token)).status).toBe(401);
    expect((await heartbeat(runner)).status).toBe(200);
    let [r] = await list();
    expect(r).toMatchObject({ status: 'online', online: true, host: HOST, running_tickets: [] });

    const renamed = await call<RunnerSummary>('PATCH', `${ws()}/runners/${runner.id}`, {
      body: { name: ' 研发网-02 ', rev: r!.rev },
    });
    expect(renamed.body.name).toBe('研发网-02');
    expect(
      (
        await call('PATCH', `${ws()}/runners/${runner.id}`, {
          body: { name: '又改', rev: r!.rev },
        })
      ).status,
    ).toBe(409);

    // a step it takes shows up in what it did lately
    await asUser((tx, ctx) =>
      pgOrchestrator.startFlow(tx, ctx, {
        projectId: A.projectId,
        kind: 'round',
        plan: {
          plan_schema_version: PLAN_SCHEMA_VERSION,
          nodes: [{ key: 'prepare', kind: 'auto', node_kind: 'host_prepare', title: '准备工作区' }],
        },
      }),
    );
    expect((await heartbeat(runner, 1)).body.assigned).toHaveLength(1);
    const steps = await call<{ items: { title: string; ticket_no: string | null }[] }>(
      'GET',
      `${ws()}/runners/${runner.id}/steps`,
    );
    expect(steps.body.items).toMatchObject([{ title: '准备工作区', ticket_no: null }]);
    expect(
      (await call('GET', `${ws()}/runners/${runner.id}/steps`, { token: member })).status,
    ).toBe(403);

    [r] = await list();
    expect(
      (
        await call('POST', `${ws()}/runners/${runner.id}/revoke`, {
          body: { rev: r!.rev },
          token: member,
        })
      ).status,
    ).toBe(403);
    const gone = await call('POST', `${ws()}/runners/${runner.id}/revoke`, {
      body: { rev: r!.rev },
    });
    expect(gone.body).toEqual({ ok: true, exposed: [] });
    expect((await heartbeat(runner)).status).toBe(401);
    expect((await list())[0]).toMatchObject({ status: 'revoked' });
    const keys = await asUser((tx) =>
      tx.select().from(runnerKeys).where(eq(runnerKeys.runnerId, runner.id)),
    );
    expect(keys.map((k) => k.status)).toEqual(['revoked', 'revoked']);
    expect(
      (await call('POST', `${ws()}/runners/${runner.id}/drain`, { body: { drain_mode: true } }))
        .body.code,
    ).toBe('runner.revoked');
  });

  it('还没接入的登记可以作废，令牌随之失效；发布执行器按角色签发', async () => {
    const made = await call<RunnerEnrollment>('POST', `${ws()}/runners`, {
      body: { name: '作废', role: 'bot' },
    });
    await call('POST', `${ws()}/runners/${made.body.runner.id}/revoke`, {
      body: { rev: made.body.runner.rev },
    });
    expect((await enroll(made.body.token)).status).toBe(401);

    const rel = await call<RunnerEnrollment>('POST', `${ws()}/runners`, {
      body: { name: '发布', role: 'release' },
    });
    expect(rel.body.runner.roles).toEqual(['release']);
    expect((await enroll(rel.body.token)).status).toBe(400);
    expect((await enroll(rel.body.token, true)).status).toBe(200);
  });
});

describe('设置 → 执行器连的地址', () => {
  it('管理员保存地址、留操作记录，格式不对 400，普通成员不能看；安装脚本不用登录就能取', async () => {
    const none = await call<RunnerConnectInfo>('GET', `${ws()}/runners/connect`);
    expect(none.body).toMatchObject({ url: null, source: 'none' });
    expect((await call('GET', `${ws()}/runners/connect`, { token: member })).status).toBe(403);
    const bad = await call('PUT', `${ws()}/runners/connect`, {
      body: { url: 'https://cc.example.com/?a=1' },
    });
    expect(bad.status).toBe(400);
    expect(bad.body.code).toBe('runner.connect_url_invalid');

    const saved = await call<RunnerConnectInfo>('PUT', `${ws()}/runners/connect`, {
      body: { url: 'https://cc.example.com/cc/' },
    });
    expect(saved.body).toMatchObject({ url: 'https://cc.example.com/cc', source: 'workspace' });
    const audit = await asUser((tx) =>
      tx.execute(
        sql`select after_snapshot as after from ${events} where entity_type = 'workspaces' and event_category = 'security_audit' order by seq desc limit 1`,
      ),
    );
    expect(audit.rows[0]).toMatchObject({
      after: { runner_server_url: 'https://cc.example.com/cc' },
    });
    const cleared = await call<RunnerConnectInfo>('PUT', `${ws()}/runners/connect`, {
      body: { url: null },
    });
    expect(cleared.body.source).toBe('none');

    for (const f of ['install.sh', 'install.ps1']) {
      const res = await server.inject({ method: 'GET', url: `/runner/${f}` });
      expect(res.statusCode).toBe(200);
      expect(res.body).toContain('CC_RUNNER_ENROLL_TOKEN');
    }
  });

  it('检查能否打开：自签证书给出指纹，链顶证书的指纹和安装脚本核对的一致；打不开时说原因', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-rc-'));
    execFileSync(
      'openssl',
      [
        'req',
        '-x509',
        '-newkey',
        'rsa:2048',
        '-nodes',
        '-days',
        '1',
        '-subj',
        '/CN=127.0.0.1',
        '-addext',
        'subjectAltName=IP:127.0.0.1',
        '-keyout',
        path.join(dir, 'k.pem'),
        '-out',
        path.join(dir, 'c.pem'),
      ],
      { stdio: 'ignore' },
    );
    const cert = fs.readFileSync(path.join(dir, 'c.pem'));
    const site = https.createServer(
      { key: fs.readFileSync(path.join(dir, 'k.pem')), cert },
      (req, res) => {
        res.statusCode = req.url === '/runner/install.sh' ? 200 : 404;
        res.end('#!/bin/sh');
      },
    );
    await new Promise<void>((r) => site.listen(0, '127.0.0.1', r));
    const url = `https://127.0.0.1:${(site.address() as AddressInfo).port}`;
    try {
      const ok = await call<RunnerConnectCheck>('POST', `${ws()}/runners/connect/check`, {
        body: { url },
      });
      expect(ok.body.reachable).toBe(true);
      const x = new crypto.X509Certificate(cert);
      expect(ok.body.self_signed).toEqual({
        ca_sha256: x.fingerprint256,
        leaf_sha256: x.fingerprint256,
        pin_sha256: crypto
          .createHash('sha256')
          .update(x.publicKey.export({ type: 'spki', format: 'der' }))
          .digest('base64'),
      });
      const wrong = await call<RunnerConnectCheck>('POST', `${ws()}/runners/connect/check`, {
        body: { url: `${url}/nope` },
      });
      expect(wrong.body).toMatchObject({ reachable: false, error: 'not_cloudcraft' });
    } finally {
      site.close();
      fs.rmSync(dir, { recursive: true, force: true });
    }
    const down = await call<RunnerConnectCheck>('POST', `${ws()}/runners/connect/check`, {
      body: { url: 'http://127.0.0.1:1' },
    });
    expect(down.body.reachable).toBe(false);
    expect(down.body.error).toBeTruthy();
    expect(
      (await call('POST', `${ws()}/runners/connect/check`, { token: member, body: { url } }))
        .status,
    ).toBe(403);
  });

  it('检查能否打开：入口只发网站证书和中间证书、不发根证书时，按中间证书核对也打得开', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-rc-'));
    const f = (n: string) => path.join(dir, n);
    const ssl = (...a: string[]) => execFileSync('openssl', a, { stdio: 'ignore' });
    fs.writeFileSync(
      f('ca.ext'),
      'basicConstraints=critical,CA:true\nkeyUsage=keyCertSign,cRLSign\n',
    );
    fs.writeFileSync(f('leaf.ext'), 'subjectAltName=IP:127.0.0.1\n');
    ssl(
      ...['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1', '-subj', '/CN=root'],
      ...['-keyout', f('root.key'), '-out', f('root.pem')],
    );
    for (const [name, issuer, ext] of [
      ['mid', 'root', 'ca.ext'],
      ['leaf', 'mid', 'leaf.ext'],
    ] as const) {
      ssl(
        ...[
          'req',
          '-newkey',
          'rsa:2048',
          '-nodes',
          '-subj',
          `/CN=${name === 'leaf' ? '127.0.0.1' : name}`,
        ],
        ...['-keyout', f(`${name}.key`), '-out', f(`${name}.csr`)],
      );
      ssl(
        ...['x509', '-req', '-in', f(`${name}.csr`), '-days', '1', '-CA', f(`${issuer}.pem`)],
        ...[
          '-CAkey',
          f(`${issuer}.key`),
          '-CAcreateserial',
          '-extfile',
          f(ext),
          '-out',
          f(`${name}.pem`),
        ],
      );
    }
    const leaf = fs.readFileSync(f('leaf.pem'));
    const mid = fs.readFileSync(f('mid.pem'));
    const site = https.createServer(
      { key: fs.readFileSync(f('leaf.key')), cert: Buffer.concat([leaf, mid]) },
      (req, res) => {
        res.statusCode = req.url === '/runner/install.sh' ? 200 : 404;
        res.end('#!/bin/sh');
      },
    );
    await new Promise<void>((r) => site.listen(0, '127.0.0.1', r));
    const url = `https://127.0.0.1:${(site.address() as AddressInfo).port}`;
    try {
      const ok = await call<RunnerConnectCheck>('POST', `${ws()}/runners/connect/check`, {
        body: { url },
      });
      expect(ok.body).toMatchObject({
        reachable: true,
        error: null,
        self_signed: {
          ca_sha256: new crypto.X509Certificate(mid).fingerprint256,
          leaf_sha256: new crypto.X509Certificate(leaf).fingerprint256,
        },
      });
    } finally {
      site.close();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('设置 → 全局 AI', () => {
  it('没改过时用推荐默认值，修复步骤不带额外配置；普通成员能看不能改', async () => {
    const v = await aiView();
    expect(v).toMatchObject({
      rev: 0,
      can_edit: true,
      proxy_online: true,
      gateway: { source: 'server', model: 'server-model', base_url: null, key_hint: null },
      prompt: '',
      browser_repro: true,
      stop_rules: [{ kind: 'same_error', count: 3 }],
      limits: {
        timeout_minutes: 60,
        max_turns: 150,
        max_requests: 200,
        max_tokens: null,
        auto_retry: 1,
      },
      last_try: null,
      changes: [],
    });
    expect(await asUser((tx) => aiStepConfig(tx))).toEqual({});
    expect(await asUser((tx) => autoRetryLimit(tx))).toBe(1);
    const seen = await call<AiSettingsView>('GET', `${ws()}/ai-settings`, { token: member });
    expect(seen.body.can_edit).toBe(false);
    for (const [method, url, body] of [
      ['PATCH', '', { rev: 0, prompt: 'x' }],
      ['PUT', '/gateway', { rev: 0, gateway: null }],
      ['POST', '/try', undefined],
    ] as const)
      expect(
        (await call(method, `${ws()}/ai-settings${url}`, { body, token: member })).status,
      ).toBe(403);
  });

  it('改提示词、停下条件、上限和浏览器复现：版本冲突 409、留操作记录、可恢复，进到修复步骤里', async () => {
    const save = (rev: number, body: object) =>
      call<AiSettingsView>('PATCH', `${ws()}/ai-settings`, { body: { rev, ...body } });
    let r = await save(0, { prompt: ' 先复现再改 ' });
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ rev: 1, prompt: '先复现再改' });
    expect((await save(0, { prompt: '旧版本' })).status).toBe(409);
    expect(
      (
        await save(1, {
          stop_rules: [
            { kind: 'files', count: 3 },
            { kind: 'files', count: 5 },
          ],
        })
      ).body.code,
    ).toBe('ai.stop_rule_twice');
    r = await save(1, {
      browser_repro: false,
      stop_rules: [
        { kind: 'same_error', count: 2 },
        { kind: 'files', count: 10 },
        { kind: 'text', text: '要改接口约定或数据库' },
      ],
      limits: { timeout_minutes: 30, max_turns: 100, max_requests: 120, max_tokens: 400_000 },
    });
    expect(r.status).toBe(200);
    expect(await asUser((tx) => aiStepConfig(tx))).toEqual({
      limits: {
        timeout_minutes: 30,
        max_turns: 100,
        max_requests: 120,
        max_tokens: 400_000,
        max_consecutive_tool_errors: 2,
      },
      shared_prompt: '先复现再改',
      browser_repro: false,
      stop: { max_files: 10, when: ['要改接口约定或数据库'] },
    });
    // a page from before auto_retry saves without it: what is set stays (06 §5.8); the server keeps
    // the count to itself
    expect(r.body.limits.auto_retry).toBe(1);
    const limits = { timeout_minutes: 30, max_turns: 100, max_requests: 120, max_tokens: 400_000 };
    for (const n of [-1, 4, 1.5])
      expect((await save(2, { limits: { ...limits, auto_retry: n } })).status).toBe(400);
    expect((await save(2, { limits: { ...limits, auto_retry: 0 } })).body.limits.auto_retry).toBe(
      0,
    );
    expect((await save(3, { limits })).body.limits.auto_retry).toBe(0);
    expect(await asUser((tx) => autoRetryLimit(tx))).toBe(0);
    expect(await asUser((tx) => aiStepConfig(tx))).not.toHaveProperty('limits.auto_retry');
    // saved before there was an auto_retry
    await asUser((tx) => tx.execute(sql`update ai_settings set limits = limits - 'auto_retry'`));
    expect(await asUser((tx) => autoRetryLimit(tx))).toBe(1);
    expect((await aiView()).limits.auto_retry).toBe(1);
    expect(r.body.changes.map((c) => c.fields.slice().sort())).toEqual([
      ['browser_repro', 'limits', 'stop_rules'],
      ['prompt'],
    ]);

    // the prompt's change can be rewound from the operation log
    const [ev] = await asUser((tx) =>
      tx.select().from(events).where(eq(events.id, r.body.changes[1]!.id)),
    );
    expect(ev!.revertMode).toBe('restore_before');
  });

  it('自己的模型：密钥只有模型代理解得开，换地址要重填、只换模型名不用，可退回服务器默认', async () => {
    const put = (rev: number, gateway: object | null) =>
      call<AiSettingsView>('PUT', `${ws()}/ai-settings/gateway`, { body: { rev, gateway } });
    const gw = { api: 'openai-completions', base_url: 'https://llm.test/v1/', model: 'm1' };
    let { rev } = await aiView();
    expect((await put(rev, gw)).body.code).toBe('ai.key_required');
    proxyUp = false;
    expect((await put(rev, { ...gw, api_key: 'sk-12345678abcd' })).body.code).toBe(
      'ai.proxy_offline',
    );
    proxyUp = true;
    let r = await put(rev, { ...gw, api_key: 'sk-12345678abcd' });
    expect(r.body.gateway).toEqual({
      source: 'own',
      api: 'openai-completions',
      model: 'm1',
      base_url: 'https://llm.test/v1',
      key_hint: '•••• abcd',
    });
    expect(JSON.stringify(r.body)).not.toContain('sk-12345678');
    const stored = async () =>
      asUser(async (tx) => {
        const [s] = await tx.select().from(aiSettings);
        const [x] = await tx.select().from(secretItems).where(eq(secretItems.id, s!.secretId!));
        return x!;
      });
    const secret = await stored();
    expect(secret).toMatchObject({ credentialClass: 'llm_gateway', wrappedDek: null });
    expect(openFromServer(proxyPem, JSON.parse(secret.ciphertext!) as CredentialEnvelope)).toEqual({
      api: 'openai-completions',
      base_url: 'https://llm.test/v1',
      api_key: 'sk-12345678abcd',
    });
    // neither the key nor the sealed form goes into the operation log
    const log = await asUser((tx) => tx.select().from(events));
    expect(JSON.stringify(log)).not.toContain('sk-12345678');

    // it travels with the AI step, still sealed, and not in the stored plan
    const made = await call<RunnerEnrollment>('POST', `${ws()}/runners`, {
      body: { name: 'ai', role: 'bot' },
    });
    const { runner } = await enroll(made.body.token);
    await asUser((tx, ctx) =>
      pgOrchestrator.startFlow(tx, ctx, {
        projectId: A.projectId,
        // an executor's AI step (a ticket's round gives it to a task instead, 06 §16.2 D6)
        kind: 'eval',
        plan: {
          plan_schema_version: PLAN_SCHEMA_VERSION,
          nodes: [{ key: 'fix', kind: 'auto', node_kind: 'ai_agent' }],
        },
      }),
    );
    const step = (await heartbeat(runner, 1)).body.assigned.find((s) => s.node_key === 'fix')!;
    expect(step.config.gateway).toMatchObject({ model: 'm1', envelope: { secret_id: secret.id } });

    // only the model's name: the stored key stays; another address needs it again
    rev = r.body.rev;
    r = await put(rev, { ...gw, model: 'm2' });
    expect(r.body.gateway.model).toBe('m2');
    expect((await stored()).id).toBe(secret.id);
    expect((await put(r.body.rev, { ...gw, base_url: 'https://other.test' })).body.code).toBe(
      'ai.key_required',
    );

    const tryIt = await call('POST', `${ws()}/ai-settings/try`);
    expect(tryIt.body).toMatchObject({ ok: true, ms: 1200 });
    expect(tried.at(-1)).toMatchObject({ model: 'm2' });
    const before = (await aiView()).rev;
    expect(before).toBe(r.body.rev);
    expect((await aiView()).last_try).toMatchObject({ ok: true, ms: 1200 });

    r = await put(r.body.rev, null);
    expect(r.body).toMatchObject({ gateway: { source: 'server' }, last_try: null });
    const [old] = await asUser((tx) =>
      tx.select().from(secretItems).where(eq(secretItems.id, secret.id)),
    );
    expect(old).toMatchObject({ ciphertext: null, rotationState: 'revoked_purged' });
  });

  it('运行情况：今天 AI 步骤的调用、失败和平均响应，按用量现算；在线引擎来自执行器上报', async () => {
    const made = await call<RunnerEnrollment>('POST', `${ws()}/runners`, {
      body: { name: 'stats', role: 'bot' },
    });
    const { runner } = await enroll(made.body.token);
    const flow = await asUser((tx, ctx) =>
      pgOrchestrator.startFlow(tx, ctx, {
        projectId: A.projectId,
        // an executor's AI step (a ticket's round gives it to a task instead, 06 §16.2 D6)
        kind: 'eval',
        plan: {
          plan_schema_version: PLAN_SCHEMA_VERSION,
          nodes: [{ key: 'fix', kind: 'auto', node_kind: 'ai_agent' }],
        },
      }),
    );
    const step = (await heartbeat(runner, 4)).body.assigned.find(
      (s) => s.flow_instance_id === flow,
    )!;
    const done = await rpc(server, runner, 'completeRoundStep', {
      work_item_id: step.work_item_id,
      lease_token: step.lease_token,
      fence: step.fence,
      outcome: 'done',
      output: {
        usage: { requests: 4, failed: 1, ms: 6000, input: 10, output: 5, cacheRead: 0 },
      },
    });
    expect(done).toMatchObject({ status: 200 });
    const v = await aiView();
    expect(v.stats).toMatchObject({ requests: 4, failed: 1, avg_ms: 1500 });
    expect(v.engines).toMatchObject([{ id: 'runtime-x', name: 'X', version: '1.0.0' }]);
    proxyUp = false;
    expect(await aiView()).toMatchObject({ proxy_online: false, gateway: { source: 'none' } });
    proxyUp = true;
  });
});
