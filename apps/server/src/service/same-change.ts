// Two tickets that change the same place are probably one problem (docs/06 §16.22 第 25、26 条). Which lines a
// round changed is read off its delivered diffs, on the side before the change: both started from about there.
import { type DeliveryCard, type DiffSnapshot, type SameEvidence } from '@cloudcraft/core-protocol';
import { and, desc, eq, inArray, isNotNull, isNull, ne } from 'drizzle-orm';
import type { ActorCtx, Tx } from '../db/client.ts';
import { rounds, ticketRequests, tickets } from '../db/schema/index.ts';
import type { StoredSame } from '../db/schema/intake.ts';
import { updateRow } from '../db/write.ts';
import { primaryOf } from '../repo/request-repo.ts';
import { joinsSame } from './ai-settings-service.ts';
import { tr } from './i18n.ts';
import { deliveredDiffs } from './round-record-service.ts';
import { mergeTx, takesReports } from './same-service.ts';
import { readEvidence } from './ticket-material.ts';
import { publishRequest } from './intake-service.ts';

type Ticket = typeof tickets.$inferSelect;
const NEAR = 20;
const MAYBE_MAX = 2;

interface Change {
  from: number;
  to: number;
  /** what stands there now, or what was taken away */
  text: string;
}
export interface ChangedFile {
  repo: string;
  path: string;
  changes: Change[];
}

/** The changed stretches of a unified diff, by the lines they had before. */
export function changesIn(patch: string): Change[] {
  const out: Change[] = [];
  let line = 0;
  let now: Change | null = null;
  for (const l of patch.split('\n')) {
    const at = /^@@ -(\d+)/.exec(l);
    if (at) {
      line = Number(at[1]);
      now = null;
    } else if (l[0] === '+' || l[0] === '-') {
      if (!now) out.push((now = { from: line, to: line, text: '' }));
      if (l[0] === '-') now.to = line++;
      if (l[0] === '+' && !now.text.trim()) now.text = l.slice(1);
    } else if (l[0] !== '\\') {
      line += 1;
      now = null;
    }
  }
  return out;
}

/** What the ticket's latest delivery changed. */
export async function changedBy(tx: Tx, dir: string, t: Ticket): Promise<ChangedFile[]> {
  const [round] = await tx
    .select()
    .from(rounds)
    .where(
      and(eq(rounds.ticketId, t.id), isNotNull(rounds.deliveryPayload), isNull(rounds.deletedAt)),
    )
    .orderBy(desc(rounds.roundNo))
    .limit(1);
  if (!round) return [];
  return (await deliveredDiffs(tx, round)).flatMap((e) => {
    const snap = e && readEvidence<DiffSnapshot>(dir, t.workspaceId, e);
    return (snap?.files ?? []).flatMap((f) =>
      f.patch ? [{ repo: snap!.repo, path: f.path, changes: changesIn(f.patch) }] : [],
    );
  });
}

export type FoundSame = { no: string } | { refused: string };

/**
 * `same_as` (第 25 条): the AI that fixes a ticket finds that another one it was told of changed this very
 * place. Held against what that one really changed; then this one goes with it and stops.
 */
export async function sameAs(
  tx: Tx,
  ctx: ActorCtx,
  dir: string,
  ticketId: string,
  a: { ticket_no: string; path: string; line: number },
): Promise<FoundSame> {
  if (!(await joinsSame(tx))) return { refused: 'the team has turned this off' };
  const mine = await primaryOf(tx, ticketId);
  const ids = (mine?.same?.maybe ?? []).map((m) => m.ticket_id);
  const rows = await tx
    .select()
    .from(tickets)
    .where(and(inArray(tickets.id, [ticketId, ...ids]), isNull(tickets.deletedAt)))
    .orderBy(tickets.id)
    .for('update');
  const t = rows.find((x) => x.id === ticketId);
  const o = rows.find(
    (x) => x.id !== ticketId && `M-${x.seqNo}` === a.ticket_no.trim().toUpperCase(),
  );
  if (!mine || !t || t.status !== 'fixing') return { refused: 'this ticket is not being fixed' };
  if (!o || o.projectId !== t.projectId)
    return { refused: 'only a ticket the task brief says may be the same can be named' };
  if (!['in_review', 'approved'].includes(o.status) || !(await takesReports(tx, o)))
    return { refused: 'that ticket has no change waiting to go out' };
  const into = await primaryOf(tx, o.id);
  if (!into) return { refused: 'that ticket takes no other reports' };
  const path = a.path.replace(/^\.?\/+/, '');
  const files = (await changedBy(tx, dir, o)).filter(
    (f) => path === f.path || path.endsWith(`/${f.path}`),
  );
  if (!files.length) return { refused: 'that ticket did not change this file' };
  const hit = files
    .flatMap((f) => f.changes.map((c) => ({ f, c })))
    .find(({ c }) => a.line >= c.from - NEAR && a.line <= c.to + NEAR);
  if (!hit) return { refused: 'that ticket changed this file somewhere else' };
  const evidence: SameEvidence[] = [
    {
      kind: 'change',
      path: hit.f.path,
      line: Math.max(hit.c.from, 1),
      ...(hit.c.text.trim() ? { text: hit.c.text.trim().slice(0, 200) } : {}),
    },
  ];
  await mergeTx(tx, ctx, t, mine, into, { by: 'fix', evidence });
  return { no: `M-${o.seqNo}` };
}

/**
 * Both done before anyone noticed (第 26 条): each is noted on the other as possibly the same, one line on the
 * result card. Nobody is notified and nothing is put together.
 */
export async function noteSamePlace(
  tx: Tx,
  ctx: ActorCtx,
  dir: string,
  t: Ticket,
  card: Pick<DeliveryCard, 'repos'>,
) {
  const files = new Set(card.repos.flatMap((r) => r.files.map((f) => `${r.repo}\n${f}`)));
  if (!files.size || !(await joinsSame(tx))) return;
  const waiting = await tx
    .select({ t: tickets, card: rounds.deliveryPayload })
    .from(tickets)
    .innerJoin(
      rounds,
      and(eq(rounds.ticketId, tickets.id), eq(rounds.roundNo, tickets.currentRound)),
    )
    .where(
      and(
        eq(tickets.projectId, t.projectId),
        eq(tickets.status, 'in_review'),
        ne(tickets.id, t.id),
        isNull(tickets.deletedAt),
      ),
    )
    .orderBy(desc(tickets.updatedAt));
  const near = waiting.filter((w) =>
    (w.card as DeliveryCard | null)?.repos.some((r) =>
      r.files.some((f) => files.has(`${r.repo}\n${f}`)),
    ),
  );
  if (!near.length) return;
  const mine = await changedBy(tx, dir, t);
  const why = tr('same.changed_same_place');
  for (const { t: o } of near) {
    const theirs = await changedBy(tx, dir, o);
    if (!mine.some((f) => theirs.some((g) => overlap(f, g)))) continue;
    const [a, b] = [await primaryOf(tx, t.id), await primaryOf(tx, o.id)];
    if (!a || !b || a.same?.not_same?.includes(b.id) || b.same?.not_same?.includes(a.id)) continue;
    await note(tx, ctx, a, o.id, why);
    await note(tx, ctx, b, t.id, why);
  }
}

const overlap = (f: ChangedFile, g: ChangedFile) =>
  f.repo === g.repo &&
  f.path === g.path &&
  f.changes.some((a) => g.changes.some((b) => a.from <= b.to && b.from <= a.to));

async function note(
  tx: Tx,
  ctx: ActorCtx,
  r: typeof ticketRequests.$inferSelect,
  ticketId: string,
  why: string,
) {
  const had = r.same?.maybe ?? [];
  if (had.some((m) => m.ticket_id === ticketId) || had.length >= MAYBE_MAX) return;
  const same: StoredSame = { ...r.same, maybe: [...had, { ticket_id: ticketId, why }] };
  await publishRequest(tx, ctx, await updateRow(tx, ctx, ticketRequests, r.id, { same } as never));
}
