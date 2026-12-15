// 成员自己的电脑（06 §16.2 D4、§16.8 local-host，AC5-1），用真的执行器进程：拿一次性码登记、连到执行器网关，
// AI 的工具经出口认领、网关核对后在电脑的工作目录里跑命令、读写文件。隔离工作区里读不到宿主的钥匙和这台电脑
// 自己的身份；A 空间的人和调用碰不到 B 空间的电脑；执行器中途被杀、重启连回来，跑着的命令还在，同一个调用
// 再来一次不会起第二个进程；电脑被移除，执行器立刻被断开、不再重连。
import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { ComputerDeviceCode, ComputerList } from '@cloudcraft/core-protocol';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { COMPUTER_TOOL_DEFAULTS, computerTools } from '../src/ai/computer-tools.ts';
import { throughOutlet } from '../src/ai/outlet.ts';
import type { AiSessionLease } from '../src/ai/sessions.ts';
import { buildApp } from '../src/app.ts';
import { createDb, type Db } from '../src/db/client.ts';
import { signAccessToken } from '../src/service/auth-crypto.ts';
import { computerTarget } from '../src/service/computer-service.ts';
import { relayFrame } from '../src/service/runner-relay.ts';
import { createTestDb, type TestDb } from './db.ts';
import { seedSpace, testAccounts, testSources, type Space } from './fixtures.ts';
import { claimOnly, newAiSession, type AiSession } from './ai/seed.ts';

const REPO = path.resolve(import.meta.dirname, '../../..');
const MAIN = path.join(REPO, 'apps/bot-executor/src/computer/main.ts');
const SANDBOX = process.platform === 'darwin';

let t: TestDb;
let db: Db;
let su: pg.Client;
let A: Space;
let B: Space;
let server: ReturnType<typeof buildApp>;
let base = '';
const { settings } = testAccounts();
const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cc-computer-')));
const children: ChildProcess[] = [];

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
  server = buildApp({
    db,
    runner: { leaseSeconds: 60, pollMs: 100 },
    accounts: settings,
    sources: testSources(),
  });
  base = await server.listen({ port: 0, host: '127.0.0.1' });
  a = await connect(A, 'a');
  session = await newAiSession(db, A);
  lease = await claimOnly(su, db, session);
}, 60_000);

afterAll(async () => {
  for (const c of children) c.kill('SIGKILL');
  await server?.close();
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
        : { tier: 'beyond', capability: 'local_direct' },
    );
    expect((await of('computer_read_file').classify!({}, who)).tier).toBe('read');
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

  it('移除电脑：执行器立刻被断开、不再重连', async () => {
    const env = (await stateOf(A))!.id;
    expect((await api(A, 'DELETE', `/${env}`)).status).toBe(204);
    expect(await a.exited).toBe(2);
    expect(await stateOf(A)).toBeUndefined();
    expect(text(await useA('computer_list_files', {}))).toContain('computer.none');
  });
});
