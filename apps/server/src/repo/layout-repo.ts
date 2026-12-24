import { and, eq, sql, desc, gt, isNull, lt, or } from 'drizzle-orm';
import { projects, tickets } from '../db/schema/index.ts';
import type { Db, Tx } from '../db/client.ts';

import { withinTickets } from './ticket-repo.ts';

import {
  skills,
  skillVersions,
  uiLayouts as layouts,
  uiLayoutVersions as versions,
  uiLayoutDrafts as drafts,
  workspaceMembers as members,
  users,
} from '../db/schema/index.ts';
import type { ActorCtx } from '../db/client.ts';
import { recordEvent } from '../db/write.ts';
import { UI_SPEC_VERSION, type UiSpec } from '@cloudcraft/ui-spec';

/** Projects of the workspace, for the editor's 项目 filter (RLS keeps it to this workspace). */
export async function projectNames(tx: Tx) {
  const rows = await tx.select({ name: projects.name }).from(projects).orderBy(projects.name);
  return rows.map((r) => r.name);
}
export async function lockSlot(tx: Tx, ws: string, slot: string) {
  await tx.execute(
    sql`select pg_advisory_xact_lock(hashtext('ui_layouts'),hashtext(${ws + ':' + slot}))`,
  );
}
export async function version(tx: Tx, slot: string, no?: number) {
  const [r] = await tx
    .select({ layout: layouts, v: versions, by: users.displayName })
    .from(layouts)
    .innerJoin(
      versions,
      and(
        eq(versions.layoutId, layouts.id),
        eq(versions.versionNo, no ?? layouts.currentVersionNo),
      ),
    )
    .innerJoin(users, eq(users.id, versions.createdBy))
    .where(and(eq(layouts.slot, slot), isNull(layouts.deletedAt)));
  return r;
}
export function history(tx: Tx, slot: string, cursor?: string) {
  return tx
    .select({ v: versions, current: layouts.currentVersionNo, by: users.displayName })
    .from(layouts)
    .innerJoin(versions, eq(versions.layoutId, layouts.id))
    .innerJoin(users, eq(users.id, versions.createdBy))
    .where(
      and(
        eq(layouts.slot, slot),
        isNull(layouts.deletedAt),
        cursor ? lt(versions.versionNo, Number(cursor)) : undefined,
      ),
    )
    .orderBy(desc(versions.versionNo))
    .limit(21);
}
export async function ownDraft(tx: Tx, id: string, user: string) {
  const [d] = await tx
    .select()
    .from(drafts)
    .where(and(eq(drafts.id, id), eq(drafts.userId, user), isNull(drafts.deletedAt)));
  return d;
}
export async function visibleIds(tx: Tx, n: number) {
  const rows = await tx
    .select({ id: tickets.id })
    .from(tickets)
    .where(isNull(tickets.deletedAt))
    .limit(n + 1);
  return rows.map((x) => x.id);
}
export async function active(tx: Tx, user: string) {
  const [m] = await tx
    .select({ id: members.id })
    .from(members)
    .innerJoin(users, eq(users.id, members.userId))
    .where(
      and(
        eq(members.userId, user),
        eq(members.status, 'active'),
        eq(users.status, 'active'),
        isNull(members.deletedAt),
        or(isNull(members.expiresAt), gt(members.expiresAt, new Date())),
      ),
    );
  return !!m;
}
export async function layoutTicket(tx: Tx, no: string | undefined, within?: string[]) {
  const [t] = await tx
    .select({ seq: tickets.seqNo, project: projects.name, projectId: projects.id })
    .from(tickets)
    .innerJoin(projects, eq(projects.id, tickets.projectId))
    .where(
      and(
        isNull(tickets.deletedAt),
        sql`${tickets.seqNo} is not null`,
        withinTickets(within),
        no === undefined
          ? undefined
          : eq(tickets.seqNo, /^M-[0-9]{1,9}$/.test(no) ? Number(no.slice(2)) : -1),
      ),
    )
    .orderBy(desc(tickets.updatedAt))
    .limit(1);
  return t;
}
export async function timed<T>(tx: Tx, ms: number, run: (sub: Tx) => Promise<T>) {
  return tx.transaction(async (sub) => {
    await sub.execute(sql`select set_config('statement_timeout',${String(ms)},true)`);
    const start = performance.now();
    const result = await run(sub);
    if (performance.now() - start > ms) throw new Error('timeout');
    await sub.execute(sql`set local statement_timeout=default`);
    return result;
  });
}
type Current = NonNullable<Awaited<ReturnType<typeof version>>>;
export async function append(
  tx: Tx,
  ctx: ActorCtx,
  slot: string,
  current: Current | undefined,
  spec: UiSpec,
  note: string,
  from?: number,
  skill?: { id: string; skillId: string | null; skillVersionNo: number | null },
) {
  const workspaceId = ctx.workspaceId;
  const versionNo = (current?.v.versionNo ?? 0) + 1;
  const [row] = current
    ? await tx
        .update(layouts)
        .set({ currentVersionNo: versionNo, rev: current.layout.rev + 1, updatedAt: new Date() })
        .where(eq(layouts.id, current.layout.id))
        .returning()
    : await tx
        .insert(layouts)
        .values({ workspaceId, slot, currentVersionNo: versionNo })
        .returning();
  await tx.insert(versions).values({
    id: skill?.id,
    workspaceId,
    versionNo,
    layoutId: row!.id,
    spec,
    specFormat: UI_SPEC_VERSION,
    note,
    origin: from ? 'revert' : skill ? 'ai_draft' : 'editor',
    revertedFrom: from,
    createdBy: ctx.actorUserId!,
    skillId: skill?.skillId,
    skillVersionNo: skill?.skillVersionNo,
  });
  await recordEvent(tx, ctx, {
    entityType: 'ui_layouts',
    entityId: row!.id,
    action: current ? 'update' : 'create',
    display: from ? 'layout.reverted' : 'layout.saved',
    before: current ? { slot, version_no: current.v.versionNo } : null,
    after: { slot, version_no: versionNo },
  });
  return { version_no: versionNo };
}
export async function remove(tx: Tx, ctx: ActorCtx, current: Current) {
  const { id, slot, currentVersionNo } = current.layout;
  await tx
    .update(layouts)
    .set({
      deletedBy: ctx.actorUserId,
      deletedAt: new Date(),
      rev: current.layout.rev + 1,
      updatedAt: new Date(),
    })
    .where(eq(layouts.id, id));
  await recordEvent(tx, ctx, {
    entityType: 'ui_layouts',
    entityId: id,
    action: 'soft_delete',
    display: 'layout.deleted',
    before: { slot, version_no: currentVersionNo },
    revertMode: 'soft_undelete',
  });
}

// 团队最近发布的空间版优先（按发布时间，不按版本写下的时间），未发布的草稿和项目私有版不参与选择。
// 每份用最新版，和 Skills 页写的版本一致。
export async function activeLayoutSkill(tx: Tx) {
  const [skill] = await tx
    .select({
      skillId: skills.id,
      skillVersionNo: skillVersions.versionNo,
      body: skillVersions.body,
    })
    .from(skills)
    .innerJoin(skillVersions, eq(skillVersions.skillId, skills.id))
    .where(
      and(
        eq(skills.kind, 'layout'),
        eq(skills.status, 'active'),
        isNull(skills.projectId),
        isNull(skills.deletedAt),
        isNull(skillVersions.deletedAt),
      ),
    )
    .orderBy(
      eq(skills.provenance, 'official'),
      sql`${skills.publishedAt} desc nulls last`,
      skills.id,
      desc(skillVersions.versionNo),
    )
    .limit(1);
  return skill;
}
export async function storeDraft(
  tx: Tx,
  workspaceId: string,
  userId: string,
  slot: string,
  spec: UiSpec,
  note: string,
  baseVersionNo: number | null,
  skill: { skillId: string; skillVersionNo: number },
) {
  const [row] = await tx
    .insert(drafts)
    .values({
      userId,
      workspaceId,
      slot,
      spec,
      note,
      baseVersionNo,
      skillId: skill.skillId,
      skillVersionNo: skill.skillVersionNo,
    })
    .returning({ id: drafts.id });
  return row!.id;
}
export async function savedDraft(tx: Tx, id: string) {
  const [v] = await tx
    .select({ version_no: versions.versionNo })
    .from(versions)
    .where(eq(versions.id, id));
  return v;
}
export function purgeLayoutDrafts(db: Db, days: number) {
  return db.orm.execute(sql`select sys_purge_layout_drafts(${days})`);
}
