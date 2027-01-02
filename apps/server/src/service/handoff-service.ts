// 交给项目（docs/10 §17.16 第 11～15 条）：人在全局 AI、别的程序或者一个项目里说的事归另一个项目管，原话和附件一字不改地
// 投进他在那个项目里的对话，那边当成他说的话接着做。那边因为这句话开了哪几件记着，交过来的那段对话里现算着列出来，做完
// 由系统写一行，不再叫 AI 回答。
import {
  isTalk,
  type AiHandedFrom,
  type AiHandoff,
  type AiItem,
  type AiOpenedRef,
  type AiSessionKind,
} from '@cloudcraft/core-protocol';
import type { EntryRecord } from '@cloudcraft/durable-session';
import { and, asc, desc, eq, gte, inArray, isNull, lte, sql } from 'drizzle-orm';
import { postAiInbox } from '../ai/inbox.ts';
import { ASKED_KINDS, askOf, type Ask, type HandedOver } from '../ai/refs.ts';
import type { Orm, Tx } from '../db/client.ts';
import type { SpokenVia } from '../db/events.ts';
import {
  actionRuns,
  aiHandoffs,
  aiOpenedItems,
  aiRecordEntries,
  aiSessions,
  projects,
  tickets,
} from '../db/schema/index.ts';
import { projectSession } from './ai-colleague-service.ts';
import { ApiFailure } from './errors.ts';
import { projectNamed } from './named.ts';
import { itemStates, refKey, reportLine } from './opened-item-service.ts';

/** 一个回合里最多交给几个项目 */
export const HANDOFFS_PER_TURN = 5;

/** 这一回合人说的一句，和它在会话记录里的编号 */
export interface SpokenLine {
  entryId: number;
  ask: Ask;
}

type Session = typeof aiSessions.$inferSelect;
const sessionRow = async (tx: Tx, id: string): Promise<Session> =>
  (await tx.select().from(aiSessions).where(eq(aiSessions.id, id)))[0]!;

/** 原话和附件照搬；点卡片按钮是对着原来那张卡说的，带过去没有用 */
function wordsOf(lines: SpokenLine[]): Ask {
  const refs = lines.flatMap((l) => l.ask.refs ?? []).filter((r) => r.kind !== 'card_action');
  return {
    text: lines.map((l) => l.ask.text).join('\n\n'),
    ...(refs.length ? { refs } : {}),
  };
}

const fromOf = (s: Session): HandedOver['from'] => ({
  kind: s.projectId ? 'project' : s.accessKeyId ? 'outside' : 'main',
  session_id: s.id,
  ...(s.projectId ? { project_id: s.projectId } : {}),
});

async function noteHandoff(
  tx: Tx,
  from: Session,
  entryId: number,
  to: Session,
  about: string | null,
): Promise<{ id: string; fresh: boolean }> {
  const key = and(
    eq(aiHandoffs.fromSessionId, from.id),
    eq(aiHandoffs.fromEntryId, entryId),
    eq(aiHandoffs.toSessionId, to.id),
  );
  const [made] = await tx
    .insert(aiHandoffs)
    .values({
      workspaceId: from.workspaceId,
      fromSessionId: from.id,
      fromEntryId: entryId,
      toSessionId: to.id,
      about,
    })
    .onConflictDoNothing()
    .returning({ id: aiHandoffs.id });
  if (made) return { id: made.id, fresh: true };
  const [had] = await tx.select({ id: aiHandoffs.id }).from(aiHandoffs).where(key);
  return { id: had!.id, fresh: false };
}

/**
 * 把这一回合人说的话交给一个项目。同一句话交给同一个项目只有一次，再交得到上次那条；这回合后来又说了的，只交后来那句。
 * 看不到的项目和不存在的说同一句话。
 */
export async function handToProject(
  tx: Tx,
  who: { userId: string; workspaceId: string },
  o: {
    sessionId: string;
    /** 项目的名字或编号 */
    project: string;
    about: string | null;
    said: SpokenLine[];
    via: SpokenVia | null;
  },
): Promise<{ id: string; name: string; here: boolean }> {
  const projectId = await projectNamed(tx, o.project, 'project.named');
  const [p] = await tx
    .select({ name: projects.name })
    .from(projects)
    .where(eq(projects.id, projectId));
  const name = p!.name;
  const from = await sessionRow(tx, o.sessionId);
  if (from.projectId === projectId) return { id: '', name, here: true };
  const first = o.said[0];
  if (!first) throw new ApiFailure(409, 'ai.handoff_not_said');
  const to = await projectSession(tx, who, projectId);
  // 同一回合里几次交接一次一次来，数得才对
  await tx.execute(
    sql`select pg_advisory_xact_lock(hashtext('cc:handoff'), hashtext(${o.sessionId}))`,
  );
  const made = await tx
    .select()
    .from(aiHandoffs)
    .where(and(eq(aiHandoffs.fromSessionId, from.id), gte(aiHandoffs.fromEntryId, first.entryId)))
    .orderBy(desc(aiHandoffs.fromEntryId));
  const last = made.find((h) => h.toSessionId === to.id);
  const lines = o.said.filter((l) => l.entryId > (last?.fromEntryId ?? 0));
  if (!lines.length) return { id: last!.id, name, here: false };
  if (made.length >= HANDOFFS_PER_TURN)
    throw new ApiFailure(409, 'ai.handoff_too_many', { n: HANDOFFS_PER_TURN });
  const { id } = await noteHandoff(tx, from, lines.at(-1)!.entryId, to, o.about);
  const handoff: HandedOver = { id, from: fromOf(from), about: o.about };
  await postAiInbox(tx, {
    sessionId: to.id,
    clientMsgId: `handoff:${id}`,
    kind: 'message',
    ...(o.via ? { channel: o.via } : {}),
    payload: { ...wordsOf(lines), handoff },
  });
  await touched(tx, to.id);
  return { id, name, here: false };
}

const touched = (tx: Tx, sessionId: string) =>
  tx
    .update(aiSessions)
    .set({ updatedAt: sql`now()` })
    .where(eq(aiSessions.id, sessionId));

/**
 * 从不知道是哪个项目的对话里提的问题，后来认出了项目、建了单（第 15 条）：在那个项目的对话里留一份原话，只写记录，
 * 不叫 AI 回答；以后那边细说，这边只写一行。认不出是照哪句话提的（页面上点的）就不搬。搬了的答要叫醒的写入单位
 */
export async function movePlaced(
  tx: Tx,
  from: Session,
  row: typeof aiOpenedItems.$inferSelect,
  ticketId: string,
): Promise<string | null> {
  const [t] = await tx
    .select({ projectId: tickets.projectId })
    .from(tickets)
    .where(eq(tickets.id, ticketId));
  const [run] = await tx
    .select({ entryId: actionRuns.entryId, via: actionRuns.saidVia })
    .from(actionRuns)
    .where(
      and(
        eq(actionRuns.sessionId, from.id),
        sql`${actionRuns.result} ->> 'request_id' = ${row.refId}`,
      ),
    )
    .orderBy(asc(actionRuns.createdAt))
    .limit(1);
  if (!t?.projectId || !run?.entryId) return null;
  const [e] = await tx
    .select({ record: aiRecordEntries.record })
    .from(aiRecordEntries)
    .where(
      and(
        eq(aiRecordEntries.durableSessionId, from.durableSessionId),
        eq(aiRecordEntries.id, run.entryId),
      ),
    );
  const ask = e && askOf(e.record as EntryRecord);
  if (!ask) return null;
  const who = { userId: from.ownerUserId!, workspaceId: from.workspaceId };
  const to = await projectSession(tx, who, t.projectId);
  const { id, fresh } = await noteHandoff(tx, from, run.entryId, to, null);
  if (fresh) {
    const handoff: HandedOver = { id, from: fromOf(from), about: null, recorded: true };
    await postAiInbox(tx, {
      sessionId: to.id,
      clientMsgId: `handoff:${id}`,
      kind: 'record',
      ...(run.via ? { channel: run.via } : {}),
      payload: { ...wordsOf([{ entryId: run.entryId, ask }]), handoff },
    });
    await touched(tx, to.id);
  }
  await tx
    .insert(aiOpenedItems)
    .values({
      workspaceId: from.workspaceId,
      sessionId: to.id,
      refType: row.refType,
      refId: row.refId,
      handoffId: id,
    })
    .onConflictDoNothing();
  await tx
    .update(aiOpenedItems)
    .set({ closedAt: sql`now()` as never, updatedAt: sql`now()` })
    .where(eq(aiOpenedItems.id, row.id));
  return to.durableSessionId;
}

/**
 * 这句话是哪次交过来的。答 AI 一句「哪个页面」的也算：前一句是交过来的、还没因为它开过东西，就记在它名下
 */
export async function handoffBehind(
  tx: Tx,
  sessionId: string,
  entryId: number | null | undefined,
): Promise<string | null> {
  if (!entryId) return null;
  const rows = await tx
    .select({ id: sql<string | null>`${aiRecordEntries.record} -> 'data' -> 'handoff' ->> 'id'` })
    .from(aiRecordEntries)
    .innerJoin(aiSessions, eq(aiSessions.durableSessionId, aiRecordEntries.durableSessionId))
    .where(
      and(
        eq(aiSessions.id, sessionId),
        lte(aiRecordEntries.id, entryId),
        inArray(sql`${aiRecordEntries.record} ->> 'kind'`, ASKED_KINDS),
      ),
    )
    .orderBy(desc(aiRecordEntries.id))
    .limit(2);
  if (rows[0]?.id) return rows[0].id;
  const before = rows[1]?.id;
  if (!before) return null;
  const opened = await tx.$count(aiOpenedItems, eq(aiOpenedItems.handoffId, before));
  return opened ? null : before;
}

// ---------- 显示 ----------

/**
 * 读对话时补上：交给了哪个项目、那边开了哪几件现在怎么样；交过来的那句从哪来。都按本人现在的权限算，看不到那个
 * 项目了就不说它的名字，也不列
 */
export async function fillHandoffs(
  orm: Tx | Orm,
  userId: string,
  t: { items: AiItem[]; handoffs: Map<number, string>; handed: Map<number, HandedOver> },
): Promise<void> {
  const tx = orm as Tx;
  const ids = [...new Set(t.handoffs.values())];
  const rows = ids.length
    ? await tx
        .select({ h: aiHandoffs, project: { id: projects.id, name: projects.name } })
        .from(aiHandoffs)
        .innerJoin(aiSessions, eq(aiSessions.id, aiHandoffs.toSessionId))
        .innerJoin(projects, eq(projects.id, aiSessions.projectId))
        .where(
          and(
            inArray(aiHandoffs.id, ids),
            eq(aiSessions.ownerUserId, userId),
            isNull(projects.deletedAt),
          ),
        )
    : [];
  const opened = rows.length
    ? await tx
        .select()
        .from(aiOpenedItems)
        .where(
          inArray(
            aiOpenedItems.handoffId,
            rows.map((r) => r.h.id),
          ),
        )
        .orderBy(asc(aiOpenedItems.createdAt), asc(aiOpenedItems.id))
    : [];
  const refOf = (o: (typeof opened)[number]) => ({ type: o.refType, id: o.refId }) as AiOpenedRef;
  const now = await itemStates(tx, opened.map(refOf));
  const from = [...t.handed.values()].flatMap((h) => h.from.project_id ?? []);
  const names = new Map(
    from.length
      ? (
          await tx
            .select({ id: projects.id, name: projects.name })
            .from(projects)
            .where(and(inArray(projects.id, from), isNull(projects.deletedAt)))
        ).map((p) => [p.id, p.name])
      : [],
  );
  for (const x of t.items) {
    const row = rows.find((r) => r.h.id === t.handoffs.get(x.id));
    if (row)
      x.handoff = {
        id: row.h.id,
        project: row.project,
        session_id: row.h.toSessionId,
        about: row.h.about,
        items: opened.flatMap((o) => {
          const at = o.handoffId === row.h.id ? now.get(refKey(refOf(o))) : undefined;
          return at ? [reportLine(at)] : [];
        }),
      } satisfies AiHandoff;
    const handed = t.handed.get(x.id);
    if (handed)
      x.handed_from = {
        kind: handed.from.kind,
        name: names.get(handed.from.project_id ?? '') ?? null,
        session_id: handed.from.session_id,
        about: handed.about,
      } satisfies AiHandedFrom;
  }
}

/** 只查和分派的那两种：不是等到了的，只写一行，不叫 AI 回答 */
export const onlyNotes = (kind: string) =>
  isTalk(kind) && ((kind as AiSessionKind) === 'main' || (kind as AiSessionKind) === 'outside');
