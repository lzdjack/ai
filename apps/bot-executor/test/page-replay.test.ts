// 回放里的页面复现（docs/06 §16.21 第 6～11 条）：没跑成只写原因，回放照其他检查的结果走；修后还停在断言上才失败，
// 日志里看得到停在第几步；打回用完时（page_soft）有测试证明的带着说明放行。真实的 git 仓库，容器和浏览器用替身。
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import { PassThrough } from 'node:stream';
import type { StepAssignment } from '@cloudcraft/core-protocol';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { defaultSlots, SlotPool } from '../src/runner/slots.ts';
import type { RunOptions, Sandbox } from '../src/sandbox/sandbox.ts';
import { replayStep } from '../src/steps/replay.ts';
import { Workspaces } from '../src/steps/workspace.ts';

const FLOW = '0f0f0f0f-0000-4000-8000-000000000012';
const BRANCH = 'fix/demo/M-12';
const spec = {
  id: 'r',
  name: 'demo',
  ref: 'main',
  build_command: 'build',
  test_command: 'vitest',
  verify_strategy: 'browser_dist_replace',
  dist_dir: 'dist',
  asset_url_patterns: ['/app/'],
};
const STEPS = [{ goto: '/' }, { click: { text: '排序' } }, { expect_text: '第一条' }];
let root = '';
let repoDir = '';
let head = '';
let env = '';
let site: http.Server;
let workspaces: Workspaces;
const git = (cwd: string, ...args: string[]) =>
  execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.test', ...args], {
    cwd,
    encoding: 'utf8',
  }).trim();

/** What the page does on each build: the step it stops on, or how the browser ends. */
type Page = 'ok' | 'assert' | 'click' | 'crash' | 'no_browser' | 'gone';

/** The browser container: speaks the line protocol of container/runner.mjs, asks for the page's build. */
function fakeBrowser(page: Page): ReturnType<Sandbox['start']> {
  const stdin = new PassThrough();
  const stdout = new PassThrough();
  let end: (r: never) => void;
  const done = new Promise<never>((r) => (end = r));
  const kill = () => end({ exitCode: 1 } as never);
  const send = (m: unknown) => stdout.write(`${JSON.stringify(m)}\n`);
  const answers = new Map<number, () => void>();
  let id = 0;
  const get = (url: string, nav: boolean) =>
    new Promise<void>((r) => {
      answers.set(++id, r);
      send({ t: 'req', id, url, method: 'GET', headers: {}, body: null, nav });
    });
  readline.createInterface({ input: stdin }).on('line', (line) => {
    const m = JSON.parse(line) as { t: string; id: number; cid: number; op: string };
    if (m.t === 'res') return answers.get(m.id)?.();
    const reply = (data: unknown, error?: string) =>
      send({ t: 'done', cid: m.cid, ok: !error, data, ...(error ? { error } : {}) });
    if (m.op === 'close') return kill();
    if (m.op === 'screenshot') return reply(Buffer.from('png').toString('base64'));
    if (m.op === 'goto')
      return void get(env, true)
        .then(() => get(`${env}app/main.js`, false))
        .then(() => reply({ status: 200 }));
    if (m.op === 'click') {
      if (page === 'gone') return kill();
      if (page === 'crash') send({ t: 'crash' });
      return reply({ box: null }, page === 'click' ? 'no such element' : undefined);
    }
    if (m.op === 'expect_text')
      return page === 'ok' ? reply({ ok: true }) : reply({ ok: false, actual: '第九条' });
    return reply(null);
  });
  if (page === 'no_browser') kill();
  else send({ t: 'ready' });
  return { name: 'b', child: { stdin, stdout } as never, done, kill };
}

const GOOD = {
  'base-repro-demo': 1,
  'head-repro-demo': 0,
  'base-build-demo': 0,
  'head-build-demo': 0,
  'head-tests-demo': 0,
  'reverse-repro-demo': 1,
};

function replay(o: {
  base?: Page;
  head?: Page;
  results?: Record<string, number>;
  config?: Record<string, unknown>;
  repro?: Record<string, unknown>;
  tests?: string[];
  repo?: Record<string, unknown>;
}) {
  const opened: Page[] = [];
  const pages = [o.base ?? 'assert', o.head ?? 'ok'];
  const results = { ...GOOD, ...o.results };
  if (o.tests)
    for (const k of ['base-repro-demo', 'head-repro-demo', 'reverse-repro-demo'])
      delete (results as Record<string, number>)[k];
  const sandbox = {
    isolation: 'container',
    run: async (r: RunOptions) => {
      const out = r.mounts.find((m) => m.container === '/out')!.host;
      for (const w of ['base', 'head']) {
        fs.mkdirSync(path.join(out, `${w}-dist`), { recursive: true });
        fs.writeFileSync(
          path.join(out, `${w}-dist`, 'index.html'),
          '<script src="/app/main.js"></script>',
        );
        fs.writeFileSync(path.join(out, `${w}-dist`, 'main.js'), '');
      }
      return {
        ok: true,
        exitCode: 0,
        timedOut: false,
        ms: 1,
        output: Object.entries(results)
          .map(([k, v]) => `RESULT ${k} ${v}`)
          .join('\n'),
      };
    },
    start: () => {
      const page = pages[opened.length]!;
      opened.push(page);
      return fakeBrowser(page);
    },
  } as unknown as Sandbox;
  return replayStep({
    sandbox,
    slots: new SlotPool(defaultSlots(4, 8)),
    workspaces,
    gitAuth: async () => ({}) as never,
    envSecret: async () => {
      throw new Error('revoked');
    },
  })(
    {
      flow_instance_id: FLOW,
      node_key: 'verify',
      attempt_no: 1,
      config: {
        action: 'replay',
        gate: 'hard',
        env_url: env,
        env_accounts: [{ role: 'viewer', credential_type: 'password', credential_ref: 'c' }],
        task_delivery: {
          task_id: 't',
          branch: BRANCH,
          heads: { demo: head },
          root_cause: 'r',
          summary: 's',
          verification: 'v',
          repro_tests: o.tests ?? ['demo/a.test.ts'],
          model: null,
          claims: [],
          browser_repro: { repo: 'demo', steps: STEPS, ...o.repro },
        },
        ...o.config,
      },
      repos: [{ ...spec, ...o.repo }],
    } as unknown as StepAssignment,
    new AbortController().signal,
  );
}
const verdictOf = (r: { output: Record<string, unknown> }) => r.output.verdict as object;

beforeAll(async () => {
  site = http
    .createServer((_q, a) =>
      a.setHeader('content-type', 'text/html').end('<script src="/app/main.js"></script>'),
    )
    .listen(0, '127.0.0.1');
  await new Promise((done) => site.once('listening', done));
  env = `http://127.0.0.1:${(site.address() as AddressInfo).port}/`;
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-page-'));
  const flowDir = path.join(root, `flow-${FLOW}`);
  const origin = path.join(root, 'origin.git');
  repoDir = path.join(flowDir, 'work', 'demo');
  fs.mkdirSync(origin);
  fs.mkdirSync(repoDir, { recursive: true });
  git(origin, 'init', '-q', '--bare');
  const write = (files: Record<string, string>) => {
    for (const [f, text] of Object.entries(files)) fs.writeFileSync(path.join(repoDir, f), text);
    git(repoDir, 'add', '-A');
    git(repoDir, 'commit', '-qm', 'c');
    return git(repoDir, 'rev-parse', 'HEAD');
  };
  git(repoDir, 'init', '-q', '-b', 'main');
  git(repoDir, 'remote', 'add', 'origin', origin);
  write({ 'a.ts': 'old\n' });
  git(repoDir, 'update-ref', 'refs/remotes/origin/main', 'HEAD');
  git(repoDir, 'checkout', '-qb', BRANCH);
  head = write({
    'a.ts': 'fixed\n',
    'a.test.ts': "import { expect, it } from 'vitest';\nit('a', () => expect(1 + 1).toBe(2));\n",
  });
  git(repoDir, 'push', '-q', 'origin', BRANCH);
  fs.writeFileSync(
    path.join(flowDir, 'state.json'),
    JSON.stringify({ branch: BRANCH, mounts: [] }),
  );
  workspaces = new Workspaces({
    sandbox: {} as Sandbox,
    root,
    cacheRoot: root,
    gitAuth: async () => ({}) as never,
  });
});
afterAll(() => {
  site.close();
  fs.rmSync(root, { recursive: true, force: true });
});

it('修前停在断言、修后全过：三项都写上', async () => {
  const r = await replay({});
  expect(r).toMatchObject({
    outcome: 'done',
    output: {
      verdict: {
        browser_fails_before: true,
        browser_passes_after: true,
        replacement_invariants: true,
      },
    },
  });
  expect(r.output.browser).not.toHaveProperty('unproven');
});

it('没跑成：照其他检查通过，只写原因，判定里没有页面的项', async () => {
  const cases: [Parameters<typeof replay>[0], string][] = [
    [{ base: 'click', head: 'click' }, 'before_broke'],
    [{ base: 'ok' }, 'not_before'],
    [{ head: 'gone' }, 'lost'],
    [{ base: 'no_browser', head: 'no_browser' }, 'no_browser'],
    // known before a browser opens
    [{ results: { 'base-build-demo': 1 } }, 'base_build'],
    [{ repro: { account: 'viewer' } }, 'account'],
    [{ repro: { account: 'nobody' } }, 'account'],
    [{ config: { env_url: undefined } }, 'env'],
    [{ repo: { dist_dir: undefined } }, 'assets'],
    [{ repo: { dist_dir: undefined }, config: { gate: 'soft' } }, 'assets'],
  ];
  for (const [o, code] of cases) {
    const r = await replay(o);
    expect(r, code).toMatchObject({ outcome: 'done', output: { browser: { unproven: code } } });
    expect(Object.keys(verdictOf(r)).filter((k) => /browser|invariants/.test(k))).toEqual([]);
    expect(r.output, code).not.toHaveProperty('failed_checks');
    // nothing in the log reads as a check that did not hold
    expect(
      r.log!.filter((s) => s.ok === false).map((s) => s.kind),
      code,
    ).toEqual([]);
  }
  // what was seen on the way is kept
  const seen = await replay({ base: 'click', head: 'click' });
  expect(seen.output.browser).toMatchObject({
    base: { failed_step: 1, screenshots: [{ name: 'failed' }] },
  });
});

it('修后还停在断言上、或只有修后崩溃：失败，名单和日志说得清停在哪一步', async () => {
  const r = await replay({ head: 'assert' });
  expect(r).toMatchObject({
    outcome: 'failed',
    error: 'replay failed: browser_passes_after',
    output: { verdict: { browser_fails_before: true, browser_passes_after: false } },
  });
  const said = (r.output.logs as Record<string, string>).browser_passes_after;
  expect(said).toContain('3. expect_text · failed');
  expect(said).toContain('expected to contain: 第一条');
  expect(said).toContain('actual: 第九条');
  const crashed = await replay({ head: 'crash' });
  expect(crashed.error).toBe('replay failed: browser_passes_after');
  expect((crashed.output.logs as Record<string, string>).browser_passes_after).toContain(
    'the page crashed',
  );
  // the fix does not build: that is the check that did not hold, not the page
  const unbuilt = await replay({ results: { 'head-build-demo': 1 } });
  expect(unbuilt).toMatchObject({
    outcome: 'failed',
    error: 'replay failed: head-build-demo',
    output: { verdict: { build: false } },
  });
  expect(verdictOf(unbuilt)).not.toHaveProperty('browser_passes_after');
});

it('打回用完（page_soft）：有测试证明的带着说明放行；没有测试、或还有别的没过，照旧失败', async () => {
  const config = { page_soft: true };
  expect(await replay({ head: 'assert', config })).toMatchObject({
    outcome: 'done',
    output: {
      verdict: { browser_passes_after: false },
      failed_checks: [{ key: 'browser_passes_after', repo: 'demo' }],
    },
  });
  for (const o of [{ tests: [] }, { results: { 'head-tests-demo': 1 } }])
    expect(await replay({ head: 'assert', config, ...o })).toMatchObject({ outcome: 'failed' });
});
