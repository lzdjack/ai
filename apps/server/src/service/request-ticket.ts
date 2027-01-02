// A request becomes a ticket, and a ticket in the wrong place becomes a request again (docs/06 §16.20.1
// 第 32、37、42 条). One way for all: a person who named the place, the only place there is, what the AI
// found. The callers have checked that it may be made there.
import {
  maskSecrets,
  type IntakeItem,
  type IntakeSnapshot,
  type TicketKind,
} from '@cloudcraft/core-protocol';
import { and, asc, eq, isNull, sql } from 'drizzle-orm';
import { withAllProjects, type ActorCtx, type Tx } from '../db/client.ts';
import { environments, requestFiles, ticketRequests, tickets } from '../db/schema/index.ts';
import { updateRow } from '../db/write.ts';
import type { RequestRow } from '../repo/find-code-repo.ts';
import { publish } from './changes.ts';
import { ApiFailure } from './errors.ts';
import { tr } from './i18n.ts';
import { ticketOfCollected } from './intake-service.ts';
import {
  cancelTicket,
  createTicket,
  startWaitingOwnerRound,
  ticketSummary,
  type TicketExtras,
} from './ticket-service.ts';
import { hasActiveRelease } from './triage-service.ts';

type Ticket = typeof tickets.$inferSelect;
export type RequestFileRow = typeof requestFiles.$inferSelect;

export const TITLE_MAX = 120;
export const masked = (s: string) => maskSecrets(s).text;

/** The first line of what was said; of only files, the name of the first. */
export function titleOf(text: string, files: readonly { name: string }[]) {
  const line = text
    .split('\n')
    .map((l) => l.trim())
    .find(Boolean);
  return (line ?? tr('request.title_of_file', { name: files[0]?.name ?? '' })).slice(0, TITLE_MAX);
}

/** What people read as its name before it is a ticket. */
export function requestTitle(r: RequestRow, files: readonly { name: string }[]) {
  const item = r.item as IntakeItem | null;
  return item ? masked(item.title).slice(0, TITLE_MAX) : (r.fields.title ?? titleOf(r.text, files));
}

export const filesOf = (tx: Tx, requestId: string): Promise<RequestFileRow[]> =>
  tx
    .select()
    .from(requestFiles)
    .where(and(eq(requestFiles.requestId, requestId), isNull(requestFiles.deletedAt)))
    .orderBy(asc(requestFiles.createdAt));

/** What the AI filled in while it looked for the code (第 42 条); what a person said comes first. */
export interface FilledIn {
  title?: string;
  kind?: TicketKind;
  priority?: string;
  assigneeId?: string;
  envCode?: string;
  labels?: string[];
  /** the caller hands in its triage result right after */
  sorted?: boolean;
}

export interface MadeTicket {
  ticketId: string;
  /** where it went on, when the report already had an open ticket elsewhere */
  projectId: string;
  /** false: it went on in a ticket that was there already */
  made: boolean;
}

/**
 * One at a time makes tickets in a project, so of two people who say the same at once the second finds the
 * ticket of the first (docs/06 §16.22 第 4 条). Nothing is waited for while it is held.
 */
export const lockSame = (tx: Tx, projectId: string) =>
  tx.execute(sql`select pg_advisory_xact_lock(hashtextextended('same:' || ${projectId}, 0))`);

/** Its ticket in that place. A ticket it had elsewhere hands over its number and what it was collected as. */
export async function ticketFor(
  tx: Tx,
  ctx: ActorCtx,
  r: RequestRow & { createdBy: string | null },
  files: RequestFileRow[],
  projectId: string,
  o: {
    /** the person filled in the rest knowing this was the place */
    named?: boolean;
    filled?: FilledIn;
    /** who decides now: the author of a report nobody here wrote */
    by?: string;
  } = {},
): Promise<MadeTicket> {
  await lockSame(tx, projectId);
  const f = o.filled ?? {};
  const old =
    r.movedFromTicketId && !r.ticketId ? await takeIdentity(tx, ctx, r.movedFromTicketId) : null;
  // where it was, people may have changed these since: they hold for the next ticket too
  const kept = old
    ? { labels: old.labels }
    : { ...(f.kind ? { kind: f.kind } : {}), ...(f.labels ? { labels: f.labels } : {}) };
  const extras: TicketExtras = {
    ...(f.sorted ? { sorted: true } : {}),
    ...(old ? { replaces: { ticketId: old.id, seqNo: old.seqNo, kind: old.kind } } : {}),
  };
  let made: MadeTicket;
  if (r.origin === 'collect') {
    const envCode = await envIn(tx, projectId, f.envCode);
    const out = await ticketOfCollected(tx, ctx, r, projectId, {
      ...extras,
      ...kept,
      ...(f.priority ? { priority: f.priority } : {}),
      ...(envCode ? { envCode } : {}),
      ...(old
        ? {
            was: { priority: old.priority, reopenSeq: old.reopenSeq, triggerId: old.triggerId },
          }
        : {}),
    });
    made = {
      ticketId: out.ticket_id!,
      projectId: out.project_id!,
      made: out.result === 'created' || out.result === 'waiting_onboard',
    };
  } else {
    const { ticket } = await createTicket(tx, ctx, {
      ...extras,
      projectId,
      createdBy: r.createdBy ?? o.by!,
      title: old?.title ?? r.fields.title ?? f.title ?? titleOf(r.text, files),
      body: r.text,
      kind: r.fields.kind,
      ...kept,
      priority: old?.priority ?? r.fields.priority ?? f.priority,
      assigneeId: r.fields.assignee_user_id,
      likelyAssigneeId: f.assigneeId,
      reproEnvCode:
        r.fields.repro_env_code !== undefined
          ? r.fields.repro_env_code
          : await envIn(tx, projectId, f.envCode),
      ...(r.fields.kind ? { kind: r.fields.kind } : {}),
      files,
      lenient: !o.named,
    });
    made = { ticketId: ticket.id, projectId, made: true };
  }
  // 说了先看计划的（docs/10 §17.15 第 8 条）
  if (r.planFirst)
    await withAllProjects(tx, () =>
      updateRow(tx, ctx, tickets, made.ticketId, { planFirst: true } as never),
    );
  if (old)
    await withAllProjects(tx, () =>
      updateRow(tx, ctx, tickets, old.id, {
        contextMeta: { ...(old.contextMeta as object), moved_to: made.ticketId },
      } as never),
    );
  // nobody named to fix it: the project may pick one now (§16.20.1 U5). One being sorted waits for that
  if (!f.sorted) await startWaitingOwnerRound(tx, ctx, made.ticketId);
  return made;
}

/** An environment of the project by its code; undefined: no such one, the project's default stands. */
async function envIn(tx: Tx, projectId: string, code: string | undefined) {
  if (!code) return undefined;
  const [e] = await tx
    .select({ code: environments.envCode })
    .from(environments)
    .where(
      and(
        eq(environments.projectId, projectId),
        eq(environments.envCode, code),
        isNull(environments.deletedAt),
      ),
    );
  return e?.code;
}

/** Takes the number and the outside identity off a stopped ticket, for the one that replaces it. */
function takeIdentity(tx: Tx, ctx: ActorCtx, ticketId: string): Promise<Ticket | null> {
  // its project may be one the person looking now does not see
  return withAllProjects(tx, async () => {
    const [old] = await tx.select().from(tickets).where(eq(tickets.id, ticketId)).for('update');
    if (!old) return null;
    await updateRow(tx, ctx, tickets, old.id, {
      sourceType: 'manual',
      seqNo: null,
      connectorId: null,
      externalId: null,
      deliveryKey: '',
      externalKey: null,
      sourceUrl: null,
      sourceSnapshot: null,
      snapshotHash: null,
      triggerId: null,
    } as never);
    return old;
  });
}

/** 409 once it is approved or a release of it runs: from then on it is not moved (第 37 条). */
export async function assertMovable(tx: Tx, t: Ticket) {
  if (
    t.deletedAt ||
    t.status === 'approved' ||
    t.status === 'done' ||
    (await hasActiveRelease(tx, t.id))
  )
    throw new ApiFailure(409, 'request.locked');
}

/**
 * Stops a ticket whose code is somewhere else: its rounds and flows end, it goes off the list. The number
 * and the outside identity stay on it until the next ticket takes them, so the report is not collected
 * again meanwhile. Answers what the request keeps of the report as the ticket had it.
 */
export function stopMoved(tx: Tx, ctx: ActorCtx, r: RequestRow, t: Ticket) {
  return withAllProjects(tx, async () => {
    const closed = await cancelTicket(tx, ctx, t, { delivered: true });
    const gone = await updateRow(tx, ctx, tickets, closed.id, { deletedAt: new Date() } as never, {
      action: 'soft_delete',
    });
    await publish(tx, ctx, {
      entity: 'ticket',
      entityId: gone.id,
      op: 'tombstone',
      rev: gone.rev,
      projectId: gone.projectId,
      row: ticketSummary(gone),
    });
    const item = r.item as IntakeItem | null;
    return {
      movedFromTicketId: t.id,
      ticketId: null,
      ...(item
        ? {
            deliveryKey: t.deliveryKey,
            item: {
              ...item,
              title: t.title,
              delivery_key: t.deliveryKey,
              snapshot: (t.sourceSnapshot as IntakeSnapshot | null) ?? item.snapshot,
              ...(t.sourceFields.length ? { fields: t.sourceFields } : {}),
            },
          }
        : {}),
    } satisfies Partial<typeof ticketRequests.$inferInsert>;
  });
}
