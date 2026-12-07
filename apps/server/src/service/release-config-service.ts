// 设置 → 项目 → 发布配置 (docs/06 §2.4 release_configs, §7.1; 01 PC-设置-项目-发布配置): per modifiable
// repository of a project, which release connector, where the repository lives on that platform
// (the connector's targetSchema, plus env_map), the test branch and who does each delivery step.
import {
  grants,
  type ReleaseConfigRequest,
  type ReleaseSettingsView,
  withSchemaDefaults,
} from '@cloudcraft/core-protocol';
import { and, asc, eq, inArray, isNull } from 'drizzle-orm';
import { Value } from 'typebox/value';
import type { Db, Tx } from '../db/client.ts';
import {
  connectors,
  projects,
  releaseConfigs,
  repoTargets,
  repos,
  workspaceMembers,
  type ActorPolicy,
} from '../db/schema/index.ts';
import { insertRow, updateRow } from '../db/write.ts';
import { ApiFailure, pgCode } from './errors.ts';
import { inWorkspace, permissionsOf } from './iam-service.ts';
import { releaseProviderOf } from './plugins.ts';
import { connectorsIn, type ConnectorSources } from './workspace-connectors.ts';
import { effective } from './source-service.ts';
import { releaseDefaults, samePolicy } from './scoped-config-service.ts';

const MANAGE = 'core:projects:manage';
const POLICY_FIELDS = [
  'test_reviewers',
  'main_reviewers',
  'test_deployers',
  'prod_deployers',
  'retest_policy',
] as const;
export function releaseSettings(
  db: Db,
  userId: string,
  ws: string,
  projectId: string,
): Promise<ReleaseSettingsView> {
  return inWorkspace(db, userId, ws, async (tx) => {
    const [project] = await tx.select().from(projects).where(eq(projects.id, projectId));
    if (!project) throw new ApiFailure(404, 'project.not_found');
    const rows = await tx
      .select({ t: repoTargets, r: repos, c: connectors })
      .from(repoTargets)
      .innerJoin(repos, eq(repos.id, repoTargets.repoId))
      .leftJoin(connectors, eq(connectors.id, repos.connectorId))
      .where(
        and(
          eq(repoTargets.projectId, projectId),
          isNull(repoTargets.deletedAt),
          isNull(repos.deletedAt),
          eq(repos.accessMode, 'read_write'),
        ),
      )
      .orderBy(asc(repos.path));
    const { defaults, locked } = await releaseDefaults(tx);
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
      items: rows.map(({ t, r, c }) => {
        const rc = configs.find((x) => x.repoTargetId === t.id);
        return {
          repo_id: r.id,
          repo_path: r.path,
          connector_name: c?.name ?? null,
          main_branch: r.defaultBranch,
          test_branch: t.testBranch,
          build_command: effective(t)?.build_command ?? null,
          config: rc
            ? {
                id: rc.id,
                provider_connector_id: rc.providerConnectorId,
                target_ref: rc.targetRef as Record<string, unknown>,
                test_reviewers: rc.testBranchReviewers,
                main_reviewers: rc.mainBranchReviewers,
                test_deployers: rc.envDeployerRules.test_gate ?? defaults.test_deployers,
                prod_deployers: rc.envDeployerRules.production ?? defaults.prod_deployers,
                retest_policy: rc.retestPolicy,
              }
            : null,
        };
      }),
      can_manage: grants(await permissionsOf(tx, userId, projectId), MANAGE),
      defaults,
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

export function saveReleaseConfig(
  db: Db,
  reg: ConnectorSources,
  userId: string,
  ws: string,
  projectId: string,
  req: ReleaseConfigRequest,
) {
  return inWorkspace(db, userId, ws, async (tx, ctx) => {
    if (!grants(await permissionsOf(tx, userId, projectId), MANAGE))
      throw new ApiFailure(403, 'auth.forbidden', { permission: MANAGE });
    const [project] = await tx.select().from(projects).where(eq(projects.id, projectId));
    if (!project) throw new ApiFailure(404, 'project.not_found');
    const [target] = await tx
      .select()
      .from(repoTargets)
      .where(
        and(
          eq(repoTargets.projectId, projectId),
          eq(repoTargets.repoId, req.repo_id),
          isNull(repoTargets.deletedAt),
        ),
      );
    if (!target) throw new ApiFailure(404, 'repo.not_found');
    const [conn] = await tx
      .select()
      .from(connectors)
      .where(and(eq(connectors.id, req.provider_connector_id), isNull(connectors.deletedAt)));
    if (!conn) throw new ApiFailure(404, 'connector.not_found');
    if (conn.status !== 'enabled') throw new ApiFailure(409, 'connector.disabled');
    const plugin = releaseProviderOf(await connectorsIn(tx, reg), conn.pluginId);
    // the connector's own fields are checked against its schema, its defaults filled in
    const { env_map: envMap, ...own } = req.target_ref;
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
    const targetRef = envMap === undefined ? fields : { ...fields, env_map: envMap };
    const { defaults, locked } = await releaseDefaults(tx);
    const [old] = await tx
      .select()
      .from(releaseConfigs)
      .where(and(eq(releaseConfigs.repoTargetId, target.id), isNull(releaseConfigs.deletedAt)));
    // a field the workspace locked keeps its value; a new repository starts from the workspace's
    const policies = {} as Record<(typeof POLICY_FIELDS)[number], ActorPolicy | undefined>;
    for (const f of POLICY_FIELDS) {
      const p = req[f];
      if (locked.includes(f)) {
        if (p && !samePolicy(p, defaults[f]))
          throw new ApiFailure(409, 'release_config.locked', { field: f });
        policies[f] = defaults[f];
      } else {
        await checkPolicy(tx, f, p);
        policies[f] = p ?? (old ? undefined : defaults[f]);
      }
    }

    await updateRow(tx, ctx, repoTargets, target.id, { testBranch: req.test_branch } as never);
    const deployers = {
      ...(old?.envDeployerRules ?? {}),
      ...(policies.test_deployers ? { test_gate: policies.test_deployers } : {}),
      ...(policies.prod_deployers ? { production: policies.prod_deployers } : {}),
    };
    const values = {
      providerConnectorId: conn.id,
      targetRef,
      envDeployerRules: deployers,
      ...(policies.test_reviewers ? { testBranchReviewers: policies.test_reviewers } : {}),
      ...(policies.main_reviewers ? { mainBranchReviewers: policies.main_reviewers } : {}),
      ...(policies.retest_policy ? { retestPolicy: policies.retest_policy } : {}),
    };
    try {
      const rc = old
        ? await updateRow(tx, ctx, releaseConfigs, old.id, values as never)
        : await insertRow(tx, ctx, releaseConfigs, {
            projectId,
            repoTargetId: target.id,
            ...values,
          });
      return { id: rc.id, repo_target_id: target.id };
    } catch (e) {
      if (pgCode(e) === '23503') throw new ApiFailure(404, 'connector.not_found');
      throw e;
    }
  });
}
