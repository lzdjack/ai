// 从打回里学（docs/06 §16.20.1 第 26 条）的数据访问：人纠正过的地方直接查现有记录，不另存一份。
import type { LessonUse } from '@cloudcraft/core-protocol';
import { and, eq, gt, inArray, isNull, or, sql } from 'drizzle-orm';
import type { Tx } from '../db/client.ts';
import { projects, sharedLessons, users, workItems } from '../db/schema/index.ts';

/** 起草一句的活（work_items.kind） */
export const LESSON_DRAFT = 'lesson_draft';

/** 人纠正过一次 */
export interface Correction {
  at: Date;
  ticketId: string;
  ticketNo: string;
  ticketTitle: string;
  /** 他说的，或者他把什么改成了什么 */
  said: string;
  by: { id: string; name: string };
}

interface Row extends Record<string, unknown> {
  at: string;
  ticket_id: string;
  no: string;
  title: string;
  by_id: string;
  by_name: string;
}
const base = (r: Row) => ({
  at: new Date(r.at),
  ticketId: r.ticket_id,
  ticketNo: r.no,
  ticketTitle: r.title,
  by: { id: r.by_id, name: r.by_name },
});

/** 一次最多看这么多条 */
const RECENT_MAX = 20;
const NO = sql`coalesce(t.external_key, 'M-' || t.seq_no)`;

/** 审核打回的意见；category 为空的是没选分类的 */
export async function reviewRejections(
  tx: Tx,
  projectId: string,
  category: string | null,
  days: number,
): Promise<Correction[]> {
  const { rows } = await tx.execute<Row & { said: string }>(sql`
    select v.updated_at as at, t.id as ticket_id, ${NO} as no, t.title, v.comment as said,
           u.id as by_id, u.display_name as by_name
      from reviews v
      join rounds r on r.id = v.round_id
      join users u on u.id = v.reviewer_id
      join tickets t on t.id = r.ticket_id and t.deleted_at is null
     where v.project_id = ${projectId}::uuid and v.result = 'rejected' and v.comment is not null
       and v.reject_category is not distinct from ${category}::text
       and v.updated_at > now() - make_interval(days => ${days})
     order by v.updated_at desc limit ${RECENT_MAX}`);
  return rows.map((r) => ({ ...base(r), said: r.said }));
}

/** 复测打回的意见；几个仓库一起测的是一次 */
export async function retestRejections(
  tx: Tx,
  projectId: string,
  days: number,
): Promise<Correction[]> {
  const { rows } = await tx.execute<Row & { said: string }>(sql`
    select c.decided_at as at, t.id as ticket_id, ${NO} as no, t.title, c.comment as said,
           u.id as by_id, u.display_name as by_name
      from (select distinct k.ticket_id, c.decided_at, c.comment, c.tester_id
              from test_records c join release_tasks k on k.id = c.release_task_id
             where c.project_id = ${projectId}::uuid and c.result = 'rejected'
               and c.comment is not null and c.deleted_at is null
               and c.decided_at > now() - make_interval(days => ${days})) c
      join tickets t on t.id = c.ticket_id and t.deleted_at is null
      join users u on u.id = c.tester_id
     order by c.decided_at desc limit ${RECENT_MAX}`);
  return rows.map((r) => ({ ...base(r), said: r.said }));
}

/**
 * 分诊的一个字段被人改过、撤销过的：每张单只看最后一次人动的；撤销自己刚改的不算纠正了 AI。
 * 换过地方的单算在它现在的项目里。
 */
export async function triageCorrections(
  tx: Tx,
  projectId: string,
  key: string,
  days: number,
): Promise<Correction[]> {
  const { rows } = await tx.execute<
    Row & { undone: boolean; now: string | string[] | null; was: string | string[] | null }
  >(sql`
    select x.created_at as at, t.id as ticket_id, ${NO} as no, t.title,
           x.action = 'undone' as undone, x.value as now, x.previous as was,
           u.id as by_id, u.display_name as by_name
      from (select d.*, lag(d.action) over w as before,
                   row_number() over (partition by d.ticket_id, d.by_user is not null
                                      order by d.created_at desc, d.id desc) as nth
              from triage_decisions d where d.key = ${key}
            window w as (partition by d.ticket_id order by d.created_at, d.id)) x
      join tickets t on t.id = x.ticket_id and t.deleted_at is null
      join users u on u.id = x.by_user
     where t.project_id = ${projectId}::uuid and x.by_user is not null and x.nth = 1
       and (x.action = 'changed' or (x.action = 'undone' and x.before in ('applied_auto', 'adopted')))
       and x.created_at > now() - make_interval(days => ${days})
     order by x.created_at desc limit ${RECENT_MAX}`);
  const names = await namesOf(
    tx,
    key,
    rows.flatMap((r) => [r.now, r.was]).filter((v) => typeof v === 'string'),
  );
  const say = (v: string | string[] | null) =>
    v === null || !v.length ? '-' : Array.isArray(v) ? v.join(', ') : (names.get(v) ?? v);
  return rows.map((r) => ({ ...base(r), said: `${say(r.was)} → ${say(r.now)}` }));
}

/** 记录里是编号的（项目、负责人）换成名字 */
async function namesOf(tx: Tx, key: string, ids: string[]): Promise<Map<string, string>> {
  if (!ids.length || (key !== 'project' && key !== 'assignee')) return new Map();
  const rows =
    key === 'project'
      ? await tx
          .select({ id: projects.id, name: projects.name })
          .from(projects)
          .where(inArray(projects.id, ids))
      : await tx
          .select({ id: users.id, name: users.displayName })
          .from(users)
          .where(inArray(users.id, ids));
  return new Map(rows.map((r) => [r.id, r.name]));
}

/** 这一类以前起草过的：有没有还在等人点头的、是不是刚被回绝或删掉、最近一次什么时候写的 */
export async function draftedOn(tx: Tx, topic: string, quietDays: number) {
  const { rows } = await tx.execute<{ waiting: boolean; quiet: boolean; last: string | null }>(sql`
    select coalesce(bool_or(status = 'pending' and deleted_at is null), false) as waiting,
           coalesce(bool_or(greatest(case when status = 'rejected' then decided_at end, deleted_at)
                              > now() - make_interval(days => ${quietDays})), false) as quiet,
           max(created_at) as last
      from shared_lessons where topic = ${topic}`);
  const r = rows[0]!;
  return { waiting: r.waiting, quiet: r.quiet, last: r.last ? new Date(r.last) : null };
}

/** 已经记着的和在等人点头的，同一用途的：修单用的看这个项目和全队的，分单用的全空间一起 */
export async function lessonsAround(tx: Tx, use: LessonUse, projectId: string) {
  return tx
    .select()
    .from(sharedLessons)
    .where(
      and(
        isNull(sharedLessons.deletedAt),
        inArray(sharedLessons.status, ['active', 'pending']),
        eq(sharedLessons.usedFor, use),
        use === 'fix'
          ? or(isNull(sharedLessons.projectId), eq(sharedLessons.projectId, projectId))
          : undefined,
      ),
    );
}

/** 今天（UTC）学用掉的 token */
export async function learningTokensToday(tx: Tx): Promise<number> {
  const [r] = await tx
    .select({
      n: sql<string>`coalesce(sum((payload->'usage'->>'input')::bigint + (payload->'usage'->>'output')::bigint), 0)`,
    })
    .from(workItems)
    .where(
      and(
        eq(workItems.kind, LESSON_DRAFT),
        gt(workItems.updatedAt, sql`date_trunc('day', now(), 'UTC')`),
      ),
    );
  return Number(r?.n ?? 0);
}

export async function workPayload<T>(tx: Tx, id: string): Promise<T> {
  const [r] = await tx
    .select({ payload: workItems.payload })
    .from(workItems)
    .where(eq(workItems.id, id));
  return r!.payload as T;
}

/** 这次用了多少，记在这件活上（app_assistant_usage 按「学习」合计） */
export async function noteUsage(
  tx: Tx,
  id: string,
  usage: { model: string; input: number; output: number; cache_read: number },
) {
  await tx
    .update(workItems)
    .set({
      payload: sql`${workItems.payload} || ${JSON.stringify({ usage })}::jsonb`,
      updatedAt: sql`now()`,
    })
    .where(eq(workItems.id, id));
}
