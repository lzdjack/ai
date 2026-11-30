// pnpm ratchet:try [B008] —— M2i-3、M2i-4、M2g 验收（docs/06 §5.7 第 3、4、6 项）：一张单在 demo 仓走三次交付
//   1. 准备步按提交提取仓库图谱，同一提交第二次用缓存，图谱在 AI 步的上下文里
//   2. 第 1 轮带复现测试交付；复核模型（本机假模型）列出的疑点随轮次给出
//   3. 打回后第 2 轮删断言：当场停下、写明是哪个文件；重试后正常修，棘轮测试一起跑过，按最高风险审核
//   4. 复核超时只记没跑成，交付和审核照常
// 演练引擎和本机假模型，不调真实模型；需要 Docker 和 pnpm dev:up。
import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import type { TicketDetail } from '@cloudcraft/core-protocol';
import { loadConfig } from '@cloudcraft/config';
import { startLlmProxy } from '@cloudcraft/llm-proxy';
import { accountSettings, modelProxy, signAccessToken } from '@cloudcraft/server';
import { deployDemoEnv } from '../fixtures/env.ts';
import { BUGS_DIR, ROOT, loadBugs, withSim } from '../fixtures/lib.ts';
import { botToken, seedDemoRepos } from '../fixtures/seed.ts';
import { setupDemoProject } from './demo-project.ts';
import { fail, sec, startHarness, waitFor } from './harness.ts';

const c = loadConfig();
// 只改 demo-web 的题；demo 仓主分支上已经修过的（演练合入过）换一道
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
const comment = [
  'diff --git a/NOTES-drill.md b/NOTES-drill.md',
  'new file mode 100644',
  '--- /dev/null',
  '+++ b/NOTES-drill.md',
  '@@ -0,0 +1 @@',
  '+why the fix is done this way',
  '',
].join('\n');

await seedDemoRepos(c);
const env = await deployDemoEnv(c);
await withSim(c, async (simBase) => {
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-ratchet-'));
  // the model that looks again: answers at once, or not before the time is up
  let slow = false;
  const asked: string[] = [];
  const model = http.createServer((req, res) => {
    let text = '';
    req.on('data', (d: Buffer) => (text += d.toString()));
    req.on('end', () => {
      asked.push(text);
      const answer = () =>
        res.setHeader('content-type', 'application/json').end(
          JSON.stringify({
            choices: [
              {
                message: {
                  content: JSON.stringify({
                    findings: [
                      {
                        doubt: '边界值没有覆盖',
                        basis: '改动只处理了原单里的情况',
                        file: `demo-web/${changed}`,
                        line: 9,
                      },
                    ],
                  }),
                },
              },
            ],
          }),
        );
      if (slow) setTimeout(answer, 8000);
      else answer();
    });
  });
  await new Promise<void>((r) => model.listen(0, '127.0.0.1', r));
  const socket = path.join(scratch, 'llm-proxy.sock');
  const proxy = await startLlmProxy({
    upstream: {
      api: 'openai-completions',
      baseUrl: `http://127.0.0.1:${(model.address() as AddressInfo).port}`,
      apiKey: 'unused',
      model: 'drill-fix',
    },
    port: 0,
    controlSocket: socket,
  });
  const h = await startHarness(c, {
    leaseSeconds: 30,
    second: {
      model: 'drill-review',
      timeoutMs: 5000,
      proxy: modelProxy(socket),
      evidenceDir: path.join(c.CC_DATA_DIR, 'evidence'),
    },
  });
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
    });
    const engineFile = path.join(scratch, 'engine.json');
    const bot = (patch: string) =>
      fs.writeFileSync(
        engineFile,
        JSON.stringify({
          patches: { 'demo-web': patch },
          delivery: {
            root_cause: 'reference fix',
            summary: 'applied the reference patch',
            repro_tests: [`demo-web/${TEST}`],
            verification: 'drill: replayed by the host',
          },
        }),
      );
    bot(`${fixPatch}\n${newFile(test)}`);
    h.startExecutor({
      CC_RUNNER_ENROLL_TOKEN: await h.enrollToken('ratchet:try'),
      CC_LLM_PROXY_SOCKET: socket,
      CC_AGENT_RUNTIME: path.join(ROOT, 'tools', 'runner', 'patch-engine.ts'),
      CC_PATCH_ENGINE_FILE: engineFile,
    });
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
      asked.every((x) => x.includes('"drill-review"') && !x.includes('reference fix')),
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

    console.log('\n▶ 重试，这次不动测试');
    bot(comment);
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
    console.error(`\n✗ ${(e as Error).message}`);
    process.exitCode = 1;
  } finally {
    await h.close();
    await proxy.close();
    model.closeAllConnections();
    model.close();
    fs.rmSync(scratch, { recursive: true, force: true });
  }
});
