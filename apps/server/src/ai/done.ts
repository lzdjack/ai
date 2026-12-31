// 拿登录钥匙说话的，每次回答结束时系统给一份「做了什么、成没成」（docs/10 §9.4）：全从会话记录、出口认领和被拦记录里
// 现查，不听 AI 说。答的是哪几句话也写着，断线重连以后照样对得上。
import {
  AI_TURN_END_ENTRY,
  openLink,
  requestLink,
  ticketLink,
  type AiDone,
  type AiDoneOutcome,
  type AiTurnEnd,
} from '@cloudcraft/core-protocol';
import type { EntryRecord, SubmissionRecord } from '@cloudcraft/durable-session';
import { and, asc, desc, eq, gte, inArray, lte, ne, or, sql } from 'drizzle-orm';
import {
  accessKeys,
  aiApprovals,
  aiBlockedActions,
  aiInbox,
  aiOutletClaims,
  aiRecordEntries,
  aiRecordSubmissions,
  aiSessions,
} from '../db/schema/index.ts';
import type { Action } from '../actions/define.ts';
import { ticketsNamed } from '../service/assistant-tools.ts';
import { tr } from '../service/i18n.ts';
import { ticketName } from '../service/ticket-action.ts';
import { actionDigestOf, LATER } from './guard.ts';
import { DO_ACTION } from './action-names.ts';
import type { Reader, ToolCards } from './read.ts';

/** 一次给最近几个回合的：两个回合挨着结束时，前一个也收得到 */
const TURNS = 5;
/** 一个回合里最多有几句话（插话） */
const INPUTS = 50;
/** 附带的地址最多给几个 */
const CARDS = 10;

type Input = Extract<SubmissionRecord, { type: 'input' }>;
type Ended = Extract<Input, { status: 'done' | 'unanswered' }>;

interface Turn {
  id: number;
  inputs: string[];
  /** 会话记录里从哪条到哪条；还没进会话就取消了的没有 */
  from?: number;
  to?: number;
  reason: AiDone['reason'];
}

/** 钥匙会话最近结束的几个回合，旧的在前 */
export async function doneTurns(r: Reader, row: typeof aiSessions.$inferSelect): Promise<AiDone[]> {
  const of = (t: typeof aiRecordEntries | typeof aiRecordSubmissions) =>
    and(eq(t.durableSessionId, row.durableSessionId), eq(t.conversationId, row.conversationId));
  const ended = (
    await r.orm
      .select({ record: aiRecordSubmissions.record })
      .from(aiRecordSubmissions)
      .where(
        and(
          of(aiRecordSubmissions),
          inArray(aiRecordSubmissions.status, ['done', 'unanswered']),
          sql`${aiRecordSubmissions.record} ->> 'type' = 'input'`,
        ),
      )
      .orderBy(desc(aiRecordSubmissions.id))
      .limit(INPUTS)
  )
    .map((x) => x.record as Ended)
    .reverse();
  if (!ended.length) return [];
  const first = Math.min(...ended.flatMap((s) => (s.entry === undefined ? [] : [Number(s.entry)])));
  const stops = (
    await r.orm
      .select({ record: aiRecordEntries.record })
      .from(aiRecordEntries)
      .where(
        and(
          of(aiRecordEntries),
          gte(aiRecordEntries.id, Number.isFinite(first) ? first : 0),
          sql`${aiRecordEntries.record} ->> 'kind' = ${AI_TURN_END_ENTRY}`,
        ),
      )
      .orderBy(asc(aiRecordEntries.id))
  ).map((x) => x.record as EntryRecord);
  const turns = new Map<string, Turn>();
  for (const s of ended) {
    const id = Number(s.id);
    const entry = s.entry === undefined ? undefined : Number(s.entry);
    // 没答完的那条说明还没写好，就是还没结束
    const stop = s.status === 'done' ? undefined : stops.find((e) => Number(e.id) > (entry ?? 0));
    if (s.status === 'unanswered' && entry !== undefined && !stop) continue;
    const to = s.status === 'done' ? Number(s.answer) : entry && Number(stop!.id);
    const key = to ? `to:${to}` : `id:${id}`;
    const same = turns.get(key);
    if (same) same.inputs.push(s.requestId ?? '');
    else
      turns.set(key, {
        id,
        inputs: [s.requestId ?? ''],
        ...(entry && to ? { from: entry, to } : {}),
        reason:
          s.status === 'done'
            ? null
            : entry
              ? (stop!.data as unknown as AiTurnEnd).reason
              : 'stopped',
      });
  }
  const [key] = await r.orm
    .select({ use: accessKeys.use })
    .from(accessKeys)
    .where(eq(accessKeys.id, row.accessKeyId!));
  const outside = key?.use !== 'me' && key?.use !== 'my_ai';
  const out: AiDone[] = [];
  for (const t of [...turns.values()].slice(-TURNS)) {
    const said = await r.orm
      .select({ id: aiInbox.clientMsgId })
      .from(aiInbox)
      .where(
        and(
          eq(aiInbox.sessionId, row.id),
          inArray(sql`${aiInbox.id}::text`, t.inputs.filter(Boolean)),
        ),
      )
      .orderBy(asc(aiInbox.id));
    out.push({
      turn_id: t.id,
      client_msg_ids: said.map((x) => x.id),
      reason: t.reason,
      ...(t.from === undefined
        ? { actions: [], cards: [] }
        : await whatIn(r, row, t.from, t.to!, outside)),
    });
  }
  return out;
}

async function whatIn(
  r: Reader,
  row: typeof aiSessions.$inferSelect,
  from: number,
  to: number,
  outside: boolean,
): Promise<Pick<AiDone, 'actions' | 'cards'>> {
  const entries = (
    await r.orm
      .select({ record: aiRecordEntries.record })
      .from(aiRecordEntries)
      .where(
        and(
          eq(aiRecordEntries.durableSessionId, row.durableSessionId),
          eq(aiRecordEntries.conversationId, row.conversationId),
          gte(aiRecordEntries.id, from),
          lte(aiRecordEntries.id, to),
        ),
      )
      .orderBy(asc(aiRecordEntries.id))
  ).map((x) => x.record as EntryRecord);
  // 清单里的操作用到的服务又会用到这里，所以用到时再取
  const { ACTIONS } = await import('../actions/index.ts');
  const args = new Map(
    entries
      .flatMap((e) => (e.model?.[0]?.role === 'assistant' ? e.model[0].content : []))
      .flatMap((b) => (b.type === 'toolCall' ? [[b.id, b.arguments as object] as const] : [])),
  );
  const results = entries.flatMap((e) => {
    const m = e.model?.[0];
    return m?.role === 'toolResult' && e.byTaskId !== undefined
      ? [
          {
            callKey: String(e.byTaskId),
            digest: actionDigestOf(m.toolName, args.get(m.toolCallId)),
            does: actionIn(ACTIONS, m.toolName, args.get(m.toolCallId)),
            details: (m.details ?? {}) as ToolCards,
          },
        ]
      : [];
  });
  if (!results.length) return { actions: [], cards: [] };
  const keys = results.map((x) => x.callKey);
  const claims = await r.orm
    .select({
      callKey: aiOutletClaims.callKey,
      status: aiOutletClaims.status,
      effect: aiOutletClaims.effectClass,
      resultRef: aiOutletClaims.resultRef,
    })
    .from(aiOutletClaims)
    .where(
      and(
        eq(aiOutletClaims.durableSessionId, row.durableSessionId),
        inArray(aiOutletClaims.callKey, keys),
      ),
    );
  const cards = await r.orm
    .select({ callKey: aiApprovals.callKey, what: aiApprovals.systemDescription })
    .from(aiApprovals)
    .where(
      and(
        eq(aiApprovals.durableSessionId, row.durableSessionId),
        inArray(aiApprovals.callKey, keys),
        ne(aiApprovals.tier, 'read'),
      ),
    );
  const blocked = await r.orm
    .select({
      callKey: aiBlockedActions.callKey,
      digest: aiBlockedActions.actionDigest,
      what: aiBlockedActions.action,
      kind: aiBlockedActions.kind,
    })
    .from(aiBlockedActions)
    .where(
      and(
        eq(aiBlockedActions.sessionId, row.id),
        or(
          inArray(aiBlockedActions.callKey, keys),
          // 还在等人点头的同一件事，再说一遍不会记第二条
          and(
            eq(aiBlockedActions.kind, LATER.kind),
            inArray(
              aiBlockedActions.actionDigest,
              results.map((x) => x.digest),
            ),
          ),
        ),
      ),
    );
  const actions = results.flatMap(({ callKey, digest, details, does }, i) => {
    const c = claims.find((x) => x.callKey === callKey);
    if (c?.effect === 'read') return [];
    const no =
      blocked.find((x) => x.callKey === callKey) ??
      (c ? undefined : blocked.find((x) => x.kind === LATER.kind && x.digest === digest));
    const what = details.did ?? cards.find((x) => x.callKey === callKey)?.what ?? no?.what;
    // 一开始就做不成的，没出卡也没去做；后来又做了同一件事的，看后来的。
    // 外面的人不告诉他还有哪些事是他做不了的
    if (!what)
      return does && !c && !outside && !results.slice(i + 1).some((x) => x.does === does)
        ? [{ what: nameOf(ACTIONS, does), outcome: 'not_run' as const }]
        : [];
    // 还在后台做的先不说怎么样，做完会另外告诉他
    if (details.working && c && c.status !== 'succeeded' && c.status !== 'failed' && !c.resultRef)
      return [];
    const outcome: AiDoneOutcome =
      no?.kind === LATER.kind
        ? 'later'
        : !c
          ? 'not_run'
          : c.status === 'failed' || details.refused
            ? 'failed'
            : c.status === 'succeeded'
              ? 'done'
              : 'in_doubt';
    return [{ what, outcome }];
  });
  return { actions, cards: outside ? [] : await cardsOf(r, row.workspaceId, results, args) };
}

/** 调的是不是一件会改东西的事，是哪一件 */
const actionIn = (
  all: readonly Action[],
  tool: string,
  args: object | undefined,
): string | undefined =>
  tool === DO_ACTION
    ? String((args as { action?: unknown } | undefined)?.action)
    : all.find((a) => a.at_hand === tool)?.id;
const nameOf = (all: readonly Action[], id: string) =>
  all.some((a) => a.id === id) ? tr(`action.${id}.title`) : tr('ai.done.plugin_action');

/** 这个回合里说到的单子、新提的问题，各给一个打开的地址 */
async function cardsOf(
  r: Reader,
  ws: string,
  results: { details: ToolCards }[],
  args: Map<string, object>,
): Promise<AiDone['cards']> {
  const names = [...args.values()].flatMap((a) => {
    const inner = (a as { arguments?: object }).arguments;
    return [a, { ...inner }].flatMap((x: { ticket?: unknown; item?: unknown }) =>
      [x.ticket, x.item].filter((no) => typeof no === 'string'),
    );
  });
  const { found } = await ticketsNamed(r.orm, [...new Set(names)].slice(0, CARDS));
  return [
    ...found.map((t) => ({
      name: `${ticketName(t)} ${t.title}`.slice(0, 200),
      link: ticketLink(ws, t.id),
    })),
    ...results.flatMap(({ details: d }) =>
      d.request_id
        ? [{ name: tr('ai.done.request'), link: requestLink(ws, d.request_id) }]
        : d.open && !d.open.ticket_id
          ? [{ name: d.open.name, link: openLink(ws, d.open) }]
          : [],
    ),
  ];
}
