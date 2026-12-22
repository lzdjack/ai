// Single source of truth for project readiness (docs/06 §17.1 item 10): read by both the
// onboarding stepper and Settings -> Projects so they never disagree on what a project still needs.
import {
  isMainMerge,
  isProdRelease,
  isTestRelease,
  type ProjectReadiness,
  type ProjectReadinessItem,
  VERIFY_NEEDS_ENVIRONMENT,
} from '@cloudcraft/core-protocol';
import { and, eq, isNull, sql } from 'drizzle-orm';
import type { Db, Tx } from '../db/client.ts';
import { environments, projects, repoTargets, repos } from '../db/schema/index.ts';
import { infoOf, mainModel, visionModels } from './ai-settings-service.ts';
import { routeStepConfig } from './engine-route-service.ts';
import { ApiFailure } from './errors.ts';
import { inWorkspace } from './iam-service.ts';
import type { ModelProxy, ModelProxyInfo } from './model-proxy.ts';
import { effective } from './source-service.ts';
import { currentGraph } from './workflow-service.ts';

/**
 * Computes what a project still needs before tickets can run cleanly:
 * - code: at least one read_write repository
 * - build: every read_write repository has a non-empty build_command
 * - test_env: required when any read_write repo's verify strategy checks against a deployed
 *   environment (VERIFY_NEEDS_ENVIRONMENT) or the current workflow has a test release stage
 * - release_runner: required when the workflow has main merge or any release stage; checks whether
 *   a non-revoked `--role release` executor has been enrolled in the workspace
 * sees_pictures is no need of the project's: what the new-ticket form tells about attachments
 */
async function projectReadiness(
  tx: Tx,
  projectId: string,
  info: ModelProxyInfo | null,
): Promise<ProjectReadiness> {
  const [proj] = await tx
    .select({ id: projects.id })
    .from(projects)
    .where(and(eq(projects.id, projectId), isNull(projects.deletedAt)));
  if (!proj) throw new ApiFailure(404, 'project.not_found');

  const rwRows = await tx
    .select({ t: repoTargets })
    .from(repoTargets)
    .innerJoin(repos, eq(repos.id, repoTargets.repoId))
    .where(
      and(
        eq(repoTargets.projectId, projectId),
        eq(repos.accessMode, 'read_write'),
        isNull(repoTargets.deletedAt),
        isNull(repos.deletedAt),
      ),
    );
  const settings = rwRows.map((r) => effective(r.t));
  const codeOk = rwRows.length > 0;
  const buildOk = codeOk && settings.every((s) => Boolean(s?.build_command?.trim()));

  const graph = await currentGraph(tx, projectId);
  const hasTestRelease = graph.nodes.some(isTestRelease);
  const hasMainOrRelease = graph.nodes.some(
    (n) => isMainMerge(n) || isTestRelease(n) || isProdRelease(n),
  );

  const testEnvRequired =
    hasTestRelease || settings.some((s) => s && VERIFY_NEEDS_ENVIRONMENT[s.verify_strategy]);
  const [testEnv] = await tx
    .select({ id: environments.id })
    .from(environments)
    .where(
      and(
        eq(environments.projectId, projectId),
        eq(environments.envTier, 'test_gate'),
        isNull(environments.deletedAt),
      ),
    )
    .limit(1);
  const testEnvOk = Boolean(testEnv);

  const releaseRunnerRes = await tx.execute<{ ok: boolean }>(sql`
    select exists(
      select 1 from runners r
       where r.deleted_at is null
         and r.status <> 'revoked'
         and 'release' = any(r.runner_roles)
    ) as ok`);
  const releaseRunnerOk = releaseRunnerRes.rows[0]?.ok === true;

  const items: ProjectReadinessItem[] = [
    {
      key: 'code',
      ok: codeOk,
      required: true,
      hint_code: codeOk ? 'project.readiness.code.ok' : 'project.readiness.code.missing',
    },
    {
      key: 'build',
      ok: buildOk,
      required: true,
      hint_code: buildOk ? 'project.readiness.build.ok' : 'project.readiness.build.missing',
    },
    {
      key: 'test_env',
      ok: testEnvOk,
      required: testEnvRequired,
      hint_code: !testEnvRequired
        ? 'project.readiness.test_env.optional'
        : testEnvOk
          ? 'project.readiness.test_env.ok'
          : 'project.readiness.test_env.missing',
    },
    {
      key: 'release_runner',
      ok: releaseRunnerOk,
      required: hasMainOrRelease,
      hint_code: !hasMainOrRelease
        ? 'project.readiness.release_runner.optional'
        : releaseRunnerOk
          ? 'project.readiness.release_runner.ok'
          : 'project.readiness.release_runner.missing',
    },
  ];
  const ready = items.every((i) => !i.required || i.ok);
  const route = await routeStepConfig(tx, {
    projectId,
    repoIds: rwRows.map((r) => r.t.repoId),
    roundNo: 1,
  });
  const model = (route.model as string | undefined) ?? (await mainModel(tx, info));
  const sees_pictures = !!model && (await visionModels(tx, info)).includes(model);
  return { ready, items, sees_pictures };
}

export async function getProjectReadiness(
  db: Db,
  proxy: ModelProxy | undefined,
  userId: string,
  ws: string,
  projectId: string,
): Promise<ProjectReadiness> {
  const info = await infoOf(proxy);
  return inWorkspace(db, userId, ws, (tx) => projectReadiness(tx, projectId, info));
}
