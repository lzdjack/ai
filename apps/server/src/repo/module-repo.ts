// SQL for plugins acting through the Host API (docs/06 §12.3).
import { sql } from 'drizzle-orm';
import type { Tx } from '../db/client.ts';

/**
 * Narrows this transaction to the lease's projects: RLS hides the rows of every other one. Only ever
 * after app_enter_lease, which made all projects of the lease's workspace visible.
 */
export async function onlyProjects(tx: Tx, projectIds: string[]): Promise<void> {
  const ids = `{${projectIds.join(',')}}`;
  await tx.execute(sql`select set_config('app.visible_project_ids', ${ids}::uuid[]::text, true)`);
}

/** One write of a plugin's documents at a time, so a key is found or made once. */
export async function lockModuleRecords(tx: Tx, workspaceId: string, moduleId: string) {
  await tx.execute(
    sql`select pg_advisory_xact_lock(hashtext('cc:module_records'), hashtext(${`${workspaceId}:${moduleId}`}))`,
  );
}

/** Which of these people are active members who can see the project. */
export async function membersSeeing(
  tx: Tx,
  userIds: string[],
  projectId: string,
): Promise<Set<string>> {
  if (!userIds.length) return new Set();
  const r = await tx.execute<{ user_id: string }>(sql`
    select m.user_id from workspace_members m
     where m.status = 'active' and m.deleted_at is null
       and (m.expires_at is null or m.expires_at > now())
       and m.user_id in (${sql.join(
         userIds.map((u) => sql`${u}::uuid`),
         sql`, `,
       )})
       and ${projectId}::uuid = any(app_visible_to(m.user_id))`);
  return new Set(r.rows.map((x) => x.user_id));
}
