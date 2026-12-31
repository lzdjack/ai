// Before a ticket is made: did someone say the same already (docs/06 §16.22 第 1～11 条). Who has a place gets
// a short round of the team colleague that only compares; who has none is compared in the round that looks
// for the code. Whatever goes wrong, the ticket is made as ever: a second fix is cheaper than none.
import {
  TICKET_PRIORITIES,
  type RequestEvidence,
  type TicketKind,
} from '@cloudcraft/core-protocol';
import { and, eq, gt, isNull, ne } from 'drizzle-orm';
import type { ActorCtx, Tx } from '../db/client.ts';
import { ticketRequests, triageDecisions, tickets, triageResults } from '../db/schema/index.ts';
import type { StoredPlace, StoredSame } from '../db/schema/intake.ts';
import { findTokensToday, queueFind, reportText, type RequestRow } from '../repo/find-code-repo.ts';
import {
  othersIn,
  picturesOf,
  sameCandidates,
  wordsIn,
  type OtherTicket,
  type SameCandidate,
} from '../repo/same-repo.ts';
import { loadTeamAgentSettings } from '../repo/triage-repo.ts';
import { infoOf, joinsSame, mainModel } from './ai-settings-service.ts';
import { findAgain, saveRequest } from './find-code-service.ts';
import { collectedPriority } from './intake-service.ts';
import type { ModelProxy, ModelProxyInfo } from './model-proxy.ts';
import { settleRequestNotices } from './notify-service.ts';
import { filesOf, lockSame, masked, ticketFor } from './request-ticket.ts';
import { sameEvidence } from './same-check.ts';
import { joinTo, placeOpen, takesReports } from './same-service.ts';
import { DEFAULT_SAME_SETTINGS, type SameSettings } from './same-settings.ts';
import { ticketNo } from './ticket-service.ts';
import { kindToMake } from './item-kind-service.ts';

/** What whoever makes a ticket needs to know to ask first; without it nothing is asked. */
export interface SameGate {
  cfg: SameSettings;
  info: ModelProxyInfo | null;
}

/** Asked before the transaction: it is a call to another process. */
export const sameGate = async (
  cfg: SameSettings = DEFAULT_SAME_SETTINGS,
  proxy?: ModelProxy,
): Promise<SameGate> => ({
  cfg,
  info: await infoOf(proxy),
});

const MAYBE_MAX = 2;
const WORDS_MAX = 500;
const REPORTS_MAX = 5;
const WHY_MAX = 120;

/** Taken apart, moved here from a wrong place, or its report was handed over before: made as it is (第 2、35 条). */
export async function comparable(tx: Tx, r: RequestRow): Promise<boolean> {
  if (r.movedFromTicketId || r.same?.split_at || !(await joinsSame(tx))) return false;
  if (!r.connectorId) return true;
  const [before] = await tx
    .select({ id: ticketRequests.id })
    .from(ticketRequests)
    .where(
      and(
        eq(ticketRequests.connectorId, r.connectorId),
        eq(ticketRequests.externalId, r.externalId!),
        ne(ticketRequests.id, r.id),
        isNull(ticketRequests.deletedAt),
      ),
    )
    .limit(1);
  return !before;
}

export const candidatesFor = (
  tx: Tx,
  r: RequestRow,
  cfg: SameSettings,
  o: { projectId?: string; since?: Date; seen?: string[]; ref?: string } = {},
) =>
  sameCandidates(tx, r, { ...o, days: cfg.days, max: cfg.max, open: (t) => takesReports(tx, t) });

/** a ticket counts from when its transaction began: one may show up a little after it says it was made */
const LATE_MS = 60_000;
/** Those nobody compared this one with yet; all of them when it never was. */
const unseen = (r: RequestRow) =>
  r.same?.looked_at
    ? { since: new Date(Date.parse(r.same.looked_at) - LATE_MS), seen: r.same.seen }
    : {};

/**
 * What the request keeps of the tickets it is compared with: those shown, and those there already that the
 * limit left out. Without them a busy minute's older tickets would pass for ones made meanwhile, and use up
 * the one more look.
 */
export async function seenNow(tx: Tx, near: SameCandidate[], cfg: SameSettings, lookedAt: string) {
  const ids = near.map((c) => c.ticket.id);
  if (near.length < cfg.max) return ids;
  const there = await tx
    .select({ id: tickets.id })
    .from(tickets)
    .where(gt(tickets.createdAt, new Date(Date.parse(lookedAt) - LATE_MS)));
  return [...new Set([...ids, ...there.map((t) => t.id)])];
}

const NOT_NEW = { looked_at: undefined, seen: undefined, looked_again: undefined };
/** what stays of the comparing once the request has its ticket */
export const settledSame = (r: RequestRow, maybe: Maybe[] = []): StoredSame | null => {
  const same = JSON.parse(
    JSON.stringify({
      ...r.same,
      ...NOT_NEW,
      ...(maybe.length ? { maybe: maybe.slice(0, MAYBE_MAX) } : {}),
    }),
  ) as StoredSame;
  return Object.keys(same).length ? same : null;
};

// ---------- 地方已经知道的 ----------

/**
 * Whether the ticket has to wait for the short round: there are others it may be the same as. With none the
 * caller makes it in the same transaction, still holding the project.
 */
export async function compareFirst(
  tx: Tx,
  ctx: ActorCtx,
  r: RequestRow,
  place: StoredPlace & { project_id: string },
  gate: SameGate | undefined,
  patch: Partial<typeof ticketRequests.$inferInsert> = {},
): Promise<RequestRow | null> {
  if (!gate?.info || !(await comparable(tx, r))) return null;
  const { cfg } = gate;
  const { settings } = await loadTeamAgentSettings(tx, ctx.workspaceId);
  if (!(settings.model ?? (await mainModel(tx, gate.info)))) return null;
  if ((await findTokensToday(tx)) >= cfg.dailyTokens) return null;
  await lockSame(tx, place.project_id);
  const near = await candidatesFor(
    tx,
    r,
    { ...cfg, max: 1 },
    { projectId: place.project_id, ...unseen(r) },
  );
  if (!near.length) return null;
  const row = await saveRequest(tx, ctx, r.id, {
    ...patch,
    status: 'finding',
    reason: null,
    question: null,
    askedUserId: null,
    place,
    same: { ...r.same, looked_at: new Date().toISOString(), looked_again: undefined },
  });
  await queueFind(tx, ctx, r.id);
  await settleRequestNotices(tx, ctx, r.id);
  return row;
}

/** How long it still may take, waiting for its turn included (第 3 条). */
export const timeLeft = (r: RequestRow, cfg: SameSettings) =>
  Date.parse(r.same?.looked_at ?? '') + cfg.timeoutMs - Date.now() || 0;

/** Nobody said it, or nobody could tell: its ticket, where it was going all along. */
export async function placeNow(
  tx: Tx,
  ctx: ActorCtx,
  r: RequestRow,
  maybe: Maybe[] = [],
): Promise<RequestRow> {
  const place = r.place!;
  if (!(await placeOpen(tx, r.scopeUserId, place.project_id!)))
    return findAgain(tx, ctx, r, {
      place: { ...place, project_id: null, by: null, sure: false },
      same: settledSame(r),
    });
  const made = await ticketFor(tx, ctx, r, await filesOf(tx, r.id), place.project_id!, {
    by: r.decidedBy ?? undefined,
  });
  const row = await saveRequest(tx, ctx, r.id, {
    status: 'ticketed',
    reason: null,
    ticketId: made.ticketId,
    place: { ...place, project_id: made.projectId },
    same: settledSame(r, made.made ? maybe : []),
  });
  await settleRequestNotices(tx, ctx, r.id);
  return row;
}

// ---------- 给 AI 看的、AI 交的 ----------

/** One ticket for the model: its words are what somebody wrote, the caller fences them. */
export async function shown(tx: Tx, list: SameCandidate[]) {
  const pictures = new Set(
    (
      await picturesOf(
        tx,
        list.flatMap((c) => c.reports.map((r) => r.id)),
      )
    ).map((f) => f.requestId),
  );
  return list.map((c) => ({
    ticket_id: ticketNo(c.ticket) || c.ticket.id,
    title: c.ticket.title,
    status: c.ticket.status,
    said: c.reports
      .slice(0, REPORTS_MAX)
      .map((r) => (r.text || wordsIn(r).join('\n') || c.ticket.body).slice(0, WORDS_MAX)),
    pictures: c.reports.some((r) => pictures.has(r.id)),
  }));
}

export interface SameAnswer {
  same?: { ticket_id: string; quote?: string; from?: 'report' | 'picture'; why: string };
  maybe?: { ticket_id: string; why: string }[];
}
export type Maybe = { ticket_id: string; why: string };

export interface Judged {
  /** the ticket it was put with */
  joined?: SameCandidate;
  maybe: Maybe[];
  /** named by the model, but none of those it may name */
  unknown: string[];
}

const whyOf = (why: string) => masked(why.replace(/\s+/g, ' ').trim()).slice(0, WHY_MAX);

/** What the model said, held against what is there; the request goes with the other one when it holds. */
export async function judge(
  tx: Tx,
  ctx: ActorCtx,
  r: RequestRow,
  a: SameAnswer,
  facts: {
    cfg: SameSettings;
    /** the only project it may be in; everywhere the author may go when it is not known yet */
    projectId?: string;
    kind?: TicketKind;
    /** the code found for it, checked */
    code?: RequestEvidence[];
    /** a picture of this report was opened in this round */
    sawPicture: boolean;
    tellMax: number;
    /** what to keep on the request when it goes with the other */
    patch?: (projectId: string) => Partial<typeof ticketRequests.$inferInsert>;
  },
): Promise<Judged> {
  const out: Judged = { maybe: [], unknown: [] };
  if (!(a.same || a.maybe?.length) || !(await comparable(tx, r))) return out;
  const find = async (ref: string) =>
    (await candidatesFor(tx, r, facts.cfg, { projectId: facts.projectId, ref: ref.trim() }))[0];
  const offer = (c: SameCandidate, why: string) => {
    if (!out.maybe.some((m) => m.ticket_id === c.ticket.id))
      out.maybe.push({ ticket_id: c.ticket.id, why: whyOf(why) });
  };
  if (a.same) {
    const c = await find(a.same.ticket_id);
    if (!c) out.unknown.push(a.same.ticket_id);
    else if (await kindFits(tx, r, facts.kind, c)) {
      let others: Promise<OtherTicket[]> | undefined;
      const files = await filesOf(tx, r.id);
      const evidence = await sameEvidence(
        {
          text: reportText(r),
          ...(a.same.from === 'picture' && facts.sawPicture ? { inPicture: a.same.quote } : {}),
          pictures: (await picturesOf(tx, files.length ? [r.id] : [])).map((f) => f.sha256),
          code: facts.code ?? (r.leads?.evidence ?? []).filter((e) => e.kind === 'code'),
        },
        c,
        await picturesOf(
          tx,
          c.reports.map((x) => x.id),
        ),
        () => (others ??= othersIn(tx, c.ticket)),
      );
      if (evidence.length) {
        await joinTo(tx, ctx, r, c.primary, {
          by: 'ai',
          evidence,
          priority: await urgencyOf(tx, r, c.ticket.projectId),
          tellMax: facts.tellMax,
          patch: facts.patch?.(c.ticket.projectId),
        });
        return { ...out, joined: c };
      }
      offer(c, a.same.why);
    }
  }
  for (const m of a.maybe ?? []) {
    const c = await find(m.ticket_id);
    if (!c) out.unknown.push(m.ticket_id);
    else if (await kindFits(tx, r, facts.kind, c)) offer(c, m.why);
  }
  return out;
}

/** What the person said of it, or its platform by the rule that collected it; not what an AI thinks. */
async function urgencyOf(tx: Tx, r: RequestRow, projectId: string) {
  if (r.fields.priority) return r.fields.priority;
  const p = r.item ? await collectedPriority(tx, r, projectId) : null;
  return TICKET_PRIORITIES.find((x) => x === p) ?? null;
}

/** Two of different kinds are never one, once both are known to be what they are (第 9 条). */
async function kindFits(tx: Tx, r: RequestRow, found: TicketKind | undefined, c: SameCandidate) {
  const mine = r.fields.kind ?? found;
  if (!mine || mine === c.ticket.kind) return true;
  // every ticket has a kind; what nobody said anything of got one by default
  const usual = await kindToMake(tx, undefined, null, c.ticket.projectId);
  if (c.ticket.kind !== usual.kind || c.primary.fields.kind) return false;
  const [said] = await tx
    .select({ id: triageDecisions.id })
    .from(triageDecisions)
    .innerJoin(triageResults, eq(triageResults.id, triageDecisions.triageResultId))
    .where(
      and(
        eq(triageResults.ticketId, c.ticket.id),
        eq(triageDecisions.key, 'kind'),
        isNull(triageDecisions.deletedAt),
      ),
    )
    .limit(1);
  return !said;
}

/**
 * Someone else's made since this one was compared (第 4 条), looked at once more and then no more. The project
 * is held from here on, so what the caller makes next is seen by whoever comes after.
 */
export async function freshSince(
  tx: Tx,
  ctx: ActorCtx,
  r: RequestRow,
  projectId: string,
  cfg: SameSettings,
): Promise<SameCandidate[]> {
  await lockSame(tx, projectId);
  if (!r.same?.looked_at || r.same.looked_again || !(await comparable(tx, r))) return [];
  const fresh = await candidatesFor(tx, r, cfg, { projectId, ...unseen(r) });
  if (fresh.length)
    await saveRequest(tx, ctx, r.id, {
      same: { ...r.same, looked_again: true },
    });
  return fresh;
}
