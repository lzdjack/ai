import type { AiFormCard, LayoutDraftCard } from '@cloudcraft/core-protocol';
// 以用户身份读 AI 会话的记录（docs/06 §16.9）：接口和实时推送用。走 pi-durable 的同一个存储适配包，只是事务是
// 只读的、以这个用户的身份进空间，所以别人的会话在这里根本读不到（RLS 按写入单位的主人判断）。
//
// 一个话题看的是它当前绑定的那条对话（ai_sessions.conversation_id）。重答从那句话之前分叉出新对话、绑过去；
// 「从这里分叉」开的新话题也是同一个写入单位里的一条分叉，它的第一条是 cc.fork，写明属于哪个话题。所以哪些对话
// 是这个话题的（各个版本）、哪些是分出去的别的话题，只看会话记录就能算出来，不另存。
import {
  AI_FORK_ENTRY,
  AI_REPORT_ENTRY,
  AI_TASK_BRIEF_ENTRY,
  AI_TURN_END_ENTRY,
  AI_WORKFLOW_MATERIAL_ENTRY,
  SECRET_MASK,
  type AiCommandRun,
  type AiFileChange,
  type AiQuestion,
  type AiTaskBrief,
  type AiExplanation,
  type AiItem,
  type AiOpen,
  type AiReport,
  type AiSuggestion,
  type AiTurnEnd,
} from '@cloudcraft/core-protocol';
import {
  PgStorage,
  type ConversationId,
  type EntryRecord,
  type SessionTransaction,
  byBackup,
} from '@cloudcraft/durable-session';
import { drizzle } from 'drizzle-orm/node-postgres';
import type { PoolClient } from 'pg';
import type { Db, Orm } from '../db/client.ts';
import type { TaughtRecord } from '../service/teach-service.ts';
import * as schema from '../db/schema/index.ts';
import { outcomeOf } from './outlet.ts';
import { askOf, ASKED_KINDS, textOf, type HandedOver } from './refs.ts';
import { shownSteps, type StepNote } from './task-steps.ts';
import { TOO_MANY, USED_UP } from './turn-end.ts';

export interface Reader {
  orm: Orm;
  client: PoolClient;
}

/** 以这个用户的身份开一个只读快照，里面的几次查询看到同一个状态 */
export async function asReader<T>(
  db: Db,
  who: { userId: string; workspaceId: string },
  fn: (r: Reader) => Promise<T>,
): Promise<T> {
  const client = await db.pool.connect();
  let broken = false;
  try {
    await client.query('begin isolation level repeatable read read only');
    await client.query('select app_enter($1, $2)', [who.userId, who.workspaceId]);
    const out = await fn({ client, orm: drizzle({ client, schema, casing: 'snake_case' }) });
    await client.query('commit');
    return out;
  } catch (e) {
    await client.query('rollback').catch(() => (broken = true));
    throw e;
  } finally {
    client.release(broken);
  }
}

/** 读会话记录用的存储：只读，写就报错 */
export function readStorage(r: Reader, workspaceId: string, durableSessionId: string) {
  const tx: SessionTransaction = (mode, fn) => {
    if (mode === 'commit') throw new Error('read-only AI session storage');
    return fn(r.client);
  };
  return PgStorage.open({ workspaceId, durableSessionId }, tx);
}

interface Conv {
  id: number;
  parent?: { conversationId: number; at: number };
  /** 第一条自己的条目是 cc.fork 时，它开的是哪个话题 */
  forkOf?: string;
  /** 还没有自己的条目：分出来以后没来得及问就崩了，不算一个版本 */
  empty: boolean;
  /** 自己最后一条的编号 */
  last: number;
}

/** 写入单位里所有对话，带分叉点和「是不是另一个话题的起点」 */
export async function conversations(
  r: Reader,
  durableSessionId: string,
): Promise<Map<number, Conv>> {
  const { rows } = await r.client.query<{
    record: Conv;
    is_fork: boolean | null;
    fork_of: string | null;
    empty: boolean;
    last: string | null;
  }>(
    `select c.record, f.kind = $2 and f.fork_of is not null as is_fork, f.fork_of, f.kind is null as empty,
       (select max(e.id) from ai_record_entries e
        where e.durable_session_id = c.durable_session_id and e.conversation_id = c.id) as last
     from ai_record_conversations c
     left join lateral (
       select e.record ->> 'kind' as kind, e.record -> 'data' ->> 'session_id' as fork_of
       from ai_record_entries e
       where e.durable_session_id = c.durable_session_id and e.conversation_id = c.id
       order by e.id limit 1) f on true
     where c.durable_session_id = $1`,
    [durableSessionId, AI_FORK_ENTRY],
  );
  return new Map(
    rows.map((x) => [
      Number(x.record.id),
      {
        id: Number(x.record.id),
        parent: x.record.parent && {
          conversationId: Number(x.record.parent.conversationId),
          at: Number(x.record.parent.at),
        },
        forkOf: x.is_fork ? (x.fork_of ?? undefined) : undefined,
        empty: x.empty,
        last: Number(x.last ?? 0),
      },
    ]),
  );
}

/**
 * 一个话题的全部对话（各个版本）：从它的起点往下，碰到别的话题的起点就不再往下。起点是根对话，或者第一条是写着
 * 这个话题的 cc.fork 的那条分叉。
 */
export function family(convs: Map<number, Conv>, sessionId: string, current: number): Set<number> {
  // 分叉时崩了再来可能留下两条起点，以现在看的这条往上找到的为准
  const lineage = new Set<number>();
  for (let c = convs.get(current); c; c = c.parent && convs.get(c.parent.conversationId))
    lineage.add(c.id);
  const start =
    [...convs.values()].find((c) => c.forkOf === sessionId && lineage.has(c.id))?.id ?? 1;
  const out = new Set<number>([start]);
  for (let grew = true; grew;) {
    grew = false;
    for (const c of convs.values())
      if (!out.has(c.id) && c.parent && out.has(c.parent.conversationId) && !c.forkOf) {
        out.add(c.id);
        grew = true;
      }
  }
  return out;
}

/** 一条对话往上到根：每一段是哪条对话、看到它的第几条为止 */
function lineageOf(convs: Map<number, Conv>, conversationId: number) {
  const out: { id: number; upper: number }[] = [];
  let upper = Number.MAX_SAFE_INTEGER;
  for (let c = convs.get(conversationId); c; c = c.parent && convs.get(c.parent.conversationId)) {
    out.push({ id: c.id, upper });
    if (c.parent) upper = c.parent.at;
  }
  return out;
}

/** 接着读时往前多看几条：认版本，认重新答之前断过几次 */
const LOOK_BACK = 20;

/** 第 at 条之前紧挨着的、答到一半出错的那几条：这条是重新答的，那几条不留。它们可能早一步推给页面了，所以要写明 */
function cutBefore(all: EntryRecord[], at: number): number[] {
  const ids: number[] = [];
  for (let i = at - 1; i >= 0; i--) {
    const e = all[i]!;
    const m = e.model?.[0] as { stopReason?: string } | undefined;
    if (e.kind !== 'pi.assistant' || m?.stopReason !== 'error') break;
    ids.push(Number(e.id));
  }
  return ids;
}

/** 整理掉了多少条：摘要起点之前，这条对话看得到的用户的话和回答 */
async function coveredBy(
  r: Reader,
  durableSessionId: string,
  convs: Map<number, Conv>,
  conversationId: number,
  head: number,
) {
  const line = lineageOf(convs, conversationId);
  const { rows } = await r.client.query<{ n: number }>(
    `select count(*)::int as n from ai_record_entries e
     join unnest($2::bigint[], $3::bigint[]) as l(conv, upper) on e.conversation_id = l.conv and e.id <= l.upper
     where e.durable_session_id = $1 and e.id < $4 and e.record ->> 'kind' = any($5::text[])`,
    [
      durableSessionId,
      line.map((x) => x.id),
      line.map((x) => x.upper),
      head,
      [...ASKED_KINDS, 'pi.assistant'],
    ],
  );
  return rows[0]?.n ?? 0;
}

/** 一句话之后的回答有哪些版本：在它前一条处分出来的、属于这个话题的对话，加上这句话本来所在的对话 */
export function versionsOf(
  convs: Map<number, Conv>,
  mine: Set<number>,
  user: { id: number; conversationId: number },
  prev: { id: number; conversationId: number },
): number[] {
  const out = new Set<number>();
  if (mine.has(user.conversationId)) out.add(user.conversationId);
  // 最早那一版：前一条所在的对话自己在它后面还有条目
  const owner = convs.get(prev.conversationId);
  if (owner && mine.has(owner.id) && owner.last > prev.id) out.add(owner.id);
  for (const c of convs.values())
    if (mine.has(c.id) && !c.empty && c.parent?.at === prev.id) out.add(c.id);
  return [...out].sort((a, b) => a - b);
}

/**
 * 换到某个版本时绑哪条对话：这个版本往下、还看得到这句话的对话里最新的一条（在那个版本里接着聊过就回到聊到的
 * 地方）。`from` 是这句话在那个版本里的条目编号。
 */
export function latestWithin(
  convs: Map<number, Conv>,
  mine: Set<number>,
  version: number,
  from: number,
): number {
  const out = new Set([version]);
  for (let grew = true; grew;) {
    grew = false;
    for (const c of convs.values())
      if (
        !out.has(c.id) &&
        mine.has(c.id) &&
        !c.empty &&
        c.parent &&
        out.has(c.parent.conversationId) &&
        c.parent.at >= from
      ) {
        out.add(c.id);
        grew = true;
      }
  }
  return Math.max(...out);
}

/** 会话记录里认它的结果画分段线（core-tools.ts）；结果文字就是段名 */
export const TOPIC_TOOL = 'start_topic';

/** 工具除了给模型的文字，另外交出来给人看的卡（pi-durable 存在结果的 details 里，模型看不到） */
/** 工具交给人看的几样，原样带到条目上 */
const pick = <K extends keyof ToolCards>(c: ToolCards | undefined, keys: K[]) =>
  Object.fromEntries(keys.flatMap((k) => (c?.[k] === undefined ? [] : [[k, c[k]]]))) as Pick<
    ToolCards,
    K
  >;

export interface ToolCards {
  /** 看的是哪一个（附件名） */
  about?: string;
  /** 改了什么，一句话；做到一半发现不能做的带上 refused */
  did?: string;
  refused?: true;
  /** 要改的地方别人刚改过，先没动（docs/10 §13.4） */
  not_run?: true;
  /** 点了确认才发现内容和卡上写的不一样 */
  changed?: true;
  /** 放到后台接着做了；有结果以后看认领 */
  working?: true;
  layout_draft?: LayoutDraftCard;
  form?: Omit<AiFormCard, 'done'>;
  suggestion?: AiSuggestion;
  explanation?: AiExplanation;
  change?: AiFileChange;
  command?: AiCommandRun;
  question?: AiQuestion;
  /** 想停下来问但没让问的：缺的是什么 */
  missing?: string;
  steps?: StepNote[];
  task_session_id?: string;
  request_id?: string;
  /** 交给了一个项目：是哪一次；交给了谁、那边怎么样由读的一方补 */
  handoff?: string;
  /** 教一次：哪张单从哪到哪、记了哪一条；显示什么由读的一方按本人此刻的权限补 */
  taught?: TaughtRecord;
  /** 做完能撤回的：是哪一次；撤没撤过由读的一方补 */
  run?: string;
  /** 撤回了前面哪几件 */
  undid?: string[];
  /** 打开了工作台的哪里（docs/10 §3.6） */
  open?: AiOpen;
  /** 查了一次服务器日志：只有是哪一次和找到几条，日志里写的不在这里（§16.23.1 第 23 条） */
  log_lookup?: { id: string; found: number };
}

/** 一页会话记录整理成显示用的条目；最早的在前 */
export async function transcript(
  r: Reader,
  o: {
    workspaceId: string;
    durableSessionId: string;
    sessionId: string;
    conversationId: number;
    /** 分叉出来的话题从哪一条起是自己的；之前的是原话题的，不能重答、没有版本 */
    forkedFrom: number | null;
    before?: number;
    /** 只要提交序号大于它的（实时推送补新内容）；和 before 二选一 */
    afterSeq?: number;
    limit: number;
  },
): Promise<{
  items: AiItem[];
  hasMore: boolean;
  headSeq: number;
  /** 教过的：条目编号 → 存着的，调用方补成卡 */
  taught: Map<number, TaughtRecord>;
  /** 哪条是查日志、查的是哪一次 */
  lookups: Map<number, string>;
  /** 哪条能撤回、是哪一次 */
  runs: Map<number, string>;
  /** 哪条交给了别的项目、是哪一次 */
  handoffs: Map<number, string>;
  /** 哪句是从别处交过来的 */
  handed: Map<number, HandedOver>;
}> {
  const storage = await readStorage(r, o.workspaceId, o.durableSessionId);
  const head = await r.client.query<{ seq: string }>(
    'select next_seq - 1 as seq from ai_durable_sessions where id = $1',
    [o.durableSessionId],
  );
  const headSeq = Number(head.rows[0]?.seq ?? 0);
  const conversationId = o.conversationId as ConversationId;
  // 刚建的会话，worker 还没打开过：根对话还不存在
  const known = await r.client.query(
    'select 1 from ai_record_conversations where durable_session_id = $1 and id = $2',
    [o.durableSessionId, o.conversationId],
  );
  const taught = new Map<number, TaughtRecord>();
  const lookups = new Map<number, string>();
  const runs = new Map<number, string>();
  const handoffs = new Map<number, string>();
  const handed = new Map<number, HandedOver>();
  const more = { taught, lookups, runs, handoffs, handed };
  if (!known.rowCount) return { items: [], hasMore: false, headSeq, ...more };
  let all: EntryRecord[];
  let shown: EntryRecord[];
  let hasMore: boolean;
  if (o.afterSeq !== undefined) {
    const { rows } = await r.client.query<{ id: string | null }>(
      'select min(id) as id from ai_record_entries where durable_session_id = $1 and commit_seq > $2',
      [o.durableSessionId, o.afterSeq],
    );
    const first = rows[0]?.id ? Number(rows[0].id) : undefined;
    if (first === undefined) return { items: [], hasMore: false, headSeq, ...more };
    const page = await storage.scanEntries(
      { conversationId, minEntryId: first as never, order: 'ascending' },
      o.limit,
      undefined,
    );
    const before = await storage.scanEntries(
      { conversationId, maxEntryId: (first - 1) as never },
      LOOK_BACK,
      undefined,
    );
    all = [...before.items.toReversed(), ...page.items];
    shown = [...page.items];
    hasMore = page.next !== undefined;
  } else {
    // 多取一条：第一句话的前一条用来认版本
    const page = await storage.scanEntries(
      { conversationId, ...(o.before ? { maxEntryId: (o.before - 1) as never } : {}) },
      o.limit + 1,
      undefined,
    );
    hasMore = page.items.length > o.limit || page.next !== undefined;
    all = [...page.items].reverse();
    shown = all.slice(Math.max(0, all.length - o.limit));
  }
  const seqs = new Map<number, number>();
  const readSeqs = async (ids: number[]) => {
    if (!ids.length) return;
    const { rows } = await r.client.query<{ id: string; commit_seq: string }>(
      `select id, commit_seq from ai_record_entries where durable_session_id = $1 and id = any($2::bigint[])`,
      [o.durableSessionId, ids],
    );
    for (const x of rows) seqs.set(Number(x.id), Number(x.commit_seq));
  };
  await readSeqs(all.map((e) => Number(e.id)));
  if (o.afterSeq !== undefined)
    shown = shown.filter((e) => (seqs.get(Number(e.id)) ?? 0) > o.afterSeq!);

  // 动过东西的调用：出口认领里不是只读的
  const callKeys = all.filter((e) => e.byTaskId !== undefined).map((e) => String(e.byTaskId));
  const writes = new Set<string>();
  const claims = new Map<string, { effect: string; status: string; resultRef: string | null }>();
  if (callKeys.length) {
    const { rows } = await r.client.query<{
      call_key: string;
      effect: string;
      status: string;
      resultRef: string | null;
    }>(
      `select call_key, effect_class effect, status, result_ref "resultRef" from ai_outlet_claims
       where durable_session_id = $1 and call_key = any($2::text[])`,
      [o.durableSessionId, callKeys],
    );
    for (const x of rows) {
      claims.set(x.call_key, x);
      if (x.effect !== 'read') writes.add(x.call_key);
    }
  }

  // 只补新内容时，动过东西的那次调用和它答的那句话可能不在同一批：那句话已经推过，写着「能重答」，要带上它再推一次
  if (o.afterSeq !== undefined) {
    const wrote = shown.findIndex(
      (e) => e.byTaskId !== undefined && writes.has(String(e.byTaskId)),
    );
    const first = shown[0];
    if (wrote >= 0 && first && !shown.slice(0, wrote).some((e) => askOf(e))) {
      const back = await storage.scanEntries(
        { conversationId, maxEntryId: (Number(first.id) - 1) as never },
        o.limit,
        undefined,
      );
      const i = back.items.findIndex((e) => askOf(e));
      const question = back.items[i];
      if (question) {
        all = [...back.items.slice(0, i + 2).reverse(), ...shown];
        shown = [question, ...shown];
        await readSeqs([Number(question.id)]);
      }
    }
  }

  const convs = await conversations(r, o.durableSessionId);
  const mine = family(convs, o.sessionId, o.conversationId);

  const items: AiItem[] = [];
  let lastUser: AiItem | undefined;
  /** 这一回合里备用模型说的最近一句 */
  let backed: AiItem | null = null;
  for (const e of shown) {
    const at = all.indexOf(e);
    const m = e.model?.[0];
    const ts = (m as { timestamp?: number } | undefined)?.timestamp;
    const base = {
      id: Number(e.id),
      seq: seqs.get(Number(e.id)) ?? 0,
      at: typeof ts === 'number' ? new Date(ts).toISOString() : null,
    };
    if (e.kind === AI_TASK_BRIEF_ENTRY) {
      items.push({ ...base, kind: 'brief', text: '', brief: e.data as unknown as AiTaskBrief });
      continue;
    }
    if (e.kind === AI_WORKFLOW_MATERIAL_ENTRY) {
      const data = e.data as {
        text?: string;
        round_no?: number;
        hidden?: boolean;
        merged?: boolean;
      } | null;
      // 系统叫它接着做的话（断了自己接上、去做先没做的那件），给 AI 看的
      if (data?.hidden) continue;
      const roundNo =
        typeof data?.round_no === 'number' && data.round_no >= 1 ? Math.floor(data.round_no) : 1;
      items.push({
        ...base,
        kind: 'material',
        text: typeof data?.text === 'string' ? data.text : '',
        material: { round_no: roundNo, ...(data?.merged ? { merged: true as const } : {}) },
      });
      continue;
    }
    if (e.kind === AI_REPORT_ENTRY) {
      items.push({ ...base, kind: 'report', text: '', report: e.data as unknown as AiReport });
      continue;
    }
    const asked = askOf(e);
    if (asked) {
      const own = o.forkedFrom === null || Number(e.id) > o.forkedFrom;
      const before = at > 0 ? all[at - 1] : undefined;
      const prev = before && Number(before.id);
      let versions: AiItem['versions'] = null;
      if (own && prev !== undefined) {
        const list = versionsOf(
          convs,
          mine,
          { id: Number(e.id), conversationId: Number(e.conversationId) },
          { id: prev, conversationId: Number(before!.conversationId) },
        );
        // 这句话就在其中一版自己的条目里；它不在任何一版自己的条目里时，就是最早那一版（前一条所在的对话）
        if (list.length > 1)
          versions = {
            at: Math.max(1, list.indexOf(Number(e.conversationId)) + 1),
            of: list.length,
          };
      }
      lastUser = {
        ...base,
        kind: 'user',
        text: asked.text,
        ...(asked.refs ? { refs: asked.refs } : {}),
        ...(asked.text.includes(SECRET_MASK) ? { masked: true } : {}),
        ...(asked.handoff?.recorded ? { recorded: true as const } : {}),
        // 只留了记录的那句没有回答，也就没有重答
        read_only: own && prev !== undefined && !asked.handoff?.recorded,
        versions,
      };
      if (asked.handoff) handed.set(base.id, asked.handoff);
      items.push(lastUser);
      backed = null;
    } else if (e.kind === 'pi.assistant') {
      const text = textOf(m);
      const { stopReason: stop, errorMessage } = (m ?? {}) as {
        stopReason?: string;
        errorMessage?: string;
      };
      const over = cutBefore(all, at);
      while (over.includes(items.at(-1)?.id ?? -1)) items.pop();
      // 用量用完，这次没有问模型：没有回答可看，后面那句会说清楚
      if (!text && errorMessage?.includes(USED_UP)) continue;
      if (text || stop === 'aborted' || stop === 'error') {
        const said: AiItem = {
          ...base,
          kind: 'assistant',
          text,
          aborted: stop === 'aborted' || stop === 'error',
          ...(over.length ? { replaces: over } : {}),
        };
        // 「这句是备用模型答的」一回合只写一次，写在最后那句下面
        if (text && byBackup(m as { provider?: string })) {
          if (backed) delete backed.backup;
          said.backup = true;
          backed = said;
        }
        items.push(said);
      }
    } else if (e.kind === 'pi.tool-result') {
      const tr = m as { toolName?: string; isError?: boolean; details?: ToolCards };
      // 重新答的那次没说话、直接去用功能：由它的结果写明顶替
      const asker = all.findLastIndex((x, i) => i < at && x.kind === 'pi.assistant');
      const over = asker < 0 ? [] : cutBefore(all, asker);
      // 分段线：结果文字就是段名
      if (tr.toolName === TOPIC_TOOL) {
        if (!tr.isError)
          items.push({
            ...base,
            kind: 'segment',
            text: textOf(m),
            ...(over.length ? { replaces: over } : {}),
          });
        continue;
      }
      if (tr.details?.taught) taught.set(base.id, tr.details.taught);
      if (tr.details?.log_lookup) lookups.set(base.id, tr.details.log_lookup.id);
      if (tr.details?.run) runs.set(base.id, tr.details.run);
      if (tr.details?.handoff) handoffs.set(base.id, tr.details.handoff);
      if (lastUser && e.byTaskId !== undefined && writes.has(String(e.byTaskId)))
        lastUser.read_only = false;
      // 改满了没做的那一步不单列，停下的那句话说了后面的还没做
      if (textOf(m).includes(TOO_MANY)) continue;
      items.push({
        ...base,
        kind: 'tool',
        text: '',
        ...(over.length ? { replaces: over } : {}),
        tool: {
          name: tr.toolName ?? '',
          outcome: outcomeOf(claims.get(String(e.byTaskId)), tr.details),
          ...(tr.details?.about ? { about: tr.details.about } : {}),
          ...(tr.details?.did ? { did: tr.details.did } : {}),
          ...(tr.details?.changed ? { changed: true } : {}),
        },
        ...(tr.details?.steps ? { steps: shownSteps(tr.details.steps) } : {}),
        ...(tr.details?.suggestion ? { suggestion: tr.details.suggestion } : {}),
        ...(tr.details?.explanation ? { explanation: tr.details.explanation } : {}),
        ...(tr.details?.form ? { form: { ...tr.details.form, done: false } } : {}),
        ...pick(tr.details, [
          'change',
          'command',
          'question',
          'layout_draft',
          'task_session_id',
          'request_id',
          'undid',
          'open',
        ]),
      });
    } else if (e.kind === AI_TURN_END_ENTRY) {
      const d = e.data as unknown as AiTurnEnd;
      items.push({
        ...base,
        kind: 'turn_end',
        text: '',
        end: {
          reason: d.reason,
          calls: d.calls.map(({ tool, outcome }) => ({ tool, outcome })),
          ...(d.admins ? { admins: d.admins } : {}),
        },
      });
    } else if (e.kind === 'pi.compaction' && e.head !== undefined) {
      items.push({
        ...base,
        kind: 'compaction',
        text: '',
        covered: await coveredBy(
          r,
          o.durableSessionId,
          convs,
          Number(e.conversationId),
          Number(e.head),
        ),
      });
    }
  }
  return { items, hasMore, headSeq, ...more };
}
