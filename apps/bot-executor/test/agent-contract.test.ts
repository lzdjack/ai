// Engine contract tests (docs/06 §11.4 §3, 07 E2): the executor's driver and the host tool server
// against a scripted fake engine and against the real runtime-pi plugin on a simulated Pi process.
// Covers host tools mounted and checked on every call, the delivery card, the follow-up when the
// agent stops in plain text, the circuit breakers, lease loss and engine crashes.
import crypto from 'node:crypto';
import fs from 'node:fs';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import type { AgentRuntimePlugin, AgentSandbox } from '@cloudcraft/core-protocol';
import {
  BROWSER_ACTION,
  BROWSER_LOGIN,
  BROWSER_OPEN,
  BROWSER_SNAPSHOT,
  BROWSER_TOOLS,
  FINISHING_TOOLS,
  STOP_FOR_PEOPLE,
  HOST_TOOLS,
  REPORT_PROGRESS,
  SUBMIT_DELIVERY,
  SUBMIT_DIAGNOSIS,
  SUBMIT_REPRO,
  createToolHost,
  type ToolResult,
} from '@cloudcraft/mcp-tool-host';
import { afterAll, describe, expect, it } from 'vitest';
import { driveAgent, type DriveLimits } from '../src/agent/driver.ts';
import { loadRuntime } from '../src/agent/registry.ts';
import { scriptedRuntime, simulatedPiSandbox, type Script } from './fake-engines.ts';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-contract-'));
afterAll(() => fs.rmSync(tmp, { recursive: true, force: true }));
const workDir = path.join(tmp, 'work');
fs.mkdirSync(path.join(workDir, 'demo-web', 'src'), { recursive: true });
fs.writeFileSync(path.join(workDir, 'demo-web', 'src', 'sort.test.ts'), 'test');
const round = { workDir, workPath: '/work', repos: ['demo-web'] };

const DELIVERY = {
  root_cause: 'sort compares strings',
  summary: 'compare timestamps',
  repro_tests: ['/work/demo-web/src/sort.test.ts'],
  verification: 'vitest run: 1 passed',
};

const pi = await loadRuntime('@cloudcraft/runtime-pi');
const engines: Record<
  string,
  (s: Script) => { runtime: AgentRuntimePlugin; sandbox: AgentSandbox & { commands?: string[] } }
> = {
  'scripted fake engine': (s) => ({
    runtime: scriptedRuntime(s),
    sandbox: {
      start: () => {
        throw new Error('unused');
      },
    },
  }),
  'runtime-pi on a simulated Pi': (s) => ({ runtime: pi, sandbox: simulatedPiSandbox(s) }),
};

async function play(
  engine: string,
  script: Script,
  o: { limits?: Partial<DriveLimits>; abortAfterMs?: number } = {},
) {
  const token = crypto.randomBytes(32).toString('hex');
  const host = createToolHost({ round, allowed: FINISHING_TOOLS, token });
  await new Promise<void>((r) => host.server.listen(0, '127.0.0.1', r));
  const url = `http://127.0.0.1:${(host.server.address() as AddressInfo).port}`;
  const { runtime, sandbox } = engines[engine]!(script);
  const ac = new AbortController();
  if (o.abortAfterMs) setTimeout(() => ac.abort(), o.abortAfterMs);
  const stateDir = fs.mkdtempSync(path.join(tmp, 'state-'));
  try {
    const r = await driveAgent({
      runtime,
      ctx: {
        sandbox,
        relay: { url, token },
        model: { api: 'openai-responses', id: 'm' },
        tools: host.decls,
        systemPrompt: 'fix it',
        stateDir,
        resume: false,
        config: {},
      },
      task: 'the bug',
      finished: () => FINISHING_TOOLS.some((t) => host.results.has(t)),
      limits: o.limits,
      signal: ac.signal,
    });
    return { r, host, sandbox, stateDir };
  } finally {
    host.server.close();
  }
}

describe.each(Object.keys(engines))('引擎契约：%s', (engine) => {
  it('宿主工具逐次校验：参数不对、复现文件不存在都被拒，第一次合格的交付被收下，重复交付被拒', async () => {
    const { r, host } = await play(engine, [
      [
        { call: SUBMIT_DELIVERY, params: { root_cause: 'x' } },
        {
          call: SUBMIT_DELIVERY,
          params: { ...DELIVERY, repro_tests: ['demo-web/../../etc/passwd'] },
        },
        { call: SUBMIT_DELIVERY, params: DELIVERY },
        { call: SUBMIT_DELIVERY, params: DELIVERY },
      ],
    ]);
    expect(r).toMatchObject({ stop_reason: 'delivered', follow_up_used: false, tool_errors: 3 });
    expect(host.calls.map((c) => c.status)).toEqual([400, 400, 200, 409]);
    // the host keeps its own normalized copy, not the model's paths
    expect(host.results.get(SUBMIT_DELIVERY)).toEqual({
      ...DELIVERY,
      repro_tests: ['demo-web/src/sort.test.ts'],
    });
    expect(r.engine_usage.input).toBeGreaterThan(0);
  });

  it('纯文本收尾：追问一次后交付；追问后仍不交付就记为没有交付', async () => {
    const once = await play(engine, [
      [{ text: 'I think it is fixed.' }],
      [{ call: SUBMIT_DELIVERY, params: DELIVERY }],
    ]);
    expect(once.r).toMatchObject({ stop_reason: 'delivered', follow_up_used: true });
    const never = await play(engine, [[{ text: 'done' }], [{ text: 'really done' }]]);
    expect(never.r).toMatchObject({ stop_reason: 'no_delivery', follow_up_used: true });
  });

  it('熔断：同一个调用连续失败 3 次、回合数到顶、超时，都中止引擎', async () => {
    const fail = { fail: 'bash', summary: 'pnpm exec vitest run' };
    const errors = await play(engine, [[fail, fail, fail, { hang: true }]]);
    expect(errors.r).toMatchObject({ stop_reason: 'tool_errors', tool_errors: 3 });
    // different failing calls in a row are normal work (a repro test is supposed to fail first)
    const mixed = await play(engine, [
      [
        fail,
        { fail: 'bash', summary: 'pnpm exec tsc' },
        fail,
        { call: SUBMIT_DELIVERY, params: DELIVERY },
      ],
    ]);
    expect(mixed.r.stop_reason).toBe('delivered');
    const turns = await play(
      engine,
      [[{ text: 'a' }, { text: 'b' }, { text: 'c' }, { hang: true }]],
      {
        limits: { maxTurns: 2 },
      },
    );
    expect(turns.r.stop_reason).toBe('max_turns');
    const slow = await play(engine, [[{ hang: true }]], { limits: { timeoutMs: 100 } });
    expect(slow.r.stop_reason).toBe('timeout');
  });

  it('租约丢了就中止；引擎进程崩了记为崩溃，不追问', async () => {
    const lost = await play(engine, [[{ hang: true }]], { abortAfterMs: 50 });
    expect(lost.r.stop_reason).toBe('aborted');
    const crash = await play(engine, [[{ crash: true }]]);
    expect(crash.r).toMatchObject({ stop_reason: 'engine_crashed', follow_up_used: false });
  });
});

describe('runtime-pi 插件', () => {
  it('按契约加载；容器里只连中继，令牌代替密钥，只挂本节点允许的宿主工具，关掉自动发现', async () => {
    expect(pi.manifest.capabilities.supportsMidRunSteer).toBe(true);
    const { stateDir, sandbox } = await play('runtime-pi on a simulated Pi', [
      [{ call: SUBMIT_DELIVERY, params: DELIVERY }],
    ]);
    const models = JSON.parse(fs.readFileSync(path.join(stateDir, 'agent', 'models.json'), 'utf8'));
    const provider = Object.values(models.providers)[0] as { baseUrl: string; apiKey: string };
    expect(provider.baseUrl).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/llm$/);
    expect(provider.apiKey).toMatch(/^[0-9a-f]{64}$/);
    const tools = JSON.parse(fs.readFileSync(path.join(stateDir, 'agent', 'tools.json'), 'utf8'));
    expect(tools.map((t: { name: string }) => t.name)).toEqual(FINISHING_TOOLS);
    const cmd = sandbox.commands![0]!;
    expect(cmd).toContain('--tools read,bash,edit,write,submit_delivery,submit_diagnosis');
    expect(cmd).toContain('--no-context-files');
    expect(cmd).toContain('--offline');
  });

  it('不是引擎插件的模块不能加载', async () => {
    await expect(loadRuntime('@cloudcraft/core-protocol')).rejects.toThrow(/not an engine plugin/);
  });
});

describe('宿主工具端', () => {
  it('没有本轮令牌一律 401；本节点没开放的工具 404', async () => {
    const host = createToolHost({ round, allowed: FINISHING_TOOLS, token: 'a'.repeat(64) });
    await new Promise<void>((r) => host.server.listen(0, '127.0.0.1', r));
    const url = `http://127.0.0.1:${(host.server.address() as AddressInfo).port}`;
    const post = (tool: string, token: string) =>
      fetch(`${url}/tools/${tool}`, {
        method: 'POST',
        headers: { authorization: `Bearer ${token}` },
        body: JSON.stringify(DELIVERY),
      }).then((r) => r.status);
    expect(await post(SUBMIT_DELIVERY, 'b'.repeat(64))).toBe(401);
    expect(await post('ask_user', 'a'.repeat(64))).toBe(404);
    // only a step whose workspace set stop conditions may end this way (全局 AI)
    expect(await post(STOP_FOR_PEOPLE, 'a'.repeat(64))).toBe(404);
    expect(host.results.size).toBe(0);
    host.server.close();
  });

  it('提交诊断（06 §5.7）：要写试过什么，带的测试要在本轮仓里；和交付只收先到的那个', async () => {
    const submit = (params: object) =>
      HOST_TOOLS[SUBMIT_DIAGNOSIS]!.handle(params as never, round) as ToolResult;
    const diagnosis = {
      category: 'data',
      root_cause: '这条审批单的金额录错了',
      summary: '计算逻辑正确',
      attempts: ['照原单打开 #24：金额就是 0'],
    };
    expect(submit({ ...diagnosis, repro_tests: ['/work/demo-web/../x.ts'] })).toMatchObject({
      ok: false,
    });
    expect(submit({ ...diagnosis, repro_tests: ['demo-web/src/none.test.ts'] }).ok).toBe(false);
    expect(
      submit({ ...diagnosis, repro_tests: ['/work/demo-web/src/sort.test.ts'] }),
    ).toMatchObject({ ok: true, record: { repro_tests: ['demo-web/src/sort.test.ts'] } });
    // an engine running as a process on the executor's machine sees the workspace where it is
    const onHost = { ...round, workPath: workDir };
    const absolute = path.join(workDir, 'demo-web/src/sort.test.ts');
    expect(
      HOST_TOOLS[SUBMIT_DIAGNOSIS]!.handle(
        { ...diagnosis, repro_tests: [absolute] } as never,
        onHost,
      ) as ToolResult,
    ).toMatchObject({ ok: true, record: { repro_tests: ['demo-web/src/sort.test.ts'] } });
    expect(
      (HOST_TOOLS[SUBMIT_DIAGNOSIS]!.handle(diagnosis as never, onHost) as ToolResult).ok,
    ).toBe(true);
    expect(
      (
        HOST_TOOLS[SUBMIT_DIAGNOSIS]!.handle(
          { ...diagnosis, repro_tests: ['/work/demo-web/src/sort.test.ts'] } as never,
          onHost,
        ) as ToolResult
      ).ok,
    ).toBe(false);

    const host = createToolHost({ round, allowed: FINISHING_TOOLS, token: 'a'.repeat(64) });
    await new Promise<void>((r) => host.server.listen(0, '127.0.0.1', r));
    const url = `http://127.0.0.1:${(host.server.address() as AddressInfo).port}`;
    const post = (tool: string, body: object) =>
      fetch(`${url}/tools/${tool}`, {
        method: 'POST',
        headers: { authorization: `Bearer ${'a'.repeat(64)}` },
        body: JSON.stringify(body),
      }).then((r) => r.status);
    expect(await post(SUBMIT_DIAGNOSIS, { ...diagnosis, attempts: [] })).toBe(400);
    expect(await post(SUBMIT_DIAGNOSIS, { ...diagnosis, category: 'lazy' })).toBe(400);
    expect(await post(SUBMIT_DIAGNOSIS, diagnosis)).toBe(200);
    expect(await post(SUBMIT_DELIVERY, DELIVERY)).toBe(409);
    expect([...host.results.keys()]).toEqual([SUBMIT_DIAGNOSIS]);
    host.server.close();
  });

  it('浏览器工具（06 §5.2）：每次调用先过宿主校验，不合格的参数到不了浏览器；页面拦下的写操作照实返回；没有测试环境时说明原因', async () => {
    const seen: unknown[] = [];
    const browser = {
      open: async (p: string) => (seen.push(['open', p]), { ok: true, text: `<page>${p}</page>` }),
      snapshot: async () => (seen.push(['snapshot']), { ok: true, text: '<page/>' }),
      act: async (a: { action: string; ref: string; value?: string }) => {
        seen.push(['act', a.action, a.ref]);
        return a.ref === 'e9'
          ? { ok: false, text: 'READ_ONLY_MUTATION_BLOCKED: "删除" would change data' }
          : { ok: true, text: '<page/>' };
      },
      login: async (role: string) => (
        seen.push(['login', role]),
        { ok: true, text: `Signed in as ${role}.` }
      ),
    };
    const start = async (r: typeof round & { browser?: typeof browser }) => {
      const host = createToolHost({
        round: r,
        allowed: [...FINISHING_TOOLS, ...BROWSER_TOOLS],
        token: 'a'.repeat(64),
      });
      await new Promise<void>((ok) => host.server.listen(0, '127.0.0.1', ok));
      const url = `http://127.0.0.1:${(host.server.address() as AddressInfo).port}`;
      const post = (tool: string, body: object) =>
        fetch(`${url}/tools/${tool}`, {
          method: 'POST',
          headers: { authorization: `Bearer ${'a'.repeat(64)}` },
          body: JSON.stringify(body),
        }).then(async (x) => [x.status, await x.text()] as const);
      return { host, post };
    };
    const { host, post } = await start({ ...round, browser });
    expect(await post(BROWSER_OPEN, { path: '/orders' })).toEqual([200, '<page>/orders</page>']);
    expect((await post(BROWSER_SNAPSHOT, {}))[0]).toBe(200);
    expect((await post(BROWSER_ACTION, { action: 'click', ref: 'e3' }))[0]).toBe(200);
    // refused by the host before the browser is touched
    expect((await post(BROWSER_ACTION, { action: 'click', ref: '../x' }))[0]).toBe(400);
    expect((await post(BROWSER_ACTION, { action: 'hover', ref: 'e3' }))[0]).toBe(400);
    expect(await post(BROWSER_ACTION, { action: 'fill', ref: 'e4' })).toEqual([
      400,
      'fill needs a value',
    ]);
    expect((await post(BROWSER_OPEN, { path: '' }))[0]).toBe(400);
    const blocked = await post(BROWSER_ACTION, { action: 'click', ref: 'e9' });
    expect(blocked[0]).toBe(400);
    expect(blocked[1]).toContain('READ_ONLY_MUTATION_BLOCKED');
    // the model names a role only; anything else in the call is refused
    expect(await post(BROWSER_LOGIN, { role: '测试账号' })).toEqual([
      200,
      'Signed in as 测试账号.',
    ]);
    expect((await post(BROWSER_LOGIN, { role: '' }))[0]).toBe(400);
    expect(seen).toEqual([
      ['open', '/orders'],
      ['snapshot'],
      ['act', 'click', 'e3'],
      ['act', 'click', 'e9'],
      ['login', '测试账号'],
    ]);
    expect(host.calls.map((c) => c.status)).toEqual([
      200, 200, 200, 400, 400, 400, 400, 400, 200, 400,
    ]);
    host.server.close();

    const none = await start(round);
    expect(await none.post(BROWSER_OPEN, { path: '/' })).toEqual([
      400,
      'no test environment for a browser in this step',
    ]);
    none.host.server.close();
  });

  it('停下来找人：只有设了停下条件的步骤开放这个工具，收下原因、只能用一次', async () => {
    const host = createToolHost({
      round,
      allowed: [...FINISHING_TOOLS, STOP_FOR_PEOPLE],
      token: 'a'.repeat(64),
    });
    await new Promise<void>((r) => host.server.listen(0, '127.0.0.1', r));
    const url = `http://127.0.0.1:${(host.server.address() as AddressInfo).port}`;
    const post = (body: object) =>
      fetch(`${url}/tools/${STOP_FOR_PEOPLE}`, {
        method: 'POST',
        headers: { authorization: `Bearer ${'a'.repeat(64)}` },
        body: JSON.stringify(body),
      }).then((r) => r.status);
    expect(await post({ reason: '' })).toBe(400);
    expect(await post({ reason: '缺测试账号' })).toBe(200);
    expect(host.results.get(STOP_FOR_PEOPLE)).toEqual({ reason: '缺测试账号' });
    expect(await post({ reason: '再来一次' })).not.toBe(200);
    host.server.close();
  });

  it('先交复现才能交付（06 §5.1）：复现被收下前交付被拒；里程碑只认模板写的那几个', async () => {
    let accepted = false;
    const checked: unknown[] = [];
    const reached: unknown[] = [];
    const host = createToolHost({
      round: {
        ...round,
        repro: {
          done: () => accepted,
          check: async (r) => {
            checked.push(r);
            accepted = true;
            return { ok: true, text: 'Repro accepted.' };
          },
        },
        milestones: ['读单', '改代码'],
      },
      allowed: [...FINISHING_TOOLS, SUBMIT_REPRO, REPORT_PROGRESS],
      token: 'a'.repeat(64),
      onCall: (tool, record) => {
        if (tool === REPORT_PROGRESS) reached.push(record);
      },
    });
    await new Promise<void>((r) => host.server.listen(0, '127.0.0.1', r));
    const url = `http://127.0.0.1:${(host.server.address() as AddressInfo).port}`;
    const post = (tool: string, body: object) =>
      fetch(`${url}/tools/${tool}`, {
        method: 'POST',
        headers: { authorization: `Bearer ${'a'.repeat(64)}` },
        body: JSON.stringify(body),
      }).then((r) => r.status);
    expect(await post(SUBMIT_DELIVERY, DELIVERY)).not.toBe(200);
    expect(host.results.has(SUBMIT_DELIVERY)).toBe(false);
    // the test has to be in the checkout before the host runs it
    expect(await post(SUBMIT_REPRO, { repro_tests: ['demo-web/src/none.test.ts'] })).not.toBe(200);
    expect(checked).toEqual([]);
    expect(await post(SUBMIT_REPRO, { repro_tests: ['demo-web/src/sort.test.ts'] })).toBe(200);
    expect(checked).toEqual([{ repro_tests: ['demo-web/src/sort.test.ts'] }]);

    expect(await post(REPORT_PROGRESS, { milestone: '随便写的' })).not.toBe(200);
    expect(await post(REPORT_PROGRESS, { milestone: '改代码' })).toBe(200);
    expect(reached).toEqual(['改代码']);
    expect(await post(SUBMIT_DELIVERY, DELIVERY)).toBe(200);
    host.server.close();
  });

  it('浏览器复现物（06 §5.7）：只收浏览器验证的仓；定位器只能用一种；空串当没给；复现测试和复现物至少一样', () => {
    const submit = (params: object, r: typeof round & { browserRepos?: string[] }) =>
      HOST_TOOLS[SUBMIT_DELIVERY]!.handle(params as never, r) as ToolResult;
    const browserRound = { ...round, browserRepos: ['demo-web'] };
    // what strict-mode models send: every optional selector filled with ""
    const loose = { css: 'tbody tr', text: '', role: '', name: '', label: '', nth: 0 };
    const repro = (inLoc: object) => ({
      repo: 'demo-web',
      steps: [{ goto: '/#/approvals' }, { expect_text: '#24', in: inLoc }],
    });
    expect(submit({ ...DELIVERY, browser_repro: repro(loose) }, round)).toMatchObject({
      ok: false,
      text: expect.stringContaining('not browser-verified'),
    });
    expect(
      submit({ ...DELIVERY, browser_repro: repro({ css: 'tr', text: '#24' }) }, browserRound),
    ).toMatchObject({ ok: false, text: expect.stringContaining('exactly one of') });
    expect(submit({ ...DELIVERY, repro_tests: [] }, browserRound)).toMatchObject({ ok: false });
    const ok = submit({ ...DELIVERY, repro_tests: [], browser_repro: repro(loose) }, browserRound);
    expect(ok).toMatchObject({ ok: true });
    expect((ok as { record: { browser_repro: unknown } }).record.browser_repro).toEqual(
      repro({ css: 'tbody tr', nth: 0 }),
    );
  });
});
