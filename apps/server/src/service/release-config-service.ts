// 设置 → 项目 → 发布配置 (docs/06 §2.4, §7.1; 01 PC-设置-项目-发布配置): per modifiable repository of a
// project, who does each delivery step (repo_targets, released or not), the test branch and, when it
// is released, which release connector and where it lives on that platform (release_configs: the
// connector's targetSchema, plus env_map).
import {
  grants,
  isProdRelease,
  isTestRelease,
  workflowChain,
  type ReleasePolicyField,
  type ReleaseSettingsView,
  withSchemaDefaults,
} from '@cloudcraft/core-protocol';
import { and, asc, eq, inArray, isNull } from 'drizzle-orm';
import { Value } from 'typebox/value';
import type { ActorCtx, Db, Tx } from '../db/client.ts';
import {
  connectors,
  projects,
  releaseConfigs,
  repoTargets,
  repos,
  workspaceMembers,
  type ActorPolicy,
} from '../db/schema/index.ts';
import { insertRow, softDelete, updateRow } from '../db/write.ts';
import { ApiFailure } from './errors.ts';
import { inWorkspace, permissionsOf } from './iam-service.ts';
import { releaseProviderOf, type Connectors } from './plugins.ts';
import { effective, type ProbedDeps } from './source-service.ts';
import {
  policiesOf,
  policyPatch,
  POLICY_FIELDS,
  releaseDefaults,
  samePolicy,
} from './scoped-config-service.ts';
import { repoDirs } from './repo-dirs.ts';
import { currentGraph } from './workflow-service.ts';

const MANAGE = 'core:projects:manage';

type Target = typeof repoTargets.$inferSelect;

/** Whether another repository of the project builds on this one: linked to it, or by version. */
function builtOn(rows: { t: Target }[], one: Target, name: string) {
  const pkg = (one.autoDetectedMeta as ProbedDeps | null)?.package_name;
  return rows.some(({ t }) => {
    const meta = t.autoDetectedMeta as ProbedDeps | null;
    return (
      t.id !== one.id &&
      ((meta?.link_deps ?? []).includes(name) || (!!pkg && !!meta?.version_deps?.[pkg]))
    );
  });
}

export function releaseSettings(
  db: Db,
  userId: string,
  ws: string,
  projectId: string,
): Promise<ReleaseSettingsView> {
  return inWorkspace(db, userId, ws, async (tx) => {
    const [project] = await tx.select().from(projects).where(eq(projects.id, projectId));
    if (!project) throw new ApiFailure(404, 'project.not_found');
    const all = await tx
      .select({ t: repoTargets, r: repos, c: connectors })
      .from(repoTargets)
      .innerJoin(repos, eq(repos.id, repoTargets.repoId))
      .leftJoin(connectors, eq(connectors.id, repos.connectorId))
      .where(
        and(
          eq(repoTargets.projectId, projectId),
          isNull(repoTargets.deletedAt),
          isNull(repos.deletedAt),
        ),
      )
      .orderBy(asc(repoTargets.createdAt), asc(repoTargets.id));
    // the folder names of a checkout: what the others' link: dependencies name
    const dirs = repoDirs(all.map((x) => x.r.path));
    const rows = all
      .map((x, i) => ({ ...x, dir: dirs[i]! }))
      .filter((x) => x.r.accessMode === 'read_write')
      .sort((a, b) => a.r.path.localeCompare(b.r.path));
    const { locked } = await releaseDefaults(tx);
    const chain = workflowChain(await currentGraph(tx, projectId)) ?? [];
    const stages = { test: chain.some(isTestRelease), production: chain.some(isProdRelease) };
    const configs = rows.length
      ? await tx
          .select()
          .from(releaseConfigs)
          .where(
            and(
              inArray(
                releaseConfigs.repoTargetId,
                rows.map((x) => x.t.id),
              ),
              isNull(releaseConfigs.deletedAt),
            ),
          )
      : [];
    return {
      items: rows.map(({ t, r, c, dir }) => {
        const rc = configs.find((x) => x.repoTargetId === t.id);
        return {
          repo_id: r.id,
          repo_path: r.path,
          connector_name: c?.name ?? null,
          main_branch: r.defaultBranch,
          test_branch: t.testBranch,
          build_command: effective(t)?.build_command ?? null,
          policies: policiesOf(t),
          config: rc
            ? {
                id: rc.id,
                provider_connector_id: rc.providerConnectorId,
                target_ref: rc.targetRef as Record<string, unknown>,
              }
            : null,
          release_missing: !rc && (stages.test || stages.production) && !builtOn(rows, t, dir),
        };
      }),
      can_manage: grants(await permissionsOf(tx, userId, projectId), MANAGE),
      stages,
      locked,
    };
  });
}

/** A policy names people of this workspace; the retest one picks a single person, so no "anyone". */
export async function checkPolicy(tx: Tx, field: string, p: ActorPolicy | undefined) {
  if (!p) return;
  if (field === 'retest_policy' && p.type === 'anyone')
    throw new ApiFailure(400, 'release_config.policy_invalid', { field });
  if (p.type !== 'users') return;
  const ids = [...new Set(p.users ?? [])];
  if (!ids.length) throw new ApiFailure(400, 'release_config.policy_invalid', { field });
  const found = await tx
    .select({ id: workspaceMembers.userId })
    .from(workspaceMembers)
    .where(inArray(workspaceMembers.userId, ids));
  if (found.length !== ids.length)
    throw new ApiFailure(400, 'release_config.policy_invalid', { field });
}

/** env_map is project env_code → the provider's environment code. */
function checkEnvMap(v: unknown) {
  if (v === undefined) return;
  const ok =
    !!v &&
    typeof v === 'object' &&
    !Array.isArray(v) &&
    Object.entries(v).every(
      ([k, x]) => k.length <= 50 && typeof x === 'string' && x.trim().length > 0 && x.length <= 50,
    );
  if (!ok) throw new ApiFailure(400, 'release_config.target_invalid', { fields: ['env_map'] });
}

/** The release settings as they are kept, checked against the connector's own fields. */
async function releaseTarget(
  tx: Tx,
  reg: Connectors,
  connectorId: string,
  target: Record<string, unknown>,
): Promise<ReleaseAt> {
  const [conn] = await tx
    .select()
    .from(connectors)
    .where(and(eq(connectors.id, connectorId), isNull(connectors.deletedAt)));
  if (!conn) throw new ApiFailure(404, 'connector.not_found');
  if (conn.status !== 'enabled') throw new ApiFailure(409, 'connector.disabled');
  const plugin = releaseProviderOf(reg, conn.pluginId);
  // the connector's own fields are checked against its schema, its defaults filled in
  const { env_map: envMap, ...own } = target;
  checkEnvMap(envMap);
  let fields: Record<string, unknown> = own;
  if (plugin.manifest.targetSchema) {
    fields = withSchemaDefaults(plugin.manifest.targetSchema, structuredClone(own)) as Record<
      string,
      unknown
    >;
    // the fields to point at: the one an error is under, or the required ones that are missing
    const bad = [...Value.Errors(plugin.manifest.targetSchema, fields)].flatMap((e) => {
      const at = e.instancePath.split('/')[1];
      if (at) return [at];
      const req = (e.params as { requiredProperties?: string[] }).requiredProperties;
      return req ?? [];
    });
    if (bad.length)
      throw new ApiFailure(400, 'release_config.target_invalid', { fields: [...new Set(bad)] });
  }
  return {
    connector: conn,
    target: envMap === undefined ? fields : { ...fields, env_map: envMap },
  };
}

/** Where a repository is released: the connector, and what it is told. */
export interface ReleaseAt {
  connector: typeof connectors.$inferSelect;
  target: Record<string, unknown>;
}
type Policies = Partial<Record<ReleasePolicyField, ActorPolicy>>;

/** The project's repositories, and where each is released now (null: only merged). */
export async function releasedRepos(tx: Tx, projectId: string) {
  const rows = await tx
    .select({ target: repoTargets, repo: repos, config: releaseConfigs, connector: connectors })
    .from(repoTargets)
    .innerJoin(repos, eq(repos.id, repoTargets.repoId))
    .leftJoin(
      releaseConfigs,
      and(eq(releaseConfigs.repoTargetId, repoTargets.id), isNull(releaseConfigs.deletedAt)),
    )
    .leftJoin(connectors, eq(connectors.id, releaseConfigs.providerConnectorId))
    .where(
      and(
        eq(repoTargets.projectId, projectId),
        isNull(repoTargets.deletedAt),
        isNull(repos.deletedAt),
      ),
    )
    .orderBy(asc(repos.path));
  return rows.map((x) => ({ ...x, id: x.repo.id, name: x.repo.path }));
}
export type ReleasedRepo = Awaited<ReturnType<typeof releasedRepos>>[number];

/** A change checked and worked out, not written yet; what is left out stays as it is. */
export async function planRelease(
  tx: Tx,
  reg: Connectors,
  now: ReleasedRepo,
  change: {
    /** null: not released, only merged */
    connectorId?: string | null;
    target?: Record<string, unknown>;
    testBranch?: string | null;
    policies: Policies;
  },
) {
  const { connectorId } = change;
  const release: ReleaseAt | null | undefined =
    typeof connectorId === 'string'
      ? await releaseTarget(tx, reg, connectorId, change.target ?? {})
      : connectorId;
  // a field the workspace locked keeps its value
  const { defaults, locked } = await releaseDefaults(tx);
  const policies: Policies = {};
  for (const f of POLICY_FIELDS) {
    const p = change.policies[f];
    if (!p) continue;
    if (locked.includes(f)) {
      if (!samePolicy(p, defaults[f]))
        throw new ApiFailure(409, 'release_config.locked', { field: f });
      continue;
    }
    await checkPolicy(tx, f, p);
    policies[f] = p;
  }
  return {
    now,
    release,
    testBranch: change.testBranch === undefined ? now.target.testBranch : change.testBranch,
    policies: { ...policiesOf(now.target), ...policies },
    write: policies,
  };
}
export type ReleasePlan = Awaited<ReturnType<typeof planRelease>>;

/** Writes it; without a release connector the release settings are taken off. */
export async function saveRelease(tx: Tx, ctx: ActorCtx, plan: ReleasePlan) {
  const { target, config } = plan.now;
  await updateRow(tx, ctx, repoTargets, target.id, {
    testBranch: plan.testBranch,
    ...policyPatch(plan.write),
  } as never);
  if (plan.release === undefined) return;
  if (!plan.release) {
    if (config) await softDelete(tx, ctx, releaseConfigs, config.id);
    return;
  }
  const to = { providerConnectorId: plan.release.connector.id, targetRef: plan.release.target };
  if (config) await updateRow(tx, ctx, releaseConfigs, config.id, to as never);
  else
    await insertRow(tx, ctx, releaseConfigs, {
      projectId: target.projectId,
      repoTargetId: target.id,
      ...to,
    });
}

/** The words the connector's own fields are shown under. */
export const targetTitles = (reg: Connectors, pluginId: string): Record<string, string> =>
  Object.fromEntries(
    Object.entries(
      (releaseProviderOf(reg, pluginId).manifest.targetSchema as TargetSchema)?.properties ?? {},
    ).flatMap(([k, v]) => (v.title ? [[k, v.title] as const] : [])),
  );
type TargetSchema = { properties?: Record<string, { title?: string }> } | undefined;
