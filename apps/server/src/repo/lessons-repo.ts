// 「AI 记住的」的数据访问（docs/06 §16.20.1 第 9～16 条）：shared_lessons，和三处拼成的一个列表。
import type { LessonSource, LessonUse, RoundLesson } from '@cloudcraft/core-protocol';
import { LESSON_SIMILAR_MIN } from '@cloudcraft/core-protocol';
import { and, asc, desc, eq, inArray, isNotNull, isNull, ne, or, sql, type SQL } from 'drizzle-orm';
import type { Orm, Tx } from '../db/client.ts';
import { events } from '../db/events.ts';
import { rounds, sharedLessons, users, workspaceMembers } from '../db/schema/index.ts';

type AnyTx = Tx | Orm;
export type Lesson = typeof sharedLessons.$inferSelect;

/** 数上限和换掉旧的要一个接一个来，不然同时点头会超 */
export const lockLessons = (tx: Tx, ws: string) =>
  tx.execute(sql`select pg_advisory_xact_lock(hashtext('cc:lessons'), hashtext(${ws}))`);

const live = isNull(sharedLessons.deletedAt);
const inProject = (projectId: string | null) =>
  projectId ? eq(sharedLessons.projectId, projectId) : isNull(sharedLessons.projectId);

/** 在用的和等点头的 */
export const currentLessons = (tx: AnyTx): Promise<Lesson[]> =>
  tx
    .select()
    .from(sharedLessons)
    .where(
      and(inArray(sharedLessons.status, ['active', 'pending']), isNull(sharedLessons.deletedAt)),
    )
    .orderBy(sharedLessons.createdAt);

export async function lessonById(tx: AnyTx, id: string): Promise<Lesson | undefined> {
  const [row] = await tx
    .select()
    .from(sharedLessons)
    .where(and(eq(sharedLessons.id, id), live));
  return row;
}

/** 修单用的、生效的：这个项目的和全团队的 */
export async function fixLessonsOf(tx: AnyTx, projectId: string) {
  return tx
    .select()
    .from(sharedLessons)
    .where(
      and(
        live,
        eq(sharedLessons.status, 'active'),
        eq(sharedLessons.usedFor, 'fix'),
        or(isNull(sharedLessons.projectId), eq(sharedLessons.projectId, projectId)),
      ),
    );
}

/**
 * 本人的对话里用得上的：他看得到的、生效的，加上他自己教的、还在等人点头的（第 21 条「本人的 AI 马上能用」；
 * 认不定是他说的不算）。RLS 之外再按他现在看得到的项目过滤一次（第 48 条）
 */
export async function lessonsKnownTo(tx: AnyTx, userId: string, usedFor?: LessonUse) {
  const rows = await tx
    .select()
    .from(sharedLessons)
    .where(
      and(
        live,
        or(
          eq(sharedLessons.status, 'active'),
          and(
            eq(sharedLessons.status, 'pending'),
            eq(sharedLessons.proposedBy, userId),
            eq(sharedLessons.sourceTrust, 'trusted'),
          ),
        ),
        usedFor ? eq(sharedLessons.usedFor, usedFor) : undefined,
        or(
          isNull(sharedLessons.projectId),
          sql`${sharedLessons.projectId} = any(app_visible_to(${userId}::uuid))`,
        ),
      ),
    );
  // 自己教的新的一句还在等人点头，自己的 AI 就不再照旧的那句
  const instead = new Set(
    rows.flatMap((l) => (l.status === 'pending' ? (l.replacesId ?? []) : [])),
  );
  return rows.filter((l) => !instead.has(l.id));
}

/** 分单用的、生效的，按写下的先后 */
export async function selectTriageLessons(tx: AnyTx) {
  return tx
    .select({
      id: sharedLessons.id,
      text: sharedLessons.text,
      match: sharedLessons.match,
      projectId: sharedLessons.projectId,
    })
    .from(sharedLessons)
    .where(and(live, eq(sharedLessons.status, 'active'), eq(sharedLessons.usedFor, 'triage')))
    .orderBy(asc(sharedLessons.createdAt), asc(sharedLessons.id));
}

/** 说「提到这段话的单，代码在哪」的、生效的 */
export async function placeLessonsOf(tx: AnyTx, match: string) {
  return tx
    .select()
    .from(sharedLessons)
    .where(
      and(
        live,
        eq(sharedLessons.status, 'active'),
        eq(sharedLessons.usedFor, 'triage'),
        eq(sharedLessons.match, match),
      ),
    );
}

/** 这几张单上人指过地方、当场记下的，还生效着，新的在前 */
export async function placesLearnedFrom(tx: AnyTx, ticketIds: string[]) {
  if (!ticketIds.length) return [];
  return tx
    .select()
    .from(sharedLessons)
    .where(
      and(
        live,
        eq(sharedLessons.status, 'active'),
        eq(sharedLessons.usedFor, 'triage'),
        eq(sharedLessons.source, 'place'),
        inArray(sharedLessons.sourceTicketId, ticketIds),
      ),
    )
    .orderBy(desc(sharedLessons.createdAt), desc(sharedLessons.id));
}

/** 按编号取那句话（删掉的取不到） */
export async function lessonTexts(tx: AnyTx, ids: string[]): Promise<Map<string, string>> {
  if (!ids.length) return new Map();
  const rows = await tx
    .select({ id: sharedLessons.id, text: sharedLessons.text })
    .from(sharedLessons)
    .where(and(inArray(sharedLessons.id, ids), live));
  return new Map(rows.map((r) => [r.id, r.text]));
}

/** 按编号取是谁教的，和他是不是已经离开（删掉的、AI 自己学到的取不到） */
export async function lessonTeachers(
  tx: AnyTx,
  ids: string[],
): Promise<Map<string, { user_id: string; name: string; left: boolean }>> {
  if (!ids.length) return new Map();
  const rows = await tx
    .select({
      id: sharedLessons.id,
      user_id: users.id,
      name: users.displayName,
      member: workspaceMembers.id,
    })
    .from(sharedLessons)
    .innerJoin(users, eq(users.id, sharedLessons.proposedBy))
    .leftJoin(
      workspaceMembers,
      and(
        eq(workspaceMembers.workspaceId, sharedLessons.workspaceId),
        eq(workspaceMembers.userId, users.id),
        eq(workspaceMembers.status, 'active'),
        isNull(workspaceMembers.deletedAt),
      ),
    )
    .where(and(inArray(sharedLessons.id, ids), live));
  return new Map(
    rows.map((r) => [r.id, { user_id: r.user_id, name: r.name, left: r.member === null }]),
  );
}

/** 生效的几条：修单用的按范围数，分单用的全空间一起数（withAllProjects 里调） */
export async function countActive(
  tx: Tx,
  use: LessonUse,
  projectId: string | null,
  except: string | null = null,
) {
  return tx.$count(
    sharedLessons,
    and(
      live,
      eq(sharedLessons.status, 'active'),
      eq(sharedLessons.usedFor, use),
      use === 'fix' ? inProject(projectId) : undefined,
      except ? ne(sharedLessons.id, except) : undefined,
    ),
  );
}

export async function countPendingBy(tx: Tx, userId: string) {
  return tx.$count(
    sharedLessons,
    and(live, eq(sharedLessons.status, 'pending'), eq(sharedLessons.proposedBy, userId)),
  );
}

/** 最近一次改它的人 */
export async function lastEditor(tx: Tx, id: string): Promise<string | null> {
  const [e] = await tx
    .select({ name: users.displayName })
    .from(events)
    .leftJoin(users, eq(users.id, events.actorUserId))
    .where(and(eq(events.entityType, 'shared_lessons'), eq(events.entityId, id)))
    .orderBy(desc(events.seq))
    .limit(1);
  return e?.name ?? null;
}

/** 同一范围、同一用途里和这句话很像的，最像的在前 */
export async function similarLessons(
  tx: Tx,
  o: { text: string; use: LessonUse; projectId: string | null },
) {
  const score = sql<number>`bigm_similarity(${sharedLessons.text}, ${o.text})`;
  return tx
    .select({ id: sharedLessons.id, text: sharedLessons.text })
    .from(sharedLessons)
    .where(
      and(
        live,
        eq(sharedLessons.status, 'active'),
        eq(sharedLessons.usedFor, o.use),
        inProject(o.projectId),
        sql`${score} >= ${LESSON_SIMILAR_MIN}`,
      ),
    )
    .orderBy(sql`${score} desc`, asc(sharedLessons.id))
    .limit(5);
}

/** 一字不差的已经记着了，或者正等人点头；生效的在前 */
export async function alreadySaid(
  tx: Tx,
  o: { text: string; use: LessonUse; projectId: string | null },
): Promise<Lesson | undefined> {
  const [row] = await tx
    .select()
    .from(sharedLessons)
    .where(
      and(
        live,
        inArray(sharedLessons.status, ['active', 'pending']),
        eq(sharedLessons.usedFor, o.use),
        inProject(o.projectId),
        eq(sharedLessons.text, o.text),
      ),
    )
    .orderBy(asc(sharedLessons.status), asc(sharedLessons.createdAt))
    .limit(1);
  return row;
}

/** 这一条已经是全队的了：谁名下还留着原来那句，就删掉（第 20 条） */
export const dropShared = (tx: Tx, lessonId: string) =>
  tx.execute(sql`select app_memory_shared(${lessonId}::uuid)`);

/** 一个项目自己的、修单用的、生效的，按写下的先后 */
export const rulesOfPlace = (tx: AnyTx, projectId: string) =>
  tx
    .select({ id: sharedLessons.id, text: sharedLessons.text })
    .from(sharedLessons)
    .where(
      and(
        live,
        eq(sharedLessons.projectId, projectId),
        eq(sharedLessons.status, 'active'),
        eq(sharedLessons.usedFor, 'fix'),
      ),
    )
    .orderBy(asc(sharedLessons.createdAt), asc(sharedLessons.id));

/** 这几条里修单用的、生效的、说的是某个项目的（整理成 Skill 只收这种，第 27 条） */
export async function placeRules(tx: AnyTx, ids: string[]) {
  if (!ids.length) return [];
  return tx
    .select({ id: sharedLessons.id, projectId: sql<string>`${sharedLessons.projectId}` })
    .from(sharedLessons)
    .where(
      and(
        live,
        inArray(sharedLessons.id, ids),
        eq(sharedLessons.status, 'active'),
        eq(sharedLessons.usedFor, 'fix'),
        isNotNull(sharedLessons.projectId),
      ),
    );
}

/** 这一轮后来查到的追加进快照（第 16a 条） */
export async function appendRoundLessons(tx: Tx | Orm, roundId: string, add: RoundLesson[]) {
  if (!add.length) return;
  await tx
    .update(rounds)
    .set({
      lessonsSnapshot: sql`${rounds.lessonsSnapshot} || ${JSON.stringify(add)}::jsonb`,
      updatedAt: sql`now()`,
    })
    .where(eq(rounds.id, roundId));
}

/** 最近 60 天带在几张单上：修单看每一轮的快照，分单看分诊结果引用了哪条；只数看得到的单 */
export async function usedCounts(tx: Tx, ids: string[]): Promise<Map<string, number>> {
  if (!ids.length) return new Map();
  const list = sql`(${sql.join(
    ids.map((id) => sql`${id}`),
    sql`, `,
  )})`;
  const { rows } = await tx.execute<{ id: string; n: number }>(sql`
    select id, count(distinct ticket_id)::int as n from (
      select l->>'id' as id, r.ticket_id
        from rounds r, jsonb_array_elements(r.lessons_snapshot) l
       where r.created_at > now() - interval '60 days' and l->>'id' in ${list}
      union all
      select s->>'rule_id', t.id
        from triage_results tr
        join tickets t on t.id = tr.ticket_id
       cross join jsonb_array_elements(case when jsonb_typeof(tr.suggestions) = 'array' then tr.suggestions else '[]' end) s
       where tr.created_at > now() - interval '60 days' and tr.deleted_at is null
         and s->>'rule_id' in ${list}
    ) x group by id`);
  return new Map(rows.map((r) => [r.id, r.n]));
}

// ---------- 一个列表（第 16 条） ----------

export interface RememberedRaw extends Record<string, unknown> {
  kind: 'shared' | 'mine' | 'rule';
  id: string;
  text: string;
  used_for: LessonUse | null;
  project_id: string | null;
  project_name: string | null;
  /** 记住的要求只管一个话题时，那个话题的标题 */
  session_title: string | null;
  in_session: boolean;
  by_id: string | null;
  by_name: string | null;
  by_left: boolean;
  source: LessonSource;
  match: string | null;
  ticket_ids: string[];
  /** AI 自己学来的：哪一类纠正、什么时候写的 */
  topic: string | null;
  created_at: string;
  pending: boolean;
  /** 等我点头 */
  mine_to_decide: boolean;
  expires_at: string | null;
  rev: number;
  updated_at: string;
}

export interface Reader {
  userId: string;
  /** 我能点头的项目 */
  managed: string[];
  /** 我能点全队都用的 */
  team: boolean;
}

/** 有条目、我又看得到的项目：点头权限要逐个项目算 */
export async function lessonProjects(tx: Tx, userId: string): Promise<string[]> {
  const rows = await tx
    .selectDistinct({ id: sharedLessons.projectId })
    .from(sharedLessons)
    .where(
      and(
        live,
        inArray(sharedLessons.status, ['pending', 'active']),
        sql`${sharedLessons.projectId} = any(app_visible_to(${userId}::uuid))`,
      ),
    );
  return rows.flatMap((r) => (r.id ? [r.id] : []));
}

const uuids = (ids: string[]) =>
  ids.length
    ? sql`array[${sql.join(
        ids.map((id) => sql`${id}::uuid`),
        sql`, `,
      )}]`
    : sql`'{}'::uuid[]`;

/**
 * 三处拼成一样的行：全队共用的（看得到的项目）、本人的记忆、本人记住的要求。AI 从某个项目的纠正里学来、全队都用的，
 * 点头之前只给能点头的人看：别人可能看不到那个项目
 */
const remembered = (r: Reader): SQL => sql`
  select 'shared' as kind, l.id, l.text, l.used_for, l.project_id, p.name as project_name,
         null::text as session_title, false as in_session,
         u.id as by_id, u.display_name as by_name,
         l.proposed_by is not null
           and not exists (select 1 from workspace_members m where m.user_id = l.proposed_by
                             and m.status = 'active' and m.deleted_at is null) as by_left,
         l.source, l.match,
         l.ticket_ids || case when l.source_ticket_id is null or l.source_ticket_id = any(l.ticket_ids)
                              then '{}'::uuid[] else array[l.source_ticket_id] end as ticket_ids,
         l.topic, l.created_at,
         l.status = 'pending' as pending,
         l.status = 'pending' and case when l.project_id is null then ${r.team}::boolean
                                       else l.project_id = any(${uuids(r.managed)}) end as mine_to_decide,
         null::timestamptz as expires_at, l.rev, l.updated_at
    from shared_lessons l
    left join projects p on p.id = l.project_id
    left join users u on u.id = l.proposed_by
   where l.deleted_at is null and l.status in ('pending', 'active')
     and (l.project_id is null or l.project_id = any(app_visible_to(${r.userId}::uuid)))
     and (l.source <> 'feedback' or l.project_id is not null or l.status <> 'pending' or ${r.team}::boolean)
  union all
  select 'mine', m.id, m.text, null, null, null, null, false, null, null, false, 'chat', null, '{}'::uuid[],
         null, m.created_at, m.status = 'pending_confirm', m.status = 'pending_confirm', null, m.rev, m.updated_at
    from memory_items m
   where m.owner_user_id = ${r.userId}::uuid and m.deleted_at is null
     and m.status in ('active', 'pending_confirm')
     and not exists (select 1 from shared_lessons w where w.id = m.lesson_id and w.status = 'pending'
                        and w.deleted_at is null)
  union all
  select 'rule', c.id, c.text, null, null, null, coalesce(s.title, sp.name), c.scope = 'session', null, null, false, 'chat', null,
         '{}'::uuid[], null, c.created_at, false, false, c.expires_at, c.rev, c.updated_at
    from constraints c
    left join ai_sessions s on s.id = c.session_id
    left join projects sp on sp.id = s.project_id and sp.deleted_at is null
   where c.owner_user_id = ${r.userId}::uuid and c.deleted_at is null
     and (c.expires_at is null or c.expires_at > now())`;

/** 一页：等我点头的最前，其余按更新时间倒序；游标是上一页最后一行的位置 */
export async function rememberedPage(
  tx: Tx,
  r: Reader,
  o: {
    filter: 'all' | 'pending' | 'mine';
    q: string;
    project: string | null;
    cursor: string | null;
    limit: number;
  },
): Promise<RememberedRaw[]> {
  const where = [
    o.filter === 'pending' ? sql`x.pending` : null,
    o.filter === 'mine' ? sql`(x.kind <> 'shared' or x.by_id = ${r.userId}::uuid)` : null,
    o.q ? sql`strpos(lower(x.text), lower(${o.q})) > 0` : null,
    o.project ? sql`x.project_id = ${o.project}::uuid` : null,
  ];
  if (o.cursor) {
    const [mine, at, id] = o.cursor.split('|');
    where.push(
      sql`(not x.mine_to_decide, -extract(epoch from x.updated_at), x.id)
            > (not ${mine === '1'}::boolean, -extract(epoch from ${at}::timestamptz), ${id}::uuid)`,
    );
  }
  const conds = where.filter((w) => w !== null);
  const { rows } = await tx.execute<RememberedRaw>(sql`
    select x.*, to_char(x.updated_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') as updated_at,
           to_char(x.expires_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') as expires_at
      from (${remembered(r)}) x
     ${conds.length ? sql`where ${sql.join(conds, sql` and `)}` : sql``}
     order by not x.mine_to_decide, -extract(epoch from x.updated_at), x.id
     limit ${o.limit}`);
  return rows;
}

export const cursorOf = (x: RememberedRaw) => `${x.mine_to_decide ? 1 : 0}|${x.updated_at}|${x.id}`;

export async function rememberedTotals(tx: Tx, r: Reader) {
  const { rows } = await tx.execute<{ total: number; to_decide: number; taught: number }>(sql`
    select count(*)::int as total, count(*) filter (where x.mine_to_decide)::int as to_decide,
           count(*) filter (where x.kind = 'shared' and not x.pending)::int as taught
      from (${remembered(r)}) x`);
  return rows[0]!;
}

/** 看得到的单的编号，按给的先后 */
export async function ticketRefs(tx: Tx, ids: string[]): Promise<Map<string, string>> {
  if (!ids.length) return new Map();
  const { rows } = await tx.execute<{ id: string; no: string }>(sql`
    select id, coalesce(external_key, no) as no from tickets
     where id = any(${uuids([...new Set(ids)])}) and deleted_at is null`);
  return new Map(rows.map((r) => [r.id, r.no]));
}
