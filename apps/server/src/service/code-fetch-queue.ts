// When the copy of a repository's code that is searched (code-search-service.ts) is fetched: one work
// item per repository, which queues its next one when it ends, so a repository is never fetched twice at
// once, whichever processes ask (docs/06 §16.20.1 第 34 条).
import { and, eq, inArray, isNull, sql } from 'drizzle-orm';
import type { ActorCtx, Tx } from '../db/client.ts';
import { repos, workItems } from '../db/schema/index.ts';
import { enqueueWork } from '../orchestrator/queue.ts';

export const CODE_FETCH = 'code_fetch';

/**
 * Fetches a repository's copy at `at` (default now); a fetch waiting for later is moved up to it. With
 * `changed` (the code or its address is not what it was), a fetch running now is followed by another.
 */
export async function queueCodeFetch(
  tx: Tx,
  ctx: ActorCtx,
  repoId: string,
  o: { at?: Date; changed?: boolean } = {},
) {
  const singletonKey = `code:${repoId}`;
  const payload = { repo_id: repoId };
  if (await enqueueWork(tx, ctx, { kind: CODE_FETCH, singletonKey, payload, runAfter: o.at }))
    return;
  const at = o.at ? sql`${o.at.toISOString()}::timestamptz` : sql`now()`;
  await tx
    .update(workItems)
    .set({
      runAfter: sql`least(${workItems.runAfter}, ${at})`,
      ...(o.changed === false
        ? {}
        : { payload: sql`${workItems.payload} || '{"again": true}'::jsonb` }),
      updatedAt: sql`now()`,
    })
    .where(
      and(
        eq(workItems.kind, CODE_FETCH),
        eq(workItems.singletonKey, singletonKey),
        inArray(workItems.status, o.changed === false ? ['queued'] : ['queued', 'leased']),
      ),
    );
}

/** A push or merge that went through here: when it moved the default branch, its copy is fetched. */
export async function codeMoved(tx: Tx, ctx: ActorCtx, repoId: string, ref: string) {
  const [r] = await tx
    .select({ branch: repos.defaultBranch, source: repos.sourceType })
    .from(repos)
    .where(and(eq(repos.id, repoId), isNull(repos.deletedAt)));
  if (r && r.source !== 'local' && r.branch === ref.replace(/^refs\/heads\//, ''))
    await queueCodeFetch(tx, ctx, repoId);
}
