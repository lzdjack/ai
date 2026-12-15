// 出口代理（06 §16.2 D9、§16.13，AC4d-3）：服务端电脑出网只经它。按电脑种类和空间的出网规则放行或拦下，HTTPS
// 拆开看路径，占位符只在发往它那条规则的请求头里换成真值（换了的记一条），发往别处、放进地址、上传超限都拦下；
// 验证环境什么都不放，云元数据谁都不放，没有中继令牌的连接直接断。上游是本机的 HTTPS 服务，用另一套 CA 签。
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import tls from 'node:tls';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createDb, type Db } from '../src/db/client.ts';
import { getAiEgress, updateAiEgress } from '../src/service/ai-egress-service.ts';
import {
  egressPlaceholder,
  egressRelayToken,
  startEgressProxy,
  type EgressProxy,
} from '../src/service/egress-proxy.ts';
import { egressCa, type EgressCa } from '../src/service/egress-tls.ts';
import type { ServerComputerKind } from '../src/service/env-provider.ts';
import { createTestDb, type TestDb } from './db.ts';
import { seedSpace, testSources, type Space } from './fixtures.ts';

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
  },
): Promise<Got> {
  const s = await relayed(kind);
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
async function viaHttp(kind: ServerComputerKind, url: string): Promise<Got> {
  const s = await relayed(kind);
  return send(
    http.request({ createConnection: () => s, path: url, headers: { host: new URL(url).host } }),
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
    expect(v.rules[0]!.secret).toEqual({ env: 'API_TOKEN', hint: '0001' });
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
