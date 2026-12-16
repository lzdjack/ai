// pnpm ratchet:try [B008] —— M2i-3、M2i-4、M2g 验收（docs/06 §5.7 第 3、4、6 项）：一张单在 demo 仓走三次交付
//   1. 准备步按提交提取仓库图谱，同一提交第二次用缓存，图谱在 AI 步的上下文里
//   2. 第 1 轮带复现测试交付；复核模型（本机假模型）列出的疑点随轮次给出
//   3. 打回后第 2 轮删断言：当场停下、写明是哪个文件；重试后正常修，棘轮测试一起跑过，按最高风险审核
//   4. 复核超时只记没跑成，交付和审核照常
// AI 步是任务会话，接本机假模型（drill-model.ts，改代码的任务按这里的剧本每轮打不同的补丁，也扮演复核模型），
// 不调真实模型；演练有自己的库和整套服务端（harness.ts tasks）。需要 Docker 和 pnpm dev:up。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { TicketDetail } from '@cloudcraft/core-protocol';
import { loadConfig } from '@cloudcraft/config';
import { accountSettings, signAccessToken } from '@cloudcraft/server';
import { deployDemoEnv } from '../fixtures/env.ts';
import { BUGS_DIR, drillTexts, loadBugs, withSim } from '../fixtures/lib.ts';
import { botToken, seedDemoRepos } from '../fixtures/seed.ts';
import { setupDemoProject } from './demo-project.ts';
import { DRILL_NAMESPACE } from './drill-db.ts';
import { confirmAcceptance, startDrillAi } from './drill-model.ts';
import { fail, sec, startHarness, waitFor } from './harness.ts';

const c = loadConfig();
// 只改 demo-web 的题
const bugId = process.argv.slice(2).find((a) => /^B\d+$/.test(a)) ?? 'B008';
const bug = loadBugs().find((b) => b.id === bugId) ?? fail(`题库里没有 ${bugId}`);
const TEST = `src/repro/${bugId}.test.ts`;
const test = fs
  .readFileSync(path.join(BUGS_DIR, `${bugId}.test.ts`), 'utf8')
  .trimEnd()
  .split('\n');
const newFile = (lines: string[]) =>
  [
    `diff --git a/${TEST} b/${TEST}`,
    'new file mode 100644',
    '--- /dev/null',
    `+++ b/${TEST}`,
    `@@ -0,0 +1,${lines.length} @@`,
    ...lines.map((l) => `+${l}`),
    '',
  ].join('\n');
const fixPatch = fs.readFileSync([...bug.patches('fix')][0]![1], 'utf8').trimEnd();
/** a file the fix changes */
const changed = /^\+\+\+ [ab]\/(.+)$/m.exec(fixPatch)![1];
/** the last assertion of the frozen test goes */
const weaker = () => {
  const at = test.findLastIndex((l) => l.includes('expect('));
  return [
    `diff --git a/${TEST} b/${TEST}`,
    `--- a/${TEST}`,
    `+++ b/${TEST}`,
    `@@ -${at},3 +${at},2 @@`,
    ` ${test[at - 1]}`,
    `-${test[at]}`,
    ` ${test[at + 1]}`,
    '',
  ].join('\n');
};
/** the assertion back: a retry goes on on the same branch, where the weakening is still committed */
const restored = () => {
  const at = test.findLastIndex((l) => l.includes('expect('));
  return [
    `diff --git a/${TEST} b/${TEST}`,
    `--- a/${TEST}`,
    `+++ b/${TEST}`,
    `@@ -${at},2 +${at},3 @@`,
    ` ${test[at - 1]}`,
    `+${test[at]}`,
    ` ${test[at + 1]}`,
    '',
  ].join('\n');
};
const comment = [
  'diff --git a/NOTES-drill.md b/NOTES-drill.md',
  'new file mode 100644',
  '--- /dev/null',
  '+++ b/NOTES-drill.md',
  '@@ -0,0 +1 @@',
  '+why the fix is done this way',
  '',
].join('\n');

// the drill's own copy of the demo repos, every bug in it again (drill-db.ts DRILL_NAMESPACE)
await seedDemoRepos(c, { namespace: DRILL_NAMESPACE, reset: true });
const env = await deployDemoEnv(c);
await withSim(c, async (simBase) => {
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-ratchet-'));
  // the code task commits what `change` says; the model that looks again answers at once, or not
  // before the time is up
  let change = {
    patches: { 'demo-web': `${fixPatch}\n${newFile(test)}` },
    repro_tests: [`demo-web/${TEST}`],
  };
  let slow = false;
  const asked: string[] = [];
  const ai = await startDrillAi(c, {
    bugs: [bug],
    model: false,
    dir: scratch,
    play: {
      change: () => change,
      review: (body) => {
        asked.push(body);
        return {
          text: JSON.stringify({
            findings: [
              {
                doubt: '边界值没有覆盖',
                basis: '改动只处理了原单里的情况',
                file: `demo-web/${changed}`,
                line: 9,
              },
            ],
          }),
          delayMs: slow ? 8000 : 0,
        };
      },
    },
  });
  // the second look runs in the drill's server: its model and a short timeout are its settings
  const h = await startHarness(
    { ...c, CC_REVIEW_MODEL: 'drill-review', CC_REVIEW_TIMEOUT_SECONDS: 5 },
    { leaseSeconds: 30, integrations: true, tasks: { llmProxySocket: ai.llmProxySocket } },
  );
  const token = signAccessToken(accountSettings(c), h.team.user);
  const call = async <T = Record<string, unknown>>(method: string, p: string, body?: unknown) => {
    const res = await fetch(`${h.server}${p}`, {
      method,
      headers: {
        authorization: `Bearer ${token}`,
        ...(body ? { 'content-type': 'application/json' } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
    });
    const json = (await res.json().catch(() => ({}))) as T;
    if (!res.ok) throw new Error(`${method} ${p} → ${res.status} ${JSON.stringify(json)}`);
    return json;
  };
  const ws = `/v1/workspaces/${h.team.ws}`;
  const check = (ok: boolean, what: string) => {
    console.log(`  ${ok ? '✓' : '✗'} ${what}`);
    if (!ok) throw new Error(what);
  };
  try {
    const { project } = await setupDemoProject({
      call,
      ws,
      simBase,
      botToken: await botToken(simBase),
      testEnvUrl: env.url,
      namespace: DRILL_NAMESPACE,
    });
    const bot = (patch: string) => {
      change = { ...change, patches: { 'demo-web': patch } };
    };
    h.startExecutor({ CC_RUNNER_ENROLL_TOKEN: await h.enrollToken('ratchet:try') });
    const create = () =>
      call<{ id: string; no: string }>('POST', `${ws}/projects/${project}/tickets`, {
        title: bug.title,
        body: bug.report.trim(),
        repro_steps: bug.repro,
        priority: 'P1',
      });
    const read = (id: string) => call<TicketDetail>('GET', `${ws}/tickets/${id}`);
    const until = (id: string, what: string, ok: (d: TicketDetail) => boolean) =>
      waitFor(
        what,
        async () => {
          const d = await read(id);
          return ok(d) ? d : null;
        },
        10 * 60_000,
      );
    const stopped = (d: TicketDetail) => d.status === 'in_review' || d.status === 'needs_help';
    type Atlas = { repo: string; sha: string; cached: boolean }[];
    const outputs = async (d: TicketDetail, n: number) =>
      (await h.runsOf(d.rounds[n - 1]!.flow_id!)).map((r) => ({
        key: r.nodeKey,
        out: (r.structuredOutput ?? {}) as Record<string, unknown>,
      }));
    const atlasOf = async (d: TicketDetail, n: number) =>
      (await outputs(d, n)).find((x) => x.key === 'prepare')!.out.atlas as Atlas;

    const t = await create();
    console.log(`\n▶ ${t.no} 第 1 轮：参考修复加一个复现测试`);
    const t0 = Date.now();
    let d = await until(t.id, '第 1 轮结束', stopped);
    if (d.status !== 'in_review') fail(`第 1 轮需要协助：${d.rounds[0]!.reason}`);
    const first = await atlasOf(d, 1);
    check(first.length === 2, `准备步提取了 ${first.map((a) => a.repo).join('、')} 的图谱`);
    check(
      d.rounds[0]!.delivery!.checks.some((x) => x.key === 'repro_passes_after' && x.ok),
      `复现测试修前失败、修后通过（${sec(Date.now() - t0)}）`,
    );
    d = await until(t.id, '复核结束', (x) => x.rounds[0]!.second_review?.status !== 'pending');
    const second = d.rounds[0]!.second_review!;
    check(
      second.status === 'done' && second.findings.length === 1,
      `复核列出疑点：${second.findings[0]?.doubt}（${second.findings[0]?.location?.path}）`,
    );
    check(
      asked.length > 0 &&
        asked.every((x) => x.includes('"drill-review"') && !x.includes(drillTexts(bug).root_cause)),
      '复核换了模型，材料里没有 Bot 自己的说法',
    );

    console.log('\n▶ 打回，第 2 轮删掉一条断言');
    bot(weaker());
    const sendBack = (n: number, x: TicketDetail) =>
      call('POST', `${ws}/tickets/${t.id}/review`, {
        decision: 'reject',
        round_no: n,
        delivery_digest: x.rounds[n - 1]!.delivery!.delivery_digest,
        review_rev: x.rounds[n - 1]!.review_rev,
        comment: '加一句说明',
        reject_category: 'still_broken',
      });
    await sendBack(1, d);
    d = await until(t.id, '第 2 轮结束', (x) => x.current_round === 2 && stopped(x));
    check(d.status === 'needs_help', `被拦下：${d.rounds[1]!.reason}`);
    check(!!d.rounds[1]!.reason?.startsWith('gate.weakened_tests'), '原因是弱化测试');
    const again = await atlasOf(d, 2);
    check(again.find((a) => a.repo === 'demo-lib')?.cached === true, '没变的仓库图谱命中缓存');

    console.log('\n▶ 重试：断言补回来，只加一句说明');
    bot(`${restored()}\n${comment}`);
    slow = true;
    await call('POST', `${ws}/tickets/${t.id}/retry`, {});
    d = await until(t.id, '第 2 轮交付', stopped);
    if (d.status !== 'in_review') fail(`第 2 轮需要协助：${d.rounds[1]!.reason}`);
    const card = d.rounds[1]!.delivery!;
    check(
      card.checks.some((x) => x.key === 'ratchet' && x.ok),
      '第 1 轮的复现测试又跑了一遍，通过',
    );
    check(
      card.risk_level === 'L2' && card.risk_reasons.includes('stopped_for_tests'),
      '按最高风险审核',
    );
    // 盲写的验收检查要先有人确认（AC6-5）
    await confirmAcceptance(h.acceptanceOf, call, ws, t.id);
    d = await read(t.id);
    const ok = await call('POST', `${ws}/tickets/${t.id}/review`, {
      decision: 'approve',
      round_no: 2,
      delivery_digest: card.delivery_digest,
      review_rev: d.rounds[1]!.review_rev,
    });
    check(ok.status === 'approved', '复核还没回来，审核照常通过');
    d = await until(t.id, '复核超时', (x) => x.rounds[1]!.second_review?.status !== 'pending');
    check(d.rounds[1]!.second_review?.error === 'timeout', '复核超时只记没跑成');

    console.log('\n▶ 另一张单，同一个提交');
    slow = false;
    bot(`${fixPatch}\n${newFile(test)}`);
    const o = await until((await create()).id, '第二张单结束', stopped);
    check(
      (await atlasOf(o, 1)).every((a) => a.cached),
      '两仓图谱都命中缓存',
    );
    console.log('\n全部通过');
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
