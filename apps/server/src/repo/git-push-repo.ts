// What the Git proxy recorded (06 §16.13, AC4d-2): a Bot's commit merges only if it reached the
// platform through the proxy (or, 数据加密, was reported by the executor that pushed it).
import { and, eq } from 'drizzle-orm';
import type { Tx } from '../db/client.ts';
import { gitPushes } from '../db/schema/index.ts';

export async function pushedThroughProxy(
  tx: Tx,
  repoId: string,
  branch: string,
  sha: string,
): Promise<boolean> {
  const [row] = await tx
    .select({ id: gitPushes.id })
    .from(gitPushes)
    .where(
      and(
        eq(gitPushes.repoId, repoId),
        eq(gitPushes.ref, `refs/heads/${branch}`),
        eq(gitPushes.newSha, sha),
        eq(gitPushes.outcome, 'pushed'),
      ),
    )
    .limit(1);
  return !!row;
}
