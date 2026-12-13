// AC0 测量用原型，不是 AC1 的正式实现（docs/06 §16.12、§16.14、§16.17 第 3 条）。
// 跑在「紧凑档模拟机」（4 核 7.5G 的 dind 容器）里，一个进程同时当执行器网关、回合 worker 和检查运行器：
//   - 每个改代码任务开一台任务工作区（容器 + 执行器），用演练引擎（打参考修复补丁、不调模型）改代码、
//     自测；再新开一台验证环境（断外网），跑「原代码失败 → 改完通过 → 反向验证重新失败」、基线测试、构建。
//   - 所有命令都经执行器协议（process.start / process.exited）打进容器；每一步前后写 PostgreSQL 事件。
//   - 构建槽只有 1 个（compact-4c8g，06 §5.3a）：AI 自测、验证环境整段都要先拿到构建槽，量排队时长。
// 用法（由 run-compact.sh 在模拟机里起）：
//   node orchestrator.mjs <标签> <并发任务数> <runc|runsc> <题号,题号,...> [每题模型思考毫秒]
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import { listen } from './ws-lite.mjs';

const [label, concArg, runtime, bugArg, thinkArg] = process.argv.slice(2);
const CONCURRENCY = Number(concArg);
const BUGS = bugArg.split(',');
const THINK_MS = Number(thinkArg || 0);
const IMAGE = process.env.AC0_IMAGE || 'cloudcraft/sandbox:0828a8b88817';
const BUILD_SLOTS = Number(process.env.AC0_BUILD_SLOTS || 1);
const PORT = 47320;
const BUGS_DIR = '/data/bugs';
const t0 = Date.now();
const since = () => Date.now() - t0;

// ---- PostgreSQL：每一步「先落库再执行」 ----
const pg = createRequire(import.meta.url)('/pnpm/pg@8.23.1/node_modules/pg');
const db = new pg.Client({ connectionString: 'postgres://postgres@ac0-pg:5432/postgres' });
await db.connect();
await db.query(
  `CREATE TABLE IF NOT EXISTS ac0_events (seq bigserial PRIMARY KEY, task text, call_id text, kind text, body jsonb, at timestamptz DEFAULT now())`,
);
const event = (task, callId, kind, body) =>
  db.query('INSERT INTO ac0_events (task, call_id, kind, body) VALUES ($1, $2, $3, $4)', [
    task,
    callId,
    kind,
    body,
  ]);

// ---- 信号量：任务槽、构建槽 ----
function semaphore(n) {
  let free = n;
  const q = [];
  return {
    async take() {
      const at = Date.now();
      if (free > 0) free--;
      else await new Promise((r) => q.push(r));
      return Date.now() - at;
    },
    give() {
      const next = q.shift();
      if (next) next();
      else free++;
    },
  };
}
const taskSlots = semaphore(CONCURRENCY);
const buildSlot = semaphore(BUILD_SLOTS);

// ---- 执行器网关 ----
const envs = new Map(); // env_id → { conn, ready }
const waiters = new Map(); // env_id → resolve(conn)
const exits = new Map(); // call_id → { out, resolve }
let seq = 0;
await listen(PORT, '0.0.0.0', (conn) => {
  conn.onmessage = (text) => {
    const msg = JSON.parse(text);
    if (msg.method === 'env.hello') {
      envs.set(msg.params.env_id, conn);
      waiters.get(msg.params.env_id)?.(conn);
    } else if (msg.method === 'process.output')
      exits.get(msg.params.call_id)?.out.push(msg.params.data);
    else if (msg.method === 'process.exited') {
      const e = exits.get(msg.params.call_id);
      exits.delete(msg.params.call_id);
      e?.resolve({ code: msg.params.code, out: e.out.join('') });
    }
  };
});

function docker(args) {
  const r = spawnSync('docker', args, { encoding: 'utf8' });
  if (r.status !== 0) throw new Error(`docker ${args.slice(0, 3).join(' ')}: ${r.stderr}`);
  return r.stdout.trim();
}

// gVisor 自带网络栈，用不上 docker 内置的域名解析（127.0.0.11），按地址告诉环境网关在哪
const SELF_IP = Object.values(os.networkInterfaces())
  .flat()
  .find((i) => i.family === 'IPv4' && !i.internal).address;

async function ensureEnv(envId, mounts) {
  const at = Date.now();
  const ready = Promise.race([
    new Promise((r) => waiters.set(envId, r)),
    new Promise((_, rej) => setTimeout(() => rej(new Error(`${envId} 60 秒内没连上网关`)), 60_000)),
  ]);
  docker([
    'run',
    '-d',
    '--rm',
    '--name',
    envId,
    `--runtime=${runtime}`,
    '--network',
    'ac0',
    '--add-host',
    `ac0-orch:${SELF_IP}`,
    '--memory=3g',
    '--memory-swap=3g',
    ...mounts.flatMap((m) => ['-v', m]),
    '-v',
    '/ac0:/ac0:ro',
    '-e',
    `AC0_GATEWAY=ws://ac0-orch:${PORT}`,
    '-e',
    `AC0_ENV_ID=${envId}`,
    '-e',
    'NODE_OPTIONS=--max-old-space-size=2560',
    IMAGE,
    'node',
    '/ac0/executor.mjs',
  ]);
  await ready;
  return Date.now() - at;
}

/** 一条命令：认领落库 → 经执行器起进程 → 等退出 → 结果落库 */
async function run(task, envId, cmd) {
  const callId = `c${++seq}`;
  const conn = envs.get(envId);
  await event(task, callId, 'tool_dispatched', { cmd: cmd.slice(0, 200) });
  const at = Date.now();
  const done = new Promise((resolve) => exits.set(callId, { out: [], resolve }));
  conn.send(
    JSON.stringify({
      jsonrpc: '2.0',
      id: seq,
      method: 'process.start',
      params: {
        call_id: callId,
        turn_id: task,
        fencing_token: 1,
        argv: ['sh', '-c', `exec 2>&1; ${cmd}`],
        cwd: '.',
      },
    }),
  );
  const r = await done;
  r.ms = Date.now() - at;
  await event(task, callId, 'tool_result', { code: r.code, ms: r.ms });
  return r;
}

const PNPM =
  'pnpm install --offline --frozen-lockfile --ignore-scripts --ignore-workspace --reporter=silent --store-dir /deps/store --cache-dir /deps/cache';

function bugInfo(id) {
  const y = fs.readFileSync(`${BUGS_DIR}/${id}.yaml`, 'utf8');
  const repoLine = y.match(/^repo:\s*(.+)$/m)[1].trim();
  const repos = repoLine.startsWith('[')
    ? repoLine
        .slice(1, -1)
        .split(',')
        .map((s) => s.trim())
    : [repoLine];
  const runIn = y.match(/^\s+run_in:\s*(\S+)/m)?.[1] ?? repos[0];
  const fix =
    repos.length === 1
      ? { [repos[0]]: `${id}.fix.patch` }
      : Object.fromEntries(repos.map((r) => [r, `${id}.${r}.fix.patch`]));
  return { id, repos, runIn, fix, test: `${id}.test.ts` };
}

async function task(id) {
  const bug = bugInfo(id);
  const r = { id, steps: {}, queued: {} };
  const step = async (name, envId, cmd, expectOk = true) => {
    const x = await run(id, envId, cmd);
    r.steps[name] = x.ms;
    if (expectOk !== null && (x.code === 0) !== expectOk)
      throw new Error(
        `${id} ${name} 期望${expectOk ? '成功' : '失败'}，退出码 ${x.code}\n${x.out.slice(-1500)}`,
      );
    return x;
  };
  r.queued.task = await taskSlots.take();
  const start = Date.now();
  r.started_at = since();
  const wsId = `ac0-ws-${id}-${label}`;
  const vId = `ac0-v-${id}-${label}`;
  const repro = `src/__repro__/${id}.test.ts`;
  try {
    // ---- 任务工作区 ----
    r.steps.ws_ensure = await ensureEnv(wsId, [
      '/data/git:/git:ro',
      '/data/cache:/deps',
      '/data/bugs:/bugs:ro',
      '/data/handoff:/handoff',
    ]);
    await step(
      'ws_clone',
      wsId,
      'cd /work && git clone -q /git/demo-lib && git clone -q /git/demo-web',
    );
    await step('ws_install', wsId, `cd /work/demo-lib && ${PNPM} && cd ../demo-web && ${PNPM}`);
    // 演练引擎：按「模型思考」时长等一会儿，再打参考修复、写复现测试
    if (THINK_MS) await new Promise((res) => setTimeout(res, THINK_MS));
    const applies = Object.entries(bug.fix)
      .map(([repo, p]) => `git -C /work/${repo} apply /bugs/${p}`)
      .join(' && ');
    await step(
      'ws_ai_edit',
      wsId,
      `${applies} && mkdir -p /work/${bug.runIn}/src/__repro__ && cp /bugs/${bug.test} /work/${bug.runIn}/${repro}`,
    );
    r.queued.selftest = await buildSlot.take();
    try {
      await step(
        'ws_selftest',
        wsId,
        `cd /work/${bug.runIn} && pnpm exec vitest run ${repro} && pnpm exec tsc -p .`,
      );
    } finally {
      buildSlot.give();
    }
    const commit = bug.repos
      .map(
        (repo) =>
          `git -C /work/${repo} -c user.email=ai@ac0 -c user.name=ai add -A && git -C /work/${repo} -c user.email=ai@ac0 -c user.name=ai commit -qm fix && git -C /work/${repo} bundle create -q /handoff/${id}-${repo}.bundle main`,
      )
      .join(' && ');
    await step('ws_commit', wsId, commit);

    // ---- 验证环境：整段占构建槽 ----
    r.queued.verify = await buildSlot.take();
    try {
      r.steps.v_ensure = await ensureEnv(vId, [
        '/data/git:/git:ro',
        '/data/cache:/deps',
        '/data/bugs:/bugs:ro',
        '/data/handoff:/handoff:ro',
      ]);
      await step(
        'v_clone',
        vId,
        'cd /work && git clone -q /git/demo-lib && git clone -q /git/demo-web',
      );
      await step('v_install', vId, `cd /work/demo-lib && ${PNPM} && cd ../demo-web && ${PNPM}`);
      const W = `/work/${bug.runIn}`;
      const vt = `pnpm exec vitest run ${repro}`;
      // 原代码：验收检查必须失败（复现）
      await step(
        'v_base_fails',
        vId,
        `mkdir -p ${W}/src/__repro__ && cp /bugs/${bug.test} ${W}/${repro} && cd ${W} && ${vt}`,
        false,
      );
      // 拉确切的 head：改完通过
      const fetchHead = bug.repos
        .map((repo) => `git -C /work/${repo} pull -q /handoff/${id}-${repo}.bundle main`)
        .join(' && ');
      await step(
        'v_head_passes',
        vId,
        `rm -f ${W}/${repro} && ${fetchHead} && cd ${W} && ${vt}`,
        true,
      );
      // 反向验证：回退非测试改动，验收检查必须重新失败
      const revert = bug.repos
        .map(
          (repo) =>
            `git -C /work/${repo} diff HEAD~1 HEAD -- . ':!src/__repro__' | git -C /work/${repo} apply -R`,
        )
        .join(' && ');
      await step('v_reverse_fails', vId, `${revert} && cd ${W} && ${vt}`, false);
      await step(
        'v_restore',
        vId,
        bug.repos.map((repo) => `git -C /work/${repo} checkout -q -- .`).join(' && '),
      );
      // 基线测试 + 构建（改到的仓）
      for (const repo of bug.repos) {
        await step(`v_tests_${repo}`, vId, `cd /work/${repo} && pnpm exec vitest run`);
        await step(`v_build_${repo}`, vId, `cd /work/${repo} && pnpm run build`);
      }
    } finally {
      buildSlot.give();
    }
    r.verdict = 'pass';
  } catch (e) {
    r.verdict = 'error';
    r.error = String(e.message).slice(0, 2000);
  } finally {
    for (const n of [wsId, vId]) spawnSync('docker', ['rm', '-f', n], { stdio: 'ignore' });
    taskSlots.give();
  }
  r.total_ms = Date.now() - start;
  r.finished_at = since();
  return r;
}

const results = await Promise.all(BUGS.map((id) => task(id)));
const out = {
  label,
  runtime,
  concurrency: CONCURRENCY,
  build_slots: BUILD_SLOTS,
  think_ms: THINK_MS,
  wall_ms: since(),
  tasks: results,
};
fs.writeFileSync(`/data/results/${label}.json`, JSON.stringify(out, null, 2));
console.log(JSON.stringify(out));
await db.end();
process.exit(0);
