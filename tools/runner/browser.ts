// pnpm browser:try —— 修单交页面复现（docs/06 §16.21，AC12）的演练：起一次服务和执行器，走四张单。假模型，不花钱、不联网。
//   1. B001 带页面复现：修前修后的截图、录屏、replay.json 都取得回来、指纹一致，录屏第一帧不是单色，步骤对得上，
//      检查里页面那三项都成立
//   2. B001 的步骤写坏（点一个没有的按钮）：不打回，照常进待审核，原因是「修之前那一遍没走到要看的地方」
//   3. B002（只改 demo-lib）写一句为什么不在页面上验：照常修好，审核人读到那句
//   4. 执行器上没有能用的编码工具：截图和 replay.json 照样有，录屏写明没有编码工具，照常通过
// 前三张一起跑；第 4 张换成进程隔离的执行器（容器里的镜像自带编码工具，缺不了），用这台机器上装好的 Chrome。
// 需要 Docker 和 pnpm dev:up。
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type {
  DeliveryCard,
  RoundRecord,
  TaskPageRepro,
  TicketDetail,
} from '@cloudcraft/core-protocol';
import { loadConfig } from '@cloudcraft/config';
import { accountSettings, schema, signAccessToken } from '@cloudcraft/server';
import { eq } from 'drizzle-orm';
import { deployDemoEnv } from '../fixtures/env.ts';
import { browserReproOf, bugSaid, loadBugs, withSim, type Bug } from '../fixtures/lib.ts';
import { botToken, seedDemoRepos } from '../fixtures/seed.ts';
import { setupDemoProject } from './demo-project.ts';
import { DRILL_NAMESPACE } from './drill-db.ts';
import { bugSubject, startDrillAi, type DrillSubject } from './drill-model.ts';
import { drillSandbox, fail, sec, startHarness, waitFor } from './harness.ts';

type Json = Record<string, unknown>;
const c = loadConfig();
const bugs = loadBugs();
const bugOf = (id: string) => bugs.find((b) => b.id === id) ?? fail(`题库里没有 ${id}`);
const b001 = bugOf('B001');
const b002 = bugOf('B002');
const repro = browserReproOf(b001) ?? fail('B001 没有页面复现步骤');
const PAGE_CHECKS = ['browser_fails_before', 'browser_passes_after', 'replacement_invariants'];

/** 这台机器上的 Chrome：进程隔离的执行器开页面用 */
const chrome =
  process.env.CC_BROWSER_EXECUTABLE ??
  [
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
    '/usr/bin/google-chrome',
    '/usr/bin/chromium',
  ].find((p) => fs.existsSync(p)) ??
  fail('第 4 张单要一个浏览器：装 Chrome，或用 CC_BROWSER_EXECUTABLE 指定');

interface Case {
  name: string;
  bug: Bug;
  title: string;
  page: DrillSubject['page'];
}
const broken: TaskPageRepro = {
  repo: repro.repo,
  steps: [
    repro.steps[0]!,
    { click: { role: 'button', name: '演练里没有的按钮' } },
    ...repro.steps.slice(1),
  ],
};
const WHY = '演练：错在公共库的代码里，页面上看不出来，用测试验证';
const CASES = {
  shown: { name: '带页面复现', bug: b001, title: b001.title, page: { browser_repro: repro } },
  broken: {
    name: '步骤写坏',
    bug: b001,
    title: `${b001.title}（步骤写坏）`,
    page: { browser_repro: broken },
  },
  said: { name: '写一句原因', bug: b002, title: b002.title, page: { no_browser_repro: WHY } },
  bare: {
    name: '没有编码工具',
    bug: b001,
    title: `${b001.title}（没有编码工具）`,
    page: { browser_repro: repro },
  },
} satisfies Record<string, Case>;

/** 不成立就停下这张单，写明是哪一条 */
function must(ok: unknown, what: string): asserts ok {
  if (!ok) throw new Error(what);
}

await seedDemoRepos(c, { namespace: DRILL_NAMESPACE, reset: true });
const env = await deployDemoEnv(c);
await withSim(c, async (simBase) => {
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-browser-'));
  const ai = await startDrillAi(c, {
    bugs,
    subjects: Object.values(CASES).map((x: Case) => ({
      ...bugSubject(x.bug),
      title: x.title,
      page: x.page,
    })),
    model: false,
    dir: scratch,
  });
  const h = await startHarness(c, {
    leaseSeconds: 30,
    integrations: true,
    tasks: { llmProxySocket: ai.llmProxySocket },
  });
  const headers = { authorization: `Bearer ${signAccessToken(accountSettings(c), h.team.user)}` };
  const call = async <T = Json>(method: string, p: string, body?: unknown): Promise<T> => {
    const res = await fetch(`${h.server}${p}`, {
      method,
      headers: { ...headers, ...(body ? { 'content-type': 'application/json' } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
    const json = (await res.json().catch(() => ({}))) as T;
    if (!res.ok) throw new Error(`${method} ${p} → ${res.status} ${JSON.stringify(json)}`);
    return json;
  };
  const ws = `/v1/workspaces/${h.team.ws}`;

  /** 取回一份证据，指纹和执行器上传时登记的一致 */
  const evidence = async (id: string | null, what: string): Promise<Buffer> => {
    must(id, `${what}没传到服务端`);
    const res = await fetch(`${h.server}${ws}/evidence/${id}`, { headers });
    must(res.ok, `${what}取不回来（${res.status}）`);
    const got = Buffer.from(await res.arrayBuffer());
    const [row] = await h.asOwner((tx) =>
      tx
        .select({ sha: schema.evidences.sha256 })
        .from(schema.evidences)
        .where(eq(schema.evidences.id, id)),
    );
    must(crypto.createHash('sha256').update(got).digest('hex') === row?.sha, `${what}的指纹对不上`);
    return got;
  };

  /** 录屏第一帧缩小后的灰度：全是一个色就是没等页面出来 */
  const sandbox = await drillSandbox(c);
  const firstFrame = async (mp4: Buffer, side: string) => {
    const dir = fs.mkdtempSync(path.join(scratch, `${side}-`));
    fs.writeFileSync(path.join(dir, 'video.mp4'), mp4);
    const r = await sandbox.run({
      image: 'code',
      network: 'none',
      mounts: [{ host: dir, container: '/frames', env: 'CC_FRAMES' }],
      workdir: '/frames',
      script:
        'ffmpeg -v error -i video.mp4 -frames:v 1 -vf scale=160:90 -pix_fmt gray -f rawvideo first.gray',
      limits: { memory: '1g', timeoutMs: 60_000 },
    });
    must(r.exitCode === 0, `录屏抽不出第一帧：${r.output.slice(-300)}`);
    const px = fs.readFileSync(path.join(dir, 'first.gray'));
    return Math.max(...px) - Math.min(...px);
  };

  /** 建单，等它进待审核；停下等人就是没走通 */
  const play = async (x: Case, project: string) => {
    const t0 = Date.now();
    const said = bugSaid(x.bug, project, x.title);
    const ticket = (await call('POST', `${ws}/requests`, said)).ticket as Json;
    const d = await waitFor(
      `「${x.name}」进入待审核或需要协助`,
      async () => {
        const t = await call<TicketDetail>('GET', `${ws}/tickets/${ticket.id as string}`);
        return t.status === 'in_review' || t.status === 'needs_help' ? t : null;
      },
      10 * 60_000,
    );
    const round = d.rounds[0]!;
    must(d.status === 'in_review', `「${x.name}」需要协助：${round.reason}`);
    const record = await call<RoundRecord>('GET', `${ws}/tickets/${d.id}/rounds/1`);
    const runs = await h.roundRunsOf(d.id);
    console.log(`\n▶ ${x.name} ${d.no}：${sec(Date.now() - t0)} 后待审核`);
    const card = round.delivery as DeliveryCard;
    for (const k of card.checks) console.log(`  ${k.ok ? '✓' : '✗'} ${k.key}`);
    if (card.repro.no_page) console.log(`  没在页面上证明：${card.repro.no_page.code}`);
    must(runs.filter((r) => r.nodeKey === 'fix').length === 1, `「${x.name}」被退回给 AI 过`);
    return { card, record };
  };
  const pageChecks = (card: DeliveryCard) => card.checks.filter((k) => PAGE_CHECKS.includes(k.key));
  /** 页面三项成立，两侧步骤对得上：修前停在断言上，修后走完 */
  const proved = ({ card, record }: Awaited<ReturnType<typeof play>>) => {
    must(card.repro.browser && !card.repro.no_page, '交付卡没写在页面上验过');
    must(pageChecks(card).filter((k) => k.ok).length === 3, '检查里页面那三项没有都成立');
    const steps = record.browser?.steps ?? [];
    must(
      JSON.stringify(steps.map((s) => s.plan)) === JSON.stringify(repro.steps),
      '记录里的步骤和交的不一样',
    );
    const stop = steps.findIndex((s) => s.before?.ok === false);
    must(stop >= 0 && 'expect_text' in steps[stop]!.plan, '修前没有停在断言上');
    must(
      steps.every((s) => s.after?.ok),
      '修后没有走完',
    );
    return stop;
  };
  const bothSides = (record: RoundRecord) => {
    for (const side of ['before', 'after'] as const) {
      must(
        record.images.some((i) => i.side === side),
        `${side === 'before' ? '修前' : '修后'}没有截图`,
      );
      must(
        record.videos.some((v) => v.side === side),
        `${side === 'before' ? '修前' : '修后'}没有录屏记录`,
      );
    }
  };
  const files = async (record: RoundRecord) => {
    bothSides(record);
    await Promise.all(record.images.map((i) => evidence(i.evidence_id, `截图 ${i.name}`)));
    for (const v of record.videos)
      JSON.parse((await evidence(v.replay_id, `${v.side} replay.json`)).toString('utf8'));
  };

  const ok: string[] = [];
  try {
    console.log(`· AI 步：${ai.label}`);
    const { project } = await setupDemoProject({
      call,
      ws,
      simBase,
      botToken: await botToken(simBase),
      testEnvUrl: env.url,
      namespace: DRILL_NAMESPACE,
    });
    h.startExecutor({ CC_RUNNER_ENROLL_TOKEN: await h.enrollToken('browser:try') });

    const results = await Promise.allSettled([
      play(CASES.shown, project).then(async (r) => {
        const stop = proved(r);
        await files(r.record);
        const ranges: number[] = [];
        for (const v of r.record.videos) {
          const range = await firstFrame(await evidence(v.video_id, `${v.side} 录屏`), v.side);
          must(range > 30, `${v.side} 录屏的第一帧是单色的（明暗差 ${range}）`);
          ranges.push(range);
        }
        ok.push(
          `✓ 带页面复现：修前停在第 ${stop + 1} 步的断言，修后走完；${r.record.images.length} 张截图、两段录屏和 replay.json 指纹一致，第一帧明暗差 ${ranges.join('、')}`,
        );
      }),
      play(CASES.broken, project).then(({ card, record }) => {
        must(
          card.repro.no_page?.code === 'before_broke' && record.no_page?.code === 'before_broke',
          `步骤写坏的原因是 ${card.repro.no_page?.code ?? '空'}，应该是 before_broke`,
        );
        must(!card.repro.browser && !pageChecks(card).length, '没跑成的页面复现写进了检查结果');
        ok.push('✓ 步骤写坏：没有退回，照常待审核，原因 before_broke');
      }),
      play(CASES.said, project).then(({ card, record }) => {
        const reason = card.repro.no_page;
        must(record.browser === null, '没给步骤却跑了页面');
        must(reason?.code === 'ai_skipped' && reason.note === WHY, 'AI 写的原因没到审核人那里');
        ok.push(`✓ 写一句原因：照常修好，审核人读到「${WHY}」`);
      }),
    ]);
    const bad = results.flatMap((r) => (r.status === 'rejected' ? [r.reason as Error] : []));
    if (bad.length) throw new AggregateError(bad, bad.map((e) => e.message).join('；'));

    await h.killExecutor('SIGTERM');
    h.startExecutor({
      CC_EXECUTOR_ISOLATION: 'process',
      CC_FFMPEG: path.join(scratch, 'no-ffmpeg'),
      CC_BROWSER_EXECUTABLE: chrome,
    });
    const bare = await play(CASES.bare, project);
    proved(bare);
    await files(bare.record);
    must(
      bare.record.videos.every((v) => !v.video_id && v.no_video === 'no_encoder'),
      '没有编码工具，录屏却没写明',
    );
    ok.push('✓ 没有编码工具：截图和 replay.json 都在，录屏写明 no_encoder，照常通过');
    console.log(`\n${ok.join('\n')}`);
  } catch (e) {
    if (ok.length) console.log(`\n${ok.join('\n')}`);
    console.error(`\n✗ ${(e as Error).stack}`, (e as Error).cause ?? '');
    process.exitCode = 1;
  } finally {
    await h.close();
    await ai.close();
    fs.rmSync(scratch, { recursive: true, force: true });
  }
});
