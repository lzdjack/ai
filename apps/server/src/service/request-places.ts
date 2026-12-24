// Where a request may go (docs/06 §16.20.1 第 32、38 条): the projects with a repository in which the
// person asking may make tickets. What they do not see is not told apart from what does not exist.
import { grants } from '@cloudcraft/core-protocol';
import { and, asc, eq, isNull, sql } from 'drizzle-orm';
import { withAllProjects, type Tx } from '../db/client.ts';
import { projects, repos, repoTargets } from '../db/schema/index.ts';
import { ApiFailure } from './errors.ts';
import { permissionsOf } from './iam-service.ts';
import { canSeeProject } from './ticket-owner.ts';

const CREATE = 'core:tickets:create';

const withRepo = sql`exists (
  select 1 from ${repoTargets} join ${repos} on ${repos.id} = ${repoTargets.repoId}
   where ${repoTargets.projectId} = ${projects.id}
     and ${repoTargets.deletedAt} is null and ${repos.deletedAt} is null)`;

export async function mayCreateIn(tx: Tx, userId: string, projectId: string): Promise<boolean> {
  return (
    (await canSeeProject(tx, userId, projectId)) &&
    grants(await permissionsOf(tx, userId, projectId), CREATE)
  );
}

/** 403 unless there is a project the person may make tickets in (or none yet, and their role allows it). */
export async function assertMayRequest(tx: Tx, userId: string): Promise<void> {
  const rows = await tx
    .select({ id: projects.id })
    .from(projects)
    .where(isNull(projects.deletedAt))
    .orderBy(asc(projects.createdAt));
  for (const p of rows) if (await mayCreateIn(tx, userId, p.id)) return;
  if (!rows.length && grants(await permissionsOf(tx, userId), CREATE)) return;
  throw new ApiFailure(403, 'auth.forbidden', { permission: CREATE });
}

/**
 * The one place a request can go, when there is only one: of those the person may use; for a collected
 * report (`null`) of the whole workspace.
 */
export async function onlyPlace(tx: Tx, userId: string | null): Promise<string | null> {
  const find = () =>
    tx
      .select({ id: projects.id })
      .from(projects)
      .where(and(isNull(projects.deletedAt), eq(projects.status, 'active'), withRepo))
      .orderBy(asc(projects.createdAt));
  const rows = userId ? await find() : await withAllProjects(tx, find);
  const may: string[] = [];
  for (const p of rows) {
    if (userId && !(await mayCreateIn(tx, userId, p.id))) continue;
    may.push(p.id);
    if (may.length > 1) return null;
  }
  return may[0] ?? null;
}
