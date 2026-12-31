// AI 同事的业务工具（docs/06 §16.1、§16.16）：查单、看发布、看收单，打回、让 Bot 接着做。
// 一律以会话主人的身份、在他自己的事务里跑，和他在页面上看到的一样多（行级隔离、权限键）。会改东西的，人这回合
// 说过的直接做，没说过的先出确认卡，卡上的话由系统按参数写；执行时重读工单，轮次变了、状态不对就不做，和人在页面上点按钮走同一个服务。
// 登记进操作清单的（打回、提一个问题）和插件的功能从 action-tools.ts 来，不在这里写。
import { int, obj, str } from '@cloudcraft/durable-session';
import { LOOKUPS, runLookup, ticketsAsked, type Lookup } from '../service/assistant-tools.ts';
import { tr } from '../service/i18n.ts';
import { retry } from '../actions/item/round.ts';
import { sendBack } from '../actions/item/send-back.ts';
import { addSupplement } from '../service/supplement-service.ts';
import { botWayOf, ticketName } from '../service/ticket-action.ts';
import { actionTools, doAction } from './action-tools.ts';
import {
  acting,
  ctxOf,
  oneTicket,
  ownerOf,
  Refused,
  refusing,
  type WorkToolDeps,
} from './as-owner.ts';
import { AHEAD_RULE } from './role-rules.ts';
import { referenceTools } from './reference-tools.ts';
import type { ActionClass } from './guard.ts';
import { defineAiTool, type AiTool } from './tools.ts';

const lookupTool = (l: Lookup, d: WorkToolDeps) =>
  defineAiTool({
    name: l.name,
    version: '1',
    description: l.description,
    parameters: l.parameters as never,
    effect: 'read',
    taints: l.taints,
    notInTasks: l.notInTasks,
    describe: () => l.name,
    ...(l.name === 'read_ticket'
      ? {
          ahead: {
            rule: AHEAD_RULE,
            look: (who, a) => ticketsAsked(ctxOf(d, who), a.words, a.topicOf, a.tickets),
          },
        }
      : {}),
    async run(a, call) {
      const r = await runLookup(ctxOf(d, call), l, a as Record<string, unknown>);
      return { text: r.text };
    },
  });

/** 转告修单的 AI：只改云匠里的单子，人这回合说过就直接做（§16.20.1 U4） */
const IN_CLOUDCRAFT: ActionClass = { tier: 'workspace', asked: true };

/** 让 Bot 接着做：修复中补一句、待审核时按这句打回（就是「打回」这个操作）、停下了按这句重试，看这张单现在在哪一步 */
const tellBot = (d: WorkToolDeps) =>
  defineAiTool({
    name: 'tell_bot',
    notInTasks: true,
    needsSource: true,
    version: '1',
    description:
      "Pass an instruction to the Bot working on a ticket, in the person's words: while it fixes, it reads it as an addition; when it has delivered, the delivery goes back with it; when it has stopped, it tries again with it. Only for a ticket this person fixes; round is the current round that read_ticket shows. Use it when the person asks for it.",
    parameters: obj({
      ticket: str({ minLength: 1, maxLength: 120 }),
      round: int({ minimum: 1 }),
      instruction: str({ minLength: 1, maxLength: 4000 }),
    }),
    effect: 'irreversible',
    classify: () => IN_CLOUDCRAFT,
    describe: (a) => tr('ai.card.tell_bot', { ticket: a.ticket, round: a.round }),
    fields: (a) => [{ label: tr('ai.card.f.instruction'), value: a.instruction }],
    run: (a, call) =>
      refusing(async () => {
        const { userId } = ownerOf(call);
        const t = await oneTicket(d, call, a.ticket);
        const told = await acting(d, call, async (tx, ctx) => {
          const way = await botWayOf(tx, userId, t);
          if (!way.how) return Refused(way.why);
          if (way.round.roundNo !== a.round) return Refused('bot_instruct.round_changed');
          if (way.how !== 'supplement') return way;
          await addSupplement(tx, ctx, userId, t.id, a.round, a.instruction);
          return { text: `Told the Bot on ${ticketName(t)} (${way.how}).` };
        });
        if ('text' in told) return told;
        return told.how === 'reject'
          ? doAction(d, call, sendBack, { item: t.id, round: a.round, comment: a.instruction })
          : doAction(d, call, retry, { item: t.id, note: a.instruction });
      }),
  });

export const workTools = (d: WorkToolDeps): AiTool[] => [
  ...LOOKUPS.map((l) => lookupTool(l, d)),
  ...referenceTools(d),
  ...actionTools(d),
  tellBot(d),
];
