// 设置 → 项目 → 代码来源 (docs/06 §12.5, M2u-1/2): each repository's code is either at an address the
// core's own Git reaches with a token, or at a service the workspace connected, whose code slots are
// called for it. A repository gets a connector of its own for that (`kernel.git`), changed in place
// afterwards; a repository that came through another connector is moved onto one.
import {
  KERNEL_GIT,
  REQUIRED_CODE_SLOT,
  type CodeService,
  type CodeSourceCheck,
  type SetCodeSourceRequest,
} from '@cloudcraft/core-protocol';
import { and, eq, isNull, ne } from 'drizzle-orm';
import type { Db } from '../db/client.ts';
import { connectors, repos } from '../db/schema/index.ts';
import { updateRow } from '../db/write.ts';
import { filledSlots } from './code-slots.ts';
import { installedRows } from './custom-plugins.ts';
import { queueCodeFetch } from './code-fetch-queue.ts';
import { ApiFailure } from './errors.ts';
import { inWorkspace } from './iam-service.ts';
import { manifestOf, moduleRows } from './module-keys.ts';
import {
  createConnector,
  need,
  opened,
  repoRows,
  updateConnector,
  type SourceSettings,
} from './source-service.ts';

/** The workspace's own services a repository can be bound to: one account for all, Bot access given. */
export function listCodeServices(db: Db, userId: string, ws: string) {
  return inWorkspace(db, userId, ws, async (tx) => {
    await need(tx, userId, 'core:projects:manage');
    const enabled = new Map(
      (await moduleRows(tx)).filter((m) => m.status === 'enabled').map((m) => [m.moduleId, m]),
    );
    const items: CodeService[] = [];
    for (const r of await installedRows(tx)) {
      const m = enabled.get(r.moduleId);
      if (!m || r.kind !== 'mcp') continue;
      const f = await filledSlots(tx, r.moduleId);
      if (!f || f.spec.who === 'person' || !f.tools.has(REQUIRED_CODE_SLOT)) continue;
      items.push({
        module_id: r.moduleId,
        name: manifestOf(m).name,
        who: f.spec.who,
        slots: [...f.tools.keys()],
      });
    }
    return { items, next_cursor: null, has_more: false };
  });
}

async function repoOf(db: Db, userId: string, ws: string, repoId: string) {
  return inWorkspace(db, userId, ws, async (tx) => {
    await need(tx, userId, 'core:projects:manage');
    const [repo] = await tx
      .select()
      .from(repos)
      .where(and(eq(repos.id, repoId), isNull(repos.deletedAt)));
    if (!repo) throw new ApiFailure(404, 'repo.not_found');
    const [c] = repo.connectorId
      ? await tx.select().from(connectors).where(eq(connectors.id, repo.connectorId))
      : [];
    // its own connector of the core's Git is changed in place; one shared with others is not
    const [other] = c
      ? await tx
          .select({ id: repos.id })
          .from(repos)
          .where(and(eq(repos.connectorId, c.id), ne(repos.id, repo.id), isNull(repos.deletedAt)))
          .limit(1)
      : [];
    return { repo, own: c?.pluginId === KERNEL_GIT && !other ? c : null };
  });
}

/** One page of the slot contract (`code.list_branches`, per_page ≤ 100): enough to show it answers. */
const BRANCHES_READ = 100;

/** Tries the repository's connection now: the branches it reads. */
export async function checkCodeSource(
  db: Db,
  s: SourceSettings,
  userId: string,
  ws: string,
  repoId: string,
): Promise<CodeSourceCheck> {
  const pre = await inWorkspace(db, userId, ws, async (tx) => {
    await need(tx, userId, 'core:projects:manage');
    const [repo] = await tx
      .select()
      .from(repos)
      .where(and(eq(repos.id, repoId), isNull(repos.deletedAt)));
    if (!repo?.connectorId || !repo.remoteRepoId) throw new ApiFailure(404, 'repo.not_found');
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

/**
 * Points the repository at an address or a service. What is stored is verified first (a connection
 * that does not work is not saved); the repository keeps its project, settings and history.
 */
export async function setCodeSource(
  db: Db,
  s: SourceSettings,
  userId: string,
  ws: string,
  repoId: string,
  req: SetCodeSourceRequest,
) {
  const { repo, own } = await repoOf(db, userId, ws, repoId);
  const config =
    req.kind === 'git'
      ? { url: req.url, service: null }
      : { service: { module_id: req.module_id, repo: req.repo } };
  const credential =
    req.kind === 'git'
      ? {
          ...(req.token !== undefined ? { token: req.token } : {}),
          ...(req.username !== undefined ? { username: req.username } : {}),
        }
      : {};
  const saved = own
    ? await updateConnector(db, s, userId, ws, own.id, { config, credential })
    : await createConnector(db, s, userId, ws, {
        plugin_id: KERNEL_GIT,
        name: repo.path.slice(0, 60),
        config,
        credential,
      });
  const connectorId = saved.id;
  // where the code is now, as the connection says (network, between the transactions)
  const now = await inWorkspace(db, userId, ws, (tx) => opened(tx, s, connectorId));
  const remote = await now.plugin.getRepo(now.config, now.credential, '');
  return inWorkspace(db, userId, ws, async (tx, ctx) => {
    await need(tx, userId, 'core:projects:manage');
    if (req.kind === 'service') {
      // the address the service gave is kept too, so the connection can be read like any other
      await updateRow(tx, ctx, connectors, connectorId, {
        config: { ...config, url: remote.clone_url },
      } as never);
    }
    await updateRow(tx, ctx, repos, repo.id, {
      connectorId,
      remoteRepoId: remote.remote_id,
      cloneUrl: remote.clone_url,
      defaultBranch: remote.default_branch,
    } as never);
    await queueCodeFetch(tx, ctx, repo.id);
    const row = (await repoRows(tx, [repo.id]))[0]!;
    return saved.normalized_url ? { ...row, normalized_url: saved.normalized_url } : row;
  });
}
