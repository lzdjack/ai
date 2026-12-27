// pnpm logs:try [--keep] [--model [B009 B004 B010]] —— AI 修单时查服务器日志（docs/06 §16.23）的演练：从在那台电脑上放行，到人看得到原文。假模型，不花钱。
// 两台执行器：一台修单，一台放着日志（中途停掉，修单的那台照常）。
//   1. 放着日志的那台上照网页给的那句命令放行一个文件夹；网页上试一下、加一份测试环境的、打开（加好时是关着的）
//   2. 提一张写着时间的单：AI 在那段时间里搜到报错（前一天的同一句不算），再搜一句没有的，照常修好、进待审核
//   3. 查到的原文管理员看得到、打过码；同项目的普通成员看不到，工单的接口里也没有
//   4. 停掉放日志的那台再提一张：记「没连上」，不写成没找到，照常修好、进待审核
// --model：AI 步用 .env 里的真实模型（花钱，跑之前先问用户），三张单，只看它自己怎么挑时间和关键字：
//   写了今天几点的、只说「昨天下午三点多」的、日志那台停了的。逐张打印查了什么、哪段时间、查没查到、用量
// --keep：走完不收拾，打印地址，电脑端和手机端接上来看同两张单，按 Ctrl+C 收拾。需要 Docker 和 pnpm dev:up。
import { execSync, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type {
  LogCheck,
  LogLookup,
  LogLookupEntries,
  LogLookupList,
  LogSourceList,
  RequestView,
  TicketDetail,
} from '@cloudcraft/core-protocol';
import { loadConfig } from '@cloudcraft/config';
import { accountSettings, insertRow, schema, signAccessToken } from '@cloudcraft/server';
import { and, eq, isNull, sql } from 'drizzle-orm';
import { deployDemoEnv } from '../fixtures/env.ts';
import { bugSaid, loadBugs, withSim } from '../fixtures/lib.ts';
import { botToken, seedDemoRepos } from '../fixtures/seed.ts';
import { setupDemoProject } from './demo-project.ts';
import { DRILL_NAMESPACE } from './drill-db.ts';
import { startDrillAi } from './drill-model.ts';
import { fail, sec, startHarness, waitFor } from './harness.ts';

const keep = process.argv.includes('--keep');
const useModel = process.argv.includes('--model');
/** 只跑这几张（真实模型） */
const only = process.argv.filter((a) => /^B\d+$/.test(a));
const c = loadConfig();
if (useModel && (!c.CC_LLM_BASE_URL || !c.CC_LLM_MODEL || !c.CC_LLM_API_KEY))
  fail('--model 需要先在 .env 里填好模型接入');
const bugs = loadBugs();
const bugOf = (id: string) => bugs.find((b) => b.id === id) ?? fail(`题库里没有 ${id}`);
/** 查得到日志的一张、那台停了的一张 */
const seen = bugOf('B009');
const unseen = bugOf('B010');
/** 真实模型才跑：时间只说了个大概 */
const vague = bugOf('B004');

/** 日志里的报错：提单前 20 分钟一次，前一天同一时刻也有一次 */
const WORDS = 'GET /api/approvals/A999';
const PHONE = '13812345678';
const CAUSE = 'ApprovalNotFound: A999';
const MIN = 60_000;
const errorAt = new Date(Math.floor(Date.now() / 1000) * 1000 - 20 * MIN);
const two = (n: number) => String(n).padStart(2, '0');
/** 那台电脑的本地时间，不带时区：最常见的写法 */
const stamp = (d: Date) =>
  `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())} ${two(d.getHours())}:${two(d.getMinutes())}:${two(d.getSeconds())}`;
/** 提单人说的时间按他账号的时区（演示账号是北京时间），和放日志的电脑不一定是同一个 */
const saidAt = (d: Date) => new Date(d.getTime() + 8 * 60 * MIN).toISOString();
/** 昨天下午三点多撤回别人的单：服务端照收了 */
const VAGUE_WORDS = '/api/approvals/A002/withdraw';
const vagueAt = new Date(
  `${saidAt(new Date(errorAt.getTime() - 24 * 60 * MIN)).slice(0, 10)}T15:23:41+08:00`,
);
const LOG = [
  `${stamp(new Date(errorAt.getTime() - 24 * 60 * MIN))} ERROR ${WORDS} failed the day before`,
  `${stamp(new Date(errorAt.getTime() - MIN))} INFO  GET /api/approvals 200 12ms`,
  `${stamp(errorAt)} ERROR ${WORDS} 404 user=李四 phone=${PHONE}`,
  `${CAUSE}`,
  '    at findApproval (src/server/approvals.ts:42:11)',
  `${stamp(new Date(errorAt.getTime() + MIN))} INFO  GET /api/approvals 200 9ms`,
  ...(useModel
    ? [`${stamp(vagueAt)} WARN  POST ${VAGUE_WORDS} 200 user=张三 applicant=李四 not the applicant`]
    : []),
].join('\n');

function must(ok: unknown, what: string): asserts ok {
  if (!ok) throw new Error(what);
}

async function stop(p: ChildProcess | null) {
  if (!p || p.exitCode !== null || p.signalCode !== null) return;
  const gone = new Promise((r) => p.once('exit', r));
  p.kill('SIGTERM');
  await gone;
}

await seedDemoRepos(c, { namespace: DRILL_NAMESPACE, reset: true });
const env = await deployDemoEnv(c);
await withSim(c, async (simBase) => {
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-logs-'));
  const span = {
    from: new Date(errorAt.getTime() - 10 * MIN).toISOString(),
    to: new Date(errorAt.getTime() + 10 * MIN).toISOString(),
  };
  const search = (query: string) => ({ tool: 'search_logs', args: { query, ...span } });
  const ai = await startDrillAi(c, {
    bugs,
    model: useModel,
    dir: scratch,
    play: {
      before: (x) =>
        x.id === seen.id ? [search(WORDS), search('TypeError')] : [search('/api/approvals')],
    },
  });
  const h = await startHarness(c, {
    leaseSeconds: 30,
    integrations: true,
    tasks: { llmProxySocket: ai.llmProxySocket },
  });
  const ws = `/v1/workspaces/${h.team.ws}`;
  const as = (userId: string) => {
    const ask = async (method: string, p: string, body?: unknown) => {
      // 每次现签：真实模型修一张单比凭据的有效期长
      const authorization = `Bearer ${signAccessToken(accountSettings(c), userId)}`;
      const res = await fetch(`${h.server}${p}`, {
        method,
        headers: { authorization, ...(body ? { 'content-type': 'application/json' } : {}) },
        body: body ? JSON.stringify(body) : undefined,
      });
      return { status: res.status, text: await res.text() };
    };
    return {
      ask,
      call: async <T = Record<string, unknown>>(method: string, p: string, body?: unknown) => {
        const { status, text } = await ask(method, p, body);
        if (status >= 300) throw new Error(`${method} ${p} → ${status} ${text}`);
        return JSON.parse(text || '{}') as T;
      },
    };
  };
  const boss = as(h.team.user);
  const ok: string[] = [];
  const done = (what: string) => {
    ok.push(what);
    console.log(`  ✓ ${what}`);
  };
  /** 提一张单，等 AI 修完进待审核 */
  const fixed = async (bug: typeof seen, project: string, more: string) => {
    const said = bugSaid(bug, project);
    const { id } = await boss.call<RequestView>('POST', `${ws}/requests`, {
      ...said,
      text: `${more}\n${said.text}`,
    });
    // 项目里已经有别的单时，先比是不是同一个问题，过一会儿才建单
    const ticket = await waitFor(
      `「${bug.title}」建成单`,
      async () => (await boss.call<RequestView>('GET', `${ws}/requests/${id}`)).ticket,
      2 * MIN,
    );
    const t0 = Date.now();
    console.log(`\n▶ 提单 ${ticket.no}：${bug.title}`);
    const d = await waitFor(
      `${ticket.no} 进入待我审核或需要协助`,
      async () => {
        const x = await boss.call<TicketDetail>('GET', `${ws}/tickets/${ticket.id}`);
        return ['in_review', 'needs_help'].includes(x.status) ? x : null;
      },
      20 * MIN,
    );
    must(d.status === 'in_review', `${ticket.no} 没修成：${d.rounds[0]?.reason}`);
    const lookups = await boss.call<LogLookupList>('GET', `${ws}/tickets/${ticket.id}/log-lookups`);
    console.log(`  ${sec(Date.now() - t0)} 后进入待我审核`);
    for (const x of lookups.items)
      console.log(
        `  · 搜「${x.query}」${stamp(new Date(x.time_from!))}～${stamp(new Date(x.time_to!))} → ${x.outcome} ${x.found} 条（${x.source_name}）`,
      );
    if (useModel) {
      const used = await h.asOwner((tx) =>
        tx.execute<Record<string, unknown>>(sql`
          select k.name as step, model, requests, failed, input::float8 as input,
                 output::float8 as output, cache_read::float8 as cache_read
            from (values ('写验收测试', 'acceptance'), ('改代码', 'code')) k(name, kind),
                 app_ai_step_usage(${ticket.id}::uuid, k.kind, ${new Date(t0 - MIN).toISOString()}::timestamptz)`),
      );
      for (const u of used.rows) console.log(`  用量 ${JSON.stringify(u)}`);
      console.log(`  根因：${d.rounds[0]?.delivery?.root_cause}`);
    }
    return { ...ticket, lookups: lookups.items };
  };

  let logRunner: ChildProcess | null = null;
  try {
    console.log(`· AI 步：${ai.label}`);
    const { project } = await setupDemoProject({
      call: boss.call,
      ws,
      simBase,
      botToken: await botToken(simBase),
      testEnvUrl: env.url,
      namespace: DRILL_NAMESPACE,
    });
    const base = `${ws}/projects/${project}`;

    // 放着日志的那台：自己的身份和配置目录
    const logHost = path.join(scratch, 'log-host');
    fs.mkdirSync(logHost);
    logRunner = h.startExecutor({
      CC_RUNNER_DIR: logHost,
      // 日志由这个进程写，两边要在同一个时区
      TZ: process.env.TZ,
      CC_RUNNER_ENROLL_TOKEN: await h.enrollToken('放日志的电脑'),
    });
    const folder = path.join(scratch, 'app logs');
    fs.mkdirSync(folder);
    fs.writeFileSync(path.join(folder, 'app.log'), `${LOG}\n`);
    const runnerIn = async () =>
      (await boss.call<LogSourceList>('GET', `${base}/log-sources`)).runners.find(
        (r) => r.name === '放日志的电脑',
      );
    const there = await waitFor(
      '放日志的那台连上',
      async () => {
        const r = await runnerIn();
        return r?.online && r.log_command ? r : null;
      },
      MIN,
    );
    const location = {
      kind: 'files',
      runner_id: there.id,
      paths: [path.join(fs.realpathSync(folder), '*.log')],
      module_id: null,
      remote_source: null,
    };
    const check = () =>
      boss.call<LogCheck>('POST', `${base}/log-sources/check`, { location, timezone: null });

    console.log('\n▶ 放行、加一份');
    const before = await check();
    must(
      before.paths[0]?.problem?.code === 'log_source.path_not_allowed' && !before.checked,
      `没放行时就读到了：${JSON.stringify(before)}`,
    );
    done('没放行的文件夹读不到');
    // 照网页上给的那一句跑，后面补上文件夹
    const said = execSync(`${there.log_command} '${folder}'`, { encoding: 'utf8' });
    console.log(`    ${said.trim()}`);
    const tried = await check();
    must(tried.ok && tried.timed && tried.checked, `放行后读不到：${JSON.stringify(tried)}`);
    await waitFor(
      '网页上看到放行的文件夹',
      async () => (await runnerIn())?.log_roots?.includes(fs.realpathSync(folder)),
      MIN,
    );
    done('照网页给的命令放行后，不用重启就读得到、认得出时间');
    const environments = await boss.call<{ items: { id: string; env_code: string }[] }>(
      'GET',
      `${base}/environments`,
    );
    const added = await boss.call<LogSourceList>('POST', `${base}/log-sources`, {
      name: '审批接口',
      environment_id: environments.items.find((e) => e.env_code === 'test')!.id,
      location,
      timezone: null,
      checked: tried.checked,
    });
    const source = added.items[0]!;
    must(!source.enabled, '加好就是开着的');
    await boss.call('PUT', `${base}/log-settings`, {
      rev: added.rev,
      ...added.settings,
      enabled: { [source.id]: true },
    });
    done('加好时是关着的，打开以后 AI 才能查');

    h.startExecutor({ CC_RUNNER_ENROLL_TOKEN: await h.enrollToken('修单的电脑') });

    if (useModel) {
      /** 查到的那条在不在它挑的时间段里、报错的那次有没有查出来 */
      const judge = (what: string, x: Awaited<ReturnType<typeof fixed>>, at: Date) => {
        const covering = x.lookups.filter(
          (l) => Date.parse(l.time_from!) <= at.getTime() && at.getTime() <= Date.parse(l.time_to!),
        );
        const covers = covering.length > 0;
        const hit = covering.some(
          (l) => l.outcome === 'found' && l.first_at && Date.parse(l.first_at) <= at.getTime(),
        );
        ok.push(
          `${what} ${x.no}：查了 ${x.lookups.length} 次，时间${covers ? '挑对' : '没挑对'}，报错${hit ? '查到' : '没查到'}，修好进待审核`,
        );
      };
      /** 一张没修成也接着看下一张 */
      const attempt = async (what: string, bug: typeof seen, run: () => Promise<void>) => {
        if (only.length && !only.includes(bug.id)) return;
        try {
          await run();
        } catch (e) {
          process.exitCode = 1;
          ok.push(`${what}：没走完，${(e as Error).message}`);
        }
      };
      await attempt('写了几点的', seen, async () =>
        judge(
          '写了几点的',
          await fixed(seen, project, `今天 ${saidAt(errorAt).slice(11, 16)} 点开链接出的错。`),
          errorAt,
        ),
      );
      await attempt('说个大概的', vague, async () =>
        judge('说个大概的', await fixed(vague, project, '昨天下午三点多碰到的。'), vagueAt),
      );
      await stop(logRunner);
      await waitFor('放日志的那台显示没连上', async () => !(await runnerIn())?.online, 3 * MIN);
      await attempt('日志那台停了的', unseen, async () => {
        const x = await fixed(unseen, project, '今天刚发现的。');
        ok.push(
          `日志那台停了的 ${x.no}：查了 ${x.lookups.length} 次（${x.lookups.map((l) => l.outcome).join('、') || '没查'}），修好进待审核`,
        );
      });
      console.log(`\n${ok.map((x) => `· ${x}`).join('\n')}`);
      return;
    }

    // 查得到的那张
    const a = await fixed(seen, project, `今天 ${saidAt(errorAt).slice(11, 16)} 点开链接出的错。`);
    const hit = a.lookups.find((x) => x.outcome === 'found');
    must(hit?.found === 1, `应该只查到那段时间的 1 条：${JSON.stringify(a.lookups)}`);
    must(
      a.lookups.some((x) => x.outcome === 'none' && x.query === 'TypeError'),
      '没找到的那次没记对',
    );
    must(
      hit.first_at && Date.parse(hit.first_at) === errorAt.getTime(),
      `时间认错了：${hit.first_at}`,
    );
    done(`${a.no} 按提单人说的时间查到 1 条报错，前一天的不算，照常修好`);

    // 原文谁看得到
    const raw = await boss.call<LogLookupEntries>('GET', `${ws}/log-lookups/${hit.id}/entries`);
    const text = raw.items.map((x) => x.text).join('\n');
    must(text.includes(CAUSE) && text.includes('approvals.ts:42'), `原文不全：${text}`);
    must(!text.includes(PHONE) && text.includes('138****5678'), `手机号没打码：${text}`);
    done('管理员看得到原文，手机号打了码');
    const people = await boss.call<{ items: { user_id: string; email: string }[] }>(
      'GET',
      `${ws}/members`,
    );
    const lisi = people.items.find((x) => x.email === 'lisi@demo.local')!.user_id;
    const member = as(lisi);
    const outside = await Promise.all(
      [`${ws}/tickets/${a.id}/log-lookups`, `${ws}/log-lookups/${hit.id}/entries`].map((p) =>
        member.ask('GET', p),
      ),
    );
    must(
      outside.every((x) => x.status === 404),
      `不在项目里的人得到 ${outside.map((x) => x.status).join('、')}`,
    );
    // 加进项目，普通成员的角色（和演示团队的种子一样）
    await h.asOwner(async (tx, ctx) => {
      const [role] = await tx
        .select()
        .from(schema.roles)
        .where(and(eq(schema.roles.key, 'member'), isNull(schema.roles.deletedAt)));
      await insertRow(tx, ctx, schema.roleBindings, {
        userId: lisi,
        roleId: role!.id,
        scopeType: 'project',
        scopeId: project,
      });
    });
    const his = await member.call<LogLookupList>('GET', `${ws}/tickets/${a.id}/log-lookups`);
    const same = his.items.find((x: LogLookup) => x.id === hit.id);
    must(same && !same.can_see_raw, '普通成员应该看得到查过什么、看不到原文');
    const refused = await member.ask('GET', `${ws}/log-lookups/${hit.id}/entries`);
    must(
      refused.status === 403 && refused.text.includes('log_lookup.raw_hidden'),
      `普通成员拿原文得到 ${refused.status}`,
    );
    const seenByHim = await member.ask('GET', `${ws}/tickets/${a.id}`);
    must(
      seenByHim.status === 200 && !seenByHim.text.includes(CAUSE),
      `普通成员的工单接口里有日志原文（${seenByHim.status}）`,
    );
    done('项目外的人什么都看不到；普通成员看得到查过什么，看不到原文，工单接口里也没有');

    // 停掉放日志的那台
    await stop(logRunner);
    await waitFor('放日志的那台显示没连上', async () => !(await runnerIn())?.online, 3 * MIN);
    const b = await fixed(unseen, project, '今天刚发现的。');
    must(
      b.lookups.length === 1 && b.lookups[0]!.outcome === 'offline',
      `没连上的没记对：${JSON.stringify(b.lookups)}`,
    );
    done(`那台停了以后，${b.no} 记「没连上」，没写成没找到，也没停下来，照常修好`);

    console.log(`\n${ok.map((x) => `✓ ${x}`).join('\n')}`);
    if (keep) {
      console.log(
        `\n留着给两端看：服务端 ${h.server}（zhangsan@demo.local 是管理员，lisi@demo.local 是普通成员）。看完按 Ctrl+C`,
      );
      await new Promise<void>((r) => {
        process.once('SIGINT', r);
        process.once('SIGTERM', r);
      });
    }
  } catch (e) {
    console.error(`\n✗ ${(e as Error).stack}`, (e as Error).cause ?? '');
    process.exitCode = 1;
  } finally {
    await stop(logRunner);
    await h.close();
    await ai.close();
    fs.rmSync(scratch, { recursive: true, force: true });
  }
});
