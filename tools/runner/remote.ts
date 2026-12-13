// pnpm runner:remote —— M3l 验收（docs/07 M3l，06 §5.3a、§2.10、§5.7）：远程执行器。
//   1. 本进程起接口服务和后台任务；起真实的执行器进程，它只往外连（注册走 HTTPS，控制走一条出站
//      WebSocket 隧道），自己不监听任何端口；领一次试构建、做完写回（写回带签名，服务端验过才收）
//   2. 把它的密钥改成 91 天前发的：服务端不再派新活、让它空闲时换密钥；它换完后旧密钥连不上，
//      新密钥签的结果照常收下
//   3. 管理员解绑：执行器的隧道当场被断开，进程随即退出
// 用的是 dev:up 建好的本地库和演示团队。需要 Docker。
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { RUNNER_CLOSE, RUNNER_TUNNEL_PATH } from '@cloudcraft/core-protocol';
import { loadConfig } from '@cloudcraft/config';
import {
  PLAN_SCHEMA_VERSION,
  accountSettings,
  schema,
  signAccessToken,
  type Plan,
} from '@cloudcraft/server';
import { and, eq } from 'drizzle-orm';
import pg from 'pg';
import { botToken, seedDemoRepos } from '../fixtures/seed.ts';
import { DEMO_NAMESPACE, DEMO_REPOS, withSim } from '../fixtures/lib.ts';
import { fail, sec, startHarness, waitFor } from './harness.ts';

const c = loadConfig();

/** The TCP ports a process listens on (lsof); the executor should have none. */
function listening(pid: number): string[] {
  try {
    return execFileSync('lsof', ['-nP', '-a', '-p', String(pid), '-iTCP', '-sTCP:LISTEN', '-Fn'], {
      encoding: 'utf8',
    })
      .split('\n')
      .filter((l) => l.startsWith('n'));
  } catch {
    return []; // lsof exits 1 when nothing matches
  }
}

/** Says hello on a tunnel of its own: the close code if refused, 0 if welcomed. */
function hello(server: string, runnerId: string, secret: string): Promise<number> {
  const url = new URL(RUNNER_TUNNEL_PATH, server);
  url.protocol = 'ws:';
  return new Promise((resolve) => {
    const ws = new WebSocket(url);
    ws.addEventListener('open', () =>
      ws.send(JSON.stringify({ op: 'hello', runner_id: runnerId, secret })),
    );
    ws.addEventListener('message', () => {
      resolve(0);
      ws.close();
    });
    ws.addEventListener('close', (ev) => resolve(ev.code));
  });
}

await seedDemoRepos(c);
await withSim(c, async (simBase) => {
  const h = await startHarness(c, { leaseSeconds: 30 });
  const gitToken = await botToken(simBase);
  const plan: Plan = {
    plan_schema_version: PLAN_SCHEMA_VERSION,
    repos: DEMO_REPOS.map((name) => ({
      id: name,
      name,
      clone_url: `${simBase}/${DEMO_NAMESPACE}/${name}.git`,
      ref: 'main',
      build_command: 'pnpm build',
    })),
    nodes: [
      {
        key: 'trial_build',
        kind: 'auto',
        node_kind: 'deterministic_verify',
        config: { action: 'trial_build' },
      },
    ],
  };
  const build = async (label: string) => {
    const t0 = Date.now();
    const flowId = await h.startFlow(plan);
    const run = await waitFor(
      `${label}结束`,
      async () => {
        const [r] = await h.runsOf(flowId);
        return r && (r.status === 'done' || r.status === 'failed') ? r : null;
      },
      10 * 60_000,
    );
    if (run.status !== 'done') fail(`${label}失败：${run.errorRaw}`);
    return { run, ms: Date.now() - t0 };
  };
  const activeKeys = (runnerId: string) =>
    h.asOwner((tx) =>
      tx
        .select()
        .from(schema.runnerKeys)
        .where(
          and(eq(schema.runnerKeys.runnerId, runnerId), eq(schema.runnerKeys.status, 'active')),
        ),
    );

  const results: string[] = [];
  try {
    console.log('▶ 起执行器（只往外连）');
    const proc = h.startExecutor({
      CC_RUNNER_GIT_TOKEN: gitToken,
      CC_RUNNER_ENROLL_TOKEN: await h.enrollToken('runner:remote'),
    });
    const exited = new Promise<number | null>((r) => proc.once('exit', (code) => r(code)));
    const first = await build('试构建');
    const runnerId = first.run.executorId!;
    const ports = listening(proc.pid!);
    if (ports.length) fail(`执行器在监听端口：${ports.join(', ')}`);
    const keys = await activeKeys(runnerId);
    results.push(
      `✓ 出站隧道：执行器进程没有监听任何端口，领到试构建并写回（${sec(first.ms)}）；在用密钥 ${keys
        .map((k) => `${k.keyRole}#${k.epoch}`)
        .sort()
        .join('、')}`,
    );

    console.log('\n▶ 密钥到期');
    const cred = () =>
      JSON.parse(fs.readFileSync(path.join(h.runnerDir, 'credentials.json'), 'utf8')) as {
        secret: string;
      };
    const oldSecret = cred().secret;
    const su = new pg.Client({
      connectionString: `postgres://postgres:${encodeURIComponent(c.CC_PG_SUPERUSER_PASSWORD)}@${c.CC_PG_HOST}:${c.CC_PG_PORT}/${c.CC_PG_DATABASE}`,
    });
    await su.connect();
    await su.query(
      `update runner_keys set created_at = now() - interval '91 days' where runner_id = $1 and status = 'active'`,
      [runnerId],
    );
    await su.end();
    const agedAt = Date.now();
    const rotated = await waitFor(
      '执行器换完密钥',
      async () => {
        const k = await activeKeys(runnerId);
        return k.length === 2 && k.every((x) => x.epoch === 2) ? k : null;
      },
      30_000,
    );
    if (cred().secret === oldSecret) fail('本机的长期密钥没换');
    const oldCode = await hello(h.server, runnerId, oldSecret);
    if (oldCode !== RUNNER_CLOSE.unauthorized) fail(`旧密钥还能连上（${oldCode}）`);
    const second = await build('换密钥后的试构建');
    if (second.run.executorId !== runnerId) fail('换密钥后的活不是这台执行器做的');
    results.push(
      `✓ 轮换：密钥到期 ${sec(Date.now() - agedAt)} 内执行器自己换成 ${rotated
        .map((k) => `${k.keyRole}#${k.epoch}`)
        .sort()
        .join(
          '、',
        )}；旧密钥连隧道被拒（${oldCode}）；新密钥签的试构建结果照常收下（${sec(second.ms)}）`,
    );

    console.log('\n▶ 解绑');
    const token = signAccessToken(accountSettings(c), h.team.user);
    const [row] = await h.asOwner((tx) =>
      tx.select().from(schema.runners).where(eq(schema.runners.id, runnerId)),
    );
    const revokedAt = Date.now();
    const res = await fetch(`${h.server}/v1/workspaces/${h.team.ws}/runners/${runnerId}/revoke`, {
      method: 'POST',
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      body: JSON.stringify({ rev: row!.rev }),
    });
    if (!res.ok) fail(`解绑失败：${res.status} ${await res.text()}`);
    const code = await Promise.race([
      exited,
      new Promise<'timeout'>((r) => setTimeout(() => r('timeout'), 10_000)),
    ]);
    if (code === 'timeout') fail('解绑 10 秒后执行器还在跑');
    results.push(
      `✓ 解绑：${sec(Date.now() - revokedAt)} 内隧道被断开、执行器退出（退出码 ${code}）`,
    );
  } finally {
    await h.close();
  }
  console.log(`\n${results.join('\n')}`);
});
