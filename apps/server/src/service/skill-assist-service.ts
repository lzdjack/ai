// Help with writing a Skill (docs/06 §5.9; 01 §13): reading a rule file from a connected code source by
// its link, and the files of the repositories the AI colleague reads before it drafts one. Neither stores
// anything.
import {
  grants,
  isCodeSource,
  type CodeSourceConnector,
  type ImportSkillLinkRequest,
  type SkillLinkFile,
} from '@cloudcraft/core-protocol';
import { and, asc, eq, isNull } from 'drizzle-orm';
import type { Db, Tx } from '../db/client.ts';
import { connectors, projects, repos, repoTargets } from '../db/schema/index.ts';
import { ApiFailure } from './errors.ts';
import { inWorkspace, permissionsOf } from './iam-service.ts';
import { need, opened, type SourceSettings } from './source-service.ts';
import { connectorsIn } from './workspace-connectors.ts';

const MANAGE = 'core:projects:manage';
/** what a Skill's text may hold (CreateSkillRequest) */
const BODY_CHARS = 20_000;
const FILE = /\.(md|markdown|txt)$/i;

// ---------- a link to a file ----------

type Source = {
  name: string;
  plugin: CodeSourceConnector;
  config: Record<string, unknown>;
  credential: Record<string, unknown>;
};

/** The workspace's shared code sources that read links, in the order they were connected. */
const linkRows = async (tx: Tx, s: SourceSettings) => {
  const reg = await connectorsIn(tx, s);
  const rows = await tx
    .select({ id: connectors.id, pluginId: connectors.pluginId, name: connectors.name })
    .from(connectors)
    .where(
      and(
        eq(connectors.scope, 'workspace'),
        eq(connectors.category, 'code_source'),
        eq(connectors.status, 'enabled'),
        isNull(connectors.deletedAt),
      ),
    )
    .orderBy(asc(connectors.createdAt));
  return rows.flatMap((r) => {
    const p = reg.get(r.pluginId);
    return p && isCodeSource(p) && p.readLink ? [{ ...r, platform: p.manifest.name }] : [];
  });
};

/** Names of the platforms whose file links can be read, for the import dialog; none without the right. */
export async function linkSourcesOf(tx: Tx, s: SourceSettings, userId: string): Promise<string[]> {
  if (!grants(await permissionsOf(tx, userId), MANAGE)) return [];
  const rows = await linkRows(tx, s);
  return [...new Set(rows.map((r) => r.platform))];
}

/** Reads the file a link points to with the workspace's own connector, whose address it must be on. */
export async function readSkillLink(
  db: Db,
  s: SourceSettings,
  { userId, ws }: { userId: string; ws: string },
  req: ImportSkillLinkRequest,
): Promise<SkillLinkFile> {
  const url = req.url.trim();
  const sources = await inWorkspace(db, userId, ws, async (tx) => {
    await need(tx, userId, MANAGE);
    const out: Source[] = [];
    for (const r of await linkRows(tx, s)) {
      const o = await opened(tx, s, r.id);
      out.push({ name: r.name, plugin: o.plugin, config: o.config, credential: o.credential });
    }
    return out;
  });
  // the platform is called outside any transaction
  for (const o of sources) {
    let found;
    try {
      found = await o.plugin.readLink!(o.config, o.credential, url);
    } catch {
      throw new ApiFailure(502, 'skill.link_unreachable', { name: o.name });
    }
    if (!found) continue;
    if (!FILE.test(found.path)) throw new ApiFailure(400, 'skill.link_not_text');
    if (found.text === null) throw new ApiFailure(404, 'skill.link_not_found', { name: o.name });
    if (!found.text.trim()) throw new ApiFailure(400, 'skill.link_empty');
    if (found.text.length > BODY_CHARS)
      throw new ApiFailure(413, 'skill.link_too_big', { n: BODY_CHARS });
    return { file_name: found.path.split('/').pop()!, path: found.path, text: found.text };
  }
  throw new ApiFailure(400, 'skill.link_unknown');
}

// ---------- what the repositories say about themselves ----------

/** what drafting a new rule reads of the repositories the person manages */
const READ_FILES = ['AGENTS.md', 'CLAUDE.md', 'README.md', 'package.json'];
const READ_REPOS = 3;
const READ_CHARS = 4_000;

export interface RepoFile {
  label: string;
  text: string;
}

/** The repositories of projects the person manages, opened for reading. */
async function readable(tx: Tx, s: SourceSettings, userId: string) {
  const rows = await tx
    .select({
      projectId: projects.id,
      repoId: repos.id,
      name: repos.path,
      connectorId: repos.connectorId,
      remoteId: repos.remoteRepoId,
      branch: repos.defaultBranch,
    })
    .from(repoTargets)
    .innerJoin(repos, eq(repos.id, repoTargets.repoId))
    .innerJoin(projects, eq(projects.id, repoTargets.projectId))
    .where(and(isNull(repoTargets.deletedAt), isNull(repos.deletedAt), isNull(projects.deletedAt)))
    .orderBy(asc(repoTargets.createdAt));
  const out: (Source & { remoteId: string; branch: string })[] = [];
  const seen = new Set<string>();
  for (const r of rows) {
    if (out.length >= READ_REPOS) break;
    if (seen.has(r.repoId) || !r.connectorId || !r.remoteId) continue;
    if (!grants(await permissionsOf(tx, userId, r.projectId), MANAGE)) continue;
    seen.add(r.repoId);
    const o = await opened(tx, s, r.connectorId).catch(() => null);
    if (o)
      out.push({
        name: r.name,
        plugin: o.plugin,
        config: o.config,
        credential: o.credential,
        remoteId: r.remoteId,
        branch: r.branch,
      });
  }
  return out;
}

async function filesOf(list: Awaited<ReturnType<typeof readable>>): Promise<RepoFile[]> {
  const read = await Promise.all(
    list.flatMap((r) =>
      READ_FILES.map(async (f): Promise<RepoFile | null> => {
        const text = await r.plugin
          .readFile(r.config, r.credential, r.remoteId, f, r.branch)
          .catch(() => null);
        return text?.trim() ? { label: `${r.name}/${f}`, text: text.slice(0, READ_CHARS) } : null;
      }),
    ),
  );
  return read.filter((x): x is RepoFile => !!x);
}

/** The guides kept in the repositories of the projects this person manages. */
export async function repoGuides(db: Db, s: SourceSettings, userId: string, ws: string) {
  return filesOf(await inWorkspace(db, userId, ws, (tx) => readable(tx, s, userId)));
}
