// AI 同事的任务（docs/06 §16.2 D6）：任务单、任务卡上的状态、任务详情右栏。要进仓库的改动一律是任务：任务有自己的
// 会话和电脑，负责人是人，AI 是代办；状态由系统按记录推算，模型报不了。
import { Type, type Static } from 'typebox';
import {
  ACCEPTANCE_CHECK_AUTHORS,
  ACCEPTANCE_CHECK_KINDS,
  AI_BLOCKED_ON,
  AI_CLAIM_CITES,
  AI_CLAIM_UNVERIFIED,
  AI_MERGE_LEFT,
  AI_STEP_STATES,
  AI_TASK_STATES,
  GATE_LEVELS,
  GATE_RESULTS,
} from './ai-colleague.ts';
import { TicketKind } from './ticket-kinds.ts';
import { ComputerSummary } from './computer.ts';
import { Nullable } from './schema-kit.ts';
import { DeliveryStages } from './workflow.ts';

const uuid = Type.String({ format: 'uuid' });

export const AiTaskStateT = Type.Enum([...AI_TASK_STATES]);

/** AI 现列的一步；ms 是这一步用了多久，系统按先后两次报的时间算，还没做完、说不清的为空 */
export const AiTaskStep = Type.Object({
  title: Type.String(),
  state: Type.Enum([...AI_STEP_STATES]),
  ms: Nullable(Type.Integer()),
});
export type AiTaskStep = Static<typeof AiTaskStep>;

/** 正在做第几步（从 1 数）：在做的那步，没有就是下一步要做的；都做完了、没列过的为空 */
export function stepNow(steps: readonly AiTaskStep[]) {
  const doing = steps.findIndex((s) => s.state === 'doing');
  const at = doing < 0 ? steps.findIndex((s) => s.state === 'todo') : doing;
  return at < 0 ? null : { n: at + 1, of: steps.length, title: steps[at]!.title };
}

/**
 * 任务单：系统按工作项和 AI 给的参数拼装，是任务会话的第一条输入。目标、验收标准里 AI 自己加的话放在 ai_notes，
 * 和单子上抄来的分开（D6「AI 补充单独标出」）。
 */
export const AiTaskBrief = Type.Object({
  title: Type.String(),
  goal: Type.String(),
  /** 来源工作项：哪一种事项；主对话里一句话开的任务为空 */
  work_item: Nullable(
    Type.Object({
      id: uuid,
      no: Type.String(),
      title: Type.String(),
      kind: TicketKind,
      /** 开任务时那一种叫什么 */
      kind_name: Type.String(),
    }),
  ),
  /** 怎么干活：不是流程步骤的任务才有。子任务用拆它的那一步的说明，对话里开的用出厂的那份 */
  how: Type.Optional(Type.String()),
  /** Bug 的复现步骤，从单子上抄 */
  repro: Nullable(Type.String()),
  /** 验收标准：一条一行 */
  acceptance: Type.Array(Type.String()),
  /** 约束：不许碰什么、要沿用什么 */
  constraints: Type.Array(Type.String()),
  /** 在哪几个仓库改 */
  repos: Type.Array(
    Type.Object({
      id: uuid,
      path: Type.String(),
      clone_url: Type.String(),
      default_branch: Type.String(),
    }),
  ),
  /** 子任务只改这些路径（仓库路径/目录）；顶层任务为空，不限 */
  paths: Type.Array(Type.String()),
  /** AI 补充的说明；没有为空 */
  ai_notes: Nullable(Type.String()),
  /** 找代码时看到的（§16.20.1 第 35 条）：一条一行，只是线索，修的时候可以推翻 */
  leads: Type.Array(Type.String()),
  /** 这个项目打开着的服务器日志（§16.23.1 第 15 条）：名字和环境；没有打开的不写 */
  logs: Type.Optional(Type.Array(Type.Object({ name: Type.String(), environment: Type.String() }))),
  /** 子任务：从哪个任务拆出来的 */
  parent_task_id: Nullable(uuid),
  /** 工作流的 AI 节点开的：第几轮（做完推到任务分支后请求检查）；其他任务没有 */
  workflow_round: Type.Optional(Type.Integer({ minimum: 1 })),
  /** 盲写验收检查的任务（§16.12 第 2 步）：只写检查，不改代码，交上来以后才开始改 */
  writes_acceptance: Type.Optional(Type.Literal(true)),
  /** 人说了先看计划（docs/10 §17.15）：点头以前什么都不改 */
  plan_first: Type.Optional(Type.Literal(true)),
  at: Type.String(),
});
export type AiTaskBrief = Static<typeof AiTaskBrief>;

/** 并到了哪件里：单号、标题，点了打开它；看不到的没有 */
export const AiMergedInto = Type.Object({
  no: Nullable(Type.String()),
  title: Type.String(),
  ticket_id: Nullable(uuid),
  session_id: Nullable(uuid),
});
export type AiMergedInto = Static<typeof AiMergedInto>;

/** 计划里会改到的一处（docs/10 §17.15 第 23 条） */
export const AiPlanTouch = Type.Object({
  where: Type.String({ minLength: 1, maxLength: 200 }),
  what: Type.String({ minLength: 1, maxLength: 200 }),
});
/** AI 写的计划：打算这么做、这次不做、怎么算做好、会改到 */
export const AiTaskPlan = Type.Object({
  /** 第几版：改一次加一，点头要带着看到的是哪一版 */
  version: Type.Integer({ minimum: 1 }),
  at: Type.String(),
  /** 点过头的；以后再说先看计划，要等新的一版 */
  agreed: Type.Boolean(),
  steps: Type.Array(Type.String()),
  not_doing: Type.Array(Type.String()),
  done_when: Type.Array(Type.String()),
  touches: Type.Array(AiPlanTouch),
});
export type AiTaskPlan = Static<typeof AiTaskPlan>;
/** 计划里每一栏最多几条 */
export const AI_PLAN_LINES_MAX = 12;

/** 点头以前改不了代码：还在写计划，写好了等人点头 */
export const AI_PLAN_WAITS = ['writing', 'waiting'] as const;

/** 任务卡、左栏、右栏共用的一份：同一个任务各处显示的状态一样 */
export const AiTaskSummary = Type.Object({
  id: uuid,
  state: AiTaskStateT,
  /** AI 现列的步骤，做的先后排；还没列是空的 */
  steps: Type.Array(AiTaskStep),
  /** 说了先看计划、还没点头（docs/10 §17.15）；没说过、点过头的为空 */
  plan: Nullable(Type.Enum([...AI_PLAN_WAITS])),
  /** 负责人：任务以谁的身份跑 */
  owner_name: Type.String(),
  work_item_id: Nullable(uuid),
  parent_task_id: Nullable(uuid),
  /** 拆出来的子任务几个 */
  children: Type.Integer(),
  started_at: Type.String(),
  last_activity_at: Nullable(Type.String()),
  /** 已停止：几点停的 */
  stopped_at: Nullable(Type.String()),
  /** 并到了哪件里（docs/10 §17.13 第 32 条）：停掉以后留着；还没停的是正在保存代码，保存好就并过去 */
  merged: Nullable(AiMergedInto),
  /** 停掉时可能还有没推上去的改动，留在哪台电脑上 */
  merge_left: Nullable(Type.Enum([...AI_MERGE_LEFT])),
});
export type AiTaskSummary = Static<typeof AiTaskSummary>;

/** 一个仓库里 AI 在这台电脑上改过的文件：电脑写文件时按前后内容算的行数，不是 AI 自己说的 */
export const AiTaskRepoChange = Type.Object({
  repo: Type.String(),
  files: Type.Integer(),
  added: Type.Integer(),
  removed: Type.Integer(),
});
export type AiTaskRepoChange = Static<typeof AiTaskRepoChange>;

/** AI 说明里的一句话和它引用的检查项（请求检查时交，§16.12 第 8 步） */
export const AiClaim = Type.Object({
  text: Type.String({ minLength: 1, maxLength: 1000 }),
  cites: Type.Array(Type.Enum([...AI_CLAIM_CITES]), { maxItems: 6 }),
});
export type AiClaim = Static<typeof AiClaim>;

/** 检查运行器记下的一项检查（evidence_items）；no 是这次判定里的证据编号，从 1 数 */
export const AiEvidence = Type.Object({
  no: Type.Integer({ minimum: 1 }),
  id: uuid,
  kind: Type.String(),
  repo: Type.String(),
  ok: Type.Boolean(),
  commit_sha: Type.String(),
  command: Type.String(),
  exit_code: Nullable(Type.Integer()),
  /** 输出在哪：回放那一步的日志文件和段落 */
  log_ref: Nullable(Type.String()),
  producer: Type.String(),
  at: Type.String(),
});
export type AiEvidence = Static<typeof AiEvidence>;

export const ACCEPTANCE_CHECK_RUN_STATUSES = ['passed', 'failed', 'skipped'] as const;
export type AcceptanceCheckRunStatus = (typeof ACCEPTANCE_CHECK_RUN_STATUSES)[number];

/** 验收检查三次运行的结果：改前、改后、撤掉改动再跑 */
/** 三次实际跑的结果（不是「符合预期没有」）：修对了应是改前 failed、改后 passed、撤掉 failed；没跑为 skipped */
export const AcceptanceCheckRuns = Type.Object({
  before: Type.Enum([...ACCEPTANCE_CHECK_RUN_STATUSES]),
  after: Type.Enum([...ACCEPTANCE_CHECK_RUN_STATUSES]),
  reversed: Type.Enum([...ACCEPTANCE_CHECK_RUN_STATUSES]),
});
export type AcceptanceCheckRuns = Static<typeof AcceptanceCheckRuns>;

/** 验收检查（Bug 是复现检查）：谁写的、谁确认的、改前/改后/撤掉三次检查结果；need_confirm：审核通过前要有人确认 */
export const AcceptanceCheckView = Type.Object({
  id: uuid,
  kind: Type.Enum([...ACCEPTANCE_CHECK_KINDS]),
  author_kind: Type.Enum([...ACCEPTANCE_CHECK_AUTHORS]),
  expected: Type.String(),
  tests: Type.Array(Type.String()),
  checks: AcceptanceCheckRuns,
  confirmed_by: Nullable(Type.String()),
  confirmed_at: Nullable(Type.String()),
  need_confirm: Type.Boolean(),
  version: Type.Integer(),
});
export type AcceptanceCheckView = Static<typeof AcceptanceCheckView>;

/**
 * 一轮做完的结果（§16.12 第 7～9 步，定稿图 PC-AI同事-结果卡）：系统的判定在上，AI 的说明在下，每句按引用核对过。
 * 判定和证据只有检查运行器写，这里只读。
 */
export const AiTaskResult = Type.Object({
  verdict_id: uuid,
  result: Type.Enum([...GATE_RESULTS]),
  level: Type.Enum([...GATE_LEVELS]),
  /** 判 needs_human / fail 的原因（check-runner judge 的 reasons） */
  reasons: Type.Array(Type.String()),
  /** 判定绑定的提交（多仓库是「仓库@提交」排好） */
  commit: Type.String(),
  checked_at: Type.String(),
  round_no: Type.Integer(),
  ticket_id: uuid,
  evidence: Type.Array(AiEvidence),
  /** AI 的说明：引用对到证据编号；对不上的给原因 */
  claims: Type.Array(
    Type.Object({
      text: Type.String(),
      evidence: Type.Array(Type.Integer()),
      unverified: Nullable(Type.Enum([...AI_CLAIM_UNVERIFIED])),
    }),
  ),
  /** 改了哪些文件；protected：碰了受保护的（原有测试、验收检查） */
  files: Type.Array(
    Type.Object({
      path: Type.String(),
      added: Type.Integer(),
      removed: Type.Integer(),
      protected: Type.Boolean(),
    }),
  ),
  /** 二次审查的第一条疑点：只提醒，不改判定 */
  second_review: Nullable(Type.String()),
  /** 这一轮走到哪：等审核、等合入、等发测试、等复测、修好了、被打回 */
  stage: Type.Enum(['review', 'merge', 'release', 'retest', 'fixed', 'rejected']),
  /** 审核通过以后走哪几段，和交付视图同一个来源；两段都没有就是合回主分支 */
  stages: DeliveryStages,
  /** 验收检查（Bug 是复现检查）：谁写的、谁确认的；need_confirm：审核通过前要有人确认 */
  acceptance: Nullable(AcceptanceCheckView),
});
export type AiTaskResult = Static<typeof AiTaskResult>;

/** 任务详情右栏：来源、代码改动、验收检查、这个任务的电脑、子任务 */
export const AiTaskDetail = Type.Object({
  task: AiTaskSummary,
  brief: Nullable(AiTaskBrief),
  /** 最新一版计划；没写过的为空。点过头的留着给人看 */
  plan: Nullable(AiTaskPlan),
  changes: Type.Array(AiTaskRepoChange),
  /** 验收检查跑过没有：由检查运行器来跑（§16.12），没跑过时列任务单上的验收标准 */
  checks_run: Type.Boolean(),
  /** 最近一次判定的结果卡；还没判过为空 */
  result: Nullable(AiTaskResult),
  /** 这个任务的电脑：还没用过电脑为空 */
  computer: Nullable(ComputerSummary),
  subtasks: Type.Array(
    Type.Object({ session_id: uuid, title: Nullable(Type.String()), state: AiTaskStateT }),
  ),
});
export type AiTaskDetail = Static<typeof AiTaskDetail>;

/**
 * AI 拿不准的一件事（ask_person，§16.20.1 U2）：chose 是它自己定下的做法，不停；为空就是真的停下等人回答，
 * blocked 说缺的是什么（账号权限、只有人知道的事）
 */
export const AiQuestion = Type.Object({
  text: Type.String(),
  why: Nullable(Type.String()),
  options: Type.Array(Type.String()),
  chose: Nullable(Type.String()),
  blocked: Nullable(Type.Enum([...AI_BLOCKED_ON])),
});
export type AiQuestion = Static<typeof AiQuestion>;

/** 电脑上的一次改文件、一条命令：系统记下的事实，给「做过的事」和右栏用 */
export const AiFileChange = Type.Object({
  path: Type.String(),
  added: Type.Integer(),
  removed: Type.Integer(),
});
export type AiFileChange = Static<typeof AiFileChange>;
export const AiCommandRun = Type.Object({
  line: Type.String(),
  /** 还在跑为空 */
  exit_code: Nullable(Type.Integer()),
});
export type AiCommandRun = Static<typeof AiCommandRun>;
