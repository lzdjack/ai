// 哪种对话能不能动手（docs/10 §17.16 第 8、9 条）：给模型的工具、执行前、服务端三层都只问这里。全局 AI、拿登录钥匙说的、
// 定时只查和分派，改代码、跑命令、开任务、合并、发布都不行，确认卡也放不过去；没写到的一律不能做。
import type { AiSessionKind } from '@cloudcraft/core-protocol';
import { eq } from 'drizzle-orm';
import type { Orm, Tx } from '../db/client.ts';
import { passesOn } from '../repo/ai-session-repo.ts';
import { aiSessions } from '../db/schema/index.ts';
import { ApiFailure } from '../service/errors.ts';
import {
  LIST_PLACES_TOOL,
  READ_CODE_TOOL,
  SEARCH_CODE_TOOL,
  VIEW_ATTACHMENT_TOOL,
} from '../service/find-code-check.ts';
import { DO_ACTION, FIND_ACTION } from './action-names.ts';
import { ASK_PERSON_TOOL, START_TASK_TOOL } from './task-brief.ts';
import type { AiTool } from './tools.ts';

/**
 * none 只查和分派；own 能用自己的电脑，不能开任务；start 还能开任务，改代码在任务里改；task 在任务里，照任务单动手
 */
export type Hands = 'none' | 'own' | 'start' | 'task';

const HANDS: Record<AiSessionKind, Hands> = {
  main: 'none',
  outside: 'none',
  routine_run: 'none',
  triage: 'none',
  about: 'own',
  project: 'start',
  topic: 'start',
  task: 'task',
};

/** 拿登录钥匙说的都不能动手，也包括 `outside` 这一种出来以前开的 */
export const hands = (kind: AiSessionKind, byKey = false): Hands =>
  byKey && HANDS[kind] !== 'task' ? 'none' : HANDS[kind];

/** 交给项目的工具（handoff-tools.ts） */
export const HAND_TO_PROJECT_TOOL = 'hand_to_project';

/** 看代码的三个：不用电脑，按本人权限看代码平台上的 */
const CODE_TOOLS: readonly string[] = [LIST_PLACES_TOOL, SEARCH_CODE_TOOL, READ_CODE_TOOL];

/** 不能动手的对话里有的工具：都只查东西、问人、分派；做操作的另看是哪件（`lookingOnly`） */
const LOOKS: readonly string[] = [
  'start_topic',
  'search_history',
  'find_tickets',
  'ticket_stats',
  'read_ticket',
  'list_releases',
  'intake_status',
  'find_attention',
  VIEW_ATTACHMENT_TOOL,
  'read_change',
  'read_log',
  'explain_failure',
  'read_skill',
  'suggest_skill',
  'project_rules',
  'read_repo_guides',
  'setup_status',
  'draft_layout',
  'recall',
  'recall_lessons',
  'search_logs',
  ASK_PERSON_TOOL,
  HAND_TO_PROJECT_TOOL,
  FIND_ACTION,
  DO_ACTION,
  ...CODE_TOOLS,
];
/** 要动手的：全局 AI 里没有。新加一个工具，不在这里也不在上面，测试会报错 */
export const ACTS: readonly string[] = [
  START_TASK_TOOL,
  'tell_bot',
  'task_steps',
  'split_task',
  'request_check',
  'submit_acceptance_check',
  'not_here',
  'same_as',
  'write_plan',
  'agree_plan',
];
export const isComputerTool = (name: string) => name.startsWith('computer_');

/** 操作清单里能在全局 AI 做的，按名字的前一段算 */
const MAY: readonly string[] = [
  'page',
  'colleague',
  'me',
  'members',
  'settings',
  'skills',
  'plugins',
  'layout',
  'oplog',
  'request',
];
const MAY_TOO: readonly string[] = ['item.move_project'];
/** 去那个项目里说或者点；新加一段名字，不在两边任何一边，测试会报错 */
const MAY_NOT: readonly string[] = ['item', 'task', 'release'];
const MAY_NOT_TOO: readonly string[] = ['settings.trial_build'];

const family = (id: string) => id.split('.')[0]!;
/** 全局 AI 能不能做这个操作；没登记在哪一边的是 undefined，按不能做算 */
export function globalMay(a: { id: string; looks?: boolean }): boolean | undefined {
  if (a.looks || MAY_TOO.includes(a.id)) return true;
  if (MAY_NOT_TOO.includes(a.id) || MAY_NOT.includes(family(a.id))) return false;
  return MAY.includes(family(a.id)) ? true : undefined;
}

/** 不能动手的对话里，这个工具看不看得到；放在手边的操作看它做的是哪件 */
export const listed = (
  t: Pick<AiTool, 'name' | 'op' | 'routineOnly' | 'triageOnly'>,
): boolean | undefined => {
  if (t.routineOnly || t.triageOnly || LOOKS.includes(t.name)) return true;
  if (ACTS.includes(t.name) || isComputerTool(t.name)) return false;
  const own = t.op?.({});
  return own && globalMay(own);
};

/** 这种对话里给不给模型看这个工具 */
export function given(
  s: { kind: AiSessionKind; key?: object | null },
  t: Parameters<typeof listed>[0],
): boolean {
  if (s.kind === 'triage') return true;
  if ((t.name === HAND_TO_PROJECT_TOOL || CODE_TOOLS.includes(t.name)) && !t.triageOnly)
    return passesOn(s.kind, !!s.key);
  switch (hands(s.kind, !!s.key)) {
    case 'none':
      return listed(t) === true;
    case 'own':
      return t.name !== START_TASK_TOOL;
    default:
      return true;
  }
}

/** 执行前再拦一次：这次调用在这种对话里能不能做；插件的功能只看不改的才行 */
export async function mayHere(
  s: Parameters<typeof given>[0],
  t: AiTool,
  args: object,
  reads: () => Promise<boolean>,
): Promise<boolean> {
  if (!given(s, t)) return false;
  if (t.name !== DO_ACTION || hands(s.kind, !!s.key) !== 'none') return true;
  const own = t.op?.(args);
  return own ? globalMay(own) === true : reads();
}

/** 说给模型听的；人看到的那句在词条 error.ai.global_only_looks */
export const ONLY_LOOKS =
  'Not done: ai.global_only_looks. This conversation only looks things up and hands work out; a confirmation does not change that. Hand what the person said to the project it belongs to with hand_to_project, and it is done there.';

const noHands = () => new ApiFailure(403, 'ai.global_only_looks');

async function handsOf(tx: Orm | Tx, sessionId: string): Promise<Hands> {
  const [s] = await tx
    .select({ kind: aiSessions.kind, key: aiSessions.accessKeyId })
    .from(aiSessions)
    .where(eq(aiSessions.id, sessionId));
  // 认不出是哪段对话的，按不能动手算
  return s ? hands(s.kind as AiSessionKind, !!s.key) : 'none';
}

/** 服务端再查一次：这段对话能不能做这个操作 */
export async function needMay(
  tx: Orm | Tx,
  sessionId: string,
  a: { id: string; looks?: boolean },
): Promise<void> {
  if (globalMay(a) !== true && (await handsOf(tx, sessionId)) === 'none') throw noHands();
}

/** 服务端再查一次：这段对话能不能开任务 */
export async function needStart(tx: Orm | Tx, sessionId: string): Promise<void> {
  const h = await handsOf(tx, sessionId);
  if (h !== 'start' && h !== 'task') throw noHands();
}

/** 这是不是任务自己的会话：Git 代理只给它推 */
export const inTaskSession = async (tx: Orm | Tx, sessionId: string | null): Promise<boolean> =>
  !!sessionId && (await handsOf(tx, sessionId)) === 'task';

/** 服务端再查一次：这段对话能不能用电脑；定时和分诊本来就没有电脑 */
export async function needHands(tx: Orm | Tx, sessionId: string): Promise<void> {
  if ((await handsOf(tx, sessionId)) === 'none') throw noHands();
}
