// AI 会话用的整套工具。干活的进程和「给 AI 的说明」那一页（docs/06 §16.26）建的是同一套，页面列的就是模型看到的。
import { codeTools, type CodeLookSettings } from './code-tools.ts';
import { computerLink } from './computer-tools.ts';
import { coreTools } from './core-tools.ts';
import { findCodeTools, type FindCodeToolDeps } from './find-code-tools.ts';
import { handoffTools } from './handoff-tools.ts';
import { layoutTools } from './layout-tools.ts';
import { logTools } from './log-tools.ts';
import { recallTools } from './recall-tools.ts';
import { routineTools } from './routine-tools.ts';
import { taskTools } from './task-tools.ts';
import type { AiTool } from './tools.ts';
import { triageTools, type TriageToolDeps } from './triage-tools.ts';
import { workTools } from './work-tools.ts';

export interface ToolSetDeps {
  work: Omit<Parameters<typeof workTools>[0], 'handIn'>;
  layout: { timeoutMs: number; viewTimeoutMs: number };
  taskRecallMax: number;
  logs: Parameters<typeof logTools>[1];
  computer: Parameters<typeof computerLink>[1];
  vault: NonNullable<Parameters<typeof computerLink>[2]>;
  findCode: FindCodeToolDeps;
  codeLook: CodeLookSettings;
  triage: TriageToolDeps;
}

export function aiToolSet(d: ToolSetDeps): AiTool[] {
  const computer = computerLink(d.work.db, d.computer, d.vault);
  const work = { ...d.work, handIn: computer.handIn };
  // 结果卡上的按钮能调的工具：只含个人 AI 同事工具（不含团队同事分诊工具，§16.19「按钮」）
  const all: AiTool[] = [
    ...workTools(work),
    ...layoutTools(work, d.layout.timeoutMs, d.layout.viewTimeoutMs),
    ...taskTools(work),
    ...handoffTools(work),
    ...codeTools(work, d.codeLook),
    ...routineTools(work, () => all.filter((t) => !t.triageOnly).map((t) => t.name)),
    ...recallTools(work, d.taskRecallMax),
    ...logTools(work, d.logs),
    ...computer.tools,
    ...findCodeTools(d.findCode),
    ...triageTools(d.triage),
  ];
  return all;
}

/** 只给人看的那份：会话自带的两个工具要接在会话的事务上，这里只取说明 */
export const shownTools = (set: readonly AiTool[]): AiTool[] => [
  ...coreTools(() => Promise.reject(new Error('shown only'))),
  ...set,
];
