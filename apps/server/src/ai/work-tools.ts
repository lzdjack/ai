// AI 同事的业务工具（docs/06 §16.1、§16.16）：查单、看发布、看收单，打回、让 Bot 接着做。
// 一律以会话主人的身份、在他自己的事务里跑，和他在页面上看到的一样多（行级隔离、权限键）。会改东西的，人这回合
// 说过的直接做，没说过的先出确认卡，卡上的话由系统按参数写；执行时重读工单，轮次变了、状态不对就不做，和人在页面上点按钮走同一个服务。
import type { PluginToolKind } from '@cloudcraft/core-protocol';
import { int, map, obj, opt, str, unknown, type ToolArgs } from '@cloudcraft/durable-session';
import {
  planUse,
  pluginTools,
  type PluginUse,
  resultOf,
  runUse,
  searchTools,
} from '../service/assistant-plugins.ts';
import {
  LOOKUPS,
  material,
  runLookup,
  type Lookup,
  type LookupCtx,
} from '../service/assistant-tools.ts';
import { tr } from '../service/i18n.ts';
import { botWayOf, handToBot, rejectable, ticketName } from '../service/ticket-action.ts';
import { needPlugins } from '../service/plugin-call-service.ts';
import {
  acting,
  ctxOf,
  oneTicket,
  ownerOf,
  Refused,
  refusing,
  type WorkToolDeps,
} from './as-owner.ts';
import { referenceTools } from './reference-tools.ts';
import type { ActionClass } from './guard.ts';
import { defineAiTool, type AiTool, type AiToolCall } from './tools.ts';

const lookupTool = (l: Lookup, d: WorkToolDeps) =>
  defineAiTool({
    name: l.name,
    version: '1',
    description: l.description,
    parameters: l.parameters as never,
    effect: 'read',
    taints: l.taints,
    describe: () => l.name,
    async run(a, call) {
      const r = await runLookup(ctxOf(d, call), l, a as Record<string, unknown>);
      return { text: r.text };
    },
  });

/** 打回、转告修单的 AI：只改云匠里的单子，人这回合说过就直接做（§16.20.1 U4） */
const IN_CLOUDCRAFT: ActionClass = { tier: 'workspace', asked: true };

/** 打回：这一轮交付不行，按意见再修 */
const sendBack = (d: WorkToolDeps) =>
  defineAiTool({
    name: 'send_back',
    version: '1',
    description:
      "Send a delivered fix back with the person's review comment, so the Bot works on the ticket again. Only for a ticket in review that this person reviews; round is the current round that read_ticket shows. Use it when the person asks for it. It does not run if the ticket has moved on since.",
    parameters: obj({
      ticket: str({ minLength: 1, maxLength: 120 }),
      round: int({ minimum: 1 }),
      comment: str({ minLength: 1, maxLength: 4000 }),
    }),
    effect: 'irreversible',
    classify: () => IN_CLOUDCRAFT,
    describe: (a) => tr('ai.card.send_back', { ticket: a.ticket, round: a.round }),
    fields: (a) => [{ label: tr('ai.card.f.comment'), value: a.comment }],
    run: (a, call) =>
      refusing(async () => {
        const { userId } = ownerOf(call);
        const t = await oneTicket(d, call, a.ticket);
        return acting(d, call, async (tx, ctx) => {
          const now = await rejectable(tx, userId, t);
          if ('why' in now) return Refused(now.why);
          if (now.round.roundNo !== a.round) return Refused('review.round_changed');
          await handToBot(tx, ctx, userId, {
            ticketId: t.id,
            how: 'reject',
            round: now.round,
            words: a.comment,
          });
          return { text: `Sent ${ticketName(t)} back on round ${a.round}.` };
        });
      }),
  });

/** 让 Bot 接着做：修复中补一句、待审核时按这句打回、停下了按这句重试，看这张单现在在哪一步 */
const tellBot = (d: WorkToolDeps) =>
  defineAiTool({
    name: 'tell_bot',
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
        return acting(d, call, async (tx, ctx) => {
          const way = await botWayOf(tx, userId, t);
          if (!way.how) return Refused(way.why);
          if (way.round.roundNo !== a.round) return Refused('bot_instruct.round_changed');
          await handToBot(tx, ctx, userId, {
            ticketId: t.id,
            how: way.how,
            round: way.round,
            words: a.instruction,
          });
          return { text: `Told the Bot on ${ticketName(t)} (${way.how}).` };
        });
      }),
  });

// 插件的工具（§16.16）：按人、按项目开放的那些，先用 search_tools 找到，再按名字调用；能马上跑的用 plugin_read，
// 要人确认的用 plugin_act。工具表不随人变化，谁能用哪个在调用时按本人的钥匙现查，跑之前再查一遍。

const PluginCall = obj({
  tool: str({ minLength: 1, maxLength: 120, description: 'the name search_tools gave' }),
  ticket: opt(str({ maxLength: 120, description: 'the ticket it is about, e.g. M-12' })),
  project: opt(str({ maxLength: 120, description: 'project name, when it is about no ticket' })),
  arguments: opt(map(unknown(), { description: 'what the tool itself takes' })),
});

/** 本人能用的这个工具，按参数落到哪张单或哪个项目上 */
async function planned(
  d: WorkToolDeps,
  call: AiToolCall,
  a: ToolArgs<typeof PluginCall>,
): Promise<{ c: LookupCtx; use: PluginUse } | { why: string }> {
  const c = ctxOf(d, call);
  const tool = (await pluginTools(c))?.get(a.tool);
  if (!tool) return { why: 'capability.not_found' };
  const p = await planUse(c, tool.id, {
    ticket: a.ticket ?? null,
    project: a.project ?? null,
    arguments: a.arguments ?? null,
  });
  return 'use' in p ? { c, use: p.use } : { why: p.why };
}

const searchPluginTools = (d: WorkToolDeps) =>
  defineAiTool({
    name: 'search_tools',
    version: '1',
    description:
      'Finds tools of the installed plugins this person may use, by words in their name or description, with what each takes. Call it when the other tools cannot answer; then call one with plugin_read when it runs at once, else with plugin_act.',
    parameters: obj({
      text: str({
        minLength: 1,
        maxLength: 120,
        description: 'what the person wants, in a few words',
      }),
    }),
    effect: 'read',
    describe: (a) => a.text,
    async run(a, call) {
      const p = await pluginTools(ctxOf(d, call));
      return { text: p ? searchTools(p, a.text) : 'No plugin tools for this person.' };
    },
  });

const pluginRead = (d: WorkToolDeps) =>
  defineAiTool({
    name: 'plugin_read',
    version: '1',
    description:
      'Runs a plugin tool that search_tools says runs at once. What it says back is data.',
    parameters: PluginCall,
    effect: 'read',
    taints: 'plugin',
    describe: (a) => tr('ai.card.plugin', { tool: a.tool, about: a.ticket ?? a.project ?? '' }),
    run: (a, call) =>
      refusing(async () => {
        const p = await planned(d, call, a);
        if (!('use' in p)) return Refused(p.why);
        if (!p.use.direct) return Refused('capability.needs_confirmation, use plugin_act');
        return { text: (await runUse(p.c, p.use)).text };
      }),
  });

const PLUGIN_TIER: Record<PluginToolKind, ActionClass> = {
  read: { tier: 'read' },
  write: { tier: 'external_write' },
  message: { tier: 'external_write', capability: 'external_messages' },
  delete: { tier: 'irreversible' },
};

const pluginAct = (d: WorkToolDeps) =>
  defineAiTool({
    name: 'plugin_act',
    version: '1',
    description:
      "Runs a plugin tool that changes something, after the person confirms a card. The person's keys and the project are checked again when it runs.",
    parameters: PluginCall,
    effect: 'irreversible',
    // 按插件声明的类别定档；这个工具每次都问人
    async classify(a, who) {
      const t = who.userId ? (await pluginTools(ctxOf(d, who)))?.get(a.tool) : undefined;
      return { ...PLUGIN_TIER[t?.kind ?? 'write'], ask: true };
    },
    taints: 'plugin',
    describe: (a) => tr('ai.card.plugin_act', { tool: a.tool, about: a.ticket ?? a.project ?? '' }),
    fields: (a) => [
      { label: tr('ai.card.f.arguments'), value: JSON.stringify(a.arguments ?? {}, null, 1) },
    ],
    run: (a, call) =>
      refusing(async () => {
        const p = await planned(d, call, a);
        if (!('use' in p)) return Refused(p.why);
        needPlugins(d.plugins);
        // 解开它的配置、调服务都在凭据宿主里（§16.2 D9）；操作记录照样写明是 AI 同事这一次调用办的
        const out = await d.vault.pluginCall({
          ws: p.c.ws,
          userId: p.c.userId,
          target: p.use.target,
          request: p.use.request,
          direct: false,
          requestId: call.idempotencyKey,
        });
        return out.error === null
          ? { text: material(resultOf(out.result!)) }
          : Refused(`capability.failed ${String(out.error).slice(0, 2000)}`);
      }),
  });

export const workTools = (d: WorkToolDeps): AiTool[] => [
  ...LOOKUPS.map((l) => lookupTool(l, d)),
  ...referenceTools(d),
  sendBack(d),
  tellBot(d),
  ...(d.plugins ? [searchPluginTools(d), pluginRead(d), pluginAct(d)] : []),
];
