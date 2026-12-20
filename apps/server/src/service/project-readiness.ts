// Single source of truth for project readiness (docs/06 §17.1 item 10): read by both the
// onboarding stepper and Settings -> Projects so they never disagree on what a project still needs.
import {
  isMainMerge,
  isProdRelease,
  isTestRelease,
  type ProjectReadiness,
  type ProjectReadinessItem,
} from '@cloudcraft/core-protocol';
import { and, eq, isNull, sql } from 'drizzle-orm';
import type { Db, Tx } from '../db/client.ts';
import {
  environments,
  projects,
  repoTargets,
  repos,
  workflowTemplates,
} from '../db/schema/index.ts';
import { ApiFailure } from './errors.ts';
import { inWorkspace } from './iam-service.ts';
import { effective } from './source-service.ts';
import { DEFAULT_PRESET, presetGraph } from './workflow-presets.ts';
import { graphOfVersion } from './workflow-service.ts';

async function publishedGraph(tx: Tx, projectId: string) {
  const [tpl] = await tx
    .select({ currentVersionId: workflowTemplates.currentVersionId })
    .from(workflowTemplates)
    .where(and(eq(workflowTemplates.projectId, projectId), isNull(workflowTemplates.deletedAt)));
  if (tpl?.currentVersionId) return graphOfVersion(tx, tpl.currentVersionId);
  return presetGraph(DEFAULT_PRESET);
}

/**
 * Computes what a project still needs before tickets can run cleanly:
 * - code: at least one read_write repository
 * - build: every read_write repository has a non-empty build_command
 * - test_env: required only when any read_write repo uses browser_dist_replace / service_api_probe
 *   or the current published workflow has a test release stage; test_suite-only repos do not require it
 * - release_runner: required when the workflow has main merge or any release stage; checks whether
 *   a non-revoked `--role release` executor has been enrolled in the workspace
 */
export async function projectReadiness(tx: Tx, projectId: string): Promise<ProjectReadiness> {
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

  const graph = await publishedGraph(tx, projectId);
  const hasTestRelease = graph.nodes.some(isTestRelease);
  const hasMainOrRelease = graph.nodes.some(
    (n) => isMainMerge(n) || isTestRelease(n) || isProdRelease(n),
  );

  const testEnvRequired =
    hasTestRelease ||
    settings.some(
      (s) =>
        s?.verify_strategy === 'browser_dist_replace' || s?.verify_strategy === 'service_api_probe',
    );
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
  return { ready, items };
}

export function getProjectReadiness(
  db: Db,
  userId: string,
  ws: string,
  projectId: string,
): Promise<ProjectReadiness> {
  return inWorkspace(db, userId, ws, (tx) => projectReadiness(tx, projectId));
}
