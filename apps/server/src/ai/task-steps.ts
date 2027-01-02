// AI 现列的步骤（docs/10 §17.15 第 1～3 条）：存在 task_steps 的结果里，最新一次就是现在的步骤。每步用了多久由系统按先后
// 两次报的时间算：在做的记下什么时候开始，做完时结算；做完又接着做的，两段加起来。
import type { AiTaskStep } from '@cloudcraft/core-protocol';

/** 记录里的一步：from 是这一段从什么时候开始做的（毫秒），没在做的没有 */
export interface StepNote extends AiTaskStep {
  from?: number;
}

/** 照上一次的清单，给这一次的每一步算时间 */
export function timed(
  had: readonly StepNote[],
  steps: readonly Pick<AiTaskStep, 'title' | 'state'>[],
  now: number,
): StepNote[] {
  return steps.map((s) => {
    const was = had.find((x) => x.title === s.title);
    const from = was?.from;
    if (s.state === 'doing') return { ...s, ms: was?.ms ?? null, from: from ?? now };
    return { ...s, ms: from === undefined ? (was?.ms ?? null) : (was?.ms ?? 0) + now - from };
  });
}

/** 给人看的：没做完的不写用了多久 */
export const shownSteps = (steps: readonly StepNote[] | null | undefined): AiTaskStep[] =>
  (steps ?? []).map(({ title, state, ms }) => ({ title, state, ms: state === 'done' ? ms : null }));
