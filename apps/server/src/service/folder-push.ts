// 本机代码目录的任务（docs/06 §16.13 AC6-7f）：让那台电脑把暂存仓库里的任务分支推回目录，推了、拒了都记账。AI 交出改动前、
// 两件合成一件保存代码时用的是同一段。
import type { GitPushParams, GitPushResult } from '@cloudcraft/core-protocol';
import { holdingOf } from '../ai/task-workspace.ts';
import { withWorkspaceTx, type Db } from '../db/client.ts';
import { folderPushPolicy, recordFolderPush } from './git-proxy.ts';
import type { TaskGit } from './vault.ts';

export interface FolderRefused {
  path: string;
  refused: NonNullable<GitPushResult['refused']>;
}

/** `push` 把一条推回目录的命令发到电脑上，`key` 每个仓库一个；没什么可推的跳过，答拒了哪几个 */
export async function pushFolders(
  db: Db,
  who: { userId: string; workspaceId: string },
  taskId: string,
  g: TaskGit,
  push: (key: string, params: Omit<GitPushParams, 'call_id'>) => Promise<GitPushResult>,
): Promise<FolderRefused[]> {
  const refused: FolderRefused[] = [];
  for (const r of g.repos) {
    if (!('local_path' in r)) continue;
    const policy = await withWorkspaceTx(db, who, (tx) => folderPushPolicy(tx, taskId, r.repo_id));
    if (!policy) continue;
    const out = await push(r.repo_id, {
      from: holdingOf(g, r.repo_id),
      to: r.local_path,
      branch: g.branch,
      policy: { branches: policy.branches, ci_paths: policy.ci_paths },
    });
    if (!out.update) continue;
    const update = out.update;
    await withWorkspaceTx(db, who, (tx, ctx) =>
      recordFolderPush(tx, ctx, {
        taskId,
        repoId: r.repo_id,
        update,
        ...(out.refused ? { refused: out.refused } : {}),
      }),
    );
    if (out.refused) refused.push({ path: r.path, refused: out.refused });
  }
  return refused;
}
