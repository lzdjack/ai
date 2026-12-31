// The Host API (docs/06 §12.3): what a plugin may ask of the core while it handles an event. The
// credential is that delivery's lease, so it ends with the delivery. Every call enters the lease's
// workspace narrowed to the event's project, then needs the plugin enabled and the scope approved —
// decided anew each time. Plugins act as themselves: no person's name goes on what they do, and the
// reviews, test results and statuses people and the state machine decide are not theirs to write.
import {
  CONFIRM_ENTITY,
  maskSecrets,
  pluginEventType,
  type DeliveryCard,
  type HostDiff,
  type HostItemDataRequest,
  type HostNeedQuery,
  type HostNeedRequest,
  type NeedAnswer,
  type NeedData,
  type NeedState,
  type HostList,
  type HostMember,
  type HostPageQuery,
  type HostProject,
  type HostScope,
  type HostTicket,
  type HostTicketDetail,
  type ModuleRecordList,
  type ModuleRecordQuery,
  type ModuleRecordRow,
  type PostCardRequest,
  type RequestConfirmRequest,
  type RollbackQuery,
  type RollbackTargetList,
  type SendNotifyRequest,
  type SetBadgeRequest,
  type StartRollbackReadRequest,
  type StartRollbackRequest,
  type StorageGetQuery,
  type StoragePutRequest,
  type TriggerReworkRequest,
  type VerifyRollbackRequest,
  type HostUsage,
  type HostUsageQuery,
} from '@cloudcraft/core-protocol';
import { and, asc, desc, eq, isNull, sql } from 'drizzle-orm';
import { LeaseLostError, withLeaseTx, type ActorCtx, type Db, type Tx } from '../db/client.ts';
import {
  projects,
  rounds,
  ticketAssignees,
  tickets,
  users,
  workspaceMembers,
} from '../db/schema/index.ts';
import { recordEvent } from '../db/write.ts';
import { aiRunsSince, assistantUsageSince } from '../repo/ai-repo.ts';
import { membersSeeing, onlyProjects } from '../repo/module-repo.ts';
import { releaseExecutorState } from '../repo/runner-repo.ts';
import { lockedTicket, reworkInDelivery } from './delivery-service.ts';
import { ApiFailure } from './errors.ts';
import { readEvidenceJson } from './evidence-service.ts';
import { tr } from './i18n.ts';
import { manifestOf, scopesOf, type ModuleEntity } from './module-keys.ts';
import {
  CONFIRM_REF,
  confirmEventType,
  putBadge,
  putCard,
  type ConfirmData,
  putRecord,
  recordOf,
  recordPage,
  wireRecord,
} from './module-records.ts';
import { notify } from './notify-service.ts';
import { accessOfLease, needPlugins } from './plugin-call-service.ts';
import { leaseOfToken, reposOf, type PluginSettings } from './plugin-event-service.ts';
import { finishNeed, needData, needState, putItemData, startNeed } from './plugin-needs.ts';
import { deliveredDiffs } from './round-record-service.ts';
import * as rb from './rollback-service.ts';
import type { Caller } from './rollback-service.ts';
import type { SourceSettings } from './source-service.ts';
import type { ConnectorSources } from './workspace-connectors.ts';
import { reworkInReview, ticketNo } from './ticket-service.ts';

export interface HostCall {
  db: Db;
  token: string;
  requestId?: string;
}

type Access = NonNullable<Awaited<ReturnType<typeof accessOfLease>>>;

/**
 * One call: the credential, the plugin's state, the scope, then `fn` inside the lease's projects.
 * Only a reading call (`reads`) takes a top-bar view's credential, which reads the viewer's projects
 * together; the rest are about one project and refuse it.
 */
async function leased<T>(
  c: HostCall,
  /** null: its manifest's `needs` or `item_data` are what it goes by */
  scope: HostScope | null,
  reads: boolean,
  fn: (tx: Tx, ctx: ActorCtx, x: Access) => Promise<T>,
): Promise<T> {
  const lease = leaseOfToken(c.token);
  if (!lease) throw new ApiFailure(401, 'host.unauthorized');
  try {
    return await withLeaseTx(c.db, lease, async (tx) => {
      const x = await accessOfLease(tx, lease.workItemId);
      if (!x) throw new ApiFailure(401, 'host.unauthorized');
      if (x.module.status !== 'enabled') throw new ApiFailure(403, 'module.disabled');
      if (scope && !scopesOf(x.module).includes(scope))
        throw new ApiFailure(403, 'host.scope_denied', { scope });
      if (!reads && !x.project) throw new ApiFailure(403, 'host.read_only');
      await onlyProjects(tx, x.projectIds);
      const ctx: ActorCtx = {
        workspaceId: x.module.workspaceId,
        actorUserId: null,
        clientSource: 'api',
        requestId: c.requestId,
        moduleId: x.module.moduleId,
      };
      return fn(tx, ctx, x);
    });
  } catch (e) {
    if (e instanceof LeaseLostError) throw new ApiFailure(401, 'host.unauthorized');
    throw e;
  }
}

/** A call about the one project of the event, call or ticket. */
function asPlugin<T>(
  c: HostCall,
  scope: HostScope,
  fn: (
    tx: Tx,
    ctx: ActorCtx,
    m: ModuleEntity,
    projectId: string,
    caller: Caller | null,
  ) => Promise<T>,
): Promise<T> {
  return leased(c, scope, false, (tx, ctx, x) => fn(tx, ctx, x.module, x.project!, x.caller));
}

/** A reading call: it reads whatever projects the credential reaches, one or (the top bar) several. */
function reading<T>(
  c: HostCall,
  scope: HostScope,
  fn: (tx: Tx, m: ModuleEntity) => Promise<T>,
): Promise<T> {
  return leased(c, scope, true, (tx, _ctx, x) => fn(tx, x.module));
}

async function ticketOf(tx: Tx, id: string) {
  const [t] = await tx
    .select()
    .from(tickets)
    .where(and(eq(tickets.id, id), isNull(tickets.deletedAt)));
  if (!t) throw new ApiFailure(404, 'ticket.not_found');
  return t;
}

// ---------- reading ----------

const wireTicket = (t: typeof tickets.$inferSelect): HostTicket => ({
  id: t.id,
  no: ticketNo(t.seqNo),
  title: t.title,
  status: t.status,
  priority: t.priority,
  project_id: t.projectId,
  current_round: t.currentRound,
  updated_at: t.updatedAt.toISOString(),
});

/** Newest first. */
export function hostTickets(c: HostCall, q: HostPageQuery): Promise<HostList<HostTicket>> {
  return reading(c, 'tickets:read', async (tx) => {
    const limit = q.limit ?? 50;
    const rows = await tx
      .select()
      .from(tickets)
      .where(
        and(
          isNull(tickets.deletedAt),
          q.cursor
            ? sql`(${tickets.createdAt}, ${tickets.id}) < (select c.created_at, c.id from tickets c where c.id = ${q.cursor}::uuid)`
            : undefined,
        ),
      )
      .orderBy(desc(tickets.createdAt), desc(tickets.id))
      .limit(limit + 1);
    const items = rows.slice(0, limit).map(wireTicket);
    const more = rows.length > limit;
    return { items, next_cursor: more ? items.at(-1)!.id : null, has_more: more };
  });
}

export function hostTicket(c: HostCall, id: string): Promise<HostTicketDetail> {
  return reading(c, 'tickets:read', async (tx) => {
    const t = await ticketOf(tx, id);
    const rs = await tx
      .select()
      .from(rounds)
      .where(eq(rounds.ticketId, id))
      .orderBy(asc(rounds.roundNo));
    return {
      ...wireTicket(t),
      body: t.body,
      assignee_ids: await assigneeIds(tx, id),
      rounds: rs.map((r) => ({
        round_no: r.roundNo,
        cause: r.cause,
        status: r.status,
        repos: reposOf(r.deliveryPayload as DeliveryCard | null),
      })),
    };
  });
}

const assigneeIds = async (tx: Tx, ticketId: string) =>
  (
    await tx
      .select({ id: ticketAssignees.userId })
      .from(ticketAssignees)
      .where(eq(ticketAssignees.ticketId, ticketId))
      .orderBy(asc(ticketAssignees.createdAt))
  ).map((x) => x.id);

export function hostDiff(c: HostCall, evidenceDir: string, id: string): Promise<HostDiff> {
  return reading(c, 'git:read_diff', async (tx) => {
    await ticketOf(tx, id);
    const [round] = await tx
      .select()
      .from(rounds)
      .where(and(eq(rounds.ticketId, id), sql`${rounds.deliveryPayload} is not null`))
      .orderBy(desc(rounds.roundNo))
      .limit(1);
    if (!round) throw new ApiFailure(404, 'round.not_found');
    const diffs = await deliveredDiffs(tx, round);
    return {
      round_no: round.roundNo,
      items: (round.deliveryPayload as DeliveryCard).repos.map((r, i) => ({
        repo: r.repo,
        branch: r.branch,
        base_sha: r.base_sha,
        head_sha: r.head_sha,
        diff: diffs[i] ? readEvidenceJson(evidenceDir, diffs[i]) : null,
      })),
    };
  });
}

const all = <T>(items: T[]): HostList<T> => ({ items, next_cursor: null, has_more: false });

/** The projects this credential reaches: the event's, or the viewer's in the top bar. */
export function hostProjects(c: HostCall): Promise<HostList<HostProject>> {
  return reading(c, 'projects:read', async (tx) =>
    all(
      await tx
        .select({ id: projects.id, name: projects.name })
        .from(projects)
        .where(isNull(projects.deletedAt)),
    ),
  );
}

/** Active members who can see the event's project. */
export function hostMembers(c: HostCall): Promise<HostList<HostMember>> {
  return asPlugin(c, 'members:read', async (tx, _ctx, _m, projectId) => {
    const rows = await tx
      .select({ user_id: users.id, display_name: users.displayName })
      .from(workspaceMembers)
      .innerJoin(users, eq(users.id, workspaceMembers.userId))
      .where(isNull(workspaceMembers.deletedAt))
      .orderBy(asc(users.displayName));
    const seeing = await membersSeeing(
      tx,
      rows.map((r) => r.user_id),
      projectId,
    );
    return all(rows.filter((r) => seeing.has(r.user_id)));
  });
}

// ---------- write intents ----------

export function hostPostCard(
  c: HostCall,
  ticketId: string,
  req: PostCardRequest,
): Promise<{ id: string }> {
  return asPlugin(c, 'tickets.postCard', async (tx, ctx, m) => {
    const row = await putCard(tx, ctx, m.moduleId, await ticketOf(tx, ticketId), req);
    return { id: row.id };
  });
}

export function hostSetBadge(
  c: HostCall,
  ticketId: string,
  req: SetBadgeRequest,
): Promise<{ ok: true }> {
  return asPlugin(c, 'tickets.setBadge', async (tx, ctx, m) => {
    await putBadge(tx, ctx, m.moduleId, await ticketOf(tx, ticketId), req.badge);
    return { ok: true };
  });
}

/**
 * Sends the ticket back for another round, when the reason is about the step it waits at: the code
 * review, an MR review or the retest. Recorded with the plugin and its reason.
 */
export function hostRework(
  c: HostCall,
  ticketId: string,
  req: TriggerReworkRequest,
): Promise<{ ok: true }> {
  return asPlugin(c, 'tickets.triggerRework', async (tx, ctx, m) => {
    if (req.reason_code === 'contract_updated')
      throw new ApiFailure(400, 'host.rework_reason_reserved');
    const note = maskSecrets(req.note.trim()).text;
    if (!note) throw new ApiFailure(400, 'review.comment_required');
    const t = await lockedTicket(tx, ticketId);
    const comment = tr('plugin.rework_comment', { plugin: manifestOf(m).name, note });
    await recordEvent(tx, ctx, {
      action: 'update',
      entityType: 'tickets',
      entityId: t.id,
      projectId: t.projectId,
      display: t.title,
      before: { status: t.status, current_round: t.currentRound },
      after: {
        change: 'rework',
        module_id: m.moduleId,
        module_name: manifestOf(m).name,
        reason_code: req.reason_code,
        note,
      },
    });
    if (req.reason_code === 'code_rejected') await reworkInReview(tx, ctx, t, comment);
    else await reworkInDelivery(tx, ctx, t, req.reason_code, comment);
    return { ok: true };
  });
}

/** Told like any other notice of the person: their switch, quiet hours and bursts (06 §3.7 D10). */
export function hostNotify(c: HostCall, req: SendNotifyRequest): Promise<{ notified: number }> {
  return asPlugin(c, 'notify.send', async (tx, ctx, m, projectId) => {
    const kind = manifestOf(m).notify_kinds?.find((k) => k.key === req.kind);
    if (!kind) throw new ApiFailure(400, 'notify.unknown_kind', { key: req.kind });
    const t = await ticketOf(tx, req.ticket_id);
    const asked = [...new Set(req.user_ids ?? (await assigneeIds(tx, t.id)))];
    const seeing = await membersSeeing(tx, asked, projectId);
    const stray = asked.filter((u) => !seeing.has(u));
    if (req.user_ids && stray.length)
      throw new ApiFailure(400, 'host.recipient_unknown', { user_ids: stray });
    for (const u of seeing)
      await notify(tx, ctx, u, {
        eventType: pluginEventType(m.moduleId, kind.key),
        dedupeKey: `${pluginEventType(m.moduleId, req.key)}:${t.id}:${u}`,
        title: req.title,
        body: req.body ?? t.title,
        refType: 'ticket',
        refId: t.id,
        plugin: { desktop: kind.desktop ?? true, mobile: kind.mobile },
      });
    return { notified: seeing.size };
  });
}

/**
 * A card in the bell asking people to confirm one of the plugin's tools being run about the ticket
 * (06 §12.6 tile 3). Whoever answers first runs it as themselves; the others see who did.
 */
export function hostRequestConfirm(
  c: HostCall,
  ticketId: string,
  req: RequestConfirmRequest,
): Promise<{ id: string }> {
  return asPlugin(c, 'tickets.requestConfirm', async (tx, ctx, m, projectId) => {
    const cap = manifestOf(m).contributes?.capabilities?.find(
      (x) => (x.kind === 'tool' || x.kind === 'command') && x.name === req.tool,
    );
    if (!cap) throw new ApiFailure(400, 'capability.not_found');
    const t = await ticketOf(tx, ticketId);
    const asked = [...new Set(req.user_ids ?? (await assigneeIds(tx, t.id)))];
    const seeing = [...(await membersSeeing(tx, asked, projectId))];
    const stray = asked.filter((u) => !seeing.includes(u));
    if (req.user_ids && stray.length)
      throw new ApiFailure(400, 'host.recipient_unknown', { user_ids: stray });
    const ref = { moduleId: m.moduleId, entityType: CONFIRM_ENTITY, key: req.key, ticketId: t.id };
    const was = await recordOf(tx, ref);
    if (was && (was.data as ConfirmData).state !== 'pending')
      throw new ApiFailure(409, 'confirm.already_decided');
    const data: ConfirmData = {
      title: req.title,
      body: req.body ?? null,
      tool: req.tool,
      arguments: req.arguments ?? {},
      confirm_label: req.confirm_label ?? null,
      user_ids: seeing,
      state: 'pending',
      decided_by: null,
    };
    const row = await putRecord(tx, ctx, { ...ref, projectId: t.projectId }, data);
    for (const u of seeing)
      await notify(tx, ctx, u, {
        eventType: confirmEventType(m.moduleId),
        // asked again with something new: a new notice
        dedupeKey: `${confirmEventType(m.moduleId)}:${row.id}:${row.rev}:${u}`,
        title: req.title,
        body: req.body ?? t.title,
        refType: CONFIRM_REF,
        refId: row.id,
        plugin: { desktop: true },
      });
    return { id: row.id };
  });
}

// ---------- storage ----------

/** About a ticket the document is the ticket's project's, else the workspace's. */
const place = async (tx: Tx, ticketId: string | undefined) => {
  const t = ticketId ? await ticketOf(tx, ticketId) : null;
  return { ticketId: t?.id ?? null, projectId: t?.projectId ?? null };
};

export function storagePut(c: HostCall, req: StoragePutRequest): Promise<ModuleRecordRow> {
  return asPlugin(c, 'storage.put', async (tx, ctx, m) =>
    wireRecord(
      await putRecord(
        tx,
        ctx,
        {
          moduleId: m.moduleId,
          entityType: req.entity_type,
          key: req.key,
          ...(await place(tx, req.ticket_id)),
        },
        req.data,
      ),
    ),
  );
}

export function storageGet(c: HostCall, q: StorageGetQuery): Promise<ModuleRecordRow> {
  return reading(c, 'storage.get', async (tx, m) => {
    const row = await recordOf(tx, {
      moduleId: m.moduleId,
      entityType: q.entity_type,
      key: q.key,
      ticketId: q.ticket_id ?? null,
    });
    if (!row) throw new ApiFailure(404, 'host.record_not_found');
    return wireRecord(row);
  });
}

export function storageQuery(c: HostCall, q: ModuleRecordQuery): Promise<ModuleRecordList> {
  return reading(c, 'storage.query', (tx, m) => recordPage(tx, m.moduleId, q));
}

// ---------- what it needs of other plugins, data on a ticket (docs/10 §7.4, §7.5) ----------

export const hostNeed = (c: HostCall, key: string, q: HostNeedQuery): Promise<NeedState> =>
  leased(c, null, true, (tx, _ctx, x) => needState(tx, x, key, q.ticket_id));

export const hostNeedData = (c: HostCall, key: string, q: HostNeedQuery): Promise<NeedData> =>
  leased(c, null, true, (tx, _ctx, x) => needData(tx, x, key, q.ticket_id));

/** Asked for and carried out while the plugin waits; the same number again never does it twice. */
export async function hostRunNeed(
  c: HostCall,
  s: SourceSettings,
  o: PluginSettings | undefined,
  key: string,
  req: HostNeedRequest,
): Promise<NeedAnswer> {
  const plugins = needPlugins(o);
  const started = await leased(c, null, false, (tx, ctx, x) =>
    startNeed(tx, ctx, s, plugins, x, key, req),
  );
  return finishNeed(c.db, plugins, started);
}

export function hostItemData(
  c: HostCall,
  ticketId: string,
  key: string,
  req: HostItemDataRequest,
): Promise<{ ok: true }> {
  return leased(c, null, false, async (tx, ctx, x) => {
    await putItemData(tx, ctx, x, ticketId, key, req);
    return { ok: true };
  });
}

// ---------- AI usage (06 §12, official Token cost plugin) ----------

/** The AI steps of the reached projects' tickets and the workspace's assistant answers since a time. */
export function hostUsage(c: HostCall, q: HostUsageQuery): Promise<HostUsage> {
  return reading(c, 'usage:read', async (tx) => ({
    runs: await aiRunsSince(tx, q.since, q.ticket_id),
    assistant: q.ticket_id ? [] : await assistantUsageSince(tx, q.since, q.tz ?? 'Asia/Shanghai'),
  }));
}

// ---------- emergency rollback (06 §7.4 item 4) ----------

/** In the name of the person whose own call this is; events, views and flows (AI) have none. */
function asPerson<T>(
  c: HostCall,
  scope: HostScope,
  fn: (tx: Tx, ctx: ActorCtx, projectId: string, who: Caller, m: ModuleEntity) => Promise<T>,
): Promise<T> {
  return asPlugin(c, scope, (tx, ctx, m, projectId, caller) => {
    if (!caller) throw new ApiFailure(403, 'rollback.person_only');
    return fn(tx, { ...ctx, actorUserId: caller.userId }, projectId, caller, m);
  });
}

export const hostRollbackTargets = (c: HostCall, reg: ConnectorSources) =>
  asPerson(c, 'releases:read', async (tx, _ctx, projectId, who): Promise<RollbackTargetList> => ({
    items: await rb.rollbackTargets(tx, reg, projectId, who.userId),
    release_executor: await releaseExecutorState(tx),
  }));

export const hostStartRollbackRead = (
  c: HostCall,
  reg: ConnectorSources,
  req: StartRollbackReadRequest,
) =>
  asPerson(c, 'releases:read', (tx, ctx, projectId, who) =>
    rb.startRollbackRead(tx, ctx, reg, projectId, who, req),
  );

export const hostRollbackRead = (c: HostCall, reg: ConnectorSources, id: string) =>
  asPerson(c, 'releases:read', (tx, _ctx, projectId, who) =>
    rb.rollbackRead(tx, reg, projectId, who, id),
  );

export const hostRollbacks = (c: HostCall, q: RollbackQuery) =>
  asPerson(c, 'releases:read', async (tx, _ctx, projectId) => ({
    items: await rb.rollbackRows(tx, projectId, q),
  }));

export const hostRollback = (c: HostCall, id: string) =>
  asPerson(c, 'releases:read', (tx, _ctx, projectId) => rb.rollbackRow(tx, projectId, id));

export const hostStartRollback = (c: HostCall, reg: ConnectorSources, req: StartRollbackRequest) =>
  asPerson(c, 'releases.rollback', (tx, ctx, projectId, who, m) =>
    rb.startRollback(tx, ctx, reg, projectId, who, req, m),
  );

export const hostCancelRollback = (c: HostCall, id: string) =>
  asPerson(c, 'releases.rollback', (tx, ctx, projectId) =>
    rb.cancelRollback(tx, ctx, projectId, id),
  );

export const hostVerifyRollback = (c: HostCall, id: string, req: VerifyRollbackRequest) =>
  asPerson(c, 'releases.rollback', (tx, ctx, projectId, who) =>
    rb.verifyRollback(tx, ctx, projectId, who, id, req),
  );
