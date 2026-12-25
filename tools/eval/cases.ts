// pnpm eval:cases —— 评测用例手动批量回放（docs/06 §8 第 6 项，P10e；AC6-7b2 起按工单走）：从一个空间冻结的
// 评测用例里选一批，每例在评测自己的服务端（演练库）建一张单重跑，像 Bot 第一次看到这张单（只给原单，不带打回
// 意见、答复、补充说明），AI 步由任务会话做，等到「待我审核」或「需要协助」再出报告。每批的成绩按配置（模型、
// Skill 版本）记进源空间的评测批次（M2f-1），用 pnpm eval:compare 对比；按成绩选路由是 M2f-2。
//
//   pnpm eval:cases --space <空间> --list                     只列用例
//   pnpm eval:cases --space <空间> [id 前缀…] [--project 名] [--label approved|rejected] [--limit N]
//                   [--drill | --model 模型] [--skills frozen|current] [--lessons on|off] [--name 配置名]
//                   [--yes] [--as 邮箱]
//
// 每例一个临时项目：相关仓的基线提交推到模拟 GitLab 本例专用的命名空间（eval-c<用例>/<仓名>，仓名照旧，
// 依赖按目录名找得到），主分支停在基线，仓库设置照当时那一轮；当时的测试环境连得上就配上。工作流、门禁和模型
// 用评测空间自己的，模型用 .env 里的或 --model 换的；Skill 用当时那一轮的（--skills frozen）或项目现在的（current），正文从源空间读出来，在临时
// 项目里建成项目自己的规则。全队记住的照样带（--lessons on）：开轮带上当时那几条，其余的开轮以后抄进来，要查才有；
// off 时一条都不带、也查不了，用来比一比带和不带（06 §16.20.1 第 16b 条）。不碰原单、轮次、用例；收尾删掉本次建的仓，演练库下次重建。
// 读用例走空间自己的事务（RLS 生效），只为找到空间和身份才用迁移账号查一次编号，和其他演练一样。
// 真实模型要花钱：不带 --yes 只打印将跑几例和估算用量后退出；跑之前先问用户。--drill 接演练假模型（不调模型）：
// 照人工最终改动打补丁，有冻结的复现测试就拿它交盲写的验收检查，用来走通整条回放。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  WORK,
  installRoundDeps,
  sh,
  workspaceCaches,
  type Sandbox,
} from '@cloudcraft/bot-executor';
import { databaseUrls, loadConfig } from '@cloudcraft/config';
import type { DeliveryCard, NodeSkills } from '@cloudcraft/core-protocol';
import {
  accountSettings,
  createDb,
  currentSkillsOf,
  finishEvalRun,
  readEvalCases,
  recordEvalResult,
  replayLessons,
  replayOf,
  signAccessToken,
  startEvalRun,
  withWorkspaceTx,
  type FrozenCase,
  type ReplayLesson,
} from '@cloudcraft/server';
import { git, saidOf, withSim } from '../fixtures/lib.ts';
import { botToken } from '../fixtures/seed.ts';
import { simGitlab } from '../runner/demo-project.ts';
import { NO_PAGE, startDrillAi, type DrillSubject } from '../runner/drill-model.ts';
import { drillSandbox, fail, sec, startHarness, waitFor } from '../runner/harness.ts';
import {
  PLATFORM_PASSED,
  SKIPPED,
  STAGE_TEXT,
  carried,
  estimate,
  lessonSettings,
  overlap,
  parseCaseArgs,
  runName,
  tally,
  type CaseStage,
} from './cases-lib.ts';
import {
  addUsage,
  costOf,
  inputOf,
  k,
  pct,
  pricing,
  spaceOf,
  usageText,
  usd,
  type Usage,
} from './common.ts';

const EVAL_NAMESPACE = 'eval';
/** a ticket that has not reached review or help by then is stopped */
const TICKET_TIMEOUT_MS = 40 * 60_000;
type Json = Record<string, unknown>;

let args: ReturnType<typeof parseCaseArgs>;
try {
  args = parseCaseArgs(process.argv.slice(2));
} catch (e) {
  fail((e as Error).message);
}
const c = loadConfig();
if (!args!.space) fail('要指定空间：--space <空间名或标识>');
const a = args!;
const api = c.CC_LLM_API ?? 'openai-responses';
const price = a.drill ? null : pricing(c);
const short8 = (id: string) => id.slice(0, 8);
/** the executor's sandbox for the hidden tests (see sandbox()); declared before the run awaits */
let opened: Promise<Sandbox> | null = null;

const who = await spaceOf(c, a.space!, a.as);
const db = createDb(databaseUrls(c).app, { max: 4 });
/** the workspace's own transaction (RLS applies) */
const inSpace = <T>(fn: Parameters<typeof withWorkspaceTx<T>>[2]) =>
  withWorkspaceTx(db, { userId: who.user, workspaceId: who.ws }, fn);
const cases = await inSpace((tx) =>
  readEvalCases(tx, {
    ...(a.ids.length ? { ids: a.ids } : {}),
    ...(a.project ? { project: a.project } : {}),
    ...(a.label ? { label: a.label } : {}),
    limit: a.ids.length ? 200 : a.limit,
  }),
);
// the task sessions' model: --model, or the one .env gives (the fake one with --drill)
const model = a.drill ? 'drill' : (a.model ?? c.CC_LLM_MODEL ?? null);

if (a.list || !cases.length) {
  if (!cases.length) console.log('没有符合条件的评测用例');
  for (const x of cases)
    console.log(
      [
        short8(x.id),
        x.ticket.external_key ?? short8(x.ticket_id),
        `第 ${x.round_no} 轮`,
        x.label === 'approved' ? '通过' : `打回（${x.reject_cause}）`,
        x.repos.map((r) => r.repo).join('+'),
        x.risk_level ?? '—',
        x.model ?? '—',
        // local time, like everything else the person sees
        new Date(x.frozen_at).toLocaleString('sv-SE').slice(0, 16),
        x.ticket.title?.slice(0, 40) ?? '（冻结时没留原单）',
      ].join('  '),
    );
  await db.close();
  process.exit(0);
}

console.log(
  `· 选中 ${cases.length} 例（空间 ${a.space}）：${cases.map((x) => short8(x.id)).join('、')}`,
);
if (!a.drill) {
  if (!c.CC_LLM_BASE_URL || !c.CC_LLM_MODEL || !c.CC_LLM_API_KEY)
    fail('~/.cloudcraft-dev/.env 里的模型接入还没填（填好后先跑 pnpm llm:check）');
  const est = estimate(cases.length, price);
  console.log(
    `· 按 S3 实测估算：${usageText(est.usage)}${est.cost === null ? '（没配单价，没算钱）' : `，约 ${usd(est.cost)}`}`,
  );
  if (!a.yes) {
    console.log('· 真实模型要花钱，确认后加 --yes 再跑；只想走通流程用 --drill');
    await db.close();
    process.exit(0);
  }
}

// Skills of each project as they are now (--skills current), by project id
const skillsNow = new Map<string, Record<string, NodeSkills>>();
if (a.skills === 'current')
  for (const p of new Set(cases.map((x) => x.project_id)))
    skillsNow.set(p, await inSpace((tx, ctx) => currentSkillsOf(tx, ctx, p)));
const config = {
  // the AI step is a task session (AC6-7b2); the executor's engines are gone
  engine: a.drill ? 'drill' : 'task',
  model,
  api: a.drill ? null : api,
  thinking: null,
  skills: a.skills,
  lessons: a.lessons,
};
const runId = await inSpace((tx, ctx) =>
  startEvalRun(tx, ctx, {
    name: runName(a, model),
    config,
    selection: {
      ids: a.ids,
      project: a.project,
      label: a.label,
      limit: a.limit,
      cases: cases.map((x) => x.id),
    },
  }),
);
console.log(`· 评测批次 ${short8(runId)}「${runName(a, model)}」`);

interface CaseResult {
  c: FrozenCase;
  no: string | null;
  stage: CaseStage;
  reason: string | null;
  ms: number;
  usage: Usage | null;
  /** 检查没过几次、查了几次；没开过轮的是 null */
  looked: { rejections: number; recalls: number } | null;
  bot_files: string[];
  human_files: string[];
  notes: string[];
}

let stopping = false;
process.on('SIGINT', () => {
  if (stopping) process.exit(130);
  stopping = true;
  console.log('\n· 收到 Ctrl-C：停在这一例，汇总已跑完的并清理（再按一次直接退出）');
});

await withSim(c, async (simBase) => {
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-eval-cases-'));
  // what the fake model plays: the case running now, put in before its ticket is made
  const subjects: DrillSubject[] = [];
  // --model: only the replay's model proxy asks another model upstream; the server and .env stay
  const ai = await startDrillAi(
    { ...c, ...(a.model ? { CC_LLM_MODEL: a.model } : {}) },
    { bugs: [], subjects, model: !a.drill, dir: scratch },
  );
  let h: Awaited<ReturnType<typeof startHarness>> | null = null;
  let token = '';
  let ws = '';
  const call = async (method: string, p: string, body?: unknown) => {
    const res = await fetch(`${h!.server}${p}`, {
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
  const started = new Date();
  const results: CaseResult[] = [];
  const made: string[] = [];
  const maintainer = await maintainerToken(simBase);
  const gitToken = await botToken(simBase);
  try {
    console.log(`· AI 步：${ai.label}`);
    for (const x of cases) {
      if (stopping) break;
      console.log(`\n▶ ${short8(x.id)} ${x.ticket.external_key ?? ''} ${x.ticket.title}`);
      // a whole server of its own for each case, on a drill database made afresh: the ticket of the
      // case before still holds its repositories (they cannot leave the workspace), and a repository
      // joins the project of a same-named one it links with
      await h?.close();
      h = await startHarness(
        { ...c, ...lessonSettings(a.lessons) },
        { leaseSeconds: 30, integrations: true, tasks: { llmProxySocket: ai.llmProxySocket } },
      );
      token = signAccessToken(accountSettings(c), h.team.user);
      ws = `/v1/workspaces/${h.team.ws}`;
      const conn = await simGitlab(call, ws, simBase, gitToken);
      h.startExecutor({ CC_RUNNER_ENROLL_TOKEN: await h.enrollToken('eval-cases') });
      const reset = await fetch(`${simBase}/__sim/envs/test/data/reset`, { method: 'POST' });
      if (!reset.ok) throw new Error(`测试环境数据没能复原（${reset.status}）`);
      const r = await replayCase(x, path.join(scratch, short8(x.id)), conn.id as string);
      results.push(r);
      await inSpace((tx, ctx) =>
        recordEvalResult(tx, ctx, runId, {
          case_id: x.id,
          stage: r.stage,
          reason: r.reason,
          ms: r.ms,
          usage: r.usage,
          cost_usd: r.usage ? costOf(r.usage, price) : null,
          rejections: r.looked?.rejections ?? null,
          recalls: r.looked?.recalls ?? null,
          bot_files: r.bot_files,
          notes: r.notes,
        }),
      );
      console.log(line(r));
    }
  } catch (e) {
    // a failed fetch says only "fetch failed": where, and why (refused, reset), is in the stack and the cause
    console.error(`\n✗ ${(e as Error).stack}`, (e as Error).cause ?? '');
    process.exitCode = 1;
  } finally {
    await inSpace((tx, ctx) =>
      finishEvalRun(tx, ctx, runId, process.exitCode ? 'failed' : stopping ? 'stopped' : 'done'),
    ).catch((e: unknown) => console.error(`· 批次状态没写上：${(e as Error).message}`));
    if (results.length) {
      summary(results);
      const out = path.join(
        c.CC_DATA_DIR,
        'eval',
        `cases-${started.toISOString().replace(/[:.]/g, '-')}.json`,
      );
      fs.mkdirSync(path.dirname(out), { recursive: true });
      fs.writeFileSync(out, JSON.stringify(report(started, results), null, 2));
      console.log(`\n· 结果另存在 ${out}`);
      console.log(
        `· 成绩记在评测批次 ${short8(runId)}，对比：pnpm eval:compare --space ${a.space} ${short8(runId)} <另一批>`,
      );
    }
    await h?.close();
    await ai.close();
    await db.close();
    for (const full of made)
      await fetch(`${simBase}/__sim/gitlab/projects?path=${encodeURIComponent(full)}`, {
        method: 'DELETE',
      }).catch(() => undefined);
    fs.rmSync(scratch, { recursive: true, force: true });
  }

  /** 一例：复原基线 → 临时项目 → 建单走到审核或需要协助 → 复核 */
  async function replayCase(x: FrozenCase, dir: string, connectorId: string): Promise<CaseResult> {
    const t0 = Date.now();
    const res: CaseResult = {
      c: x,
      no: null,
      stage: 'timeout',
      reason: null,
      ms: 0,
      usage: null,
      looked: null,
      bot_files: [],
      human_files: x.repos.flatMap((r) => r.files.map((f) => `${r.repo}/${f}`)),
      notes: [],
    };
    const done = (stage: CaseStage, reason: string | null = null) => {
      res.stage = stage;
      res.reason = reason;
      res.ms = Date.now() - t0;
      return res;
    };
    if (!x.plan) return done('no_plan');
    if (!x.ticket.title) return done('no_plan', '冻结时没留原单');
    const rp = replayOf(x);
    const ns = `${EVAL_NAMESPACE}-c${short8(x.id)}`;
    fs.mkdirSync(dir, { recursive: true });
    try {
      // ---- 原仓的基线（和人工最终提交）推到本例专用的仓；原仓只读 ----
      const orig = new Map<string, string>();
      const evalRepo = new Map<string, string>();
      const patches: [string, string][] = [];
      for (const spec of rp.repos) {
        const bare = path.join(dir, 'orig', `${spec.name}.git`);
        const cloned = await git(dir, ['clone', '-q', '--bare', spec.clone_url, bare], {
          token: gitToken,
          allowFail: true,
        });
        if (!cloned.ok)
          return done('no_base', `${spec.name} 取不到：${cloned.out.trim().slice(0, 160)}`);
        orig.set(spec.name, bare);
        const facts = x.repos.find((r) => r.repo === spec.name);
        let base = facts?.base_sha;
        if (!base) {
          // 这一轮没改的仓：没有冻结基线，用它现在的主分支
          base = (await git(bare, ['rev-parse', spec.ref])).out.trim();
          res.notes.push(`${spec.name} 这一轮没改，用它现在的 ${spec.ref}`);
        }
        const has = await git(bare, ['cat-file', '-e', `${base}^{commit}`], { allowFail: true });
        if (!has.ok) return done('no_base', `${spec.name} 的基线 ${base.slice(0, 8)} 不在了`);
        if (facts && a.drill) {
          const d = await git(bare, ['diff', '--binary', facts.base_sha, facts.head_sha], {
            allowFail: true,
          });
          if (!d.ok)
            return done(
              'no_base',
              `${spec.name} 的人工最终提交 ${facts.head_sha.slice(0, 8)} 不在了`,
            );
          if (d.out.trim()) patches.push([spec.name, d.out]);
        }
        const full = `${ns}/${spec.name}`;
        await fetch(`${simBase}/__sim/gitlab/projects?path=${encodeURIComponent(full)}`, {
          method: 'DELETE',
        });
        const created = await fetch(`${simBase}/__sim/gitlab/projects`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ path_with_namespace: full, default_branch: 'main' }),
        });
        if (!created.ok) throw new Error(`建回放仓 ${full} 失败：${created.status}`);
        made.push(full);
        await git(bare, ['push', '-q', `${simBase}/${full}.git`, `${base}:refs/heads/main`], {
          token: maintainer,
        });
        evalRepo.set(spec.name, `${simBase}/${full}.git`);
      }

      // ---- 临时项目：接本例的仓，设置照当时那一轮 ----
      const project = await attach(connectorId, ns, rp.repos);
      if (rp.env_url && (await reachable(rp.env_url)))
        await call('POST', `${ws}/projects/${project}/environments`, {
          env_code: 'test',
          name: '测试环境',
          env_tier: 'test_gate',
          entry_url: rp.env_url,
        });
      else if (rp.env_url) res.notes.push(`测试环境 ${rp.env_url} 连不上，没配`);
      const skills = a.skills === 'current' ? (skillsNow.get(x.project_id) ?? {}) : rp.skills;
      res.notes.push(...(await copySkills(project, skills)));
      const lessons = carried(a.lessons, await inSpace((tx) => replayLessons(tx, x, a.skills)));
      const which = a.skills === 'current' ? '项目现在的' : '当时那一轮的';
      res.notes.push(...(await copyLessons(project, lessons.start, `开轮带上记住的（${which}）`)));

      if (a.drill) {
        subjects.length = 0;
        subjects.push({
          id: short8(x.id),
          title: rp.ticket.title,
          acceptance: await acceptanceOf(x, orig),
          patches,
          texts: {
            root_cause: '演练：照人工最终改动',
            summary: `演练：打上人工最终改动（${patches.map(([r]) => r).join('、') || '没有改动'}）`,
            verification: '演练：由平台回放判定',
          },
          repro_tests: x.repro.tests,
          page: { no_browser_repro: NO_PAGE },
        });
      }

      // ---- 照原单建单，走到待我审核或需要协助 ----
      const ticket = (await call('POST', `${ws}/requests`, saidOf(rp.ticket, project)))
        .ticket as Json;
      res.no = ticket.no as string;
      let detail: Json | null = null;
      try {
        if (lessons.more.length) {
          // 开轮时已经挑好了，这时抄进来的只有查才找得到
          await waitFor(
            '开第 1 轮',
            async () =>
              ((await call('GET', `${ws}/tickets/${ticket.id}`)).rounds as Json[]).length > 0,
            60_000,
          );
          res.notes.push(...(await copyLessons(project, lessons.more, '要查才有的')));
        }
        detail = await waitFor(
          '进入待我审核或需要协助',
          async () => {
            if (stopping) throw new Error('interrupted');
            const d = await call('GET', `${ws}/tickets/${ticket.id}`);
            return d.status === 'in_review' || d.status === 'needs_help' ? d : null;
          },
          TICKET_TIMEOUT_MS,
        );
      } catch (e) {
        res.reason = (e as Error).message;
      }
      const runs = await h!.roundRunsOf(ticket.id as string);
      const aiRuns = runs.filter((r) => (r.structuredOutput as Json | null)?.usage);
      if (aiRuns.length)
        res.usage = addUsage(aiRuns.map((r) => (r.structuredOutput as { usage: Usage }).usage));
      res.looked = await h!.roundLookupsOf(ticket.id as string);
      if (!detail) {
        // stop it: its task and computer give way to the next case
        await call('POST', `${ws}/tickets/${ticket.id}/stop`).catch(() => {});
        return done(res.reason === 'interrupted' ? 'interrupted' : 'timeout', res.reason);
      }
      const round = (detail.rounds as Json[])[0]!;
      if (detail.status === 'needs_help') {
        const failed = runs.find((r) => r.status === 'failed');
        const stage =
          failed?.nodeKey === 'prepare'
            ? 'prepare'
            : failed?.nodeKey === 'verify'
              ? 'verify'
              : 'fix';
        return done(stage, String(round.reason ?? failed?.errorRaw ?? '').slice(0, 300) || null);
      }
      const card = round.delivery as DeliveryCard;
      res.bot_files = card.repos.flatMap((r) => r.files.map((f) => `${r.repo}/${f}`));
      const failedChecks = card.checks.filter((y) => !y.ok);
      if (failedChecks.length)
        return done('verify', `没过：${failedChecks.map((y) => y.key).join('、')}`);

      // ---- 复核：只有通过的用例拿冻结的复现测试当复核测试（Bot 看不到） ----
      if (x.label !== 'approved' || !hasTests(x)) return done('unchecked');
      const pushed = card.repos.map((r) => ({ repo: r.repo, branch: r.branch }));
      return await hiddenCheck(x, dir, orig, evalRepo, pushed, done);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }

  /** This case's repositories into a project of their own, with the settings the round ran with. */
  async function attach(
    connectorId: string,
    ns: string,
    specs: ReturnType<typeof replayOf>['repos'],
  ) {
    const remote = (
      (await call('GET', `${ws}/connectors/${connectorId}/remote-repos?q=${ns}`)).items as Json[]
    ).filter((r) => String(r.path).startsWith(`${ns}/`));
    const attached = (
      (await call('POST', `${ws}/repos/batch-attach`, {
        connector_id: connectorId,
        remote_ids: remote.map((r) => r.remote_id),
      })) as { items: Json[] }
    ).items;
    let project: string | null = null;
    for (const spec of specs) {
      const row = attached.find((r) => String(r.path) === `${ns}/${spec.name}`);
      if (!row) throw new Error(`回放仓 ${ns}/${spec.name} 没接上`);
      const set = await call('PATCH', `${ws}/repos/${row.id}`, {
        access_mode: 'read_write',
        ...(project ? { project_id: project } : {}),
        settings: spec.settings,
      });
      project ??= set.project_id as string;
    }
    return project ?? fail('这一例没有仓库');
  }

  /**
   * The case's Skills as rules of the replay's project: what was loaded stays loaded, the catalog stays
   * on demand. Where they hung (workspace, project, a step) and how they mounted is not kept: every AI
   * step of the replay gets them all. Returns notes for the report.
   */
  async function copySkills(project: string, byNode: Record<string, NodeSkills>) {
    const notes: string[] = [];
    const seen = new Set<string>();
    if (Object.keys(byNode).length > 1)
      notes.push(
        `当时 ${Object.keys(byNode).length} 个 AI 步各有 Skill，回放里合在一起给每个 AI 步`,
      );
    for (const s of Object.values(byNode)) {
      const all = [
        ...s.rules.map((r) => ({
          name: r.name,
          body: r.body,
          mode: 'always_on',
          summary: undefined,
        })),
        ...s.catalog.map((r) => ({
          name: r.name,
          body: r.body,
          mode: 'on_demand',
          summary: r.summary,
        })),
      ];
      for (const sk of all) {
        if (seen.has(sk.name)) continue;
        seen.add(sk.name);
        await call('POST', `${ws}/skills`, {
          name: sk.name.slice(0, 40),
          project_id: project,
          load_mode: sk.mode,
          body: sk.body,
          ...(sk.summary ? { summary: sk.summary } : {}),
        }).catch((e: unknown) =>
          notes.push(`Skill「${sk.name}」没建上：${(e as Error).message.slice(0, 120)}`),
        );
      }
    }
    if (seen.size)
      notes.push(
        `Skill（${a.skills === 'current' ? '项目现在的' : '当时那一轮的'}）${seen.size} 条`,
      );
    return notes;
  }

  /** What the team had written down goes to the replay's own project, the same way the Skills do. */
  async function copyLessons(project: string, lessons: ReplayLesson[], what: string) {
    const notes: string[] = [];
    let n = 0;
    for (const { text, scope } of lessons)
      await call('POST', `${ws}/lessons`, {
        text,
        project_id: scope === 'team' ? null : project,
        replaces_id: null,
      })
        .then(() => n++)
        .catch((e: unknown) =>
          notes.push(`记住的「${text.slice(0, 20)}」没写上：${(e as Error).message.slice(0, 120)}`),
        );
    if (n) notes.push(`${what} ${n} 条`);
    return notes;
  }

  /** --drill: the blind task hands in the first test of the case it can take */
  async function acceptanceOf(x: FrozenCase, orig: Map<string, string>) {
    const t = (await frozenTests(x, orig))[0];
    if (!t) return null;
    const named = /describe\(\s*['"`]([^'"`]+)['"`]/.exec(t.content)?.[1];
    return {
      repo: t.repo,
      path: t.file,
      content: t.content,
      expected_failure: named ?? path.basename(t.file),
    };
  }

  /**
   * The case's tests a replay checks with, as the round had them: its repro tests in the person's
   * final commit, and its acceptance check on the blind task's commits (not always delivered with the
   * fix). One path once; those it cannot take from the source repo are left out.
   */
  async function frozenTests(x: FrozenCase, orig: Map<string, string>) {
    const wanted: { t: string; at: (repo: string) => string | undefined }[] = [
      ...x.repro.tests.map((t) => ({
        t,
        at: (repo: string) => x.repos.find((r) => r.repo === repo)?.head_sha,
      })),
      ...(x.repro.acceptance?.tests ?? []).map((t) => ({
        t,
        at: (repo: string) => x.repro.acceptance!.heads[repo],
      })),
    ];
    const out: { repo: string; file: string; content: string }[] = [];
    for (const { t, at } of wanted) {
      const [repo, ...rest] = t.split('/');
      const file = rest.join('/');
      const commit = at(repo!);
      if (!commit || !orig.has(repo!) || out.some((o) => o.repo === repo && o.file === file))
        continue;
      const shown = await git(orig.get(repo!)!, ['show', `${commit}:${file}`], { allowFail: true });
      if (shown.ok) out.push({ repo: repo!, file, content: shown.out });
    }
    return out;
  }

  /** 复核测试（冻结的复现测试和验收检查）：基线失败、Bot 分支通过才算修好 */
  async function hiddenCheck(
    x: FrozenCase,
    dir: string,
    orig: Map<string, string>,
    evalRepo: Map<string, string>,
    pushed: { repo: string; branch: string }[],
    done: (s: CaseStage, r?: string | null) => CaseResult,
  ) {
    const workDir = path.join(dir, 'check', 'work');
    fs.mkdirSync(workDir, { recursive: true });
    const names = [...evalRepo.keys()];
    for (const name of names) {
      await git(workDir, ['clone', '-q', evalRepo.get(name)!, name], { token: gitToken });
      const p = pushed.find((y) => y.repo === name);
      if (p) {
        await git(path.join(workDir, name), ['fetch', '-q', 'origin', p.branch], {
          token: gitToken,
        });
        await git(path.join(workDir, name), ['checkout', '-q', 'FETCH_HEAD']);
      }
    }
    // the tests sit outside the repos and are copied in after each checkout
    const byRepo = new Map<string, string[]>();
    for (const t of await frozenTests(x, orig)) {
      if (!x.plan!.repos?.find((s) => s.name === t.repo)?.test_command) continue;
      const to = path.join(workDir, '.hidden', t.repo, t.file);
      fs.mkdirSync(path.dirname(to), { recursive: true });
      fs.writeFileSync(to, t.content);
      byRepo.set(t.repo, [...(byRepo.get(t.repo) ?? []), t.file]);
    }
    if (!byRepo.size) return done('unchecked', '冻结的复现测试取不出来');
    const deps = await installRoundDeps({
      sandbox: await sandbox(),
      workDir,
      repos: names,
      cacheRoot: workspaceCaches(c.CC_DATA_DIR, h!.team.ws).deps,
      roundDir: path.join(dir, 'check'),
    });
    if (!deps.ok) return done('hidden', `复核装依赖失败：${deps.label}`);
    const copyIn = [...byRepo].map(
      ([repo]) => `cp -r "$${WORK.env}"/.hidden/${sh(repo)}/. "$${WORK.env}"/${sh(repo)}/`,
    );
    const test = (tag: string) =>
      [...byRepo].map(([repo, files]) => {
        const cmd = x.plan!.repos!.find((s) => s.name === repo)!.test_command!;
        return `(cd "$${WORK.env}"/${sh(repo)} && ${cmd} ${files.map(sh).join(' ')} >/dev/null 2>&1); echo "RESULT ${tag} $?"`;
      });
    const check = await (
      await sandbox()
    ).run({
      image: 'code',
      network: 'none',
      mounts: deps.mounts,
      script: [
        `git config --global --add safe.directory '*'`,
        ...copyIn,
        ...test('head'),
        ...pushed.map((p) => `cd "$${WORK.env}"/${sh(p.repo)} && git checkout -q -f origin/main`),
        ...copyIn,
        ...test('base'),
      ].join('\n'),
    });
    const codes = [...check.output.matchAll(/^RESULT (\S+) (\d+)$/gm)];
    const head = codes.filter((m) => m[1] === 'head').map((m) => Number(m[2]));
    const base = codes.filter((m) => m[1] === 'base').map((m) => Number(m[2]));
    if (!head.length || !base.length) return done('hidden', '复核测试没跑起来');
    const fixed = head.every((n) => n === 0) && base.some((n) => n !== 0);
    return fixed
      ? done('done')
      : done(
          'hidden',
          `复核测试：修前${base.some((n) => n !== 0) ? '失败' : '未失败'}，修后${head.every((n) => n === 0) ? '通过' : '未通过'}`,
        );
  }
});

/** frozen with tests a replay can be checked with (repro tests or an acceptance check) */
function hasTests(x: FrozenCase) {
  return x.repro.tests.length > 0 || Boolean(x.repro.acceptance?.tests.length);
}

/** the executor's sandbox, opened once (building the image when it runs on Docker) */
function sandbox() {
  return (opened ??= drillSandbox(c));
}

async function maintainerToken(base: string) {
  const users = (await (await fetch(`${base}/__sim/gitlab/users`)).json()) as {
    role: string;
    token: string;
  }[];
  return users.find((u) => u.role === 'maintainer')?.token ?? fail('模拟 GitLab 里没有维护者账号');
}

async function reachable(url: string) {
  return fetch(url, { signal: AbortSignal.timeout(3000) })
    .then(() => true)
    .catch(() => false);
}

function line(r: CaseResult) {
  const u = r.usage;
  const use = u ? `${usageText(u)}，${usd(costOf(u, price))}` : '没有用量';
  const mark =
    r.stage === 'done'
      ? '✓'
      : PLATFORM_PASSED.has(r.stage)
        ? '△'
        : SKIPPED.has(r.stage)
          ? '—'
          : '✗';
  const label = r.c.label === 'approved' ? '通过' : `打回 ${r.c.reject_cause}`;
  const ov = overlap(r.bot_files, r.human_files);
  return [
    `${mark} ${short8(r.c.id)} [${label}] ${sec(r.ms).padStart(7)}  ${use}`,
    `    ${STAGE_TEXT[r.stage]}${r.reason ? `：${r.reason}` : ''}`,
    ...(r.bot_files.length
      ? [
          `    改动文件与人工最终改动重合 ${ov.common} 个（Bot 多 ${ov.bot_only}，人工多 ${ov.human_only}）`,
        ]
      : []),
    ...(r.looked
      ? [`    检查没过 ${r.looked.rejections} 次，查了记住的 ${r.looked.recalls} 次`]
      : []),
    ...r.notes.map((n) => `    · ${n}`),
  ].join('\n');
}

function summary(rs: CaseResult[]) {
  const t = tally(
    rs.map((r) => ({
      label: r.c.label,
      stage: r.stage,
      reject_cause: r.c.reject_cause,
      has_tests: hasTests(r.c),
    })),
  );
  const v = t.approved.verified;
  const p = t.approved.platform_only;
  console.log(
    `\n通过的用例：修好 ${v.fixed} / ${v.of}（${pct(v.fixed, v.of)}，平台判定 + 复核测试）`,
  );
  console.log(`  没有复核测试的：平台判定通过 ${p.passed} / ${p.of}（${pct(p.passed, p.of)}）`);
  const causes = Object.entries(t.rejected.causes)
    .map(([k2, n]) => `${k2} ${n}`)
    .join('、');
  console.log(
    `被打回的用例：平台判定通过 ${t.rejected.platform_passed} / ${t.rejected.of}（只作参考，不算修好）${causes ? `；当时打回原因：${causes}` : ''}`,
  );
  if (t.skipped) console.log(`跑不了的 ${t.skipped} 例（不算失败）`);
  const total = addUsage(rs.map((r) => r.usage));
  const cost = rs.map((r) => costOf(r.usage, price)).filter((x): x is number => x !== null);
  console.log(
    `用量合计 ${usageText(total)}${cost.length ? `，花费 ${usd(cost.reduce((s, x) => s + x, 0))}` : ''}`,
  );
  console.log(`  平均每例输入 ${k(Math.round(inputOf(total) / rs.length))}`);
}

function report(started: Date, rs: CaseResult[]) {
  return {
    run: runId,
    name: runName(a, model),
    config,
    started_at: started.toISOString(),
    space: a.space,
    drill: a.drill,
    model,
    api: config.api,
    pricing_per_million_usd: price,
    tally: tally(
      rs.map((r) => ({
        label: r.c.label,
        stage: r.stage,
        reject_cause: r.c.reject_cause,
        has_tests: hasTests(r.c),
      })),
    ),
    results: rs.map((r) => ({
      case: r.c.id,
      ticket: r.c.ticket.external_key ?? r.c.ticket_id,
      round_no: r.c.round_no,
      label: r.c.label,
      reject_cause: r.c.reject_cause,
      review_comment: r.c.review?.comment ?? null,
      stage: r.stage,
      stage_text: STAGE_TEXT[r.stage],
      reason: r.reason,
      ms: r.ms,
      usage: r.usage,
      cost_usd: costOf(r.usage, price),
      rejections: r.looked?.rejections ?? null,
      recalls: r.looked?.recalls ?? null,
      frozen_model: r.c.model,
      this_model: model ?? 'drill',
      bot_files: r.bot_files,
      human_files: r.human_files,
      overlap: overlap(r.bot_files, r.human_files),
      notes: r.notes,
    })),
  };
}
