// pnpm runner:drain [B002] —— Q1 验收（docs/07 Q1，06 §13.5）：执行器排空后重启不打断运行中的单。
//   1. 演示团队接入模拟 GitLab、demo 两仓可修改，起真实执行器（准备和回放；AI 步是任务会话，接本机假模型
//      drill-model.ts，不调模型；演练有自己的库和整套服务端，harness.ts tasks）
//   2. 手建一张单；执行器领到第一步后，管理员把它设为排空（接口，和 pnpm ops:drain 同一个）
//   3. 给执行器发 SIGTERM：手上这步照常写回后退出，后面执行器的节点留在队列里，单子还在修、没有转「需要协助」
//   4. 用同一身份重启执行器：排空中不领活；取消排空后接着领，单子从下一个节点走到待我审核
//   5. 每个节点只跑了一次（第 1 次尝试），没有失败、没有重跑
// 需要 Docker 和 pnpm dev:up。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { loadConfig } from '@cloudcraft/config';
import { accountSettings, schema, signAccessToken } from '@cloudcraft/server';
import { and, eq, inArray } from 'drizzle-orm';
import { deployDemoEnv } from '../fixtures/env.ts';
import { loadBugs, withSim } from '../fixtures/lib.ts';
import { botToken, seedDemoRepos } from '../fixtures/seed.ts';
import { setupDemoProject } from './demo-project.ts';
import { DRILL_NAMESPACE } from './drill-db.ts';
import { startDrillAi } from './drill-model.ts';
import { fail, sec, startHarness, waitFor } from './harness.ts';

const argv = process.argv.slice(2);
const bugId = argv.find((a) => /^B\d+$/.test(a)) ?? 'B002';
const c = loadConfig();
const bug = loadBugs().find((b) => b.id === bugId) ?? fail(`题库里没有 ${bugId}`);
type Json = Record<string, unknown>;

// the drill's own copy of the demo repos, every bug in it again (drill-db.ts DRILL_NAMESPACE)
await seedDemoRepos(c, { namespace: DRILL_NAMESPACE, reset: true });
const env = await deployDemoEnv(c);
await withSim(c, async (simBase) => {
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-drain-'));
  const ai = await startDrillAi(c, { bugs: [bug], model: false, dir: scratch });
  const h = await startHarness(c, {
    leaseSeconds: 30,
    integrations: true,
    tasks: { llmProxySocket: ai.llmProxySocket },
  });
  const token = signAccessToken(accountSettings(c), h.team.user);
  const call = async (method: string, p: string, body?: unknown) => {
    const res = await fetch(`${h.server}${p}`, {
      method,
      headers: {
        authorization: `Bearer ${token}`,
        ...(body ? { 'content-type': 'application/json' } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
    });
    const json = (await res.json().catch(() => ({}))) as Json;
    if (!res.ok) throw new Error(`${method} ${p} → ${res.status} ${JSON.stringify(json)}`);
    return json;
  };
  const ws = `/v1/workspaces/${h.team.ws}`;
  const ok: string[] = [];
  try {
    const bot = await botToken(simBase);
    const { project } = await setupDemoProject({
      call,
      ws,
      simBase,
      botToken: bot,
      testEnvUrl: env.url,
      namespace: DRILL_NAMESPACE,
    });
    const first = h.startExecutor({
      CC_RUNNER_ENROLL_TOKEN: await h.enrollToken('runner:drain'),
    });

    const t0 = Date.now();
    const ticket = await call('POST', `${ws}/projects/${project}/tickets`, {
      title: bug.title,
      body: bug.report.trim(),
      repro_steps: bug.repro,
      priority: 'P1',
    });
    console.log(`\n▶ 建单 ${ticket.no}`);
    const runsOfTicket = () =>
      h.asOwner(async (tx) => {
        const rs = await tx
          .select({ flow: schema.rounds.flowInstanceId })
          .from(schema.rounds)
          .where(eq(schema.rounds.ticketId, ticket.id as string));
        const flows = rs.map((r) => r.flow!).filter(Boolean);
        if (!flows.length) return [];
        return tx
          .select()
          .from(schema.nodeRuns)
          .where(inArray(schema.nodeRuns.flowInstanceId, flows))
          .orderBy(schema.nodeRuns.createdAt);
      });

    // 2. the executor took the first step: drain it while the step runs
    const taken = await waitFor(
      '执行器领到第一步',
      async () => (await runsOfTicket()).find((r) => r.status === 'running' && r.executorId),
      5 * 60_000,
    );
    const runnerId = taken.executorId!;
    const drained = await call('POST', `${ws}/runners/${runnerId}/drain`, { drain_mode: true });
    console.log(
      `  ${sec(Date.now() - t0)} 后执行器在跑「${taken.nodeKey}」，设为排空（在跑 ${drained.running_steps} 步）`,
    );

    // 3. SIGTERM: the running step is written back, then the process exits
    const exited = new Promise<number | null>((r) => first.once('exit', (code) => r(code)));
    first.kill('SIGTERM');
    const code = await exited;
    const afterStop = await runsOfTicket();
    const stepped = afterStop.find((r) => r.id === taken.id)!;
    if (stepped.status !== 'done')
      fail(
        `排空时在跑的「${taken.nodeKey}」写回后是 ${stepped.status}${stepped.errorRaw ? `：${String(stepped.errorRaw).slice(0, 600)}` : ''}`,
      );
    const next = afterStop.find((r) => r.status === 'running' && r.id !== taken.id);
    const waiting = next
      ? await h.asOwner((tx) =>
          tx
            .select()
            .from(schema.workItems)
            .where(
              and(eq(schema.workItems.status, 'queued'), eq(schema.workItems.kind, 'bot_step')),
            ),
        )
      : [];
    const detail1 = await call('GET', `${ws}/tickets/${ticket.id}`);
    if (detail1.status !== 'fixing') fail(`执行器停下后单子是 ${detail1.status}`);
    ok.push(
      `✓ 排空后停执行器（退出码 ${code}）：「${taken.nodeKey}」照常写回，` +
        `${next ? `下一个节点「${next.nodeKey}」在队列里等（${waiting.length} 个步骤排队）` : '没有下一个执行器节点'}，单子还在修`,
    );

    // 4. restart with the same identity: drained, it takes nothing; drain off, it carries on
    h.startExecutor({});
    await new Promise((r) => setTimeout(r, 3000));
    const still = (await runsOfTicket()).find((r) => next && r.id === next.id);
    if (next && still?.executorId) fail('排空中的执行器重启后又领了活');
    await call('POST', `${ws}/runners/${runnerId}/drain`, { drain_mode: false });
    console.log('  重启执行器（同一身份），排空中没领活；取消排空');
    const t1 = Date.now();
    const done = await waitFor(
      '进入待我审核或需要协助',
      async () => {
        const d = await call('GET', `${ws}/tickets/${ticket.id}`);
        return d.status === 'in_review' || d.status === 'needs_help' ? d : null;
      },
      40 * 60_000,
    );
    if (done.status !== 'in_review')
      fail(`重启后单子需要协助：${(done.rounds as Json[])[0]!.reason}`);
    ok.push(`✓ 重启、取消排空后接着走，${sec(Date.now() - t1)} 后进入待我审核`);

    // 5. every node ran once
    const runs = await runsOfTicket();
    const again = runs.filter((r) => r.attemptNo > 1 || r.status === 'failed');
    if (again.length)
      fail(
        `有节点重跑或失败：${again.map((r) => `${r.nodeKey}#${r.attemptNo} ${r.status}`).join('，')}`,
      );
    ok.push(`✓ ${runs.length} 个节点各跑一次，没有失败、没有重跑`);
    console.log(`\n${ok.join('\n')}`);
  } catch (e) {
    // a failed fetch says only "fetch failed": where, and why (refused, reset), is in the stack and the cause
    console.error(`\n✗ ${(e as Error).stack}`, (e as Error).cause ?? '');
    process.exitCode = 1;
  } finally {
    await h.close();
    await ai.close();
    fs.rmSync(scratch, { recursive: true, force: true });
  }
});
