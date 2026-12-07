// 集团 (M3q, 06 §10.1): the group tables are global (authorised here by the group and the person);
// whatever reads inside the group's workspaces goes through the app_org_* definer functions, which
// check the caller again and return numbers and names only.
import { sql } from 'drizzle-orm';
import type { Tx } from '../db/client.ts';

type Exec = Pick<Tx, 'execute'>;

export async function isGroupAdmin(db: Exec, orgId: string, userId: string): Promise<boolean> {
  const r = await db.execute<{ ok: boolean }>(
    sql`select app_org_is_admin(${orgId}::uuid, ${userId}::uuid) as ok`,
  );
  return r.rows[0]?.ok === true;
}

/** The person's workspace in the group (oldest first); null when in none of them. */
export async function memberWorkspace(
  db: Exec,
  orgId: string,
  userId: string,
): Promise<string | null> {
  const r = await db.execute<{ ws: string | null }>(
    sql`select app_org_member_ws(${orgId}::uuid, ${userId}::uuid) as ws`,
  );
  return r.rows[0]?.ws ?? null;
}

export type GroupAdminRow = {
  id: string;
  status: 'pending' | 'active';
  invited_by: string | null;
  invited_by_name: string | null;
};

/** The person's live (pending or active) group admin row. */
export async function liveAdminRow(
  db: Exec,
  orgId: string,
  userId: string,
): Promise<GroupAdminRow | null> {
  const r = await db.execute<GroupAdminRow>(sql`
    select a.id, a.status, a.invited_by, u.display_name as invited_by_name
    from organization_admins a left join users u on u.id = a.invited_by
    where a.organization_id = ${orgId} and a.user_id = ${userId}
      and a.status in ('pending', 'active')`);
  return r.rows[0] ?? null;
}

export async function groupName(db: Exec, orgId: string): Promise<string> {
  const r = await db.execute<{ name: string }>(
    sql`select name from organizations where id = ${orgId}`,
  );
  return r.rows[0]?.name ?? '';
}

/** Switches the transaction to a workspace of (or invited by) the group, to tell people there. */
export async function enterGroupWorkspace(
  db: Exec,
  orgId: string,
  actorId: string,
  wsId: string,
): Promise<void> {
  await db.execute(sql`select app_org_enter(${orgId}::uuid, ${actorId}::uuid, ${wsId}::uuid)`);
}

/** Active group admins still in one of the group's workspaces, with that workspace. */
export async function activeAdmins(
  db: Exec,
  orgId: string,
): Promise<{ user_id: string; ws: string }[]> {
  const r = await db.execute<{ user_id: string; ws: string | null }>(sql`
    select a.user_id, app_org_member_ws(a.organization_id, a.user_id) as ws
    from organization_admins a
    where a.organization_id = ${orgId} and a.status = 'active'`);
  return r.rows.filter((x): x is { user_id: string; ws: string } => !!x.ws);
}
