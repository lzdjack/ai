// AI 同事的任务（docs/06 §16.2 D6）：任务单、任务卡上的状态、任务详情右栏。要进仓库的改动一律是任务：任务有自己的
// 会话和电脑，负责人是人，AI 是代办；状态由系统按记录推算，模型报不了。
import { Type, type Static } from 'typebox';
import { AI_TASK_STATES, AI_TASK_STEPS } from './ai-colleague.ts';
import { ComputerSummary } from './computer.ts';
import { Nullable } from './schema-kit.ts';

const uuid = Type.String({ format: 'uuid' });

export const AiTaskStateT = Type.Enum([...AI_TASK_STATES]);
export const AiTaskStepT = Type.Enum([...AI_TASK_STEPS]);

/**
 * 任务单：系统按工作项和 AI 给的参数拼装，是任务会话的第一条输入。目标、验收标准里 AI 自己加的话放在 ai_notes，
 * 和单子上抄来的分开（D6「AI 补充单独标出」）。
 */
export const AiTaskBrief = Type.Object({
  title: Type.String(),
  goal: Type.String(),
  /** 来源工作项：需求或 Bug；主对话里一句话开的任务为空 */
  work_item: Nullable(
    Type.Object({
      id: uuid,
      no: Type.String(),
      title: Type.String(),
      kind: Type.Enum(['requirement', 'bug']),
    }),
  ),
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
  /** 子任务：从哪个任务拆出来的 */
  parent_task_id: Nullable(uuid),
  /** 工作流的 AI 节点开的：第几轮（做完推到任务分支后请求检查）；其他任务没有 */
  workflow_round: Type.Optional(Type.Integer({ minimum: 1 })),
  /** 盲写验收检查的任务（§16.12 第 2 步）：只写检查，不改代码，交上来以后才开始改 */
  writes_acceptance: Type.Optional(Type.Literal(true)),
  at: Type.String(),
});
export type AiTaskBrief = Static<typeof AiTaskBrief>;

/** 任务卡、左栏、右栏共用的一份：同一个任务各处显示的状态一样 */
export const AiTaskSummary = Type.Object({
  id: uuid,
  state: AiTaskStateT,
  /** 做到哪一步；还没开始报为空 */
  step: Nullable(AiTaskStepT),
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

/** 任务详情右栏：来源、代码改动、验收检查、这个任务的电脑、子任务 */
export const AiTaskDetail = Type.Object({
  task: AiTaskSummary,
  brief: Nullable(AiTaskBrief),
  changes: Type.Array(AiTaskRepoChange),
  /** 验收检查跑过没有：由检查运行器来跑（§16.12），没跑过时列任务单上的验收标准 */
  checks_run: Type.Boolean(),
  /** 这个任务的电脑：还没用过电脑为空 */
  computer: Nullable(ComputerSummary),
  subtasks: Type.Array(
    Type.Object({ session_id: uuid, title: Nullable(Type.String()), state: AiTaskStateT }),
  ),
});
export type AiTaskDetail = Static<typeof AiTaskDetail>;

/** AI 停下来问人（问题卡）：问题、为什么问、几个可选的回答 */
export const AiQuestion = Type.Object({
  text: Type.String(),
  why: Nullable(Type.String()),
  options: Type.Array(Type.String()),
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
