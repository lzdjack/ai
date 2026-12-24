// 设置 → 我的账号 「你能做什么」 (docs/01 §10.7; 06 §2.4 unified policy, §7.4 item 1): for each project the
// caller sees, whether they may merge and release — the project's policy and the caller's permissions,
// and whether their own account on the system it runs on is there.
import type { ActorPolicy } from '../db/schema/index.ts';
import {
  CAPABILITIES,
  grants,
  type Capability,
  type CapabilityState,
  type MyCapabilities,
} from '@cloudcraft/core-protocol';
import { and, asc, eq, isNull } from 'drizzle-orm';
import type { Db } from '../db/client.ts';
import { environments, projects, releaseConfigs, repos, repoTargets } from '../db/schema/index.ts';
import { deniedTo, inWorkspace, permissionsOf } from './iam-service.ts';
import { accountsMissing } from './personal-accounts.ts';

/** With several repositories the project shows its most limited one. */
const RANK: CapabilityState[] = ['no', 'no_account', 'reported', 'own', 'yes', 'none'];
const weaker = (a: CapabilityState, b: CapabilityState) =>
  RANK.indexOf(a) <= RANK.indexOf(b) ? a : b;

const PERMISSION: Record<Capability, string> = {
  merge_test: 'core:tickets:review',
  merge_main: 'core:tickets:review',
  release_test: 'core:releases:run',
  release_production: 'core:releases:run',
};

export function myCapabilities(db: Db, userId: string, ws: string): Promise<MyCapabilities> {
  return inWorkspace(db, userId, ws, async (tx) => {
    const ps = await tx
      .select({ id: projects.id, name: projects.name })
      .from(projects)
      .where(isNull(projects.deletedAt))
      .orderBy(asc(projects.createdAt));
    const rows = await tx
      .select({ t: repoTargets, r: repos, rc: releaseConfigs })
      .from(repoTargets)
      .innerJoin(repos, eq(repos.id, repoTargets.repoId))
      .leftJoin(
        releaseConfigs,
        and(eq(releaseConfigs.repoTargetId, repoTargets.id), isNull(releaseConfigs.deletedAt)),
      )
      .where(
        and(
          isNull(repoTargets.deletedAt),
          isNull(repos.deletedAt),
          eq(repos.accessMode, 'read_write'),
        ),
      );
    const envs = await tx
      .select({ projectId: environments.projectId, tier: environments.envTier })
      .from(environments)
      .where(isNull(environments.deletedAt));

    const accounts = new Map<string, boolean>();
    const hasAccount = async (connectorId: string | null) => {
      if (!connectorId) return true;
      if (!accounts.has(connectorId))
        accounts.set(connectorId, !(await accountsMissing(tx, userId, [connectorId])).length);
      return accounts.get(connectorId)!;
    };

    const items: MyCapabilities['items'] = [];
    for (const p of ps) {
      const perms = await permissionsOf(tx, userId, p.id);
      const tiers = envs.filter((e) => e.projectId === p.id).map((e) => e.tier);
      // a deny rule wins whoever the policy names (06 §2.3)
      const denied = new Set<string>();
      for (const k of new Set(Object.values(PERMISSION)))
        if (await deniedTo(tx, userId, k, p.id)) denied.add(k);
      const may = (policy: ActorPolicy, permission: string): CapabilityState => {
        if (denied.has(permission)) return 'no';
        if (policy.type === 'users') return (policy.users ?? []).includes(userId) ? 'yes' : 'no';
        if (policy.type === 'reporter') return 'reported';
        if (policy.type === 'assignee') return 'own';
        return grants(perms, permission) ? 'yes' : 'no';
      };
      const can = Object.fromEntries(CAPABILITIES.map((c) => [c, 'none'])) as Record<
        Capability,
        CapabilityState
      >;
      for (const { t, r, rc } of rows.filter((x) => x.t.projectId === p.id)) {
        // a repository without release settings is only merged into main
        const test = !!rc && !!t.testBranch && tiers.includes('test_gate');
        const each: Record<Capability, { there: boolean; policy: ActorPolicy; on: string | null }> =
          {
            merge_test: { there: test, policy: t.testReviewers, on: r.connectorId },
            merge_main: { there: true, policy: t.mainReviewers, on: r.connectorId },
            release_test: {
              there: test,
              policy: t.testDeployers,
              on: rc?.providerConnectorId ?? null,
            },
            release_production: {
              there: !!rc && tiers.includes('production'),
              policy: t.prodDeployers,
              on: rc?.providerConnectorId ?? null,
            },
          };
        for (const c of CAPABILITIES) {
          const x = each[c];
          if (!x.there) continue;
          let state = may(x.policy, PERMISSION[c]);
          if (state !== 'no' && !(await hasAccount(x.on))) state = 'no_account';
          can[c] = weaker(state, can[c]);
        }
      }
      items.push({ project_id: p.id, project_name: p.name, can });
    }
    return { items };
  });
}
