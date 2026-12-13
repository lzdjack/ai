// Deactivating a member (docs/06 §2.3 「防自锁与停用交接」, 01 PC-组织-停用交接). In one transaction:
// what they hold (unfinished tickets, retests, departments they lead, release settings naming them)
// goes to a successor, the membership is disabled and its authz_epoch bumped, their WebSocket tickets
// and refresh tokens are revoked and their personal executors stopped. Their open WebSocket closes
// with 4003 as soon as the change below reaches it (realtime/hub.ts). Who created, reviewed or merged
// what stays theirs. Nobody deactivates themselves or someone holding a key they lack, the successor
// sees every project handed over, and the workspace keeps an active owner.
import {
  grants,
  type DeactivateMemberRequest,
  type MemberHandover,
  type ResetLink,
} from '@cloudcraft/core-protocol';
import { and, eq, inArray, isNull, ne, or, sql } from 'drizzle-orm';
import type { ActorCtx, Db, Tx } from '../db/client.ts';
import {
  flowInstances,
  nodeRuns,
  orgUnits,
  refreshTokens,
  releaseConfigs,
  releaseTasks,
  repoTargets,
  runners,
  testRecords,
  ticketAssignees,
  tickets,
  workspaceMembers,
  workflowNodes,
  workflowTemplates,
  wsTickets,
  adminSessions,
} from '../db/schema/index.ts';
import { recordEvent, updateRow } from '../db/write.ts';
import type { Plan } from '../orchestrator/advance.ts';
import { createResetLink, resetLinksAllowed, type AccountSettings } from './account-service.ts';
import { publish } from './changes.ts';
import { ApiFailure } from './errors.ts';
import { inWorkspace, permissionsOf } from './iam-service.ts';
import { activeMember, publishUnit } from './org-service.ts';
import { ownPeople } from './delivery-service.ts';
import { actorPerms, assertOwnerLeft, lockRoles, within } from './role-service.ts';
import { ticketSummary } from './ticket-service.ts';
import { handOverConfigs } from './scoped-config-service.ts';

type ActorPolicy = { type: string; users?: string[] };

/** release_configs policy columns by their ReleaseConfigRequest names */
const POLICY_COLUMNS = {
  test_reviewers: 'testBranchReviewers',
  main_reviewers: 'mainBranchReviewers',
  retest_policy: 'retestPolicy',
} as const;
/** env_deployer_rules keys by their ReleaseConfigRequest names */
const DEPLOYER_FIELDS: Record<string, string> = {
  test_gate: 'test_deployers',
  production: 'prod_deployers',
};

const names = (p: ActorPolicy | undefined, userId: string) =>
  p?.type === 'users' && (p.users ?? []).includes(userId);
const swap = (p: ActorPolicy, from: string, to: string): ActorPolicy => ({
  ...p,
  users: [...new Set((p.users ?? []).map((u) => (u === from ? to : u)))],
});

/** Running deliveries whose retest node names the user as tester (frozen in the plan). */
const plannedTester = (userId: string) =>
  sql`${flowInstances.plan} @> ${JSON.stringify({
    nodes: [{ key: 'retest', config: { tester_id: userId } }],
  })}::jsonb`;
/** … or whose approval (人工确认) names the user among the approvers. */
const plannedApprover = (userId: string) =>
  sql`${flowInstances.plan} @> ${JSON.stringify({
    nodes: [{ config: { stage: 'approval', approvers: { type: 'users', users: [userId] } } }],
  })}::jsonb`;
const isRetestOf = (n: Plan['nodes'][number], userId: string) =>
  n.key === 'retest' && n.config?.tester_id === userId;
const isApprovalOf = (n: Plan['nodes'][number], userId: string) =>
  n.config?.stage === 'approval' && names(n.config.approvers as ActorPolicy | undefined, userId);

/** Everything `userId` holds that a successor has to take over. */
async function collect(tx: Tx, userId: string) {
  const assigned = await tx
    .select({ a: ticketAssignees, t: tickets })
    .from(ticketAssignees)
    .innerJoin(tickets, eq(tickets.id, ticketAssignees.ticketId))
    .where(
      and(
        eq(ticketAssignees.userId, userId),
        isNull(ticketAssignees.deletedAt),
        isNull(tickets.deletedAt),
        ne(tickets.status, 'done'),
      ),
    );
  const records = await tx
    .select({ r: testRecords, t: tickets })
    .from(testRecords)
    .innerJoin(releaseTasks, eq(releaseTasks.id, testRecords.releaseTaskId))
    .innerJoin(tickets, eq(tickets.id, releaseTasks.ticketId))
    .where(
      and(
        eq(testRecords.testerId, userId),
        eq(testRecords.result, 'pending'),
        isNull(testRecords.deletedAt),
      ),
    );
  const flows = await tx
    .select()
    .from(flowInstances)
    .where(
      and(eq(flowInstances.status, 'running'), or(plannedTester(userId), plannedApprover(userId))),
    );
  const ticketsOf = async (fs: typeof flows) => {
    const ids = fs.flatMap((f) => (f.ticketId ? [f.ticketId] : []));
    return ids.length ? await tx.select().from(tickets).where(inArray(tickets.id, ids)) : [];
  };
  const planned = await ticketsOf(
    flows.filter((f) => (f.plan as Plan).nodes.some((n) => isRetestOf(n, userId))),
  );
  const gated = await ticketsOf(
    flows.filter((f) => (f.plan as Plan).nodes.some((n) => isApprovalOf(n, userId))),
  );
  const units = await tx
    .select()
    .from(orgUnits)
    .where(and(eq(orgUnits.leadUserId, userId), isNull(orgUnits.deletedAt)));
  const configs = (
    await tx
      .select({ c: releaseConfigs, repoId: repoTargets.repoId })
      .from(releaseConfigs)
      .leftJoin(repoTargets, eq(repoTargets.id, releaseConfigs.repoTargetId))
      .where(isNull(releaseConfigs.deletedAt))
  )
    .map(({ c, repoId }) => ({
      c,
      repoId,
      fields: [
        ...Object.entries(POLICY_COLUMNS)
          .filter(([, col]) => names(c[col], userId))
          .map(([field]) => field),
        ...Object.entries(c.envDeployerRules ?? {})
          .filter(([, p]) => names(p, userId))
          .map(([key]) => DEPLOYER_FIELDS[key] ?? `deployers.${key}`),
      ],
    }))
    .filter((x) => x.fields.length);
  const personal = await tx
    .select()
    .from(runners)
    .where(
      and(
        eq(runners.ownerUserId, userId),
        eq(runners.scope, 'personal'),
        ne(runners.status, 'revoked'),
        isNull(runners.deletedAt),
      ),
    );
  // shown, not moved: the published workflow's approval steps naming them, and what they reported
  const steps = await tx
    .select({ projectId: workflowNodes.projectId, title: workflowNodes.title })
    .from(workflowTemplates)
    .innerJoin(workflowNodes, eq(workflowNodes.versionId, workflowTemplates.currentVersionId))
    .where(
      and(
        isNull(workflowTemplates.deletedAt),
        sql`${workflowNodes.config} @> ${JSON.stringify({
          gate: 'approval',
          approvers: { type: 'users', users: [userId] },
        })}::jsonb`,
      ),
    );
  const reported = await tx
    .select()
    .from(tickets)
    .where(
      and(eq(tickets.createdBy, userId), isNull(tickets.deletedAt), ne(tickets.status, 'done')),
    );
  return { assigned, records, flows, planned, gated, units, configs, personal, steps, reported };
}
type Held = Awaited<ReturnType<typeof collect>>;

function toWire(userId: string, h: Held): MemberHandover {
  const retests = new Map<string, MemberHandover['retests'][number]>();
  for (const t of [...h.records.map((x) => x.t), ...h.planned])
    retests.set(t.id, { ticket_id: t.id, project_id: t.projectId, title: t.title });
  return {
    user_id: userId,
    tickets: h.assigned.map(({ t }) => ({
      ticket_id: t.id,
      project_id: t.projectId,
      title: t.title,
      status: t.status,
    })),
    retests: [...retests.values()],
    approvals: h.gated.map((t) => ({ ticket_id: t.id, project_id: t.projectId, title: t.title })),
    org_units: h.units.map((u) => ({ org_unit_id: u.id, name: u.name })),
    release_configs: h.configs.map(({ c, repoId, fields }) => ({
      release_config_id: c.id,
      project_id: c.projectId,
      repo_id: repoId,
      fields,
    })),
    runners: h.personal.map((r) => ({ runner_id: r.id, name: r.name })),
    templates: [...new Set(h.steps.map((x) => x.projectId))].map((projectId) => ({
      project_id: projectId,
      steps: h.steps.filter((x) => x.projectId === projectId).map((x) => x.title),
    })),
    reported: h.reported.map((t) => ({ ticket_id: t.id, project_id: t.projectId, title: t.title })),
  };
}

/** Projects of what moves to the successor, who has to see every one of them (02 「停用交接」). */
function handedProjects(h: Held) {
  return new Set([
    ...h.assigned.map((x) => x.t.projectId),
    ...h.records.map((x) => x.t.projectId),
    ...h.planned.map((t) => t.projectId),
    ...h.gated.map((t) => t.projectId),
    ...h.configs.map((x) => x.c.projectId),
  ]);
}

/**
 * The checks of a deactivation: core:members:manage, and every project in view since the hand-over
 * spans all of them (02 「停用交接」); not oneself; an active member holding nothing the actor lacks.
 */
async function target(tx: Tx, actorId: string, userId: string) {
  const perms = await actorPerms(tx, actorId, 'core:members:manage');
  if (!grants(perms, 'core:projects:view_all'))
    throw new ApiFailure(403, 'auth.forbidden', { permission: 'core:projects:view_all' });
  if (userId === actorId) throw new ApiFailure(400, 'member.self_deactivate');
  const m = await activeMember(tx, userId);
  if (!m) throw new ApiFailure(404, 'member.not_found');
  within(perms, await permissionsOf(tx, userId), 'member.too_high');
  return m;
}

/**
 * 生成重置链接 (06 §10.1, 01 PC-私有部署-账号状态): self-hosted without mail only; never for oneself
 * or for someone holding a key the admin lacks. Written to the security log, the link is not.
 */
export function memberResetLink(
  db: Db,
  s: AccountSettings,
  actorId: string,
  wsId: string,
  userId: string,
): Promise<ResetLink> {
  if (!resetLinksAllowed(s)) throw new ApiFailure(403, 'auth.reset_link_forbidden');
  return inWorkspace(db, actorId, wsId, async (tx, ctx) => {
    const perms = await actorPerms(tx, actorId, 'core:members:reset_password');
    if (userId === actorId) throw new ApiFailure(400, 'member.self_reset');
    if (!(await activeMember(tx, userId))) throw new ApiFailure(404, 'member.not_found');
    within(perms, await permissionsOf(tx, userId), 'member.too_high');
    const link = await createResetLink(tx, s, userId);
    await recordEvent(tx, ctx, {
      category: 'security_audit',
      action: 'create',
      entityType: 'password_reset_links',
      entityId: userId,
      after: { user_id: userId, expires_at: link.expires_at },
    });
    return link;
  });
}

export function handoverPreview(db: Db, actorId: string, wsId: string, userId: string) {
  return inWorkspace(db, actorId, wsId, async (tx) => {
    await target(tx, actorId, userId);
    return toWire(userId, await collect(tx, userId));
  });
}

export function deactivateMember(
  db: Db,
  actorId: string,
  wsId: string,
  userId: string,
  req: DeactivateMemberRequest,
): Promise<MemberHandover> {
  return inWorkspace(db, actorId, wsId, async (tx, ctx) => {
    await lockRoles(tx, ctx);
    const member = await target(tx, actorId, userId);
    const to = req.successor_user_id;
    if (to === userId || !(await activeMember(tx, to)))
      throw new ApiFailure(400, 'member.successor_invalid');
    const held = await collect(tx, userId);
    const sees = (
      await tx.execute<{ ids: string[] }>(sql`select app_visible_to(${to}::uuid) as ids`)
    ).rows[0]!.ids;
    const unseen = [...handedProjects(held)].filter((p) => !sees.includes(p));
    if (unseen.length)
      throw new ApiFailure(409, 'member.successor_no_access', { project_ids: unseen });
    // a retest by another tester cannot go to who reported the ticket or works on it
    for (const f of held.flows) {
      const retest = (f.plan as Plan).nodes.find((n) => isRetestOf(n, userId));
      if (!retest?.config?.other_tester || !f.ticketId) continue;
      const [done] = await tx
        .select({ id: nodeRuns.id })
        .from(nodeRuns)
        .where(
          and(
            eq(nodeRuns.flowInstanceId, f.id),
            eq(nodeRuns.nodeKey, retest.key),
            eq(nodeRuns.status, 'done'),
          ),
        );
      if (done) continue;
      const [t] = await tx.select().from(tickets).where(eq(tickets.id, f.ticketId));
      if (t && (await ownPeople(tx, t)).includes(to))
        throw new ApiFailure(409, 'member.successor_own_retest', { title: t.title });
    }
    await handOver(tx, ctx, userId, to, held);

    const after = await updateRow(tx, ctx, workspaceMembers, member.id, {
      status: 'disabled',
      authzEpoch: sql`${workspaceMembers.authzEpoch} + 1`,
    } as never);
    await assertOwnerLeft(tx);
    await publish(tx, ctx, {
      entity: 'member',
      entityId: userId,
      op: 'upsert',
      rev: after.rev,
      row: { user_id: userId, status: 'disabled', authz_epoch: after.authzEpoch },
    });
    // sessions: WebSocket tickets of this workspace; refresh tokens are global (06 §2.3, 02)
    await tx
      .update(wsTickets)
      .set({ usedAt: sql`now()` })
      .where(
        and(
          eq(wsTickets.userId, userId),
          eq(wsTickets.workspaceId, wsId),
          isNull(wsTickets.usedAt),
        ),
      );
    await tx
      .update(adminSessions)
      .set({ revokedAt: sql`now()` })
      .where(
        and(
          eq(adminSessions.userId, userId),
          eq(adminSessions.workspaceId, wsId),
          isNull(adminSessions.revokedAt),
        ),
      );
    // expired as well, as on a password reset: an old device refreshing later must not count as a
    // replayed token, which would also end a session the person opens after signing in again
    await tx
      .update(refreshTokens)
      .set({
        revokedAt: sql`coalesce(${refreshTokens.revokedAt}, now())`,
        expiresAt: sql`least(${refreshTokens.expiresAt}, ${refreshTokens.createdAt})`,
      })
      .where(eq(refreshTokens.userId, userId));
    for (const r of held.personal)
      await updateRow(tx, ctx, runners, r.id, { status: 'revoked' } as never);
    return toWire(userId, held);
  });
}

/** Moves each held item to `to`; the hand-over is not undone from the operation log. */
async function handOver(tx: Tx, ctx: ActorCtx, from: string, to: string, h: Held) {
  const once = { action: 'bind_change', revertMode: 'non_revertible' } as const;
  for (const { a, t } of h.assigned) {
    const [already] = await tx
      .select({ id: ticketAssignees.id })
      .from(ticketAssignees)
      .where(and(eq(ticketAssignees.ticketId, t.id), eq(ticketAssignees.userId, to)));
    if (already) {
      // the successor handles it already: drop the old row, the event keeps what it was
      await tx.delete(ticketAssignees).where(eq(ticketAssignees.id, a.id));
      await recordEvent(tx, ctx, {
        action: 'bind_change',
        entityType: 'ticket_assignees',
        entityId: a.id,
        projectId: a.projectId,
        display: t.title,
        before: a as unknown as Record<string, unknown>,
        after: null,
      });
    } else await updateRow(tx, ctx, ticketAssignees, a.id, { userId: to, source: 'manual' }, once);
  }
  for (const { r } of h.records)
    await updateRow(tx, ctx, testRecords, r.id, { testerId: to }, once);
  for (const f of h.flows) {
    const plan = f.plan as Plan;
    const nodes = plan.nodes.map((n) =>
      isRetestOf(n, from)
        ? { ...n, config: { ...n.config, tester_id: to } }
        : isApprovalOf(n, from)
          ? {
              ...n,
              config: {
                ...n.config,
                approvers: swap(n.config!.approvers as ActorPolicy, from, to),
              },
            }
          : n,
    );
    await updateRow(tx, ctx, flowInstances, f.id, { plan: { ...plan, nodes } }, once);
  }
  const touched = new Map<string, typeof tickets.$inferSelect>();
  for (const t of [
    ...h.assigned.map((x) => x.t),
    ...h.records.map((x) => x.t),
    ...h.planned,
    ...h.gated,
  ])
    touched.set(t.id, t);
  for (const t of touched.values())
    await publish(tx, ctx, {
      entity: 'ticket',
      entityId: t.id,
      op: 'upsert',
      rev: t.rev,
      projectId: t.projectId,
      row: ticketSummary(t),
    });

  for (const u of h.units)
    await publishUnit(tx, ctx, await updateRow(tx, ctx, orgUnits, u.id, { leadUserId: to }, once));

  // the workspace's release values name the successor too, so the settings that followed still do
  await handOverConfigs(tx, ctx, from, to);
  for (const { c } of h.configs) {
    const patch: Record<string, unknown> = {};
    for (const col of Object.values(POLICY_COLUMNS))
      if (names(c[col], from)) patch[col] = swap(c[col], from, to);
    const rules = c.envDeployerRules ?? {};
    if (Object.values(rules).some((p) => names(p, from)))
      patch.envDeployerRules = Object.fromEntries(
        Object.entries(rules).map(([k, p]) => [k, names(p, from) ? swap(p, from, to) : p]),
      );
    await updateRow(tx, ctx, releaseConfigs, c.id, patch as never, once);
  }
}
