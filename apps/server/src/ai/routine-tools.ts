// 定时的回合里多一样交卡工具（docs/06 §16.19）：按通用清单校验，不过的告诉模型错在哪、可以重交。建定时在操作清单里
// （actions/colleague/routines.ts）。
import { obj, unknown } from '@cloudcraft/durable-session';
import { checkSpec, describeParts, dropRefs } from '@cloudcraft/ui-spec';
import { hiddenRefs, runningFire, saveCard, skillOf } from '../service/ai-routine-service.ts';
import { tr } from '../service/i18n.ts';
import { acting, refusing, type WorkToolDeps } from './as-owner.ts';
import { defineAiTool, type AiTool } from './tools.ts';

/** 交不过可以再交几次；再不过就用文字答（§16.19） */
const RETRIES = 2;
const SELF = 'post_result';

/**
 * 交卡：只在定时的回合里有，每次跑最多一张。按 card 场合的清单校验结构、来源、链接、按钮能调的工具，去掉主人
 * 看不到的引用；交上的卡记在这一次上，带上照的是哪份 Skill 的哪一版。
 */
const postResultTool = (d: WorkToolDeps, buttons: () => readonly string[]) =>
  defineAiTool({
    name: SELF,
    version: '1',
    description: `Hand in this scheduled run's result as a card for the person to read. Call it once, at the end, after the tool calls the card's data comes from. If it is rejected, fix what the errors say and call it again (at most ${RETRIES} more tries); after that, answer in plain text instead. After it is accepted, answer with one short line.\n${describeParts('card')}`,
    parameters: obj({ card: unknown() }),
    effect: 'idempotent',
    // 只记在这次跑上，不动别的：直接做
    classify: () => ({ tier: 'read' }),
    routineOnly: true,
    needsCalls: true,
    describe: () => tr('ai.routine.post_result'),
    run: (a, call) =>
      refusing(async () => {
        const calls = call.calls ?? new Map();
        const tries = [...calls.values()].filter((c) => c.tool === SELF);
        if (tries.some((c) => c.text.startsWith(ACCEPTED)))
          return { text: 'Not done: this run already has its card. Answer with one short line.' };
        if (tries.length > RETRIES)
          return { text: 'Not done: too many tries. Answer in plain text instead.' };
        const checked = checkSpec(a.card, {
          occasion: 'card',
          calls,
          tools: new Set(buttons().filter((n) => n !== SELF)),
          self: SELF,
        });
        if (!checked.ok)
          return {
            text: `Card rejected (try ${tries.length + 1} of ${RETRIES + 1}):\n${checked.errors.map((e) => `- ${e}`).join('\n')}`,
          };
        const saved = await acting(d, call, async (tx) => {
          const fire = await runningFire(tx, call.sessionId);
          if (!fire) return 'none' as const;
          const hidden = await hiddenRefs(tx, call.workspaceId, checked.refs);
          if (hidden.size && dropRefs(checked.spec, hidden) === 0) return 'empty' as const;
          await saveCard(
            tx,
            fire.id,
            checked.spec,
            await skillOf(tx, fire.skillId, fire.skillVersion),
          );
          return hidden.size;
        });
        if (saved === 'none') return { text: 'Not done: this is not a scheduled run.' };
        if (saved === 'empty')
          return {
            text: 'Card rejected: nothing on it is visible to the person. Answer in plain text instead.',
          };
        return {
          text: `${ACCEPTED}${saved ? ` ${saved} row(s) pointing at things the person cannot see were left out.` : ''}`,
        };
      }),
  });
const ACCEPTED = 'Card accepted.';

/** `buttons`：卡上的按钮能调哪些工具（AI 同事的全部工具，交卡的除外） */
export const routineTools = (d: WorkToolDeps, buttons: () => readonly string[]): AiTool[] => [
  postResultTool(d, buttons),
];
