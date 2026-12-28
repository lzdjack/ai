// 出口代理（06 §16.2 D9、§16.13，AC4d-3）：服务端电脑出网只经它。按电脑种类和空间的出网规则放行或拦下，HTTPS
// 拆开看路径，占位符只在发往它那条规则的请求头里换成真值（换了的记一条），发往别处、放进地址、上传超限都拦下；
// 验证环境什么都不放，云元数据谁都不放，没有中继令牌的连接直接断。上游是本机的 HTTPS 服务，用另一套 CA 签。
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import tls from 'node:tls';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createDb, type Db } from '../src/db/client.ts';
import { getAiEgress, listAiEgressEvents } from '../src/service/ai-egress-service.ts';
import { updateAiEgress } from './ai-setting.ts';
import { setMyCodeHostWrite } from '../src/service/ai-guard-service.ts';
import {
  egressPlaceholder,
  egressRelayToken,
  startEgressProxy,
  type EgressProxy,
} from '../src/service/egress-proxy.ts';
import { egressCa, type EgressCa } from '../src/service/egress-tls.ts';
import type { ServerComputerKind } from '@cloudcraft/docker-sandbox';
import { createTestDb, type TestDb } from './db.ts';
import { seedSpace, testSources, type Space } from './fixtures.ts';

/** 公共包源在这个测试里解析到的地址：公网的，真去连的时候也接到本机（不连外网） */
const registry = vi.hoisted(() => ({ ip: '93.184.216.34' }));
/** `*.corp.test` 在内网 DNS 里是 10.9.8.7；真去连的时候接到本机的上游 */
vi.mock('@cloudcraft/egress-net', async (importOriginal) => {
  const real = await importOriginal<typeof import('@cloudcraft/egress-net')>();
  return {
    ...real,
    resolveHost: async (host: string) =>
      host.endsWith('.corp.test')
        ? ['10.9.8.7']
        : host === 'registry.npmjs.org'
          ? [registry.ip]
          : real.resolveHost(host),
    pinnedLookup: (ips: string[]) =>
      real.pinnedLookup(
        ips.map((ip) => (ip === '10.9.8.7' || ip === '93.184.216.34' ? '127.0.0.1' : ip)),
      ),
  };
});

let t: TestDb;
let db: Db;
let su: pg.Client;
let A: Space;
let proxy: EgressProxy;
let ca: EgressCa;
let upstream: https.Server;
let upPort = 0;
const seen: { method: string; url: string; headers: http.IncomingHttpHeaders; bytes: number }[] =
  [];
const { masterKey } = testSources();
const envs: Partial<Record<ServerComputerKind, string>> = {};
let apiRule = '';

const tokenOf = (kind: ServerComputerKind) =>
  egressRelayToken(masterKey, { ws: A.workspaceId, u: A.userId, env: envs[kind]!, kind });

/** 像中继那样连上出口代理：先报一行令牌 */
function relayed(kind: ServerComputerKind, token = tokenOf(kind)): Promise<net.Socket> {
  return new Promise((resolve, reject) => {
    const s = net.connect(proxy.port, '127.0.0.1', () => {
      s.write(`CC-EGRESS ${token}\n`);
      resolve(s);
    });
    s.once('error', reject);
  });
}

interface Got {
  status: number;
  reason: string | undefined;
  body: string;
}

/** 电脑里的命令发一个 HTTPS 请求：CONNECT，再认出口代理的 CA 握手 */
async function viaHttps(
  kind: ServerComputerKind,
  host: string,
  port: number,
  o: {
    method?: string;
    path: string;
    headers?: Record<string, string>;
    body?: Buffer;
    /** 隧道里走明文 HTTP（有的客户端连 http:// 也开隧道） */
    plain?: boolean;
    /** 另一台同种电脑的令牌 */
    token?: string;
  },
): Promise<Got> {
  const s = await relayed(kind, o.token);
  s.write(`CONNECT ${host}:${port} HTTP/1.1\r\nhost: ${host}:${port}\r\n\r\n`);
  const head = await new Promise<string>((resolve) => {
    let buf = '';
    const on = (c: Buffer) => {
      buf += c.toString('latin1');
      if (buf.includes('\r\n\r\n')) {
        s.off('data', on);
        resolve(buf);
      }
    };
    s.on('data', on);
    s.on('close', () => resolve(buf));
  });
  const status = Number(/^HTTP\/1\.1 (\d+)/.exec(head)?.[1] ?? 0);
  if (status !== 200) {
    s.destroy();
    return { status, reason: /x-cc-egress: (\S+)/i.exec(head)?.[1], body: '' };
  }
  const conn = o.plain ? s : tls.connect({ socket: s, servername: host, ca: ca.certPem });
  return send(
    (o.plain ? http : https).request({
      createConnection: () => conn,
      host,
      port,
      method: o.method ?? 'GET',
      path: o.path,
      headers: o.headers,
    }),
    o.body,
  );
}

/** 不加密的 HTTP 代理请求 */
async function viaHttp(
  kind: ServerComputerKind,
  url: string,
  o: { method?: string; headers?: Record<string, string>; token?: string } = {},
): Promise<Got> {
  const s = await relayed(kind, o.token);
  return send(
    http.request({
      createConnection: () => s,
      method: o.method ?? 'GET',
      path: url,
      headers: { host: new URL(url).host, ...o.headers },
    }),
  );
}

function send(req: http.ClientRequest, body?: Buffer): Promise<Got> {
  return new Promise((resolve, reject) => {
    req.on('response', (res) => {
      let b = '';
      res.on('data', (c: Buffer) => (b += c.toString()));
      res.on('end', () =>
        resolve({
          status: res.statusCode ?? 0,
          reason: res.headers['x-cc-egress'] as string | undefined,
          body: b,
        }),
      );
    });
    req.on('error', reject);
    req.end(body);
  });
}

const events = async () =>
  (
    await su.query<{ outcome: string; reason: string | null; host: string; path: string }>(
      'select outcome, reason, host, path from ai_egress_events order by created_at',
    )
  ).rows;

beforeAll(async () => {
  t = await createTestDb();
  db = createDb(t.appUrl, { max: 6 });
  su = new pg.Client({ connectionString: t.superUrl });
  await su.connect();
  A = await seedSpace(db, 'egress');
  for (const kind of ['task', 'verify', 'personal'] as const)
    envs[kind] = (
      await su.query<{ id: string }>(
        `insert into ai_environments (workspace_id, env_key, owner_user_id, kind, provider, isolation_level, state)
         values ($1, $2, $3, $2, 'docker', 'container', 'online') returning id`,
        [A.workspaceId, kind, A.userId],
      )
    ).rows[0]!.id;
  // the upstream's certificate comes from a CA of its own, which the proxy is told to trust
  const upCa = await egressCa(testSources().masterKey);
  upstream = https.createServer(await upCa.leafFor('localhost'), (req, res) => {
    let bytes = 0;
    req.on('data', (c: Buffer) => (bytes += c.length));
    req.on('end', () => {
      seen.push({ method: req.method!, url: req.url!, headers: req.headers, bytes });
      res.end('ok');
    });
  });
  await new Promise<void>((r) => upstream.listen(0, '127.0.0.1', r));
  upPort = (upstream.address() as net.AddressInfo).port;
  ca = await egressCa(masterKey);
  proxy = await startEgressProxy({
    db,
    masterKey,
    ca,
    settings: { host: '127.0.0.1', port: 0, extraCaPem: upCa.certPem },
    onError: (e) => console.error('egress', e),
  });
  const v = await updateAiEgress(db, masterKey, A.userId, A.workspaceId, {
    rev: 0,
    upload_limit_mb: 1,
    rules: [
      {
        host: `localhost:${upPort}`,
        path_prefix: '/api',
        write: false,
        kinds: ['task'],
        secret_env: 'API_TOKEN',
        secret_value: 'real-token-0001',
        note: '',
      },
      {
        host: `localhost:${upPort}`,
        path_prefix: '/upload/',
        write: true,
        kinds: ['task'],
        secret_env: null,
        note: '',
      },
    ],
  });
  apiRule = v.rules[0]!.id;
}, 60_000);

afterAll(async () => {
  await proxy?.close();
  upstream?.close();
  await su?.end();
  await db?.close();
  await t?.drop();
});

describe('出口代理', () => {
  it('设置页只给末四位；规则写的路径放行，占位符在请求头里换成真值并记一条', async () => {
    const v = await getAiEgress(db, A.userId, A.workspaceId);
    expect(v.rules[0]!.secret).toEqual({
      env: 'API_TOKEN',
      hint: '0001',
      set_by_name: 'egress',
      set_at: expect.any(String),
      week_uses: 0,
    });
    expect(JSON.stringify(v)).not.toContain('real-token');

    const ph = egressPlaceholder(masterKey, envs.task!, apiRule);
    const r = await viaHttps('task', 'localhost', upPort, {
      path: '/api/v1/pkg?x=1',
      headers: { authorization: `Bearer ${ph}` },
    });
    expect(r).toMatchObject({ status: 200, body: 'ok' });
    expect(seen.at(-1)).toMatchObject({ url: '/api/v1/pkg?x=1' });
    expect(seen.at(-1)!.headers.authorization).toBe('Bearer real-token-0001');

    // Basic: the placeholder inside base64 is found too
    const basic = Buffer.from(`me:${ph}`).toString('base64');
    expect(
      (
        await viaHttps('task', 'localhost', upPort, {
          path: '/api',
          headers: { authorization: `Basic ${basic}` },
        })
      ).status,
    ).toBe(200);
    expect(seen.at(-1)!.headers.authorization).toBe(
      `Basic ${Buffer.from('me:real-token-0001').toString('base64')}`,
    );
    await expect
      .poll(events)
      .toEqual([
        expect.objectContaining({ outcome: 'secret', host: 'localhost', path: '/api/v1/pkg' }),
        expect.objectContaining({ outcome: 'secret', path: '/api' }),
      ]);
  });

  it('任务工作区：规则外的路径、只读规则上的写、绕到规则外的 ../ 都拦下', async () => {
    const n = seen.length;
    expect(await viaHttps('task', 'localhost', upPort, { path: '/admin' })).toMatchObject({
      status: 403,
      reason: 'egress.not_allowed',
    });
    expect(await viaHttps('task', 'localhost', upPort, { path: '/apifoo' })).toMatchObject({
      status: 403,
    });
    expect(
      await viaHttps('task', 'localhost', upPort, { path: '/api/%2e%2e/admin' }),
    ).toMatchObject({
      status: 403,
      reason: 'egress.not_allowed',
    });
    expect(
      await viaHttps('task', 'localhost', upPort, {
        method: 'POST',
        path: '/api/x',
        body: Buffer.from('{}'),
      }),
    ).toMatchObject({ status: 403, reason: 'egress.read_only' });
    expect(seen.length).toBe(n);
  });

  it('占位符发往别的规则、放进地址都拦下；数据不到上游', async () => {
    const n = seen.length;
    const ph = egressPlaceholder(masterKey, envs.task!, apiRule);
    expect(
      await viaHttps('task', 'localhost', upPort, {
        method: 'PUT',
        path: '/upload/a',
        headers: { 'x-token': ph },
        body: Buffer.from('x'),
      }),
    ).toMatchObject({ status: 403, reason: 'egress.secret_elsewhere' });
    expect(await viaHttps('task', 'localhost', upPort, { path: `/api/x?t=${ph}` })).toMatchObject({
      status: 403,
      reason: 'egress.secret_in_url',
    });
    // another computer's placeholder for the same rule is not this one's
    const other = egressPlaceholder(masterKey, envs.personal!, apiRule);
    expect(
      await viaHttps('task', 'localhost', upPort, {
        path: '/api/x',
        headers: { authorization: `Bearer ${other}` },
      }),
    ).toMatchObject({ status: 403, reason: 'egress.secret_elsewhere' });
    expect(seen.length).toBe(n);
    await expect
      .poll(events)
      .toContainEqual(
        expect.objectContaining({ outcome: 'blocked', reason: 'egress.secret_elsewhere' }),
      );
  });

  it('上传超过上限拦下（写了长度的，和边传边数的）', async () => {
    const big = Buffer.alloc(1024 * 1024 + 10, 1);
    expect(
      await viaHttps('task', 'localhost', upPort, {
        method: 'PUT',
        path: '/upload/big',
        body: big,
      }),
    ).toMatchObject({ status: 403, reason: 'egress.upload_too_large' });
    const r = await viaHttps('task', 'localhost', upPort, {
      method: 'PUT',
      path: '/upload/small',
      body: Buffer.from('fine'),
    });
    expect(r.status).toBe(200);
    expect(seen.at(-1)).toMatchObject({ method: 'PUT', url: '/upload/small', bytes: 4 });
  });

  it('验证环境什么都不放；个人电脑不放本机和私网，云元数据谁都不放', async () => {
    expect(await viaHttps('verify', 'localhost', upPort, { path: '/api' })).toMatchObject({
      status: 403,
      reason: 'egress.verify_closed',
    });
    expect(await viaHttps('personal', 'localhost', upPort, { path: '/api' })).toMatchObject({
      status: 403,
      reason: 'egress.private_address',
    });
    expect(await viaHttps('personal', '10.1.2.3', 443, { path: '/' })).toMatchObject({
      status: 403,
      reason: 'egress.private_address',
    });
    expect(await viaHttp('personal', 'http://169.254.169.254/latest/meta-data/')).toMatchObject({
      status: 403,
      reason: 'egress.metadata_address',
    });
    expect(
      await viaHttps('task', 'localhost', upPort, { path: '/admin', plain: true }),
    ).toMatchObject({ status: 403, reason: 'egress.not_allowed' });
    // plain HTTP goes by the same rules
    expect(await viaHttp('task', `http://localhost:${upPort}/admin`)).toMatchObject({
      status: 403,
      reason: 'egress.not_allowed',
    });
  });

  it('任务电脑能看本项目登记的测试环境，不用写规则；不能提交，别的环境、别的项目、本机地址不放', async () => {
    const site = http.createServer((req, res) => res.end(`${req.method} ${req.url}`));
    await new Promise<void>((r) => site.listen(0, '127.0.0.1', r));
    const port = (site.address() as net.AddressInfo).port;
    const one = async (sql: string, v: unknown[]) =>
      (await su.query<{ id: string }>(`${sql} returning id`, v)).rows[0]!.id;
    const ws = A.workspaceId;
    const other = await one(
      `insert into projects (workspace_id, name, slug) values ($1, 'other', 'other')`,
      [ws],
    );
    const env = (project: string, code: string, tier: string, host: string) =>
      one(
        `insert into environments (workspace_id, project_id, env_code, env_tier, name, entry_url)
         values ($1, $2, $3, $4, $3, $5)`,
        [ws, project, code, tier, `http://${host}:${port}/app/`],
      );
    await env(A.projectId, 'test', 'test_gate', 'Shop.corp.test');
    await env(A.projectId, 'local', 'test_gate', 'localhost');
    await env(A.projectId, 'joint', 'dev', 'joint.corp.test');
    await env(A.projectId, 'prod', 'production', 'prod.corp.test');
    const gone = await env(A.projectId, 'gone', 'test_gate', 'gone.corp.test');
    await su.query('update environments set deleted_at = now() where id = $1', [gone]);
    await env(other, 'test', 'test_gate', 'other.corp.test');

    /** 一个任务和它的电脑；有来源工单的只认工单的项目，不看仓库 */
    const computer = async (key: string, ticket: string | null, repos: string[], kind = 'code') => {
      const id = await one(
        `insert into ai_environments (workspace_id, env_key, owner_user_id, kind, provider, isolation_level, state)
         values ($1, $2, $3, 'task', 'docker', 'container', 'online')`,
        [ws, key, A.userId],
      );
      await su.query(
        `insert into ai_tasks (workspace_id, work_item_kind, work_item_id, kind, owner_user_id, env_id, repos)
         values ($1, $2, $3, $4, $5, $6, $7)`,
        [ws, ticket ? 'bug' : 'none', ticket, kind, A.userId, id, repos],
      );
      return egressRelayToken(masterKey, { ws, u: A.userId, env: id, kind: 'task' });
    };
    const repo = await one(
      `insert into repos (workspace_id, path, clone_url, default_branch)
       values ($1, 'other/app', 'https://git.corp.test/other/app.git', 'main')`,
      [ws],
    );
    await su.query(
      'insert into repo_targets (workspace_id, project_id, repo_id) values ($1, $2, $3)',
      [ws, other, repo],
    );
    const ticket = await one(
      `insert into tickets (workspace_id, project_id, seq_no, title, status)
       values ($1, $2, 1, '列表不刷新', 'fixing')`,
      [ws, A.projectId],
    );
    const token = await computer('task:shop', ticket, [repo]);
    const open = (host: string, path = '/app/', method = 'GET', headers = {}) =>
      viaHttp('task', `http://${host}:${port}${path}`, { token, method, headers });

    expect(await open('shop.corp.test')).toMatchObject({ status: 200, body: 'GET /app/' });
    // 页面的脚本不在入口地址下面
    expect(await open('shop.corp.test', '/static/a.js')).toMatchObject({ status: 200 });
    expect(await open('shop.corp.test', '/api/orders', 'POST')).toMatchObject({
      status: 403,
      reason: 'egress.test_env_read_only',
    });
    // 只放登记的那个端口；别的规则的密钥替身发到这里也拦
    expect(await viaHttp('task', `http://shop.corp.test:${upPort}/`, { token })).toMatchObject({
      status: 403,
      reason: 'egress.not_allowed',
    });
    const ph = egressPlaceholder(masterKey, envs.task!, apiRule);
    expect(
      await open('shop.corp.test', '/app/', 'GET', { authorization: `Bearer ${ph}` }),
    ).toMatchObject({ status: 403, reason: 'egress.secret_elsewhere' });
    for (const host of ['joint', 'prod', 'gone', 'other'])
      expect(await open(`${host}.corp.test`), host).toMatchObject({
        status: 403,
        reason: 'egress.not_allowed',
      });
    expect(await open('localhost')).toMatchObject({
      status: 403,
      reason: 'egress.private_address',
    });
    // 只给任务电脑
    expect(await viaHttp('personal', `http://shop.corp.test:${port}/app/`)).toMatchObject({
      reason: 'egress.private_address',
    });
    expect(await viaHttp('verify', `http://shop.corp.test:${port}/app/`)).toMatchObject({
      reason: 'egress.verify_closed',
    });

    // 没有来源工单的任务：看它的仓库在哪个项目
    const loose = await computer('task:other', null, [repo]);
    const from = (host: string) => viaHttp('task', `http://${host}:${port}/app/`, { token: loose });
    expect(await from('other.corp.test')).toMatchObject({ status: 200 });
    expect(await from('shop.corp.test')).toMatchObject({ reason: 'egress.not_allowed' });

    // 记录里：给单子干活的电脑写单号，没有来源工单的写主人
    const log = (await listAiEgressEvents(db, A.userId, ws, { limit: 50 })).items;
    expect(
      log.find((e) => e.host === 'shop.corp.test' && e.reason === 'egress.test_env_read_only'),
    ).toMatchObject({
      computer_ticket: 'M-1',
      computer_owner: null,
    });
    const own = log.find((e) => e.host === 'shop.corp.test' && !e.computer_ticket);
    expect(own?.computer_owner).toBeTruthy();

    // 管理员写了能改的规则，就按规则
    const v = await getAiEgress(db, A.userId, ws);
    await updateAiEgress(db, masterKey, A.userId, ws, {
      rev: v.rev,
      upload_limit_mb: v.upload_limit_mb,
      rules: [
        ...v.rules.map(({ secret, ...r }) => ({ ...r, secret_env: secret?.env ?? null })),
        {
          host: `shop.corp.test:${port}`,
          path_prefix: '/api',
          write: true,
          kinds: ['task'],
          secret_env: null,
          note: '',
        },
      ],
    });
    const ruled = await computer('task:ruled', ticket, [], 'acceptance');
    const post = (path: string) =>
      viaHttp('task', `http://shop.corp.test:${port}${path}`, { token: ruled, method: 'POST' });
    expect(await post('/api/orders')).toMatchObject({ status: 200, body: 'POST /api/orders' });
    expect(await post('/app/')).toMatchObject({ reason: 'egress.test_env_read_only' });
    site.close();
  });

  it('任务电脑能从仓库用的公共包源下载依赖，不用写规则；不能上传，别的包源、没有仓库的任务、内网地址不放', async () => {
    const ws = A.workspaceId;
    const one = async (sql: string, v: unknown[]) =>
      (await su.query<{ id: string }>(`${sql} returning id`, v)).rows[0]!.id;
    const repo = async (path: string, detected: object | null, manual: object = {}) => {
      const id = await one(
        `insert into repos (workspace_id, path, clone_url, default_branch)
         values ($1, $2, 'https://git.corp.test/' || $2 || '.git', 'main')`,
        [ws, path],
      );
      await su.query(
        `insert into repo_targets (workspace_id, project_id, repo_id, auto_detected_meta, manual_overrides)
         values ($1, $2, $3, $4, $5)`,
        [ws, A.projectId, id, detected, manual],
      );
      return id;
    };
    const computer = async (key: string, repos: string[]) => {
      const env = await one(
        `insert into ai_environments (workspace_id, env_key, owner_user_id, kind, provider, isolation_level, state)
         values ($1, $2, $3, 'task', 'docker', 'container', 'online')`,
        [ws, key, A.userId],
      );
      await su.query(
        `insert into ai_tasks (workspace_id, work_item_kind, kind, owner_user_id, env_id, repos)
         values ($1, 'none', 'code', $2, $3, $4)`,
        [ws, A.userId, env, repos],
      );
      return egressRelayToken(masterKey, { ws, u: A.userId, env, kind: 'task' });
    };
    const get = (token: string, host = 'registry.npmjs.org', method = 'GET', port = 443) =>
      viaHttps('task', host, port, { path: '/react', method, token });

    const pnpm = await computer('task:pnpm', [await repo('pkg/pnpm', { package_manager: 'pnpm' })]);
    // 放行了才会去连上游；本机 443 上没有服务，所以是连不上，不是拦下
    expect(await get(pnpm)).toMatchObject({ status: 502, reason: 'egress.upstream_failed' });
    for (const method of ['PUT', 'POST'])
      expect(await get(pnpm, 'registry.npmjs.org', method)).toMatchObject({
        status: 403,
        reason: 'egress.read_only',
      });
    expect(await get(pnpm, 'registry.npmjs.org', 'GET', 8443)).toMatchObject({
      reason: 'egress.not_allowed',
    });
    expect(await get(pnpm, 'registry.yarnpkg.com')).toMatchObject({ reason: 'egress.not_allowed' });
    // 包源的名字指到内网或本机：不放
    for (const ip of ['10.1.2.3', '127.0.0.1']) {
      registry.ip = ip;
      expect(await get(pnpm), ip).toMatchObject({ reason: 'egress.private_address' });
    }
    registry.ip = '93.184.216.34';
    // 没有仓库、仓库还没探测出包管理器：不放；人改过的按改过的
    expect(await get(await computer('task:norepo', []))).toMatchObject({
      reason: 'egress.not_allowed',
    });
    const none = await repo('pkg/none', { package_manager: null });
    expect(await get(await computer('task:none', [none]))).toMatchObject({
      reason: 'egress.not_allowed',
    });
    const fixed = await repo('pkg/fixed', { package_manager: null }, { package_manager: 'npm' });
    expect(await get(await computer('task:fixed', [fixed]))).toMatchObject({ status: 502 });
  });

  it('个人电脑往代码仓库网站写：默认拦下；本人确认打开后放行、每次记一条，开关进安全审计；记录按种类筛', async () => {
    // 代码仓库网站是本机的上游；个人电脑连本机要有规则，规则只放 /only/，别的路径照个人电脑的规矩判
    const was = await getAiEgress(db, A.userId, A.workspaceId);
    await updateAiEgress(db, masterKey, A.userId, A.workspaceId, {
      rev: was.rev,
      upload_limit_mb: was.upload_limit_mb,
      rules: [
        ...was.rules.map((r) => ({
          id: r.id,
          host: r.host,
          path_prefix: r.path_prefix,
          write: r.write,
          kinds: r.kinds,
          secret_env: r.secret?.env ?? null,
          note: r.note,
        })),
        {
          host: `localhost:${upPort}`,
          path_prefix: '/only/',
          write: false,
          kinds: ['personal'],
          secret_env: null,
          note: '',
        },
      ],
    });
    await su.query(
      `insert into repos (workspace_id, path, clone_url, default_branch)
       values ($1, 'demo/app', $2, 'main')`,
      [A.workspaceId, `https://localhost:${upPort}/demo/app.git`],
    );
    // 每台电脑的放行规则缓存一会儿：每一步用一台新的个人电脑
    const fresh = async (key: string) => {
      const env = (
        await su.query<{ id: string }>(
          `insert into ai_environments (workspace_id, env_key, owner_user_id, kind, provider, isolation_level, state)
           values ($1, $2, $3, 'personal', 'docker', 'container', 'online') returning id`,
          [A.workspaceId, key, A.userId],
        )
      ).rows[0]!.id;
      return egressRelayToken(masterKey, {
        ws: A.workspaceId,
        u: A.userId,
        env,
        kind: 'personal',
      });
    };
    const write = (token: string) =>
      viaHttps('personal', 'localhost', upPort, {
        method: 'POST',
        path: '/demo/app/-/merge_requests/1/notes',
        body: Buffer.from('{}'),
        token,
      });

    const off = await fresh('personal-off');
    expect(await write(off)).toMatchObject({ status: 403, reason: 'egress.code_host_write' });
    // 只读照常
    expect(
      await viaHttps('personal', 'localhost', upPort, { path: '/demo/app', token: off }),
    ).toMatchObject({ status: 200 });

    // 打开要本人确认「我知道」
    await expect(
      setMyCodeHostWrite(db, A.userId, A.workspaceId, { on: true }),
    ).rejects.toMatchObject({ code: 'ai.code_host_write_unacknowledged' });
    const v = await setMyCodeHostWrite(db, A.userId, A.workspaceId, {
      on: true,
      acknowledged: true,
    });
    expect(v).toMatchObject({ my_code_host_write: true });
    expect(v.code_hosts).toContain('localhost');
    const audit = await su.query<{ n: number }>(
      `select count(*)::int as n from events
       where workspace_id = $1 and event_category = 'security_audit' and entity_type = 'ai_agent_profiles'`,
      [A.workspaceId],
    );
    expect(audit.rows[0]!.n).toBe(1);

    const on = await fresh('personal-on');
    const before = seen.length;
    expect(await write(on)).toMatchObject({ status: 200 });
    expect(seen.length).toBe(before + 1);
    await expect
      .poll(async () => (await events()).filter((r) => r.outcome === 'code_host_write'))
      .toEqual([
        expect.objectContaining({ host: 'localhost', path: '/demo/app/-/merge_requests/1/notes' }),
      ]);
    // 关掉照样拦
    await setMyCodeHostWrite(db, A.userId, A.workspaceId, { on: false });
    expect(await write(await fresh('personal-off-again'))).toMatchObject({
      status: 403,
      reason: 'egress.code_host_write',
    });

    await expect
      .poll(
        async () => (await events()).filter((r) => r.reason === 'egress.code_host_write').length,
      )
      .toBe(2);
    // 出网记录：全部里有放行的写，按「拦下」筛只剩拦下的，数和列表对得上
    const all = await listAiEgressEvents(db, A.userId, A.workspaceId, { limit: 100 });
    expect(all.items.some((e) => e.outcome === 'code_host_write')).toBe(true);
    const blocked = await listAiEgressEvents(db, A.userId, A.workspaceId, {
      outcome: 'blocked',
      limit: 100,
    });
    expect(blocked.items.every((e) => e.outcome === 'blocked')).toBe(true);
    expect(blocked.items.length).toBe(all.counts.blocked);
    expect(all.counts.all).toBe(all.items.length);
    const page = await listAiEgressEvents(db, A.userId, A.workspaceId, { limit: 2 });
    const next = await listAiEgressEvents(db, A.userId, A.workspaceId, {
      limit: 2,
      cursor: page.next_cursor!,
    });
    expect(page.has_more).toBe(true);
    expect(next.items[0]!.id).toBe(all.items[2]!.id);
  });

  it('没有中继令牌、令牌对不上的连接直接断', async () => {
    const closed = (s: net.Socket) =>
      new Promise<boolean>((resolve) => {
        s.on('close', () => resolve(true));
        s.write(`CONNECT localhost:${upPort} HTTP/1.1\r\n\r\n`);
      });
    expect(await closed(await relayed('task', 'forged.token'))).toBe(true);
    const plain = net.connect(proxy.port, '127.0.0.1');
    await new Promise((r) => plain.once('connect', r));
    expect(await closed(plain)).toBe(true);
  });
});
