// Departments and the departments of members (docs/06 §2.3, 01 §10.7). The tree is written under
// the workspace's advisory lock cc:org_tree so two moves never build a cycle. A department's package
// grants its members projects (read or write, see permissionsOf); changing who is in a department, or
// what it grants, bumps the members' authz_epoch so their clients drop what they may no longer see.
import type {
  CreateOrgUnitRequest,
  OrgUnitRow,
  SetMemberOrgUnitsRequest,
  UpdateOrgUnitRequest,
} from '@cloudcraft/core-protocol';
import { grants } from '@cloudcraft/core-protocol';
import { and, asc, eq, inArray, isNull, ne, sql } from 'drizzle-orm';
import type { ActorCtx, Db, Tx } from '../db/client.ts';
import { orgUnitMembers, orgUnits, workspaceMembers } from '../db/schema/index.ts';
import { insertRow, softDelete, updateRow } from '../db/write.ts';
import { publish } from './changes.ts';
import { ApiFailure, pgCode } from './errors.ts';
import { inWorkspace, packageProjects, permissionsOf } from './iam-service.ts';

const live = sql`(${orgUnitMembers.expiresAt} is null or ${orgUnitMembers.expiresAt} > now())`;

async function need(tx: Tx, userId: string, key: string) {
  if (!grants(await permissionsOf(tx, userId), key))
    throw new ApiFailure(403, 'auth.forbidden', { permission: key });
}

const lockTree = (tx: Tx, ctx: ActorCtx) =>
  tx.execute(
    sql`select pg_advisory_xact_lock(hashtext('cc:org_tree'), hashtext(${ctx.workspaceId}))`,
  );

function toWire(u: typeof orgUnits.$inferSelect, memberCount: number): OrgUnitRow {
  return {
    id: u.id,
    parent_id: u.parentId,
    name: u.name,
    lead_user_id: u.leadUserId,
    source: u.source,
    sort_order: u.sortOrder,
    default_package: { projects: packageProjects(u.defaultPackage) },
    member_count: memberCount,
    rev: u.rev,
  };
}

async function memberCounts(tx: Tx): Promise<Map<string, number>> {
  const rows = await tx
    .select({ unit: orgUnitMembers.orgUnitId, n: sql<number>`count(*)::int` })
    .from(orgUnitMembers)
    .innerJoin(
      workspaceMembers,
      and(
        eq(workspaceMembers.userId, orgUnitMembers.userId),
        eq(workspaceMembers.status, 'active'),
        isNull(workspaceMembers.deletedAt),
      ),
    )
    .where(and(isNull(orgUnitMembers.deletedAt), live))
    .groupBy(orgUnitMembers.orgUnitId);
  return new Map(rows.map((r) => [r.unit, r.n]));
}

async function liveUnit(tx: Tx, id: string) {
  const [u] = await tx
    .select()
    .from(orgUnits)
    .where(and(eq(orgUnits.id, id), isNull(orgUnits.deletedAt)));
  if (!u) throw new ApiFailure(404, 'org_unit.not_found');
  return u;
}

export async function activeMember(tx: Tx, userId: string) {
  const [m] = await tx
    .select()
    .from(workspaceMembers)
    .where(
      and(
        eq(workspaceMembers.userId, userId),
        eq(workspaceMembers.status, 'active'),
        isNull(workspaceMembers.deletedAt),
      ),
    );
  return m;
}

/** The member's permissions may have changed: clients reload what they cache (06 §3.7). */
export async function bumpEpoch(tx: Tx, ctx: ActorCtx, userIds: Iterable<string>) {
  for (const uid of new Set(userIds)) {
    const m = await activeMember(tx, uid);
    if (!m) continue;
    const after = await updateRow(tx, ctx, workspaceMembers, m.id, {
      authzEpoch: sql`${workspaceMembers.authzEpoch} + 1`,
    } as never);
    await publish(tx, ctx, {
      entity: 'member',
      entityId: uid,
      op: 'upsert',
      rev: after.rev,
      row: { user_id: uid, authz_epoch: after.authzEpoch },
    });
  }
}

export async function publishUnit(tx: Tx, ctx: ActorCtx, u: typeof orgUnits.$inferSelect) {
  await publish(tx, ctx, {
    entity: 'org_unit',
    entityId: u.id,
    op: u.deletedAt ? 'tombstone' : 'upsert',
    rev: u.rev,
    row: { name: u.name, parent_id: u.parentId },
  });
}

/** Projects in the package must be ones the acting user can see: no granting past one's own view. */
async function checkPackage(tx: Tx, pkg: UpdateOrgUnitRequest['default_package']) {
  if (!pkg) return;
  const visible = (
    await tx.execute<{ ids: string | null }>(
      sql`select current_setting('app.visible_project_ids', true) as ids`,
    )
  ).rows[0]!.ids;
  const ids = new Set((visible ?? '').replace(/[{}]/g, '').split(',').filter(Boolean));
  const seen = new Set<string>();
  for (const p of pkg.projects) {
    if (!ids.has(p.project_id)) throw new ApiFailure(403, 'org_unit.project_not_visible');
    if (seen.has(p.project_id)) throw new ApiFailure(400, 'org_unit.project_repeated');
    seen.add(p.project_id);
  }
}

const uniqueName = <T>(p: Promise<T>) =>
  p.catch((e: unknown) => {
    if (pgCode(e) === '23505') throw new ApiFailure(409, 'org_unit.name_taken');
    throw e;
  });

export function listOrgUnits(db: Db, userId: string, wsId: string): Promise<OrgUnitRow[]> {
  return inWorkspace(db, userId, wsId, async (tx) => {
    await need(tx, userId, 'core:members:view');
    const counts = await memberCounts(tx);
    const rows = await tx
      .select()
      .from(orgUnits)
      .where(isNull(orgUnits.deletedAt))
      .orderBy(asc(orgUnits.sortOrder), asc(orgUnits.createdAt));
    return rows.map((u) => toWire(u, counts.get(u.id) ?? 0));
  });
}

/** One department as the settings page shows it. */
export function readOrgUnit(db: Db, userId: string, wsId: string, id: string) {
  return inWorkspace(db, userId, wsId, async (tx) =>
    toWire(await liveUnit(tx, id), (await memberCounts(tx)).get(id) ?? 0),
  );
}

/** Whether a department may be named, placed and led like this; `id` null: a new one. */
export async function unitFits(
  tx: Tx,
  id: string | null,
  req: Omit<UpdateOrgUnitRequest, 'rev'>,
): Promise<void> {
  const before = id ? await liveUnit(tx, id) : null;
  if (req.parent_id) {
    // walking up from the new parent must never reach the department itself
    let at: string | null = req.parent_id;
    while (at) {
      if (at === id) throw new ApiFailure(409, 'org_unit.cycle');
      at = (await liveUnit(tx, at)).parentId;
    }
  }
  const name = req.name?.trim() ?? before?.name ?? '';
  const parent = req.parent_id === undefined ? (before?.parentId ?? null) : req.parent_id;
  if (!name) throw new ApiFailure(400, 'org_unit.name_empty');
  const [same] = await tx
    .select({ id: orgUnits.id })
    .from(orgUnits)
    .where(
      and(
        eq(orgUnits.name, name),
        parent ? eq(orgUnits.parentId, parent) : isNull(orgUnits.parentId),
        isNull(orgUnits.deletedAt),
        id ? ne(orgUnits.id, id) : undefined,
      ),
    );
  if (same) throw new ApiFailure(409, 'org_unit.name_taken');
  if (req.lead_user_id && !(await activeMember(tx, req.lead_user_id)))
    throw new ApiFailure(400, 'org_unit.lead_not_member');
  await checkPackage(tx, req.default_package);
}

export async function createOrgUnit(tx: Tx, ctx: ActorCtx, req: CreateOrgUnitRequest) {
  await lockTree(tx, ctx);
  await unitFits(tx, null, req);
  const u = await uniqueName(
    insertRow(tx, ctx, orgUnits, { name: req.name.trim(), parentId: req.parent_id ?? null }),
  );
  await publishUnit(tx, ctx, u);
  return u;
}

export async function updateOrgUnit(
  tx: Tx,
  ctx: ActorCtx,
  id: string,
  req: Omit<UpdateOrgUnitRequest, 'rev'> & { rev?: number },
) {
  await lockTree(tx, ctx);
  const before = await liveUnit(tx, id);
  await unitFits(tx, id, req);
  const u = await uniqueName(
    updateRow(
      tx,
      ctx,
      orgUnits,
      id,
      {
        ...(req.name !== undefined ? { name: req.name.trim() } : {}),
        ...(req.parent_id !== undefined ? { parentId: req.parent_id } : {}),
        ...(req.lead_user_id !== undefined ? { leadUserId: req.lead_user_id } : {}),
        ...(req.sort_order !== undefined ? { sortOrder: req.sort_order } : {}),
        ...(req.default_package !== undefined ? { defaultPackage: req.default_package } : {}),
      },
      { expectedRev: req.rev, merge: true },
    ),
  );
  if (
    req.default_package !== undefined &&
    JSON.stringify(packageProjects(before.defaultPackage)) !==
      JSON.stringify(req.default_package.projects)
  )
    await bumpEpoch(tx, ctx, await peopleIn(tx, id));
  await publishUnit(tx, ctx, u);
  return u;
}

/** Who is in the department now, secondments included. */
export async function peopleIn(tx: Tx, unitId: string) {
  const ms = await tx
    .select({ userId: orgUnitMembers.userId })
    .from(orgUnitMembers)
    .where(and(eq(orgUnitMembers.orgUnitId, unitId), isNull(orgUnitMembers.deletedAt), live));
  return ms.map((m) => m.userId);
}

/** Only an empty department can go: no live child departments, no members (secondments included). */
export async function unitEmpty(tx: Tx, id: string) {
  const [child] = await tx
    .select({ id: orgUnits.id })
    .from(orgUnits)
    .where(and(eq(orgUnits.parentId, id), isNull(orgUnits.deletedAt)))
    .limit(1);
  if (child || (await peopleIn(tx, id)).length) throw new ApiFailure(409, 'org_unit.not_empty');
}

export async function deleteOrgUnit(tx: Tx, ctx: ActorCtx, id: string, rev?: number) {
  await lockTree(tx, ctx);
  await unitEmpty(tx, id);
  await publishUnit(tx, ctx, await softDelete(tx, ctx, orgUnits, id, { expectedRev: rev }));
}

/** The member's departments as the request writes them; run-out secondments are left out. */
export async function memberUnits(tx: Tx, memberId: string): Promise<SetMemberOrgUnitsRequest> {
  const have = await tx
    .select()
    .from(orgUnitMembers)
    .where(and(eq(orgUnitMembers.userId, memberId), isNull(orgUnitMembers.deletedAt), live))
    .orderBy(asc(orgUnitMembers.createdAt));
  return {
    primary_org_unit_id: have.find((x) => x.isPrimary)?.orgUnitId ?? null,
    secondments: have
      .filter((x) => !x.isPrimary)
      .map((x) => ({ org_unit_id: x.orgUnitId, expires_at: x.expiresAt?.toISOString() ?? null })),
  };
}

type Wanted = Map<string, { isPrimary: boolean; expiresAt: string | null }>;
/** Whether the member may be put in these departments: each once, all of them there. */
export async function unitsWanted(tx: Tx, req: SetMemberOrgUnitsRequest): Promise<Wanted> {
  const want: Wanted = new Map();
  for (const s of req.secondments) {
    if (want.has(s.org_unit_id) || s.org_unit_id === req.primary_org_unit_id)
      throw new ApiFailure(400, 'org_unit.member_repeated');
    want.set(s.org_unit_id, { isPrimary: false, expiresAt: s.expires_at });
  }
  if (req.primary_org_unit_id)
    want.set(req.primary_org_unit_id, { isPrimary: true, expiresAt: null });
  const unitIds = [...want.keys()];
  if (unitIds.length) {
    const found = await tx
      .select({ id: orgUnits.id })
      .from(orgUnits)
      .where(and(inArray(orgUnits.id, unitIds), isNull(orgUnits.deletedAt)));
    if (found.length !== unitIds.length) throw new ApiFailure(404, 'org_unit.not_found');
  }
  return want;
}

/**
 * Replaces a member's departments with one primary department (or none) and the secondments;
 * memberships left out, run-out secondments included, are removed.
 */
export async function setMemberOrgUnits(
  tx: Tx,
  ctx: ActorCtx,
  memberId: string,
  req: SetMemberOrgUnitsRequest,
) {
  await lockTree(tx, ctx);
  if (!(await activeMember(tx, memberId))) throw new ApiFailure(404, 'member.not_found');
  const want = await unitsWanted(tx, req);
  const have = await tx
    .select()
    .from(orgUnitMembers)
    .where(and(eq(orgUnitMembers.userId, memberId), isNull(orgUnitMembers.deletedAt)));
  const same = (a: Date | null, b: string | null) =>
    (a?.getTime() ?? null) === (b ? new Date(b).getTime() : null);
  // drop what is no longer wanted and demote first, so the one-primary index never sees two
  for (const h of have) {
    const w = want.get(h.orgUnitId);
    if (!w) await softDelete(tx, ctx, orgUnitMembers, h.id);
    else if (h.isPrimary && !w.isPrimary)
      await updateRow(tx, ctx, orgUnitMembers, h.id, {
        isPrimary: false,
        expiresAt: w.expiresAt ? new Date(w.expiresAt) : null,
      });
  }
  for (const [unitId, w] of want) {
    const h = have.find((x) => x.orgUnitId === unitId);
    const expiresAt = w.expiresAt ? new Date(w.expiresAt) : null;
    if (!h)
      await insertRow(tx, ctx, orgUnitMembers, {
        orgUnitId: unitId,
        userId: memberId,
        isPrimary: w.isPrimary,
        expiresAt,
      });
    else if (w.isPrimary !== h.isPrimary || !same(h.expiresAt, w.expiresAt)) {
      if (h.isPrimary && !w.isPrimary) continue; // done above
      await updateRow(tx, ctx, orgUnitMembers, h.id, { isPrimary: w.isPrimary, expiresAt });
    }
  }
  await bumpEpoch(tx, ctx, [memberId]);
}
