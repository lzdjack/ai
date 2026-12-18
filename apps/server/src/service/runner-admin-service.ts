// 设置 → 执行器 (docs/06 §5.3a, §13.5; 01 §10.3): the workspace's executors, issuing the one-time token
// that enrolls one, renaming, drain mode (finish what is running, take nothing new, then restart without
// breaking a ticket) and revoking. Revoking ends its access at once; what it was running goes back to
// the queue when its lease runs out, and the credentials it was ever handed are named for replacing.
import {
  grants,
  type CreateRunnerRequest,
  type CreateThisComputerRequest,
  type RenameRunnerRequest,
  type RevokeRunnerRequest,
  type RevokeRunnerResult,
  type RunnerEnrollment,
  type RunnerHost,
  type RunnerList,
  type RunnerStep,
  type RunnerSummary,
  type UpdateRunnerComputersRequest,
} from '@cloudcraft/core-protocol';
import { and, asc, eq, ne, sql } from 'drizzle-orm';
import type { Db, Tx } from '../db/client.ts';
import { connectors, runnerKeys, runners, secretDeliveries } from '../db/schema/index.ts';
import { updateRow } from '../db/write.ts';
import { inPersonalSpace, listRunnerRows, listRunnerSteps } from '../repo/runner-repo.ts';
import { changed as encryptionChanged } from './encryption-service.ts';
import { ApiFailure } from './errors.ts';
import { inWorkspace, permissionsOf } from './iam-service.ts';
import { issueEnrollToken } from './runner-service.ts';
import { ticketNo } from './ticket-service.ts';

const MANAGE = 'core:workspace:manage';

async function need(tx: Tx, userId: string) {
  if (!grants(await permissionsOf(tx, userId), MANAGE))
    throw new ApiFailure(403, 'auth.forbidden', { permission: MANAGE });
}

const iso = (d: Date | string | null) => (d ? new Date(d).toISOString() : null);

const summary = (r: Awaited<ReturnType<typeof listRunnerRows>>[number]): RunnerSummary => ({
  id: r.id,
  name: r.name,
  scope: r.scope,
  roles: r.runner_roles,
  status: r.status,
  online: r.online,
  drain_mode: r.drain_mode,
  running_steps: r.running_steps,
  running_tickets: r.running_tickets.map(ticketNo),
  running: r.running.map((x) => ({
    ticket_no: x.seq_no === null ? null : ticketNo(x.seq_no),
    title: x.nodes?.find((n) => n.key === x.node_key)?.title ?? x.node_kind,
  })),
  drain: r.drain ? { by: r.drain.by, at: iso(r.drain.at)! } : null,
  host: r.host,
  computer_slots: r.computer_slots,
  running_computers: r.running_computers,
  enroll_expires_at: iso(r.enroll_expires_at),
  last_heartbeat_at: iso(r.last_heartbeat_at),
  rev: r.rev,
});

const one = async (tx: Tx, id: string) =>
  summary((await listRunnerRows(tx)).find((x) => x.id === id)!);

async function live(tx: Tx, id: string) {
  const [r] = await tx.select().from(runners).where(eq(runners.id, id));
  if (!r || r.deletedAt) throw new ApiFailure(404, 'runner.not_found');
  if (r.status === 'revoked') throw new ApiFailure(409, 'runner.revoked');
  return r;
}

export function listRunners(db: Db, userId: string, ws: string): Promise<RunnerList> {
  return inWorkspace(db, userId, ws, async (tx) => {
    await need(tx, userId);
    return { items: (await listRunnerRows(tx)).map(summary), next_cursor: null, has_more: false };
  });
}

/** A new executor waiting to enroll; the token is in this answer only. */
export function createRunner(
  db: Db,
  userId: string,
  ws: string,
  req: CreateRunnerRequest,
): Promise<RunnerEnrollment> {
  return inWorkspace(db, userId, ws, async (tx, ctx) => {
    await need(tx, userId);
    const name = req.name.trim();
    if (!name) throw new ApiFailure(400, 'runner.name_required');
    // 团队修单执行器登记时默认带上 computer 角色（06 §16.8 AC8c）；机器无可用 Docker 运行时不会派给它
    const roles = req.role === 'bot' && req.computer !== false ? ['bot', 'computer'] : [req.role];
    const { runnerId, token } = await issueEnrollToken(tx, ctx, { name, roles });
    const runner = await one(tx, runnerId);
    return { runner, token, expires_at: runner.enroll_expires_at! };
  });
}

/**
 * 「使用这台电脑」(M3j): an executor of the caller's own, built into the desktop client, waiting to
 * enroll. Only in a personal space: there all work is the owner's; a team space's work stays with
 * the team's executors (local folders in a team space come with M3k).
 */
export function createThisComputer(
  db: Db,
  userId: string,
  ws: string,
  req: CreateThisComputerRequest,
): Promise<RunnerEnrollment> {
  return inWorkspace(db, userId, ws, async (tx, ctx) => {
    await need(tx, userId);
    if (!(await inPersonalSpace(tx))) throw new ApiFailure(409, 'runner.personal_space_only');
    const name = req.name.trim();
    if (!name) throw new ApiFailure(400, 'runner.name_required');
    const { runnerId, token } = await issueEnrollToken(tx, ctx, {
      name,
      roles: [req.role],
      personalOf: userId,
    });
    const runner = await one(tx, runnerId);
    return { runner, token, expires_at: runner.enroll_expires_at! };
  });
}

export function renameRunner(
  db: Db,
  userId: string,
  ws: string,
  id: string,
  req: RenameRunnerRequest,
): Promise<RunnerSummary> {
  return inWorkspace(db, userId, ws, async (tx, ctx) => {
    await need(tx, userId);
    await live(tx, id);
    const name = req.name.trim();
    if (!name) throw new ApiFailure(400, 'runner.name_required');
    await updateRow(tx, ctx, runners, id, { name }, { expectedRev: req.rev });
    return one(tx, id);
  });
}

/**
 * 开关团队执行器上的「开 AI 同事电脑」（computer 角色）并可选自定义个人电脑 / 任务工作区并发上限（AC8c）。
 * 机器已上报没有可用 Docker 运行时时，勾选会被拒并说明原因。
 */
export function updateRunnerComputers(
  db: Db,
  userId: string,
  ws: string,
  id: string,
  req: UpdateRunnerComputersRequest,
): Promise<RunnerSummary> {
  return inWorkspace(db, userId, ws, async (tx, ctx) => {
    await need(tx, userId);
    const r = await live(tx, id);
    if (r.scope !== 'team' || !r.runnerRoles.includes('bot'))
      throw new ApiFailure(409, 'runner.computer_team_bot_only');
    const host = r.host as RunnerHost | null;
    if (req.enabled && r.status === 'online' && host?.computers && !host.computers.isolation)
      throw new ApiFailure(409, 'runner.computer_unavailable', {
        reason: host.computers.unavailable ?? 'no_runtime',
      });
    const base = r.runnerRoles.filter((x) => x !== 'computer');
    const nextRoles = req.enabled ? [...base, 'computer'] : base;
    await updateRow(
      tx,
      ctx,
      runners,
      id,
      {
        runnerRoles: nextRoles,
        ...(req.slots !== undefined ? { computerSlots: req.slots } : {}),
      },
      { expectedRev: req.rev },
    );
    return one(tx, id);
  });
}

/**
 * Drain on: the runner gets no new steps and no next step of a segment; what it runs now is written
 * back as usual, and the flow's next step waits in the queue for any runner (06 §13.5). Drain off:
 * it takes work again. Recorded like any other change.
 */
export function setRunnerDrain(
  db: Db,
  userId: string,
  ws: string,
  id: string,
  drain: boolean,
): Promise<RunnerSummary> {
  return inWorkspace(db, userId, ws, async (tx, ctx) => {
    await need(tx, userId);
    const r = await live(tx, id);
    if (r.drainMode !== drain) await updateRow(tx, ctx, runners, id, { drainMode: drain });
    return one(tx, id);
  });
}

/** NOTIFY channel of an unbound runner's id: its control tunnels are closed at once. */
export const RUNNER_REVOKED = 'cc_runner_revoked';

/** 解绑: its sign-in and its keys stop working with this transaction (06 §2.10). */
export function revokeRunner(
  db: Db,
  userId: string,
  ws: string,
  id: string,
  req: RevokeRunnerRequest,
): Promise<RevokeRunnerResult> {
  return inWorkspace(db, userId, ws, async (tx, ctx) => {
    await need(tx, userId);
    await live(tx, id);
    await updateRow(
      tx,
      ctx,
      runners,
      id,
      { status: 'revoked', authTokenHash: null, enrollTokenHash: null, enrollExpiresAt: null },
      { expectedRev: req.rev, revertMode: 'non_revertible' },
    );
    const keys = await tx
      .select({ id: runnerKeys.id })
      .from(runnerKeys)
      .where(and(eq(runnerKeys.runnerId, id), ne(runnerKeys.status, 'revoked')));
    for (const k of keys)
      await updateRow(tx, ctx, runnerKeys, k.id, {
        status: 'revoked',
        revokedAt: new Date(),
        revokedReason: 'unbound',
      });
    // its open control tunnels are closed when this commits (runner-tunnel.ts)
    await tx.execute(sql`select pg_notify(${RUNNER_REVOKED}, ${id})`);
    // 这台执行器上的 AI 同事电脑一起回收并立刻断开（AC8c）
    await tx.execute(sql`select sys_runner_computers_revoke(${ws}::uuid, ${id}::uuid)`);
    await encryptionChanged(tx, ctx, id);
    const exposed = await tx
      .selectDistinct({ name: connectors.name })
      .from(secretDeliveries)
      .innerJoin(connectors, eq(connectors.secretId, secretDeliveries.secretId))
      .where(and(eq(secretDeliveries.runnerId, id), eq(connectors.scope, 'workspace')))
      .orderBy(asc(connectors.name));
    return { ok: true, exposed: exposed.map((x) => x.name) };
  });
}

/** 看最近的步骤. */
export function runnerSteps(
  db: Db,
  userId: string,
  ws: string,
  id: string,
): Promise<{ items: RunnerStep[]; next_cursor: null; has_more: false }> {
  return inWorkspace(db, userId, ws, async (tx) => {
    await need(tx, userId);
    const [r] = await tx.select({ id: runners.id }).from(runners).where(eq(runners.id, id));
    if (!r) throw new ApiFailure(404, 'runner.not_found');
    const rows = await listRunnerSteps(tx, id, 30);
    return {
      items: rows.map((x) => ({
        id: x.id,
        ticket_no: x.seq_no === null ? null : ticketNo(x.seq_no),
        ticket_id: x.ticket_id,
        title: x.plan.nodes?.find((n) => n.key === x.node_key)?.title ?? x.node_kind,
        status: x.status,
        started_at: iso(x.started_at),
        finished_at: iso(x.finished_at),
        error: x.error_raw ? x.error_raw.slice(0, 500) : null,
      })),
      next_cursor: null,
      has_more: false,
    };
  });
}
