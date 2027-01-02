// 自己找代码的数据访问（docs/06 §16.20.1 第 33、35、38 条）：排一次找、这个人能建单的地方（先按本人权限筛，再去搜）、
// 找代码的会话、相似单里哪些审核通过过、最近在哪处理过单、今天用了多少额度。
import crypto from 'node:crypto';
import {
  grants,
  inRepoGroup,
  type AiAccess,
  type AiAccessLevel,
  type AiSessionKind,
  type IntakeItem,
  queueOf,
} from '@cloudcraft/core-protocol';
import { and, asc, desc, eq, inArray, isNotNull, isNull, ne, sql } from 'drizzle-orm';
import { readAs, withAllProjects, type ActorCtx, type Orm, type Tx } from '../db/client.ts';
import { events } from '../db/events.ts';
import {
  aiDurableSessions,
  aiSessions,
  connectors,
  projects,
  repos,
  repoTargets,
  reviews,
  rounds,
  sharedLessons,
  ticketRequests,
  tickets,
  users,
  workItems,
} from '../db/schema/index.ts';
import { passesOn } from './ai-session-repo.ts';
import { enqueueWork } from '../orchestrator/queue.ts';
import { permissionsOf } from '../service/iam-service.ts';
import { mayCreateIn } from '../service/request-places.ts';
import { parseToolJson } from '../service/triage-check.ts';
import type { RequestRow } from './request-repo.ts';

export const FIND_CODE_WORK = 'find_code';
export const FIND_CODE_WATCH_WORK = 'find_code_watch';
export const PERM_MANAGE = 'core:projects:manage';

type AnyTx = Tx | Orm;
const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
export type { RequestRow };

/** 排上找一次；同一行同时只有一次在排：已经排着的改成这次的时间 */
export async function queueFind(tx: AnyTx, ctx: ActorCtx, requestId: string, runAfter?: Date) {
  const singletonKey = `find_code:${requestId}`;
  const payload = { request_id: requestId };
  if (await enqueueWork(tx, ctx, { kind: FIND_CODE_WORK, singletonKey, payload, runAfter })) return;
  await tx
    .update(workItems)
    .set({ runAfter: runAfter ?? sql`now()` })
    .where(and(eq(workItems.singletonKey, singletonKey), eq(workItems.status, 'queued')));
}

/** 本空间交给了 AI、还没有结果的有几条。拿着锁数：几个进程同时开始也不会都看到有空位 */
export async function findsRunning(tx: AnyTx, workspaceId: string): Promise<number> {
  await tx.execute(
    sql`select pg_advisory_xact_lock(hashtext('cc:find_code'), hashtext(${workspaceId}))`,
  );
  return tx.$count(
    workItems,
    and(
      eq(workItems.workspaceId, workspaceId),
      eq(workItems.kind, FIND_CODE_WATCH_WORK),
      inArray(workItems.status, ['queued', 'leased']),
    ),
  );
}

/** 一处代码：一个项目里的一个仓库（仓库里有几个项目时，是它自己的那个目录） */
export interface CodePlace {
  /** 给模型用的编号（repo_targets.id） */
  place: string;
  projectId: string;
  projectName: string;
  repoId: string;
  repoPath: string;
  packageDir: string;
  /** 还没接进来的（第 39 条）：没有项目，`projectId` 和 `place` 都是 remoteKey 算出来的编号 */
  remote?: { connectorId: string; remoteId: string };
}

/** 没接进来的仓库的编号：同一个仓库每次都一样，接进来以前用它排除、去重 */
export function remoteKey(connectorId: string, remoteId: string): string {
  const h = crypto.createHash('sha256').update(`${connectorId}\n${remoteId}`).digest('hex');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-8${h.slice(13, 16)}-a${h.slice(17, 20)}-${h.slice(20, 32)}`;
}

/** 能把单子建过去的地方；userId 为空是收单来的，看整个空间。说过「不是这里」的不算 */
export async function codePlaces(
  tx: AnyTx,
  userId: string | null,
  o: { excluded?: readonly string[]; place?: string } = {},
): Promise<CodePlace[]> {
  const rows = await tx
    .select({
      place: repoTargets.id,
      projectId: projects.id,
      projectName: projects.name,
      repoId: repos.id,
      repoPath: repos.path,
      packageDir: repoTargets.packageDir,
      connectorId: repos.connectorId,
      remoteId: repos.remoteRepoId,
    })
    .from(repoTargets)
    .innerJoin(projects, eq(projects.id, repoTargets.projectId))
    .innerJoin(repos, eq(repos.id, repoTargets.repoId))
    .where(
      and(
        o.place ? eq(repoTargets.id, o.place) : undefined,
        eq(projects.status, 'active'),
        isNull(projects.deletedAt),
        isNull(repoTargets.deletedAt),
        isNull(repos.deletedAt),
      ),
    )
    .orderBy(asc(projects.createdAt), asc(repoTargets.createdAt));
  const may = new Map<string, boolean>();
  const out: CodePlace[] = [];
  for (const { connectorId, remoteId, ...r } of rows) {
    if (o.excluded?.includes(r.projectId)) continue;
    // 没接进来时就说过不是它，后来别人接了也不算
    if (connectorId && remoteId && o.excluded?.includes(remoteKey(connectorId, remoteId))) continue;
    if (userId && !may.has(r.projectId))
      may.set(r.projectId, await mayCreateIn(tx as Tx, userId, r.projectId));
    if (!userId || may.get(r.projectId)) out.push(r);
  }
  return out;
}

/** 正在替谁找的那一行：会话还是当前这个人的、还在找，才算；请了别人来看、已经落定的不算（第 38 条） */
export async function requestForSession(tx: AnyTx, durableSessionId: string) {
  const [x] = await tx
    .select({ row: ticketRequests, session: aiSessions })
    .from(aiSessions)
    .innerJoin(ticketRequests, eq(ticketRequests.id, aiSessions.aboutId))
    .where(
      and(
        eq(aiSessions.durableSessionId, durableSessionId),
        eq(aiSessions.kind, 'triage'),
        eq(aiSessions.aboutKind, 'request'),
        eq(ticketRequests.status, 'finding'),
        sql`${ticketRequests.scopeUserId} is not distinct from ${aiSessions.ownerUserId}`,
        isNull(ticketRequests.deletedAt),
        isNull(aiSessions.deletedAt),
      ),
    )
    .limit(1);
  return x ?? null;
}

/** 替谁看、哪些说过不算；`userId` 为空是收单来的，看整个空间 */
export interface PlaceScope {
  userId: string | null;
  excluded?: string[];
}
export const scopeOf = (r: Pick<RequestRow, 'scopeUserId' | 'place'>): PlaceScope => ({
  userId: r.scopeUserId,
  excluded: r.place?.excluded,
});

/**
 * 这个会话能看哪些地方的代码，按谁的权限：正在找代码的那一行，或者本人的一段能看代码的对话（docs/10 §17.16
 * 第 16 条）；都不是的什么都看不到
 */
export async function scopeOfSession(
  tx: AnyTx,
  durableSessionId: string,
): Promise<PlaceScope | null> {
  const x = await requestForSession(tx, durableSessionId);
  if (x) return scopeOf(x.row);
  const talks = await tx
    .select({ owner: aiSessions.ownerUserId, kind: aiSessions.kind, key: aiSessions.accessKeyId })
    .from(aiSessions)
    .where(
      and(
        eq(aiSessions.durableSessionId, durableSessionId),
        isNotNull(aiSessions.ownerUserId),
        isNull(aiSessions.deletedAt),
      ),
    );
  const t = talks.find((s) => passesOn(s.kind as AiSessionKind, !!s.key));
  return t ? { userId: t.owner } : null;
}

/** 这个会话能搜的那一处；搜和读每次都从这里再查一遍权限 */
export async function placeForSession(tx: AnyTx, durableSessionId: string, place: string) {
  if (!UUID.test(place)) return null;
  const s = await scopeOfSession(tx, durableSessionId);
  return s && ((await codePlaces(tx, s.userId, { place, excluded: s.excluded }))[0] ?? null);
}

// ---------- 没接进来的仓库（第 39、40 条） ----------

/** 授权分组里这个仓库是哪一档；空是没授权 */
export const levelOf = (a: AiAccess, path: string): AiAccessLevel | null =>
  a.mode === 'groups' ? (a.groups.find((g) => inRepoGroup(path, g.path))?.level ?? null) : null;

/**
 * 授权了分组的连接器。只有能管项目的人（和收单来的，userId 空）才有；别人拿到的是空的，后面一次请求都不会发
 */
export async function grantedConnectors(tx: AnyTx, userId: string | null) {
  if (userId && !grants(await permissionsOf(tx as Tx, userId), PERM_MANAGE)) return [];
  return tx
    .select({
      id: connectors.id,
      pluginId: connectors.pluginId,
      aiAccess: connectors.aiAccess,
      rev: connectors.rev,
    })
    .from(connectors)
    .where(
      and(
        eq(connectors.scope, 'workspace'),
        ne(connectors.status, 'disabled'),
        isNull(connectors.deletedAt),
        sql`${connectors.aiAccess} ->> 'mode' = 'groups'`,
      ),
    )
    .orderBy(asc(connectors.createdAt));
}

/** 这个连接器里已经有项目的仓库，连他看不到的项目的也算：那些不是「没接进来」 */
export async function placedRepos(tx: AnyTx, connectorId: string) {
  const rows = await withAllProjects(tx as Tx, () =>
    tx
      .selectDistinct({ remoteId: repos.remoteRepoId, path: repos.path })
      .from(repos)
      .innerJoin(repoTargets, eq(repoTargets.repoId, repos.id))
      .where(
        and(
          eq(repos.connectorId, connectorId),
          isNull(repos.deletedAt),
          isNull(repoTargets.deletedAt),
        ),
      ),
  );
  return {
    ids: new Set(rows.map((r) => r.remoteId)),
    paths: new Set(rows.map((r) => r.path)),
  };
}

/** 现在这份授权是谁给的：最后改它的那个人 */
export async function grantedBy(tx: AnyTx, connectorId: string): Promise<string | null> {
  const [e] = await tx
    .select({ by: events.actorUserId })
    .from(events)
    .where(
      and(
        eq(events.entityType, 'connectors'),
        eq(events.entityId, connectorId),
        sql`'ai_access' = any(${events.changedFields})`,
        isNotNull(events.actorUserId),
      ),
    )
    .orderBy(desc(events.seq))
    .limit(1);
  return e?.by ?? null;
}

/** 每个项目最近几张单的标题：说明这处代码是干什么的 */
export async function recentTitles(tx: AnyTx, projectIds: string[], each = 3) {
  const out = new Map<string, string[]>();
  if (!projectIds.length) return out;
  const { rows } = await tx.execute<{ project_id: string; title: string }>(sql`
    select project_id, title from (
      select project_id, title, row_number() over (partition by project_id order by created_at desc) as n
      from tickets where deleted_at is null and project_id = any(${sql.param(projectIds)}::uuid[])) t
    where n <= ${each} order by project_id, n`);
  for (const r of rows) out.set(r.project_id, [...(out.get(r.project_id) ?? []), r.title]);
  return out;
}

/** 最近处理过单的在前（第 35 条并列时、第 38 条请谁来看） */
export async function byLastTicket(tx: AnyTx, projectIds: string[]): Promise<string[]> {
  if (projectIds.length < 2) return projectIds;
  const { rows } = await tx.execute<{ project_id: string }>(sql`
    select project_id from tickets
    where deleted_at is null and project_id = any(${sql.param(projectIds)}::uuid[])
    group by project_id order by max(updated_at) desc`);
  const seen = rows.map((r) => r.project_id);
  return [...seen, ...projectIds.filter((id) => !seen.includes(id))];
}

/** 这些单里审核通过过的（第 35 条：没走完的、AI 猜的不算依据） */
export async function approvedAmong(tx: AnyTx, ticketIds: string[]) {
  if (!ticketIds.length) return new Map<string, string>();
  const rows = await tx
    .selectDistinct({ id: tickets.id, projectId: tickets.projectId })
    .from(tickets)
    .innerJoin(rounds, eq(rounds.ticketId, tickets.id))
    .innerJoin(reviews, eq(reviews.roundId, rounds.id))
    .where(
      and(
        inArray(tickets.id, ticketIds),
        eq(reviews.result, 'approved'),
        isNull(reviews.deletedAt),
        isNull(rounds.deletedAt),
        isNull(tickets.deletedAt),
      ),
    );
  return new Map(rows.map((r) => [r.id, r.projectId]));
}

/**
 * 替这个人找这一行的会话：主人就是他，数据库按他看得到的项目挡（第 33、38 条）；收单来的没有主人、看整个空间。
 * 同一个人再找一次接着用；请别人来看另开一条，看不到前一个人的对话。以会话主人的身份读写。
 */
export async function ensureFindSession(
  tx: Tx,
  ws: string,
  teamProfileId: string,
  requestId: string,
  ownerUserId: string | null,
): Promise<typeof aiSessions.$inferSelect> {
  await tx.execute(
    sql`select pg_advisory_xact_lock(hashtext('cc:find_sess'), hashtext(${requestId}))`,
  );
  const [known] = await tx
    .select()
    .from(aiSessions)
    .where(
      and(
        eq(aiSessions.agentProfileId, teamProfileId),
        eq(aiSessions.kind, 'triage'),
        eq(aiSessions.aboutKind, 'request'),
        eq(aiSessions.aboutId, requestId),
        ownerUserId ? eq(aiSessions.ownerUserId, ownerUserId) : isNull(aiSessions.ownerUserId),
        isNull(aiSessions.deletedAt),
      ),
    )
    .limit(1);
  if (known) return known;
  const [durable] = await tx
    .insert(aiDurableSessions)
    .values({ workspaceId: ws, ownerUserId, queue: queueOf('triage') })
    .returning({ id: aiDurableSessions.id });
  const [session] = await tx
    .insert(aiSessions)
    .values({
      workspaceId: ws,
      durableSessionId: durable!.id,
      ownerUserId,
      agentProfileId: teamProfileId,
      kind: 'triage',
      workItemId: requestId,
      aboutKind: 'request',
      aboutId: requestId,
    })
    .returning();
  return session!;
}

/**
 * 这一行已经有的会话先锁上，再去锁这一行：AI 交结果时也是先会话、再提单，反过来两边会互相等住。上一回合还没收尾、又要
 * 开始下一回合时会碰上
 */
export async function lockFindSessions(tx: Tx, requestId: string) {
  const [r] = await tx
    .select({ owner: ticketRequests.scopeUserId })
    .from(ticketRequests)
    .where(eq(ticketRequests.id, requestId));
  if (!r) return;
  const lock = () =>
    tx
      .select({ id: aiDurableSessions.id })
      .from(aiDurableSessions)
      .innerJoin(aiSessions, eq(aiSessions.durableSessionId, aiDurableSessions.id))
      .where(
        and(
          eq(aiSessions.kind, 'triage'),
          eq(aiSessions.aboutKind, 'request'),
          eq(aiSessions.aboutId, requestId),
          isNull(aiSessions.deletedAt),
        ),
      )
      .orderBy(aiDurableSessions.id)
      .for('no key update', { of: aiDurableSessions });
  await (r.owner ? readAs(tx, r.owner, lock) : lock());
}

/** 这个空间今天（按 UTC 的一天）找代码用掉的 token（第 44 条） */
export async function findTokensToday(tx: AnyTx): Promise<number> {
  const { rows } = await tx.execute<{ n: string }>(
    sql`select app_find_code_tokens(date_trunc('day', now(), 'UTC')) as n`,
  );
  return Number(rows[0]?.n ?? 0);
}

/** 报告里人写的全部文字：依据的引文、点名的说法都要在这里逐字找得到 */
export function reportText(r: Pick<RequestRow, 'text' | 'fields' | 'item'>): string {
  const item = r.item as IntakeItem | null;
  return [
    r.fields.title,
    item?.title,
    item?.snapshot.body,
    ...(item?.snapshot.comments ?? []).map((c) => c.body),
    r.text,
  ]
    .filter(Boolean)
    .join('\n');
}

/** 这几行正找到哪一步：查过几张相似单、最近搜的是什么（第 29 条）。会话只有主人读得到，别人的取不到 */
export async function lookingAt(tx: AnyTx, requestIds: string[]) {
  const out = new Map<string, { similar: number; query: string | null }>();
  if (!requestIds.length) return out;
  const { rows } = await tx.execute<{ id: string; tool: string; text: string | null }>(sql`
    select distinct on (s.about_id, m.tool) s.about_id as id, m.tool, m.text
      from ai_sessions s
      join ticket_requests r on r.id = s.about_id
       and r.scope_user_id is not distinct from s.owner_user_id
      join ai_record_entries e on e.durable_session_id = s.durable_session_id
      cross join lateral (select e.record->'model'->0->>'toolName' as tool,
        e.record->'model'->0->'content'->0->>'text' as text) m
     where s.about_kind = 'request' and s.kind = 'triage' and s.deleted_at is null
       and s.about_id = any(${sql.param(requestIds)}::uuid[])
       and e.record->>'kind' = 'pi.tool-result'
       and m.tool in ('find_similar_tickets', 'search_code')
       and coalesce(e.record->'model'->0->>'isError', 'false') = 'false'
       and e.id > coalesce((select max(u.id) from ai_record_entries u
         where u.durable_session_id = s.durable_session_id
           and u.record->'model'->0->>'role' = 'user'), 0)
     order by s.about_id, m.tool, e.id desc`);
  for (const r of rows) {
    const j = parseToolJson(r.text ?? '');
    const at = out.get(r.id) ?? { similar: 0, query: null };
    if (r.tool === 'search_code') at.query = typeof j?.query === 'string' ? j.query : null;
    else at.similar = Array.isArray(j?.tickets) ? j.tickets.length : 0;
    out.set(r.id, at);
  }
  return out;
}

/** 「周宁教的」: who taught these. */
export async function taughtBy(tx: AnyTx, lessonIds: string[]) {
  if (!lessonIds.length) return new Map<string, string>();
  const rows = await tx
    .select({ id: sharedLessons.id, name: users.displayName })
    .from(sharedLessons)
    .innerJoin(users, eq(users.id, sharedLessons.proposedBy))
    .where(inArray(sharedLessons.id, lessonIds));
  return new Map(rows.map((r) => [r.id, r.name]));
}

/** 「先按考勤修了」: of these tickets, those the AI placed though somewhere else fits too, and where. */
export async function guessedPlaces(tx: AnyTx, ticketIds: string[]) {
  if (!ticketIds.length) return new Map<string, string>();
  const rows = await tx
    .select({ id: tickets.id, place: projects.name })
    .from(ticketRequests)
    .innerJoin(tickets, eq(tickets.id, ticketRequests.ticketId))
    .innerJoin(projects, eq(projects.id, tickets.projectId))
    .where(
      and(
        inArray(ticketRequests.ticketId, ticketIds),
        isNull(ticketRequests.deletedAt),
        sql`${ticketRequests.place} @> '{"by": "ai", "sure": false}'`,
      ),
    );
  return new Map(rows.map((r) => [r.id, r.place]));
}
