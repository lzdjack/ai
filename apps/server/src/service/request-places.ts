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

/** The projects this person sees that a request could go to, in the order they were made. */
export const placesOpen = (tx: Tx) =>
  tx
    .select({ id: projects.id, name: projects.name })
    .from(projects)
    .where(and(isNull(projects.deletedAt), eq(projects.status, 'active'), withRepo))
    .orderBy(asc(projects.createdAt));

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
 * The one place a request can go, when the whole workspace has only one. Someone who sees one of several
 * is asked like anyone else: what they say may be about a project they do not see.
 */
export async function onlyPlace(tx: Tx, userId: string | null): Promise<string | null> {
  const rows = await withAllProjects(tx, () =>
    tx
      .select({ id: projects.id })
      .from(projects)
      .where(and(isNull(projects.deletedAt), eq(projects.status, 'active'), withRepo))
      .limit(2),
  );
  const [only] = rows;
  if (!only || rows.length > 1) return null;
  return !userId || (await mayCreateIn(tx, userId, only.id)) ? only.id : null;
}
