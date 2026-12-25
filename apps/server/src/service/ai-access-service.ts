// 设置 → 连接器 → AI 能看哪些代码 (docs/06 §16.20.1 第 39 条): which of a code source's repositories the AI
// may look in — those attached only, or whole groups, each to look in or to fix in. Set by who manages
// connectors, kept in 操作记录. Only a connector whose platform lists its repositories has it.
import {
  inRepoGroup,
  type AiAccess,
  type RemoteRepo,
  type RepoGroupList,
  type SaveAiAccessRequest,
  type SaveAiAccessResponse,
} from '@cloudcraft/core-protocol';
import type { Db, Tx } from '../db/client.ts';
import { connectors } from '../db/schema/index.ts';
import { updateRow } from '../db/write.ts';
import { ApiFailure } from './errors.ts';
import { inWorkspace } from './iam-service.ts';
import { listsRepos } from './plugins.ts';
import {
  need,
  opened,
  sharedConnector,
  type RepoGroupLimits,
  type SourceSettings,
} from './source-service.ts';
import { connectorsIn } from './workspace-connectors.ts';

/** the most a page of `code.list_repos` holds */
const PER_PAGE = 100;
/** past `maxPages` the groups are of the repositories read (`has_more`) */
const LIMITS: RepoGroupLimits = { maxPages: 50, atOnce: 5, waitMs: 30_000 };

async function settable(tx: Tx, s: SourceSettings, userId: string, id: string) {
  await need(tx, userId, 'core:connectors:manage');
  const c = await sharedConnector(tx, id);
  if (!listsRepos(await connectorsIn(tx, s), c.pluginId))
    throw new ApiFailure(404, 'connector.not_found');
  return c;
}

/** Every repository the platform lists for this connector, up to the limits; asked outside any transaction. */
export async function reposOf(
  s: SourceSettings,
  o: Pick<Awaited<ReturnType<typeof opened>>, 'plugin' | 'config' | 'credential'>,
): Promise<{ items: RemoteRepo[]; more: boolean }> {
  const read = (page: number) =>
    o.plugin.listRepos(o.config, o.credential, { page, perPage: PER_PAGE });
  const repos = new Map<string, RemoteRepo>();
  let more = true;
  const { maxPages, atOnce, waitMs } = s.repoGroups ?? LIMITS;
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(
      () => reject(new ApiFailure(502, 'connector.groups_timeout', { n: waitMs / 1000 })),
      waitMs,
    );
  });
  try {
    for (let page = 1; more && page <= maxPages;) {
      const n = page === 1 ? 1 : Math.min(atOnce, maxPages - page + 1);
      const got = await Promise.race([
        Promise.all(Array.from({ length: n }, (_, i) => read(page + i))),
        late,
      ]);
      for (const r of got.flatMap((g) => g.items)) repos.set(r.remote_id, r);
      more = got.every((g) => g.has_more);
      page += n;
    }
  } catch (e) {
    if (e instanceof ApiFailure) throw e;
    throw new ApiFailure(502, 'connector.groups_failed', {
      error_raw: (e as Error).message.slice(0, 500),
    });
  } finally {
    clearTimeout(timer);
  }
  return { items: [...repos.values()], more };
}

/** What the platform has now, by group. */
export async function listRepoGroups(
  db: Db,
  s: SourceSettings,
  userId: string,
  ws: string,
  id: string,
): Promise<RepoGroupList> {
  const o = await inWorkspace(db, userId, ws, async (tx) => {
    await settable(tx, s, userId, id);
    return opened(tx, s, id);
  });
  const { items: repos, more } = await reposOf(s, o);
  const count = new Map<string, number>();
  for (const { path } of repos) {
    const parts = path.split('/').slice(0, -1);
    parts.forEach((_, i) => {
      const group = parts.slice(0, i + 1).join('/');
      count.set(group, (count.get(group) ?? 0) + 1);
    });
  }
  return {
    items: [...count]
      .map(([path, n]) => ({ path, repos: n }))
      .sort((a, b) => a.path.localeCompare(b.path, 'zh-CN')),
    next_cursor: null,
    has_more: more,
  };
}

/** As it is stored: no groups with `attached`; else at least one, each once and none inside another. */
function checked(a: AiAccess): AiAccess {
  if (a.mode === 'attached') return { mode: 'attached', groups: [] };
  const paths = a.groups.map((g) => g.path);
  const bad =
    !paths.length ||
    new Set(paths).size !== paths.length ||
    paths.some((p) => p.split('/').some((x) => !x.trim())) ||
    paths.some((p) => paths.some((g) => inRepoGroup(p, g)));
  if (bad) throw new ApiFailure(400, 'common.invalid_request');
  return { mode: 'groups', groups: a.groups.map(({ path, level }) => ({ path, level })) };
}

export function saveAiAccess(
  db: Db,
  s: SourceSettings,
  userId: string,
  ws: string,
  id: string,
  req: SaveAiAccessRequest,
): Promise<SaveAiAccessResponse> {
  return inWorkspace(db, userId, ws, async (tx, ctx) => {
    await settable(tx, s, userId, id);
    const row = await updateRow(
      tx,
      ctx,
      connectors,
      id,
      { aiAccess: checked(req.ai_access) } as never,
      { expectedRev: req.rev },
    );
    return { ai_access: row.aiAccess, rev: row.rev };
  });
}
