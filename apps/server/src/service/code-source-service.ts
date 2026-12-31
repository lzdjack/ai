// 设置 → 项目 → 代码来源 (docs/06 §12.5, M2u-1/2): each repository's code is either at an address the
// core's own Git reaches with a token, or at a service the workspace connected, whose code slots are
// called for it. A repository gets a connector of its own for that (`kernel.git`), changed in place
// afterwards; a repository that came through another connector is moved onto one.
import {
  CODE_SLOTS,
  KERNEL_GIT,
  REQUIRED_CODE_SLOT,
  type CodeService,
  type CodeSourceCheck,
  type CodeSourceConnector,
  type RemoteRepo,
  type SetCodeSourceRequest,
} from '@cloudcraft/core-protocol';
import { and, eq, isNull, ne } from 'drizzle-orm';
import type { ActorCtx, Db, Tx } from '../db/client.ts';
import { connectors, repos } from '../db/schema/index.ts';
import { updateRow } from '../db/write.ts';
import { servicesFilling } from './code-slots.ts';
import { queueCodeFetch } from './code-fetch-queue.ts';
import { ApiFailure } from './errors.ts';
import { inWorkspace } from './iam-service.ts';
import {
  insertConnector,
  liveRepo,
  need,
  newConnector,
  opened,
  pluginFor,
  saveConnector,
  triedChange,
  type ConnectorChange,
  type NewConnector,
  type Repo,
  type SourceSettings,
} from './source-service.ts';

/** The workspace's own services a repository can be bound to: one account for all, Bot access given. */
export function listCodeServices(db: Db, userId: string, ws: string) {
  return inWorkspace(db, userId, ws, async (tx) => {
    await need(tx, userId, 'core:projects:manage');
    const items: CodeService[] = (await servicesFilling(tx, CODE_SLOTS, REQUIRED_CODE_SLOT)).map(
      (x) => ({ module_id: x.moduleId, name: x.name, who: x.who, slots: x.slots }),
    );
    return { items, next_cursor: null, has_more: false };
  });
}

/** Its own connector of the core's Git, which is changed in place; one shared with others is not. */
async function ownGit(tx: Tx, repo: Repo) {
  if (!repo.connectorId) return null;
  const [c] = await tx.select().from(connectors).where(eq(connectors.id, repo.connectorId));
  if (c?.pluginId !== KERNEL_GIT) return null;
  const [other] = await tx
    .select({ id: repos.id })
    .from(repos)
    .where(and(eq(repos.connectorId, c.id), ne(repos.id, repo.id), isNull(repos.deletedAt)))
    .limit(1);
  return other ? null : c;
}

/** Where a repository's code comes from now, in words. */
export async function sourceNow(tx: Tx, repo: Repo) {
  const own = await ownGit(tx, repo);
  const [c] = repo.connectorId
    ? await tx
        .select({ name: connectors.name })
        .from(connectors)
        .where(eq(connectors.id, repo.connectorId))
    : [];
  return { url: repo.cloneUrl, connector: own ? null : (c?.name ?? null), keepsToken: !!own };
}

/** The services a repository can be bound to, as they are named to people. */
export const codeServices = async (tx: Tx) =>
  (await servicesFilling(tx, CODE_SLOTS, REQUIRED_CODE_SLOT)).map((x) => ({
    id: x.moduleId,
    name: x.name,
  }));

/** One page of the slot contract (`code.list_branches`, per_page ≤ 100): enough to show it answers. */
const BRANCHES_READ = 100;

/** Tries the repository's connection now: the branches it reads. */
export async function checkCodeSource(
  db: Db,
  s: SourceSettings,
  { userId, ws }: { userId: string; ws: string },
  repoId: string,
): Promise<CodeSourceCheck> {
  const pre = await inWorkspace(db, userId, ws, async (tx) => {
    await need(tx, userId, 'core:projects:manage');
    const repo = await liveRepo(tx, repoId);
    if (!repo.connectorId || !repo.remoteRepoId) throw new ApiFailure(409, 'repo.no_connector');
    return { o: await opened(tx, s, repo.connectorId), remote: repo.remoteRepoId };
  });
  const checked_at = new Date().toISOString();
  try {
    const items = await pre.o.plugin.listBranches(pre.o.config, pre.o.credential, pre.remote, {
      perPage: BRANCHES_READ,
    });
    return { ok: true, branches: items.length, error: null, checked_at };
  } catch (e) {
    return { ok: false, branches: null, error: (e as Error).message.slice(0, 500), checked_at };
  }
}

/** A connection that worked when it was tried, and where the code is through it. */
export interface CodePlace {
  /** its own connector, changed in place; null: a new one is made */
  own: string | null;
  change: ConnectorChange | null;
  made: NewConnector | null;
  remote: RemoteRepo;
}

/** Tries an address or a service for the repository, outside any transaction (network). */
export async function codePlace(
  db: Db,
  s: SourceSettings,
  who: { userId: string; ws: string },
  { id, to }: { id: string; to: SetCodeSourceRequest },
): Promise<CodePlace> {
  const own = await inWorkspace(db, who.userId, who.ws, async (tx) => {
    await need(tx, who.userId, 'core:projects:manage');
    return (await ownGit(tx, await liveRepo(tx, id)))?.id ?? null;
  });
  const config =
    to.kind === 'git'
      ? { url: to.url, service: null }
      : { service: { module_id: to.module_id, repo: to.repo } };
  const credential =
    to.kind === 'git'
      ? {
          ...(to.token !== undefined ? { token: to.token } : {}),
          ...(to.username !== undefined ? { username: to.username } : {}),
        }
      : {};
  const tried = own ? await triedChange(db, s, who, own, { config, credential }) : null;
  const change = tried?.change ?? null;
  const made = own
    ? null
    : await newConnector(db, s, who, { plugin_id: KERNEL_GIT, config, credential });
  const now = change?.config ?? made!.config;
  const plugin = await inWorkspace(db, who.userId, who.ws, (tx) =>
    pluginFor(tx, s, who.ws, KERNEL_GIT, now),
  );
  const remote = await (plugin as CodeSourceConnector).getRepo(
    now,
    tried?.credential ?? credential,
    '',
  );
  // the address the service gave is kept too, so the connection can be read like any other
  if (to.kind === 'service') now.url = remote.clone_url;
  return { own, change, made, remote };
}

/** Points the repository at the place that was tried; it keeps its project, settings and history. */
export async function saveCodePlace(tx: Tx, ctx: ActorCtx, repo: Repo, p: CodePlace) {
  if (((await ownGit(tx, repo))?.id ?? null) !== p.own)
    throw new ApiFailure(409, 'repo.source_changed');
  const connectorId = p.change
    ? (await saveConnector(tx, ctx, p.own!, {}, p.change)).id
    : (
        await insertConnector(
          tx,
          ctx,
          { plugin_id: KERNEL_GIT, name: repo.path.slice(0, 60) },
          p.made!,
        )
      ).id;
  await updateRow(tx, ctx, repos, repo.id, {
    connectorId,
    remoteRepoId: p.remote.remote_id,
    cloneUrl: p.remote.clone_url,
    defaultBranch: p.remote.default_branch,
  } as never);
  await queueCodeFetch(tx, ctx, repo.id);
}
