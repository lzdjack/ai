// 主对话里 AI 主动问的一句（docs/06 §16.20.1 第 20、27、41 条）：什么时候该问全从现有记录现算，只有答过的记在
// ai_offer_answers。
import type { AiOfferKind } from '@cloudcraft/core-protocol';
import { and, asc, eq, isNull, sql } from 'drizzle-orm';
import type { ActorCtx, Tx } from '../db/client.ts';
import { aiOfferAnswers, memoryItems, projects } from '../db/schema/index.ts';

/** 出和答要一个接一个来，不然两端同时点会办两次 */
export const lockOffers = (tx: Tx, ws: string) =>
  tx.execute(sql`select pg_advisory_xact_lock(hashtext('cc:offers'), hashtext(${ws}))`);

/** 每件事最近一次是什么时候答的、答了什么 */
export async function answersOf(tx: Tx, kind: AiOfferKind) {
  const rows = await tx.select().from(aiOfferAnswers).where(eq(aiOfferAnswers.kind, kind));
  return new Map(rows.map((r) => [r.topic, { at: r.answeredAt, yes: r.yes }]));
}

export async function recordAnswer(
  tx: Tx,
  ctx: ActorCtx,
  o: { kind: AiOfferKind; topic: string; userId: string; yes: boolean },
) {
  const now = { answeredBy: o.userId, yes: o.yes, answeredAt: new Date(), updatedAt: new Date() };
  await tx
    .insert(aiOfferAnswers)
    .values({ workspaceId: ctx.workspaceId, kind: o.kind, topic: o.topic, ...now })
    .onConflictDoUpdate({
      target: [aiOfferAnswers.workspaceId, aiOfferAnswers.kind, aiOfferAnswers.topic],
      set: { ...now, rev: sql`${aiOfferAnswers.rev} + 1` },
    });
}

/** AI 替这个人记下、全队也用得上、还没问过他的，早的在前 */
export const suggestedMemories = (tx: Tx, userId: string) =>
  tx
    .select({
      id: memoryItems.id,
      rev: memoryItems.rev,
      text: memoryItems.text,
      projectId: memoryItems.projectId,
      place: projects.name,
      createdAt: memoryItems.createdAt,
    })
    .from(memoryItems)
    .leftJoin(projects, eq(projects.id, memoryItems.projectId))
    .where(
      and(
        eq(memoryItems.ownerUserId, userId),
        eq(memoryItems.status, 'active'),
        eq(memoryItems.share, 'suggested'),
        isNull(memoryItems.lessonId),
        isNull(memoryItems.deletedAt),
        // 说的那个地方已经不在了，就没有人可以告诉
        sql`(${memoryItems.projectId} is null or (${projects.status} = 'active' and ${projects.deletedAt} is null))`,
      ),
    )
    .orderBy(asc(memoryItems.createdAt), asc(memoryItems.id));

/** 修单用的、生效的满了 `min` 条的项目；`at` 是第 `min` 条生效的时候 */
export async function crowdedProjects(tx: Tx, min: number) {
  const { rows } = await tx.execute<{ id: string; name: string; n: number; at: string }>(sql`
    select p.id, p.name, x.n, x.at from projects p
      join (select project_id, n, at from (
              select project_id, coalesce(decided_at, created_at) as at,
                     count(*) over (partition by project_id)::int as n,
                     row_number() over (partition by project_id
                                        order by coalesce(decided_at, created_at), id) as k
                from shared_lessons
               where deleted_at is null and status = 'active' and used_for = 'fix'
                 and project_id is not null) l
             where k = ${min}) x on x.project_id = p.id
     where p.deleted_at is null and p.status = 'active'
     order by x.at, p.id`);
  return rows.map((r) => ({ ...r, at: new Date(r.at) }));
}

export interface TogetherRow extends Record<string, unknown> {
  a_id: string;
  a_name: string;
  a_project: string;
  a_project_name: string;
  a_repos: number;
  b_id: string;
  b_name: string;
  b_project: string;
  b_project_name: string;
  b_repos: number;
  /** 前一个的项目建得早 */
  a_first: boolean;
  n: number;
  at: string;
}

/**
 * 最近 `days` 天里，同一张单上两个仓库都合并过代码、它们当时和现在都分在两个项目里，这样的单满了 `min` 张的几对。
 * 改派过的单算同一张：单号跟着走（第 37 条）。合并时在一起、后来人自己分开的不算
 */
export async function reposChangedTogether(tx: Tx, days: number, min: number) {
  const { rows } = await tx.execute<TogetherRow>(sql`
    with changed as (
      select coalesce(q.id, m.ticket_id) as root, m.repo_id, m.project_id, max(m.updated_at) as at
        from merge_requests m
        left join ticket_requests q
          on q.deleted_at is null and (q.ticket_id = m.ticket_id or q.moved_from_ticket_id = m.ticket_id)
       where m.state = 'merged' and m.deleted_at is null
         and m.updated_at > now() - make_interval(days => ${days})
       group by 1, 2, 3
    ), placed as (
      select t.repo_id, min(t.project_id::text)::uuid as project_id from repo_targets t
        join projects p on p.id = t.project_id and p.deleted_at is null and p.status = 'active'
       where t.deleted_at is null group by t.repo_id having count(*) = 1
    ), sizes as (
      select project_id, count(distinct repo_id)::int as n from repo_targets
       where deleted_at is null group by project_id
    ), pairs as (
      select a.repo_id as a_id, b.repo_id as b_id, a.project_id as a_project, b.project_id as b_project,
             a.root, greatest(a.at, b.at) as at
        from changed a join changed b
          on b.root = a.root and b.repo_id > a.repo_id and b.project_id <> a.project_id
    ), often as (
      select a_id, b_id, a_project, b_project, count(*)::int as n,
             (array_agg(at order by at))[${min}::int] as at
        from pairs group by 1, 2, 3, 4 having count(*) >= ${min}
    )
    select o.a_id, ra.path as a_name, o.a_project, pa.name as a_project_name, sa.n as a_repos,
           o.b_id, rb.path as b_name, o.b_project, pb.name as b_project_name, sb.n as b_repos,
           (pa.created_at, pa.id) < (pb.created_at, pb.id) as a_first, o.n, o.at
      from often o
      join placed x on x.repo_id = o.a_id and x.project_id = o.a_project
      join placed y on y.repo_id = o.b_id and y.project_id = o.b_project
      join sizes sa on sa.project_id = o.a_project join sizes sb on sb.project_id = o.b_project
      join repos ra on ra.id = o.a_id and ra.deleted_at is null
      join repos rb on rb.id = o.b_id and rb.deleted_at is null
      join projects pa on pa.id = o.a_project join projects pb on pb.id = o.b_project
     order by o.at, o.a_id, o.b_id`);
  return rows;
}
