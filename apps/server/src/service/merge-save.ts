// 两件合成一件做，停掉之前先把它的代码保住（docs/10 §17.13 第 30 条）：在那个任务的电脑上，把没提交的提交一次、没推的推到它
// 自己的分支。是系统自己跑的一段脚本，不叫 AI；电脑认的是领着这份活的人（computerMergeAllowed）。推送照旧经 Git 代理和
// 推回目录的那套检查，不能推的文件还是推不上去。
import type {
  AiMergeLeft,
  ComputerMethod,
  GitPushResult,
  ProcessReadResult,
} from '@cloudcraft/core-protocol';
import { eq } from 'drizzle-orm';
import { shellQuote as q } from '../ai/task-workspace.ts';
import { withWorkspaceTx, type Db, type Lease } from '../db/client.ts';
import { aiTasks } from '../db/schema/index.ts';
import { renewLease } from '../orchestrator/queue.ts';
import {
  computerFor,
  computerTarget,
  useComputer,
  type ComputerFrameHead,
} from './computer-service.ts';
import { takenOver } from './computer-view.ts';
import { pushFolders } from './folder-push.ts';
import { tr } from './i18n.ts';
import { relayFrame } from './runner-relay.ts';
import type { TaskGit, Vault } from './vault.ts';

/** 提交和推送最多等多久 */
const SAVE_MS = 2 * 60_000;
/** 一次回答最多等多久 */
const ATTEMPT_MS = 30_000;
/** 服务端电脑占它多久 */
const HOLD_MS = 5 * 60_000;
export const SAVE_LEASE_SECONDS = 180;

export type Saved =
  /** 没有没推的了，或者本来就没动过电脑 */
  | { how: 'saved' }
  /** 电脑不在线、在排队、有人接手着：过一会儿再来 */
  | { how: 'wait'; left: AiMergeLeft }
  /** 试了，没成（推送被拒、脚本出错） */
  | { how: 'failed'; left: AiMergeLeft };

/** 保存脚本：每个仓库没提交的提交一次，有没推的就推到任务分支；电脑上还没检出过的跳过 */
export function saveScript(g: TaskGit, message: string): string {
  return [
    'export GIT_TERMINAL_PROMPT=0',
    'left=0',
    ...g.repos.flatMap((r) => {
      const d = q(r.dir);
      const git = `git -C ${d} -c core.hooksPath=/dev/null -c commit.gpgsign=false`;
      return [
        `if [ -d ${d}/.git ]; then`,
        // 令牌可能过期了，换一个
        ...('local_path' in r ? [] : [`  git -C ${d} config http.extraHeader ${q(r.header)}`]),
        `  git -C ${d} add -A`,
        `  if ! git -C ${d} diff --cached --quiet; then ${git} commit --quiet --no-verify -m ${q(message)} || left=1; fi`,
        `  if [ "$(git -C ${d} rev-list --count HEAD --not --remotes=origin 2>/dev/null || echo 1)" != 0 ]; then`,
        `    ${git} push --quiet --no-verify origin HEAD:refs/heads/${g.branch} || left=1`,
        '  fi',
        'fi',
      ];
    }),
    'exit $left',
  ].join('\n');
}

/** 一个任务的代码保住没有；`attempt` 是哪次合并的第几次试，同一次断了重来不会跑两遍 */
export async function saveTask(
  db: Db,
  vault: Pick<Vault, 'taskGit'>,
  lease: Lease,
  t: { id: string; owner: string; session_id: string },
  attempt: string,
): Promise<Saved> {
  const who = { userId: t.owner, workspaceId: lease.workspaceId, sessionId: t.session_id };
  const [task] = await withWorkspaceTx(db, who, (tx) =>
    tx
      .select({ status: aiTasks.status, envId: aiTasks.envId })
      .from(aiTasks)
      .where(eq(aiTasks.id, t.id)),
  );
  // 没动过电脑的，没有东西要保
  if (task?.status !== 'active' || !task.envId) return { how: 'saved' };
  const g = await vault.taskGit(lease.workspaceId, t.owner, t.id);
  if (!g) return { how: 'saved' };
  const c = await computerFor(db, who, null);
  // 电脑移除了，上面的找不回来了
  if (c?.id !== task.envId || c.state === 'removed') return { how: 'failed', left: 'task' };
  const left: AiMergeLeft = c.server ? 'task' : 'own';
  if (await takenOver(db, who, c.id)) return { how: 'wait', left };
  const state = c.server
    ? await useComputer(db, who, c.id, new Date(Date.now() + HOLD_MS))
    : c.state;
  if (state !== 'online') return { how: 'wait', left };

  const send = async <T>(method: ComputerMethod, params: object, waitMs = 0): Promise<T> => {
    await renewLease(db, lease, SAVE_LEASE_SECONDS);
    const head: ComputerFrameHead = {
      method,
      params: c.task ? { ...params, scope: c.task.scope, sources: c.task.sources } : { ...params },
      merge: {
        workspaceId: lease.workspaceId,
        workItemId: lease.workItemId,
        leaseToken: lease.leaseToken,
      },
    };
    const r = await relayFrame(
      computerTarget(c.id),
      { head: head as unknown as Record<string, unknown>, body: Buffer.alloc(0) },
      AbortSignal.timeout(ATTEMPT_MS + waitMs),
    );
    const e = r.head.error as { code: string; message: string } | undefined;
    if (e) throw new Error(`computer.${e.code} ${e.message}`);
    return r.head.result as T;
  };
  const callId = `merge:${t.id}:${attempt}`;
  try {
    await send('process.start', {
      call_id: callId,
      command: saveScript(g, tr('merge.save_commit')),
      timeout_ms: SAVE_MS,
    });
    let offset = 0;
    for (;;) {
      const r = await send<ProcessReadResult>(
        'process.read',
        { call_id: callId, after_offset: offset, wait_ms: ATTEMPT_MS },
        ATTEMPT_MS,
      );
      offset = r.offset;
      if (!r.exited) continue;
      if (r.exited.code !== 0) return { how: 'failed', left };
      break;
    }
    const refused = await pushFolders(db, who, t.id, g, (key, push) =>
      send<GitPushResult>('git.push', { call_id: `${callId}:${key}`, ...push }),
    );
    return refused.length ? { how: 'failed', left } : { how: 'saved' };
  } catch {
    // 断了、没回答：同一次再来，已经跑过的不会再跑
    return { how: 'wait', left };
  }
}
