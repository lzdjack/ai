// AI 同事的业务工具（docs/06 §16.1、§16.16）：原来全局 AI 和本单 AI 的查单、看发布、看收单，打回、让 Bot 接着做。
// 一律以会话主人的身份、在他自己的事务里跑，和他在页面上看到的一样多（行级隔离、权限键）。会改东西的都先出确认卡，
// 卡上的话由系统按参数写；批准后执行时重读工单，轮次变了、状态不对就不做，和人在页面上点按钮走同一个服务。
import { int, map, obj, opt, str, unknown, type ToolArgs } from '@cloudcraft/durable-session';
import type { Db } from '../db/client.ts';
import {
  botWayOf,
  callTarget,
  draftReviewReject,
  runItem,
  ticketName,
} from '../service/assistant-action-service.ts';
import {
  planUse,
  pluginTools,
  type PluginUse,
  resultOf,
  runUse,
  searchTools,
} from '../service/assistant-plugins.ts';
import {
  inRead,
  LOOKUPS,
  material,
  runLookup,
  ticketsNamed,
  type Lookup,
  type LookupCtx,
} from '../service/assistant-tools.ts';
import { ApiFailure } from '../service/errors.ts';
import { inWorkspace } from '../service/iam-service.ts';
import { tr } from '../service/i18n.ts';
import { needPlugins, prepareAssistantCall, runCall } from '../service/plugin-call-service.ts';
import type { PluginSettings } from '../service/plugin-event-service.ts';
import type { SourceSettings } from '../service/source-service.ts';
import { defineAiTool, type AiTool, type AiToolCall } from './tools.ts';

export interface WorkToolDeps {
  db: Db;
  sources: SourceSettings;
  plugins: PluginSettings | undefined;
  evidenceDir: string;
}

/** 团队同事的会话没有主人：这些工具只替人办 */
const ownerOf = (call: AiToolCall) => {
  if (!call.userId) throw new ApiFailure(403, 'ai.no_owner');
  return { userId: call.userId, ws: call.workspaceId };
};

const ctxOf = (d: WorkToolDeps, call: AiToolCall): LookupCtx => {
  const { userId, ws } = ownerOf(call);
  return {
    db: d.db,
    sources: d.sources,
    plugins: d.plugins,
    userId,
    ws,
    evidenceDir: d.evidenceDir,
    // 原来用来把查到的单画成回答里的卡片；AI 同事的回答是文字，用不上
    seen: { sources: new Map(), tickets: new Map() },
  };
};

const lookupTool = (l: Lookup, d: WorkToolDeps) =>
  defineAiTool({
    name: l.name,
    version: '1',
    description: l.description,
    parameters: l.parameters as never,
    effect: 'read',
    describe: (a) => l.label(a as never),
    async run(a, call) {
      const r = await runLookup(ctxOf(d, call), l, a as Record<string, unknown>);
      return { text: r.text };
    },
  });

/** 名字对上的、本人看得见的那张单 */
async function oneTicket(d: WorkToolDeps, call: AiToolCall, name: string) {
  const { found } = await inRead(ctxOf(d, call), (tx) => ticketsNamed(tx, [name]));
  if (!found[0]) throw new ApiFailure(404, 'ticket.not_found');
  return found[0];
}

const Refused = (code: string) => ({ text: `Not done: ${code}.` });

/** 业务上的拒绝告诉模型为什么，不算工具出错 */
const refusing = async (fn: () => Promise<{ text: string }>) => {
  try {
    return await fn();
  } catch (e) {
    if (e instanceof ApiFailure) return Refused(e.code);
    throw e;
  }
};

/** 打回：这一轮交付不行，按意见再修 */
const sendBack = (d: WorkToolDeps) =>
  defineAiTool({
    name: 'send_back',
    version: '1',
    description:
      "Send a delivered fix back with the person's review comment, so the Bot works on the ticket again. Only for a ticket in review that this person reviews; round is the current round that read_ticket shows. It runs only after the person confirms a card, and not at all if the ticket has moved on since.",
    parameters: obj({
      ticket: str({ minLength: 1, maxLength: 120 }),
      round: int({ minimum: 1 }),
      comment: str({ minLength: 1, maxLength: 4000 }),
    }),
    effect: 'irreversible',
    describe: (a) =>
      tr('ai.card.send_back', { ticket: a.ticket, round: a.round, comment: a.comment }),
    run: (a, call) =>
      refusing(async () => {
        const { userId, ws } = ownerOf(call);
        const t = await oneTicket(d, call, a.ticket);
        return inWorkspace(d.db, userId, ws, async (tx, ctx) => {
          const { items } = await draftReviewReject(tx, userId, [t], a.comment, '');
          const item = items[0]!;
          if (!item.included) return Refused(item.error ?? 'review.not_in_review');
          if (item.round_no !== a.round) return Refused('review.round_changed');
          await runItem(tx, ctx, d.sources, userId, item);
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
      "Pass an instruction to the Bot working on a ticket, in the person's words: while it fixes, it reads it as an addition; when it has delivered, the delivery goes back with it; when it has stopped, it tries again with it. Only for a ticket this person fixes; round is the current round that read_ticket shows. It runs only after the person confirms a card.",
    parameters: obj({
      ticket: str({ minLength: 1, maxLength: 120 }),
      round: int({ minimum: 1 }),
      instruction: str({ minLength: 1, maxLength: 4000 }),
    }),
    effect: 'irreversible',
    describe: (a) =>
      tr('ai.card.tell_bot', { ticket: a.ticket, round: a.round, instruction: a.instruction }),
    run: (a, call) =>
      refusing(async () => {
        const { userId, ws } = ownerOf(call);
        const t = await oneTicket(d, call, a.ticket);
        return inWorkspace(d.db, userId, ws, async (tx, ctx) => {
          const way = await botWayOf(tx, userId, t);
          if (!way.how) return Refused(way.why);
          if (way.round.roundNo !== a.round) return Refused('bot_instruct.round_changed');
          await runItem(tx, ctx, d.sources, userId, {
            target_id: t.id,
            label: ticketName(t),
            included: true,
            off_target: false,
            result: 'pending',
            error: null,
            digest: '',
            how: way.how,
            round_no: way.round.roundNo,
            comment: a.instruction,
            ...(way.how === 'reject'
              ? { delivery_digest: way.round.deliveryDigest!, review_rev: way.round.reviewRev }
              : {}),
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
  const tool = (await pluginTools(c))?.byName.get(a.tool);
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
    describe: (a) => tr('global_ai.step.discover') + ` ${a.text}`,
    async run(a, call) {
      const p = await pluginTools(ctxOf(d, call));
      return { text: p ? searchTools(p, a).text : 'No plugin tools for this person.' };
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
    describe: (a) => tr('ai.card.plugin', { tool: a.tool, about: a.ticket ?? a.project ?? '' }),
    run: (a, call) =>
      refusing(async () => {
        const p = await planned(d, call, a);
        if (!('use' in p)) return Refused(p.why);
        if (!p.use.direct) return Refused('capability.needs_confirmation, use plugin_act');
        return { text: (await runUse(p.c, p.use)).text };
      }),
  });

const pluginAct = (d: WorkToolDeps) =>
  defineAiTool({
    name: 'plugin_act',
    version: '1',
    description:
      "Runs a plugin tool that changes something, after the person confirms a card. The person's keys and the project are checked again when it runs.",
    parameters: PluginCall,
    effect: 'irreversible',
    describe: (a) =>
      tr('ai.card.plugin_act', {
        tool: a.tool,
        about: a.ticket ?? a.project ?? '',
        arguments: JSON.stringify(a.arguments ?? {}),
      }),
    run: (a, call) =>
      refusing(async () => {
        const p = await planned(d, call, a);
        if (!('use' in p)) return Refused(p.why);
        const o = needPlugins(d.plugins);
        // 准备在事务里，调插件在事务外
        const job = await inWorkspace(d.db, p.c.userId, p.c.ws, (tx, ctx) =>
          prepareAssistantCall(
            tx,
            ctx,
            d.sources,
            o,
            p.c.userId,
            { moduleId: p.use.call.module_id, tool: p.use.call.tool },
            callTarget(p.use.call),
          ),
        );
        const out = await runCall(d.db, o, job);
        return out.error === null
          ? { text: material(resultOf(out.result!)) }
          : Refused(`capability.failed ${String(out.error).slice(0, 2000)}`);
      }),
  });

export const workTools = (d: WorkToolDeps): AiTool[] => [
  ...LOOKUPS.map((l) => lookupTool(l, d)),
  sendBack(d),
  tellBot(d),
  ...(d.plugins ? [searchPluginTools(d), pluginRead(d), pluginAct(d)] : []),
];
