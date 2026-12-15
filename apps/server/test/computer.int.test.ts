// 成员自己的电脑（06 §16.2 D4、§16.8 local-host，AC5-1），用真的执行器进程：拿一次性码登记、连到执行器网关，
// AI 的工具经出口认领、网关核对后在电脑的工作目录里跑命令、读写文件。隔离工作区里读不到宿主的钥匙和这台电脑
// 自己的身份；A 空间的人和调用碰不到 B 空间的电脑；执行器中途被杀、重启连回来，跑着的命令还在，同一个调用
// 再来一次不会起第二个进程；电脑被移除，执行器立刻被断开、不再重连。浏览器、看画面和接手（AC5-4）：AI 在电脑的
// 浏览器里开网页、看、操作；主人看得到画面，接手时 AI 的工具停在那一步，交还后等着的操作不照原样做、让 AI 先重看。
// 隔离工作区出网（AC5-4c）：命令和浏览器只能经执行器的本机出口、网关到出口代理，照个人电脑的出网规则放行或拦下，
// 带密钥的规则在请求里换成真值，出网记录记成个人电脑；直连、连本机别的套接字都不通。
import { spawn, type ChildProcess } from 'node:child_process';
import http from 'node:http';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import type { ComputerDeviceCode, ComputerList, ComputerView } from '@cloudcraft/core-protocol';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { COMPUTER_TOOL_DEFAULTS, computerTools } from '../src/ai/computer-tools.ts';
import { throughOutlet } from '../src/ai/outlet.ts';
import type { AiSessionLease } from '../src/ai/sessions.ts';
import { buildApp } from '../src/app.ts';
import { createDb, type Db } from '../src/db/client.ts';
import { signAccessToken } from '../src/service/auth-crypto.ts';
import { updateAiEgress } from '../src/service/ai-egress-service.ts';
import { computerTarget } from '../src/service/computer-service.ts';
import { startEgressProxy, type EgressProxy } from '../src/service/egress-proxy.ts';
import { egressCa } from '../src/service/egress-tls.ts';
import { relayFrame } from '../src/service/runner-relay.ts';
import { createTestDb, type TestDb } from './db.ts';
import { seedSpace, testAccounts, testSources, type Space } from './fixtures.ts';
import { claimOnly, newAiSession, type AiSession } from './ai/seed.ts';

const REPO = path.resolve(import.meta.dirname, '../../..');
const MAIN = path.join(REPO, 'apps/bot-executor/src/computer/main.ts');
const SANDBOX = process.platform === 'darwin';
/** 本机有浏览器才测浏览器（执行器按同样的地方找） */
const HAS_BROWSER =
  !!process.env.CC_BROWSER_EXECUTABLE ||
  [
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
    '/usr/bin/google-chrome',
    '/usr/bin/chromium',
  ].some((p) => fs.existsSync(p));

let t: TestDb;
let db: Db;
let su: pg.Client;
let A: Space;
let B: Space;
let server: ReturnType<typeof buildApp>;
let base = '';
const { settings } = testAccounts();
const sources = testSources();
const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cc-computer-')));
const children: ChildProcess[] = [];
let proxy: EgressProxy;
/** 本机的网页：出网规则放了它，AI 开它、命令连它 */
let site: http.Server;
let siteUrl = '';

async function api(s: Space, method: string, url: string, as: Space = s) {
  const r = await server.inject({
    method: method as 'GET',
    url: `/v1/workspaces/${s.workspaceId}/ai/computers${url}`,
    headers: { authorization: `Bearer ${signAccessToken(settings, as.userId)}` },
  });
  return {
    status: r.statusCode,
    body: r.body ? (JSON.parse(r.body) as Record<string, unknown>) : {},
  };
}

async function post(s: Space, url: string, payload?: object, as: Space = s) {
  const r = await server.inject({
    method: 'POST',
    url: `/v1/workspaces/${s.workspaceId}/ai/computers${url}`,
    headers: { authorization: `Bearer ${signAccessToken(settings, as.userId)}` },
    ...(payload ? { payload } : {}),
  });
  return {
    status: r.statusCode,
    body: r.body ? (JSON.parse(r.body) as Record<string, unknown>) : {},
  };
}

async function until<T>(
  what: string,
  fn: () => Promise<T | null | undefined | false>,
  ms = 20_000,
) {
  const end = Date.now() + ms;
  for (;;) {
    const v = await fn();
    if (v) return v;
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 100));
  }
}

/** 一台电脑：它自己的目录、工作目录，和正在跑的执行器进程 */
interface Computer {
  dir: string;
  root: string;
  proc: ChildProcess;
  exited: Promise<number | null>;
  /** 登记时用的码 */
  code?: string;
  log: () => string;
}

function startExecutor(c: { dir: string; root: string }, code?: string): Computer {
  const proc = spawn(process.execPath, ['--import', 'tsx', MAIN], {
    cwd: REPO,
    env: {
      ...process.env,
      CC_COMPUTER_SERVER: base,
      CC_DATA_DIR: tmp,
      CC_COMPUTER_DIR: c.dir,
      CC_COMPUTER_ROOT: c.root,
      CC_COMPUTER_ISOLATION: SANDBOX ? 'sandbox' : 'host',
      ...(code ? { CC_COMPUTER_CODE: code } : {}),
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let log = '';
  proc.stdout!.on('data', (b: Buffer) => (log += b.toString()));
  proc.stderr!.on('data', (b: Buffer) => (log += b.toString()));
  children.push(proc);
  const exited = new Promise<number | null>((r) =>
    proc.on('exit', (code) => {
      if (code && code !== 2) console.error(log);
      r(code);
    }),
  );
  return { ...c, proc, exited, log: () => log };
}

const stateOf = async (s: Space) => {
  const r = await api(s, 'GET', '');
  return (r.body as unknown as ComputerList).items[0];
};

async function connect(s: Space, name: string): Promise<Computer> {
  const dir = path.join(tmp, name, 'identity');
  const root = path.join(tmp, name, 'root');
  fs.mkdirSync(root, { recursive: true });
  const code = (await api(s, 'POST', '/device-code')).body as unknown as ComputerDeviceCode;
  const c = startExecutor({ dir, root }, code.code);
  await until(`${name} online`, async () => (await stateOf(s))?.state === 'online').catch((e) => {
    throw new Error(`${(e as Error).message}\n${c.log()}`);
  });
  return { ...c, code: code.code };
}

/** AI 的一次工具调用，和 toolRegistration 走的一样：先问用哪台电脑，出口认领时记下它，再带着认领去跑 */
async function use(
  lease: AiSessionLease,
  session: AiSession,
  owner: Space,
  name: string,
  args: object,
  callKey: string,
) {
  const tool = computerTools(db, { ...COMPUTER_TOOL_DEFAULTS, offlineWaitMs: 20_000 }).find(
    (x) => x.name === name,
  )!;
  const who = {
    sessionId: session.sessionId,
    userId: owner.userId,
    workspaceId: owner.workspaceId,
  };
  const envId = (await tool.env!(who)) ?? undefined;
  return throughOutlet(
    db,
    {
      lease,
      callKey,
      sessionId: session.sessionId,
      tool: { name: tool.name, version: tool.version, effect: tool.effect },
      args,
      envId,
    },
    async (idempotencyKey) => {
      const r = await tool.run(args, {
        ...who,
        idempotencyKey,
        outlet: { durableSessionId: lease.durableSessionId, token: lease.token, callKey },
        envId,
        signal: AbortSignal.timeout(60_000),
      });
      return { value: r.text };
    },
  );
}

let a: Computer;
let session: AiSession;
let lease: AiSessionLease;
let call = 0;
const useA = (name: string, args: object, key = `c${++call}`) =>
  use(lease, session, A, name, args, key);

beforeAll(async () => {
  t = await createTestDb();
  db = createDb(t.appUrl, { max: 8 });
  su = new pg.Client({ connectionString: t.superUrl });
  await su.connect();
  A = await seedSpace(db, 'computer-a');
  B = await seedSpace(db, 'computer-b');
  site = http.createServer((req, res) => {
    res.setHeader('content-type', 'text/html; charset=utf-8');
    if (req.url === '/echo') return res.end(`auth=${req.headers.authorization ?? ''}`);
    res.end(
      '<title>测试页</title><input id="q" aria-label="搜索" autofocus>' +
        '<button onclick="document.title=\'点过了\'">提交</button>',
    );
  });
  await new Promise<void>((r) => site.listen(0, '127.0.0.1', r));
  const sitePort = (site.address() as net.AddressInfo).port;
  siteUrl = `http://127.0.0.1:${sitePort}/`;
  // 个人电脑连本机要写规则：放这个网页，带一个密钥（执行器连上时拿到占位符）
  await updateAiEgress(db, sources.masterKey, A.userId, A.workspaceId, {
    rev: 0,
    upload_limit_mb: 1,
    rules: [
      {
        host: `127.0.0.1:${sitePort}`,
        path_prefix: '/',
        write: true,
        kinds: ['personal'],
        secret_env: 'SITE_TOKEN',
        secret_value: 'real-site-token',
        note: '',
      },
    ],
  });
  proxy = await startEgressProxy({
    db,
    masterKey: sources.masterKey,
    ca: await egressCa(sources.masterKey),
    settings: { host: '127.0.0.1', port: 0, extraCaPem: undefined },
    onError: (e) => console.error('egress', e),
  });
  server = buildApp({
    db,
    runner: { leaseSeconds: 60, pollMs: 100 },
    accounts: settings,
    sources,
    egress: { host: '127.0.0.1', port: proxy.port },
  });
  base = await server.listen({ port: 0, host: '127.0.0.1' });
  a = await connect(A, 'a');
  session = await newAiSession(db, A);
  lease = await claimOnly(su, db, session);
}, 60_000);

afterAll(async () => {
  for (const c of children) c.kill('SIGKILL');
  // 执行器被杀时它开的浏览器还在：按它记下的进程号收掉
  for (const name of ['a', 'b']) {
    const pid = path.join(tmp, name, 'identity', 'browser.pid');
    if (fs.existsSync(pid))
      try {
        process.kill(Number(fs.readFileSync(pid, 'utf8')), 'SIGKILL');
      } catch {
        // gone
      }
  }
  await server?.close();
  await proxy?.close();
  site?.close();
  await su?.end();
  await db?.close();
  await t?.drop();
  fs.rmSync(tmp, { recursive: true, force: true });
});

const text = (s: unknown) => String(s);

describe('成员自己的电脑', () => {
  it('登记码只能用一次；工具按隔离程度分档', async () => {
    const listed = await stateOf(A);
    expect(listed).toMatchObject({ kind: 'device', provider: 'local-host', state: 'online' });
    expect(listed!.isolation).toBe(SANDBOX ? 'sandbox' : 'host');
    const enroll = (code: string) =>
      server.inject({
        method: 'POST',
        url: '/v1/computers/enroll',
        payload: {
          code,
          public_key: 'MCowBQYDK2VwAyEAGb9ECWmEzf6FQbrBZ9w7lshQhqowtrbLDFw4rXAxZuE=',
          isolation: 'host',
        },
      });
    const used = await enroll(a.code!);
    expect(used.statusCode).toBe(409);
    expect((JSON.parse(used.body) as { code: string }).code).toBe('computer.code_used');
    expect((await enroll('x.y')).statusCode).toBe(401);

    const who = { sessionId: session.sessionId, userId: A.userId, workspaceId: A.workspaceId };
    const of = (name: string) => computerTools(db).find((x) => x.name === name)!;
    expect(await of('computer_run').classify!({}, who)).toEqual(
      SANDBOX
        ? { tier: 'workspace', capability: 'local_run' }
        : { tier: 'beyond', capability: 'local_direct', ask: true },
    );
    expect((await of('computer_read_file').classify!({}, who)).tier).toBe('read');
    // 登记本机时换成「直接用这台电脑」（AC5-4b，执行器下次连上报的隔离程度）：跑命令、改文件每次都问本人
    const was = listed!.isolation;
    await su.query(`update ai_environments set isolation_level = 'host' where id = $1`, [
      listed!.id,
    ]);
    expect(await of('computer_write_file').classify!({}, who)).toEqual({
      tier: 'beyond',
      capability: 'local_direct',
      ask: true,
    });
    expect(await of('computer_read_file').classify!({}, who)).toEqual({
      tier: 'read',
      capability: 'local_direct',
    });
    await su.query(`update ai_environments set isolation_level = $2 where id = $1`, [
      listed!.id,
      was,
    ]);
  });

  it('在工作目录里跑命令、读写文件；出不了工作目录', async () => {
    const ran = text(await useA('computer_run', { command: 'echo hi from $(basename "$PWD")' }));
    expect(ran).toContain('Exit code 0.');
    expect(ran).toContain('hi from root');
    const failed = text(await useA('computer_run', { command: 'echo oops >&2; exit 3' }));
    expect(failed).toContain('Exit code 3.');
    expect(failed).toContain('oops');

    expect(
      text(await useA('computer_write_file', { path: 'src/a.txt', content: 'one two\n' })),
    ).toContain('Written');
    const read = text(await useA('computer_read_file', { path: 'src/a.txt' }));
    expect(read).toContain('one two');
    const sha = /sha256 ([0-9a-f]{64})/.exec(read)![1]!;
    expect(
      text(await useA('computer_edit_file', { path: 'src/a.txt', old: 'two', new: 'three' })),
    ).toContain('Edited');
    expect(fs.readFileSync(path.join(a.root, 'src/a.txt'), 'utf8')).toBe('one three\n');
    // 读过以后被改了：按旧的 sha 写不进去
    expect(
      text(
        await useA('computer_write_file', {
          path: 'src/a.txt',
          content: 'x',
          expected_sha256: sha,
        }),
      ),
    ).toContain('computer.changed');
    expect(text(await useA('computer_search', { pattern: 'three' }))).toContain(
      'src/a.txt:1: one three',
    );
    expect(text(await useA('computer_list_files', {}))).toContain('src/');

    // 工作目录外面：路径和链接都不行
    fs.symlinkSync(os.homedir(), path.join(a.root, 'home'));
    expect(
      text(await useA('computer_read_file', { path: '../a/identity/identity.json' })),
    ).toContain('computer.outside_workspace');
    expect(text(await useA('computer_list_files', { path: 'home' }))).toContain(
      'computer.outside_workspace',
    );
  });

  it.skipIf(!SANDBOX)(
    '隔离工作区里读不到宿主的钥匙和这台电脑自己的身份，HOME 也不是成员的',
    async () => {
      const identity = path.join(a.dir, 'identity.json');
      const r = text(
        await useA('computer_run', {
          command: `cat '${identity}'; ls "${os.homedir()}/.ssh"; echo "home=$HOME"; touch "${os.homedir()}/cc-computer-probe"`,
        }),
      );
      expect(r).not.toContain('private_key');
      expect(r).toMatch(/identity\.json: Operation not permitted/);
      if (fs.existsSync(path.join(os.homedir(), '.ssh')))
        expect(r).toMatch(/\.ssh.*Operation not permitted/);
      expect(r).not.toContain(`home=${os.homedir()}\n`);
      expect(fs.existsSync(path.join(os.homedir(), 'cc-computer-probe'))).toBe(false);
    },
  );

  it('A 空间的人和调用碰不到 B 空间的电脑', async () => {
    const b = await connect(B, 'b');
    const bEnv = (await stateOf(B))!.id;
    // A 的人：B 空间的电脑看不到、移除不了、要不到码（不是成员，连空间在不在都不告诉）
    expect((await api(B, 'GET', '', A)).status).toBe(404);
    expect((await api(B, 'DELETE', `/${bEnv}`, A)).status).toBe(404);
    expect((await api(B, 'POST', '/device-code', A)).status).toBe(404);
    // 自己空间里按 B 的电脑编号移除：找不到
    expect((await api(A, 'DELETE', `/${bEnv}`)).status).toBe(404);
    // A 的工具只认 A 自己的电脑
    const who = { sessionId: session.sessionId, userId: A.userId, workspaceId: A.workspaceId };
    const mine = await computerTools(db).find((x) => x.name === 'computer_run')!.env!(who);
    expect(mine).not.toBe(bEnv);
    // 拿 A 一个认领过的、有效的调用直接往 B 的电脑发命令：网关不下发
    await use(lease, session, A, 'computer_list_files', {}, 'cross');
    const r = await relayFrame(
      computerTarget(bEnv),
      {
        head: {
          method: 'fs.list',
          params: { path: '.' },
          claim: {
            workspaceId: A.workspaceId,
            durableSessionId: lease.durableSessionId,
            token: lease.token,
            callKey: 'cross',
          },
        },
        body: Buffer.alloc(0),
      },
      AbortSignal.timeout(10_000),
    );
    expect(r.head.error).toMatchObject({ code: 'denied' });
    b.proc.kill('SIGKILL');
  });

  it('执行器中途被杀、重启连回来：跑着的命令还在，同一个调用再来不起第二个进程', async () => {
    const marker = path.join(a.root, 'marker.txt');
    const args = {
      command: `echo started >> marker.txt; sleep 4; echo finished`,
      wait_seconds: 60,
    };
    const first = useA('computer_run', args, 'restart');
    await until('the run to start', async () => fs.existsSync(marker));
    a.proc.kill('SIGKILL');
    await a.exited;
    await until('offline', async () => (await stateOf(A))?.state === 'offline');
    a = { ...startExecutor({ dir: a.dir, root: a.root }), code: a.code };
    const r = text(await first);
    expect(r).toContain('Exit code 0.');
    expect(r).toContain('finished');
    // 换了 worker 重来：同一个调用编号
    const again = text(await useA('computer_run', args, 'restart'));
    expect(again).toContain('finished');
    expect(fs.readFileSync(marker, 'utf8')).toBe('started\n');
  }, 60_000);

  it.skipIf(!HAS_BROWSER)(
    '浏览器：AI 开网页、看、操作；主人看画面、接手时 AI 停下，交还后 AI 先重看再接着做',
    async () => {
      // 隔离工作区里浏览器也只经出口：这个网页是出网规则放了的
      const url = siteUrl;
      {
        const env = (await stateOf(A))!.id;
        // 没开过浏览器：看画面只有状态
        const blank = (await api(A, 'GET', `/${env}/view`)).body as unknown as ComputerView;
        expect(blank).toMatchObject({ state: 'online', seq: 0, image: '', holder: 'none' });

        expect(text(await useA('computer_browser_open', { url }))).toContain('测试页');
        const look = text(await useA('computer_browser_look', {}));
        const ref = /button "提交" \[ref=(\w+)\]/.exec(look)?.[1];
        expect(ref, look).toBeTruthy();

        const seen = (await api(A, 'GET', `/${env}/view`)).body as unknown as ComputerView;
        expect(seen.seq).toBeGreaterThan(0);
        expect(seen.image.length).toBeGreaterThan(1000);
        expect(seen).toMatchObject({ title: '测试页', holder: 'ai', takeover: null });
        // 别的空间的人看不到、碰不到
        expect((await api(A, 'GET', `/${env}/view`, B)).status).toBe(404);
        expect((await post(A, `/${env}/takeover`, undefined, B)).status).toBe(404);
        // 没接手不能操作
        expect((await post(A, `/${env}/input`, { kind: 'text', text: 'x' })).status).toBe(409);

        const took = await post(A, `/${env}/takeover`);
        expect(took.status).toBe(200);
        expect(took.body).toMatchObject({ holder: 'human', takeover: { mine: true } });

        // 接手着：AI 点按钮的这一步停住
        let settled = false;
        const clicking = useA('computer_browser_act', { ref, action: 'click' }).then((r) => {
          settled = true;
          return text(r);
        });
        expect((await post(A, `/${env}/input`, { kind: 'text', text: '人填的' })).status).toBe(204);
        await new Promise((r) => setTimeout(r, 3_000));
        expect(settled).toBe(false);

        expect((await post(A, `/${env}/handback`)).status).toBe(204);
        const after = await clicking;
        expect(after).toContain('handed it back');
        // 等着的那一下没照原样点
        const back = (await api(A, 'GET', `/${env}/view`)).body as unknown as ComputerView;
        expect(back).toMatchObject({ title: '测试页', takeover: null });

        // AI 重看：看得到人填的字，再点
        const again = text(await useA('computer_browser_look', {}));
        expect(again).toContain('人填的');
        const ref2 = /button "提交" \[ref=(\w+)\]/.exec(again)![1];
        expect(text(await useA('computer_browser_act', { ref: ref2, action: 'click' }))).toContain(
          '点过了',
        );
      }
    },
    90_000,
  );

  it.skipIf(!SANDBOX)(
    '隔离工作区出网照 AI 同事出网的规则走：经出口按规则放行、密钥换成真值；没写规则的、直连的都被拦，记成个人电脑',
    async () => {
      const env = (await stateOf(A))!.id;
      const echo = `${siteUrl}echo`;
      // 经出口：规则放了这个网页，占位符在请求里换成真值
      const via = text(
        await useA('computer_run', {
          command: `test -s "$SSL_CERT_FILE" && echo ca-ok; curl -s -m 10 -H "authorization: Bearer $SITE_TOKEN" ${echo}`,
        }),
      );
      expect(via).toContain('ca-ok');
      expect(via).toContain('auth=Bearer real-site-token');
      // 命令里只看得到占位符
      expect(text(await useA('computer_run', { command: 'echo "$SITE_TOKEN"' }))).not.toContain(
        'real-site-token',
      );
      // 同一台机器上没写规则的端口：出口代理拦下
      const other = net.createServer().listen(0, '127.0.0.1');
      await new Promise((r) => other.once('listening', r));
      const otherPort = (other.address() as net.AddressInfo).port;
      const blocked = text(
        await useA('computer_run', {
          command: `curl -s -m 10 -o /dev/null -w 'status=%{http_code}' http://127.0.0.1:${otherPort}/`,
        }),
      );
      expect(blocked).toContain('status=403');
      other.close();
      // 不经代理直连：沙箱不放
      const direct = text(
        await useA('computer_run', {
          command: `curl -s -m 5 --noproxy '*' ${echo} || echo direct-failed`,
        }),
      );
      expect(direct).toContain('direct-failed');
      expect(direct).not.toContain('auth=');
      // 本机别的套接字（比如 Docker 的）也连不上
      const sock = path.join(tmp, 'other.sock');
      const unix = http.createServer((_q, r) => r.end('unix-reached')).listen(sock);
      await new Promise((r) => unix.once('listening', r));
      const viaSock = text(
        await useA('computer_run', {
          command: `curl -s -m 5 --unix-socket ${sock} http://x/ || echo sock-failed`,
        }),
      );
      expect(viaSock).toContain('sock-failed');
      expect(viaSock).not.toContain('unix-reached');
      unix.close();

      const rows = await until('egress records', async () => {
        const r = await su.query<{ computer_kind: string; outcome: string; host: string }>(
          'select computer_kind, outcome, host from ai_egress_events where env_id = $1',
          [env],
        );
        return r.rows.some((x) => x.outcome === 'blocked') &&
          r.rows.some((x) => x.outcome !== 'blocked')
          ? r.rows
          : null;
      });
      expect(new Set(rows.map((x) => x.computer_kind))).toEqual(new Set(['personal']));
      expect(rows.some((x) => x.host === '127.0.0.1' && x.outcome !== 'blocked')).toBe(true);
    },
    60_000,
  );

  it('移除电脑：执行器立刻被断开、不再重连', async () => {
    const env = (await stateOf(A))!.id;
    expect((await api(A, 'DELETE', `/${env}`)).status).toBe(204);
    expect(await a.exited).toBe(2);
    expect(await stateOf(A)).toBeUndefined();
    expect(text(await useA('computer_list_files', {}))).toContain('computer.none');
  });
});
