// pnpm eval:cases 的纯函数：命令行参数、花钱前的估算、每例结果怎么归类、成功率按口径分栏、改动文件重合。
import type { Config } from '@cloudcraft/config';
import { isAiTaskNode } from '@cloudcraft/core-protocol';
import type { EvalStage } from '@cloudcraft/server';
import type { Usage } from './common.ts';
import { costOf, type Pricing } from './common.ts';

export interface CaseArgs {
  list: boolean;
  /** 用例 id 前缀 */
  ids: string[];
  space: string | null;
  /** 以谁的身份读（邮箱）；不填用空间所有者 */
  as: string | null;
  project: string | null;
  label: 'approved' | 'rejected' | null;
  limit: number;
  /** 接演练假模型，照人工最终改动打补丁、不调模型；不带：.env 里的真实模型（要花钱，必须 --yes） */
  drill: boolean;
  /** 换一个模型跑（只对真实模型，给「按单选模型」跑分）；不填用 CC_LLM_MODEL */
  model: string | null;
  /** frozen：用例那一轮当时的 Skill；current：项目现在的 Skill */
  skills: 'frozen' | 'current';
  /** on：带上全队记住的，和平时一样；off：开轮不带、不能查、卡住也不附（06 §16.20.1 第 16b 条） */
  lessons: 'on' | 'off';
  /** 这批成绩叫什么，对比时用；不填按模型、Skill、带不带记住的拼 */
  name: string | null;
  yes: boolean;
}

const VALUE_FLAGS = new Set([
  '--space',
  '--as',
  '--project',
  '--label',
  '--limit',
  '--model',
  '--skills',
  '--lessons',
  '--name',
]);

export function parseCaseArgs(argv: string[]): CaseArgs {
  const a: CaseArgs = {
    list: false,
    ids: [],
    space: null,
    as: null,
    project: null,
    label: null,
    limit: 5,
    drill: false,
    model: null,
    skills: 'frozen',
    lessons: 'on',
    name: null,
    yes: false,
  };
  let limitSet = false;
  for (let i = 0; i < argv.length; i += 1) {
    const x = argv[i]!;
    if (x === '--list') a.list = true;
    else if (x === '--yes') a.yes = true;
    else if (x === '--drill') a.drill = true;
    // 按工单回放（AC6-7b2）：AI 步是任务会话，没有引擎可选，thinking 跟服务端设置走
    else if (x === '--thinking' || x === '--engine')
      throw new Error(
        `${x} 不再支持：回放的 AI 步由任务会话做，换模型用 --model，不调模型用 --drill`,
      );
    else if (VALUE_FLAGS.has(x)) {
      const v = argv[(i += 1)];
      if (v === undefined || v.startsWith('--')) throw new Error(`${x} 后面要跟值`);
      if (x === '--space') a.space = v;
      else if (x === '--model') a.model = v;
      else if (x === '--as') a.as = v;
      else if (x === '--project') a.project = v;
      else if (x === '--name') a.name = v;
      else if (x === '--skills') {
        if (v !== 'frozen' && v !== 'current') throw new Error('--skills 只能是 frozen 或 current');
        a.skills = v;
      } else if (x === '--lessons') {
        if (v !== 'on' && v !== 'off') throw new Error('--lessons 只能是 on 或 off');
        a.lessons = v;
      } else if (x === '--label') {
        if (v !== 'approved' && v !== 'rejected')
          throw new Error('--label 只能是 approved 或 rejected');
        a.label = v;
      } else {
        const n = Number(v);
        if (!Number.isInteger(n) || n < 1 || n > 200) throw new Error('--limit 是 1～200 的整数');
        a.limit = n;
        limitSet = true;
      }
    } else if (/^[0-9a-f-]{4,36}$/i.test(x)) a.ids.push(x.toLowerCase());
    else throw new Error(`看不懂的参数：${x}`);
  }
  if (a.list && !limitSet) a.limit = 50;
  if (a.model && a.drill) throw new Error('--model 只对真实模型有用');
  return a;
}

/** 一批成绩的默认名字：模型（假模型叫 drill）、Skill 用哪版、带不带记住的 */
export function runName(a: CaseArgs, model: string | null) {
  if (a.name) return a.name;
  const who = a.drill ? 'drill' : (model ?? '?');
  return `${who} skills=${a.skills} lessons=${a.lessons}`;
}

/**
 * 回放用的服务端怎么设：不带时开轮的预算和修单中途能查的次数都是 0，后一个是 0 就没有 recall_lessons。
 * 卡住时附的那几条没有开关，靠不往回放空间里抄（carried）。
 */
export const lessonSettings = (
  lessons: CaseArgs['lessons'],
): Partial<Pick<Config, 'CC_AI_ROUND_LESSON_TOKENS' | 'CC_AI_TASK_RECALL_MAX'>> =>
  lessons === 'off' ? { CC_AI_ROUND_LESSON_TOKENS: 0, CC_AI_TASK_RECALL_MAX: 0 } : {};

/** 抄进回放空间的：不带时一条都没有，开轮、查、卡住都找不到 */
export const carried = <T>(
  lessons: CaseArgs['lessons'],
  has: { start: T[]; more: T[] },
): { start: T[]; more: T[] } => (lessons === 'off' ? { start: [], more: [] } : has);

/** S3 实测（07 S3）每例的平均用量，开跑前估算用 */
export const S3_PER_CASE: Usage = { requests: 12, input: 137_000, output: 2_700, cacheRead: 0 };

export function estimate(n: number, price: Pricing | null) {
  const usage: Usage = {
    requests: S3_PER_CASE.requests * n,
    input: S3_PER_CASE.input * n,
    output: S3_PER_CASE.output * n,
    cacheRead: 0,
  };
  return { usage, cost: costOf(usage, price) };
}

/**
 * 一例停在哪（存进 eval_results.stage）：
 * - 跑不了（不算失败、不进成功率）：no_plan 当时的计划不在了，no_base 基线提交找不到
 * - 流程没走完：prepare / fix / verify 对应那一步失败，timeout 超时，interrupted 被 Ctrl-C 停下
 * - 平台判定通过：done 复核测试也过了，hidden 复核测试没过，unchecked 没有可用的复核测试
 */
export type CaseStage = EvalStage;

export const STAGE_TEXT: Record<CaseStage, string> = {
  no_plan: '跑不了：这一轮的计划不在了',
  no_base: '跑不了：基线提交找不到',
  prepare: '准备工作区失败',
  fix: 'AI 步没交付',
  verify: '平台判定没过',
  timeout: '超时',
  interrupted: '中途停下',
  done: '修好（平台判定 + 复核测试）',
  hidden: '平台判定通过，复核测试没过',
  unchecked: '平台判定通过，没有复核测试',
};

export const SKIPPED = new Set<CaseStage>(['no_plan', 'no_base']);
export const PLATFORM_PASSED = new Set<CaseStage>(['done', 'hidden', 'unchecked']);

/** 流程里第一个失败的步骤是哪类；按步骤种类认，不按节点 key */
export function failedStage(nodeKind: string | null | undefined): CaseStage {
  if (nodeKind === 'host_prepare') return 'prepare';
  if (isAiTaskNode(nodeKind)) return 'fix';
  return 'verify';
}

export interface Tallied {
  label: 'approved' | 'rejected';
  stage: CaseStage;
  reject_cause: string | null;
  /** 冻结时带了复现测试（通过的用例拿它当复核测试） */
  has_tests: boolean;
}

/**
 * 成功率分栏，不混算：
 * - 通过的用例：有复核测试的看「平台判定 + 复核测试都过」，没有的只看平台判定，两栏分开
 * - 被打回的用例：测试来自被打回的交付，不能当复核依据，只报平台判定，另列打回原因
 */
export function tally(rs: Tallied[]) {
  const ran = rs.filter((r) => !SKIPPED.has(r.stage));
  const approved = ran.filter((r) => r.label === 'approved');
  const tested = approved.filter((r) => r.has_tests);
  const untested = approved.filter((r) => !r.has_tests);
  const rejected = ran.filter((r) => r.label === 'rejected');
  const causes: Record<string, number> = {};
  for (const r of rejected) {
    const k = r.reject_cause ?? 'unknown';
    causes[k] = (causes[k] ?? 0) + 1;
  }
  return {
    skipped: rs.length - ran.length,
    approved: {
      verified: { fixed: tested.filter((r) => r.stage === 'done').length, of: tested.length },
      platform_only: {
        passed: untested.filter((r) => PLATFORM_PASSED.has(r.stage)).length,
        of: untested.length,
      },
    },
    rejected: {
      platform_passed: rejected.filter((r) => PLATFORM_PASSED.has(r.stage)).length,
      of: rejected.length,
      causes,
    },
  };
}

/** Bot 改的文件和人工最终改的文件重合多少（只作参考，不算分）；文件写成「仓/路径」 */
export function overlap(bot: string[], human: string[]) {
  const b = new Set(bot);
  const h = new Set(human);
  const common = [...b].filter((f) => h.has(f));
  const union = new Set([...b, ...h]).size;
  return {
    common: common.length,
    bot_only: b.size - common.length,
    human_only: h.size - common.length,
    ratio: union ? common.length / union : null,
  };
}
