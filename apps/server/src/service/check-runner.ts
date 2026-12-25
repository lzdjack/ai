// 检查运行器（06 §16.12）：把验证环境里跑过的每项检查记成证据，算出判定（pass / fail / needs_human）和
// L 等级。用自己的数据库账号（cc_checker）写：运行账号读得到证据和判定、写不了，AI 一侧更碰不到。
// 判定绑定「任务 + 提交 + 策略版本」，同一组只判一次；有新提交就是新的一组。
import crypto from 'node:crypto';
import { and, eq, sql } from 'drizzle-orm';
import {
  DEFAULT_RISK_RULES,
  type GATE_LEVELS,
  type GATE_RESULTS,
  type RepoSpec,
  type RiskRules,
} from '@cloudcraft/core-protocol';
import type { Db } from '../db/client.ts';
import { evidenceItems, gateVerdicts } from '../db/schema/index.ts';

export type GateResult = (typeof GATE_RESULTS)[number];
export type GateLevel = (typeof GATE_LEVELS)[number];

/**
 * 碰了就最高只能 needs_human、判 L2 的（第 6 步）：测试和测试配置、依赖清单和锁文件、流水线配置、生成和压缩的
 * 文件、团队标记的高风险路径、验收检查本身（改动碰了盲写的检查文件）；上一轮因为测试被停过的也一样。多仓库和
 * 改动大只升级，不算保护路径。
 */
export const PROTECTED_REASONS = [
  'touched_existing_tests',
  'high_risk_path',
  'dependency_change',
  'ci_config',
  'generated_file',
  'stopped_for_tests',
  'acceptance_check',
] as const;

/** 要失败才对的检查：修前的复现和验收检查，和撤掉修复后再跑它们（反向验证） */
const MUST_FAIL = new Set(['base-repro', 'reverse-repro', 'base-accept', 'reverse-accept']);
/** 证据的 ok 是「符合预期」；要失败才对的检查，符合预期就是这次跑失败了 */
export const ranPassed = (kind: string, ok: boolean) => (MUST_FAIL.has(kind) ? !ok : ok);
/** 一次运行的标记：什么时候（修前、修后、撤掉修复）、跑什么、哪个仓库 */
const TAG = /^((?:base|head|reverse)-[a-z]+)-(.+)$/;

/** 验证环境里跑过的一轮检查：回放写回的结果，和它们所在的提交 */
export interface CheckRun {
  taskId: string;
  /** 每个仓库的提交：修前（base）和修后（head） */
  repos: { repo: string; base_sha: string; head_sha: string }[];
  specs: RepoSpec[];
  reproTests: string[];
  /** 盲写的验收检查（§16.12 第 2 步）和它在各仓库的提交；这张单没有的为空 */
  acceptance: { id: string; tests: string[]; heads: Record<string, string> } | null;
  /** 回放写回的：每次运行的退出码（`base-repro-app` → 1），和各项检查对不对 */
  results: Record<string, number>;
  checks: Record<string, boolean>;
  browser?: { repo: string };
  /** 回放那一步的日志文件（evidences.id），证据按「文件#运行」指向其中一段 */
  logId: string | null;
  /** 谁跑的：执行器（签了名的）或人 */
  producer: string;
  risk: { level: GateLevel; reasons: string[] };
  /** 交付核对没过（不是经 Git 代理推的、平台上的头对不上）：判不了 */
  mismatch: string | null;
  policyVersion: string;
}

/** 判定绑定的提交：一个仓库就是它的提交号，几个仓库按名字排好写成 `仓库@提交` */
export function verdictCommit(repos: CheckRun['repos']): string {
  if (repos.length === 1) return repos[0]!.head_sha;
  return [...repos]
    .sort((a, b) => a.repo.localeCompare(b.repo))
    .map((r) => `${r.repo}@${r.head_sha}`)
    .join(' ');
}

/** 策略版本：决定怎么判的设置（风险规则、模板选的检查、没过时怎么办）的指纹，任何一项变了就要重判 */
export function policyVersion(
  rules: RiskRules,
  verify: Record<string, unknown> | undefined,
): string {
  const r = { ...DEFAULT_RISK_RULES, ...rules };
  return crypto
    .createHash('sha256')
    .update(
      JSON.stringify({
        l0: [r.l0_max_lines, r.l0_max_files],
        l1: [r.l1_max_lines, r.l1_max_files],
        high_risk_paths: r.high_risk_paths,
        ci_paths: r.ci_paths,
        checks: verify?.checks ?? null,
        gate: verify?.gate ?? 'hard',
      }),
    )
    .digest('hex')
    .slice(0, 16);
}

/**
 * 判定（第 7 步）：有一项检查没过 → fail；都过了但碰了保护路径、或者有一项判断不了（没有复现、没做反向验证、
 * 交付核对没过）→ needs_human；否则 pass。L 等级跟着风险规则，碰了保护路径就是 L2。
 */
export function judge(run: Pick<CheckRun, 'checks' | 'risk' | 'mismatch'>): {
  result: GateResult;
  level: GateLevel;
  reasons: string[];
} {
  const protectedHit = run.risk.reasons.filter((r) =>
    (PROTECTED_REASONS as readonly string[]).includes(r),
  );
  const level: GateLevel = protectedHit.length ? 'L2' : run.risk.level;
  const c = run.checks;
  // 验收检查在改之前就没失败（或失败的原因对不上）、撤掉修复后不再失败：是检查本身靠不住，交人判断，不算改错了；
  // 改之前没失败时，改之后的结果也说明不了什么
  const acceptanceBad = c.acceptance_fails_before === false;
  const judgedByPeople = new Set([
    'acceptance_fails_before',
    'acceptance_fails_reversed',
    ...(acceptanceBad ? ['acceptance_passes_after'] : []),
  ]);
  const failed = Object.entries(c)
    .filter(([k, ok]) => !ok && !judgedByPeople.has(k))
    .map(([k]) => `failed:${k}`);
  if (failed.length) return { result: 'fail', level, reasons: failed };
  const unknown = [
    ...(run.mismatch ? [run.mismatch] : []),
    ...(c.acceptance_fails_before === undefined ? ['no_acceptance'] : []),
    ...(acceptanceBad ? ['acceptance_not_failing_before'] : []),
    ...(c.acceptance_fails_reversed === false ? ['acceptance_not_failing_reversed'] : []),
    ...(c.acceptance_fails_before !== undefined && c.acceptance_fails_reversed === undefined
      ? ['no_reverse']
      : []),
    // Bug 的验收检查就是复现检查：有了它，AI 自己没写复现测试也不缺
    ...(c.repro_fails_before === undefined &&
    c.browser_fails_before === undefined &&
    c.acceptance_fails_before === undefined
      ? ['no_repro']
      : []),
    // 浏览器复现撤不掉修复再跑，只有测试复现能做反向验证
    ...(c.repro_fails_before !== undefined &&
    c.repro_fails_reversed === undefined &&
    c.acceptance_fails_before === undefined
      ? ['no_reverse']
      : []),
    ...protectedHit.map((r) => `protected:${r}`),
  ];
  if (unknown.length) return { result: 'needs_human', level, reasons: unknown };
  return { result: 'pass', level, reasons: [] };
}

/** 一次运行的命令，从计划里这个仓库的设置拼出来 */
function commandOf(
  kind: string,
  spec: RepoSpec | undefined,
  repro: string[],
  accept: string[],
): string {
  const what = kind.slice(kind.indexOf('-') + 1);
  if (what === 'repro') return `${spec?.test_command ?? ''} ${repro.join(' ')}`.trim();
  if (what === 'accept') return `${spec?.test_command ?? ''} ${accept.join(' ')}`.trim();
  if (what === 'tests') return spec?.test_command ?? '';
  if (what === 'typecheck') return spec?.typecheck_command ?? '';
  if (what === 'build') return spec?.build_command ?? '';
  return what;
}

/**
 * 记下这一轮检查：每次运行一条证据，再加一条判定。同一任务、提交、策略版本判过就直接用那一条，证据不重记。
 * 在检查运行器自己的连接上做，只进这个工作空间。
 */
export async function recordVerdict(
  checker: Db,
  workspaceId: string,
  run: CheckRun,
): Promise<{ id: string; result: GateResult; level: GateLevel; reasons: string[] }> {
  const commit = verdictCommit(run.repos);
  return checker.orm.transaction(async (tx) => {
    await tx.execute(sql`select set_config('app.current_workspace_id', ${workspaceId}, true)`);
    // 同一组只判一次：先锁住这一组，并发的另一个等着用这一条
    await tx.execute(
      sql`select pg_advisory_xact_lock(hashtext(${`${run.taskId}:${commit}:${run.policyVersion}`}))`,
    );
    const [done] = await tx
      .select()
      .from(gateVerdicts)
      .where(
        and(
          eq(gateVerdicts.taskId, run.taskId),
          eq(gateVerdicts.commitSha, commit),
          eq(gateVerdicts.policyVersion, run.policyVersion),
        ),
      );
    if (done)
      return {
        id: done.id,
        result: done.result as GateResult,
        level: done.level as GateLevel,
        reasons: done.reasons as string[],
      };
    const byRepo = (paths: string[]) => {
      const m = new Map<string, string[]>();
      for (const p of paths) {
        const [repo, ...rest] = p.split('/');
        m.set(repo!, [...(m.get(repo!) ?? []), rest.join('/')]);
      }
      return m;
    };
    const repro = byRepo(run.reproTests);
    const accept = byRepo(run.acceptance?.tests ?? []);
    const rows = Object.entries(run.results).flatMap(([tag, code]) => {
      const [, kind, repo] = TAG.exec(tag) ?? [];
      if (!kind || !repo) return [];
      // 验收检查写在没改动的仓库里（改公共库、检查在用它的项目）：修前修后都是检查自己的提交
      const own = kind.endsWith('-accept') ? run.acceptance?.heads[repo] : undefined;
      const at =
        run.repos.find((r) => r.repo === repo) ?? (own && { base_sha: own, head_sha: own });
      if (!at) return [];
      return [
        {
          workspaceId,
          taskId: run.taskId,
          checkId: kind.endsWith('-accept') ? (run.acceptance?.id ?? null) : null,
          kind,
          repo,
          ok: MUST_FAIL.has(kind) ? code !== 0 : code === 0,
          commitSha: kind.startsWith('base-') ? at.base_sha : at.head_sha,
          command: commandOf(
            kind,
            run.specs.find((s) => s.name === repo),
            repro.get(repo) ?? [],
            accept.get(repo) ?? [],
          ),
          exitCode: code,
          logRef: run.logId ? `${run.logId}#${kind}-${repo}` : null,
          producer: run.producer,
        },
      ];
    });
    // 浏览器复现：修前要失败、修后要通过，跑在没有网络的沙箱里
    const page = run.browser && run.repos.find((r) => r.repo === run.browser!.repo);
    if (page)
      for (const [kind, key, sha] of [
        ['browser-base', 'browser_fails_before', page.base_sha],
        ['browser-head', 'browser_passes_after', page.head_sha],
      ] as const)
        if (run.checks[key] !== undefined)
          rows.push({
            workspaceId,
            taskId: run.taskId,
            checkId: null,
            kind,
            repo: page.repo,
            ok: run.checks[key],
            commitSha: sha,
            command: 'browser-repro',
            exitCode: run.checks[key] ? 0 : 1,
            logRef: run.logId ? `${run.logId}#${kind}` : null,
            producer: run.producer,
          });
    const evidence = rows.length
      ? await tx.insert(evidenceItems).values(rows).returning({ id: evidenceItems.id })
      : [];
    const v = judge(run);
    const [row] = await tx
      .insert(gateVerdicts)
      .values({
        workspaceId,
        taskId: run.taskId,
        commitSha: commit,
        policyVersion: run.policyVersion,
        result: v.result,
        level: v.level,
        evidenceIds: evidence.map((e) => e.id),
        reasons: v.reasons,
      })
      .returning({ id: gateVerdicts.id });
    return { id: row!.id, ...v };
  });
}
