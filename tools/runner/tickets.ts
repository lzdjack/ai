// pnpm tickets:try [B001] [--model] —— P4 验收（docs/07 P4，06 §3.1、§3.2、§5.7；05 步骤 3）：
//   1. 演示团队接入模拟 GitLab（已接过就复用）、demo 两仓设为可修改并探测、项目登记测试环境
//   2. 用题库手建一张单（接口，和页面上「手动新建工单」同一个）：拿到 M-<序号>，第 1 轮直接派给 Bot
//   3. 内置「标准前端修 Bug」：准备 → AI 步（任务会话：先盲写验收检查，再改代码、推送、请求检查）→ 执行器回放、
//      检查运行器判定 → 等人审核。演练有自己的库和一整套服务端（harness.ts tasks，AC6-7a）；AI 默认是本机假模型
//      （drill-model.ts：交题目的隐藏测试当验收检查、打参考修复，不调模型）；--model 换成真实模型
//   4. 后台核对事实后进「待我审核」：交付卡上的提交号和模拟 GitLab 上 fix/ 分支的头一致
//   5. P5 审核：修前修后截图能从接口取回；打回（带意见）→ 第 2 轮在同一分支上带着意见修 → 再交付 →
//      确认验收检查（AC6-6）→ 通过
// 需要 Docker 和 pnpm dev:up；--model 还要 ~/.cloudcraft-dev/.env 里的模型接入。
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { DeliveryCard } from '@cloudcraft/core-protocol';
import { loadConfig } from '@cloudcraft/config';
import { accountSettings, signAccessToken } from '@cloudcraft/server';
import { deployDemoEnv } from '../fixtures/env.ts';
import { loadBugs, withSim } from '../fixtures/lib.ts';
import { botToken, seedDemoRepos } from '../fixtures/seed.ts';
import { setupDemoProject } from './demo-project.ts';
import { DRILL_NAMESPACE } from './drill-db.ts';
import { confirmAcceptance, startDrillAi } from './drill-model.ts';
import { fail, sec, startHarness, waitFor } from './harness.ts';

const argv = process.argv.slice(2);
const bugId = argv.find((a) => /^B\d+$/.test(a)) ?? 'B001';
const useModel = argv.includes('--model');
const c = loadConfig();
const bug = loadBugs().find((b) => b.id === bugId) ?? fail(`题库里没有 ${bugId}`);
if (useModel && (!c.CC_LLM_BASE_URL || !c.CC_LLM_MODEL || !c.CC_LLM_API_KEY))
  fail('--model 需要先在 .env 里填好模型接入');
type Json = Record<string, unknown>;

// the drill's own copy of the demo repos, every bug in it again (drill-db.ts DRILL_NAMESPACE)
await seedDemoRepos(c, { namespace: DRILL_NAMESPACE, reset: true });
const env = await deployDemoEnv(c);
await withSim(c, async (simBase) => {
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-tickets-'));
  const ai = await startDrillAi(c, { bugs: loadBugs(), model: useModel, dir: scratch });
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
    console.log(`· ${bug.id} [${bug.level}] ${bug.title}`);
    console.log(`· AI 步：${ai.label}`);
    const bot = await botToken(simBase);

    // 1. connector, repos, environment (reused when they exist)
    const { project } = await setupDemoProject({
      call,
      ws,
      simBase,
      botToken: bot,
      testEnvUrl: env.url,
      namespace: DRILL_NAMESPACE,
    });
    console.log(`· 项目已就绪：两仓可修改，测试环境 ${env.url}`);

    // 2. the executor: the prepare and replay steps (the AI step is the task session's)
    h.startExecutor({ CC_RUNNER_ENROLL_TOKEN: await h.enrollToken('tickets:try') });

    // 3. the ticket, created the way the "new ticket" dialog does
    const t0 = Date.now();
    const ticket = await call('POST', `${ws}/projects/${project}/tickets`, {
      title: bug.title,
      body: bug.report.trim(),
      repro_steps: bug.repro,
      priority: 'P1',
    });
    console.log(`\n▶ 建单 ${ticket.no}（${ticket.status}，第 ${ticket.current_round} 轮）`);
    const detail = await waitFor(
      '进入待我审核或需要协助',
      async () => {
        const d = await call('GET', `${ws}/tickets/${ticket.id}`);
        return d.status === 'in_review' || d.status === 'needs_help' ? d : null;
      },
      40 * 60_000,
    );
    const round = (detail.rounds as Json[])[0]!;
    if (detail.status !== 'in_review') fail(`第 1 轮需要协助：${round.reason}`);
    const card = round.delivery as DeliveryCard;
    console.log(
      `  ${sec(Date.now() - t0)} 后进入待我审核，风险等级 ${card.risk_level}${card.risk_reasons.length ? `（${card.risk_reasons.join('、')}）` : ''}`,
    );
    console.log(`  根因：${card.root_cause}`);
    for (const k of card.checks) console.log(`  ${k.ok ? '✓' : '✗'} ${k.key}`);
    if (card.screenshots.length)
      console.log(`  修前修后截图 ${card.screenshots.length} 张（sha256 已记）`);

    // 4. the commit on the card is the head of the fix/ branch on the platform
    for (const r of card.repos) {
      const res = await fetch(
        `${simBase}/api/v4/projects/${encodeURIComponent(`${DRILL_NAMESPACE}/${r.repo}`)}/repository/branches/${encodeURIComponent(r.branch)}`,
        { headers: { 'PRIVATE-TOKEN': bot } },
      );
      const head = ((await res.json()) as { commit?: { id: string } }).commit?.id;
      console.log(
        `  ${head === r.head_sha ? '✓' : '✗'} ${r.repo} ${r.branch}：交付卡 ${r.head_sha.slice(0, 8)}，模拟 GitLab ${head?.slice(0, 8)}（+${r.added} −${r.deleted}）`,
      );
      if (head !== r.head_sha) fail('交付卡上的提交号和仓库对不上');
    }
    ok.push(`✓ 手建 ${ticket.no} → Bot 交付第 1 轮 → 待我审核（${sec(Date.now() - t0)}）`);
    ok.push('✓ 交付卡上的提交号与模拟 GitLab 上 fix/ 分支的头一致');

    // 5. evidence and review
    const shots = card.screenshots.filter((x) => x.evidence_id);
    for (const x of shots) {
      const res = await fetch(`${h.server}${ws}/evidence/${x.evidence_id}`, {
        headers: { authorization: `Bearer ${token}` },
      });
      const got = Buffer.from(await res.arrayBuffer());
      const same = crypto.createHash('sha256').update(got).digest('hex') === x.sha256;
      console.log(
        `  ${same ? '✓' : '✗'} 证据 ${x.name}（${got.length} 字节，sha256 ${same ? '一致' : '不一致'}）`,
      );
      if (!same) fail('取回的截图和交付卡上的指纹对不上');
    }
    if (card.screenshots.length && shots.length !== card.screenshots.length)
      fail('有截图没传到服务端');
    if (shots.length) ok.push(`✓ 修前修后截图 ${shots.length} 张都能从接口取回，指纹一致`);

    const comment = '排序对了，但请在修复的地方加一行注释说明为什么要先比较时间再看方向';
    const back = await call('POST', `${ws}/tickets/${ticket.id}/review`, {
      decision: 'reject',
      round_no: 1,
      delivery_digest: card.delivery_digest,
      review_rev: (detail.rounds as Json[])[0]!.review_rev,
      comment,
      reject_category: 'approach_rejected',
    });
    console.log(`\n▶ 打回第 1 轮：「${comment}」→ ${back.status}，第 ${back.current_round} 轮`);
    const t1 = Date.now();
    const detail2 = await waitFor(
      '第 2 轮进入待我审核或需要协助',
      async () => {
        const d = await call('GET', `${ws}/tickets/${ticket.id}`);
        return d.current_round === 2 && (d.status === 'in_review' || d.status === 'needs_help')
          ? d
          : null;
      },
      40 * 60_000,
    );
    const round2 = (detail2.rounds as Json[])[1]!;
    if (detail2.status !== 'in_review') fail(`第 2 轮需要协助：${round2.reason}`);
    const card2 = round2.delivery as DeliveryCard;
    console.log(`  ${sec(Date.now() - t1)} 后第 2 轮交付，根因：${card2.root_cause}`);
    for (const r of card2.repos)
      console.log(
        `  ${r.repo} ${r.branch} ${r.head_sha.slice(0, 8)}（相对基线 +${r.added} −${r.deleted}）`,
      );
    if (card2.repos.some((r) => !card.repos.some((c) => c.branch === r.branch)))
      fail('第 2 轮换了分支');
    await confirmAcceptance(h.acceptanceOf, call, ws, ticket.id as string);
    const passed = await call('POST', `${ws}/tickets/${ticket.id}/review`, {
      decision: 'approve',
      round_no: 2,
      delivery_digest: card2.delivery_digest,
      review_rev: round2.review_rev,
    });
    if (passed.status !== 'approved') fail(`审核通过后状态是 ${passed.status}`);
    ok.push(`✓ 打回 → 第 2 轮在同一 fix/ 分支上带着意见修完 → 审核通过（${sec(Date.now() - t1)}）`);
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
