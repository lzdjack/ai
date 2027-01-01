// 顶栏搜索 (docs/06 §18). Everything is read under the asking person's row policies: what they may not
// see is not in the rows at all, so nothing here filters it out or counts it.
import { and, desc, eq, ilike, isNull, or, sql, type SQL } from 'drizzle-orm';
import type { AnyPgColumn } from 'drizzle-orm/pg-core';
import type { Tx } from '../db/client.ts';
import {
  environments,
  mergeRequests,
  projects,
  releaseTasks,
  repos,
  rounds,
  tickets,
} from '../db/schema/index.ts';
import { phaseSql } from './ticket-repo.ts';

/** literal text inside an ILIKE pattern */
export const like = (s: string) => `%${s.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;

const NUMBER_MAX = 2_147_483_647;
function numberIn(word: string, form: RegExp): number | null {
  const n = Number(form.exec(word)?.[1] ?? NaN);
  return n <= NUMBER_MAX ? n : null;
}
const none = sql`false`;
/** M-12, m12: with the letters of its kind */
const lettered = (w: string) => {
  const m = /^([a-z]{1,4})-?(\d{1,10})$/i.exec(w);
  return m ? eq(tickets.no, `${m[1]!.toUpperCase()}-${Number(m[2])}`) : none;
};
/** #12, 12: numbers run through the whole workspace, whatever the kind */
const bareTicket = (w: string) => {
  const n = numberIn(w, /^#?(\d{1,10})$/);
  return n === null ? none : eq(tickets.seqNo, n);
};
const releaseNumber = (w: string) => numberIn(w, /^(?:r-?|#)?(\d{1,10})$/i);
/** !42, #42, 42 */
const mergeNumber = (w: string) => /^[!#]?(\d{1,10})$/.exec(w)?.[1] ?? null;

const every = (words: string[], on: (w: string) => SQL | undefined) => and(...words.map(on))!;
const some = (words: string[], on: (w: string) => SQL | undefined) => or(...words.map(on)) ?? none;

/** a pasted link, also one that goes on after the page (/diffs, ?tab=…, #note_1) */
const linkIs = (column: AnyPgColumn, w: string) =>
  /^https?:\/\//i.test(w)
    ? sql`starts_with(${w.replace(/[?#].*$/, '')} || '/', rtrim(${column}, '/') || '/')`
    : none;

/** only with its letters: a bare 12 is the number of the merge request or release itself */
const ticketNamed = (w: string) =>
  or(lettered(w), ilike(tickets.externalKey, like(w)), ilike(tickets.title, like(w)));

const steps = sql`array_to_string(${tickets.reproSteps}, ' ')`;

export function searchTickets(tx: Tx, words: string[], limit: number) {
  const exact = (w: string) =>
    or(
      lettered(w),
      bareTicket(w),
      sql`lower(${tickets.externalKey}) = lower(${w})`,
      linkIs(tickets.sourceUrl, w),
    );
  const title = (w: string) => ilike(tickets.title, like(w));
  const key = (w: string) => ilike(tickets.externalKey, like(w));
  // one letter is in nearly every report: only numbers and titles are looked at for it
  const report = (w: string) =>
    [...w].length < 2 ? none : or(ilike(tickets.body, like(w)), sql`${steps} ilike ${like(w)}`);
  const outside = (w: string) => or(exact(w), title(w), key(w));
  const rank = sql<number>`case
    when ${some(words, exact)} then 0
    when ${every(words, title)} then 1
    when ${every(words, outside)} then 2
    else 3 end`;
  return tx
    .select({
      id: tickets.id,
      no: tickets.no,
      externalKey: tickets.externalKey,
      title: tickets.title,
      status: tickets.status,
      phase: phaseSql,
      closeReason: tickets.closeReason,
      currentRound: tickets.currentRound,
      projectName: projects.name,
      updatedAt: tickets.updatedAt,
      report: sql<string | null>`case when ${every(words, outside)} then null
        else ${tickets.body} || ' ' || ${steps} end`,
    })
    .from(tickets)
    .innerJoin(projects, eq(projects.id, tickets.projectId))
    .where(
      and(
        isNull(tickets.deletedAt),
        every(words, (w) => or(outside(w), report(w))),
      ),
    )
    .orderBy(rank, desc(tickets.updatedAt), desc(tickets.id))
    .limit(limit);
}

/** the ticket and round of a merge request or release, and where a click on it goes */
const ofTicket = {
  ticketId: tickets.id,
  ticketNo: tickets.no,
  ticketTitle: tickets.title,
  roundNo: rounds.roundNo,
  repoPath: repos.path,
};

export function searchMergeRequests(tx: Tx, words: string[], limit: number) {
  const exact = (w: string) => {
    const n = mergeNumber(w);
    return or(
      n === null ? none : eq(mergeRequests.externalIid, n),
      linkIs(mergeRequests.webUrl, w),
    );
  };
  const own = (w: string) =>
    or(
      exact(w),
      ilike(mergeRequests.sourceBranch, like(w)),
      ilike(mergeRequests.targetBranch, like(w)),
      ilike(repos.path, like(w)),
    );
  return tx
    .select({
      ...ofTicket,
      id: mergeRequests.id,
      externalIid: mergeRequests.externalIid,
      state: mergeRequests.state,
      sourceBranch: mergeRequests.sourceBranch,
      targetBranch: mergeRequests.targetBranch,
      direction: mergeRequests.direction,
      updatedAt: mergeRequests.updatedAt,
    })
    .from(mergeRequests)
    .innerJoin(tickets, eq(tickets.id, mergeRequests.ticketId))
    .innerJoin(rounds, eq(rounds.id, mergeRequests.roundId))
    .innerJoin(repos, eq(repos.id, mergeRequests.repoId))
    .where(
      and(
        isNull(mergeRequests.deletedAt),
        isNull(tickets.deletedAt),
        every(words, (w) => or(own(w), ticketNamed(w))),
      ),
    )
    .orderBy(
      sql`case when ${some(words, exact)} then 0 when ${every(words, own)} then 1 else 2 end`,
      desc(mergeRequests.updatedAt),
      desc(mergeRequests.id),
    )
    .limit(limit);
}

export function searchReleases(tx: Tx, words: string[], limit: number) {
  const exact = (w: string) => {
    const n = releaseNumber(w);
    return or(
      n === null ? none : eq(releaseTasks.seqNo, n),
      sql`lower(${releaseTasks.version}) = lower(${w})`,
    );
  };
  const own = (w: string) =>
    or(
      exact(w),
      ilike(releaseTasks.version, like(w)),
      ilike(environments.name, like(w)),
      ilike(repos.path, like(w)),
    );
  return tx
    .select({
      ...ofTicket,
      id: releaseTasks.id,
      seqNo: releaseTasks.seqNo,
      status: releaseTasks.status,
      version: releaseTasks.version,
      environmentName: environments.name,
      envTier: environments.envTier,
      updatedAt: releaseTasks.updatedAt,
    })
    .from(releaseTasks)
    .innerJoin(tickets, eq(tickets.id, releaseTasks.ticketId))
    .innerJoin(rounds, eq(rounds.id, releaseTasks.roundId))
    .innerJoin(repos, eq(repos.id, releaseTasks.repoId))
    .innerJoin(environments, eq(environments.id, releaseTasks.environmentId))
    .where(
      and(
        isNull(releaseTasks.deletedAt),
        isNull(tickets.deletedAt),
        every(words, (w) => or(own(w), ticketNamed(w))),
      ),
    )
    .orderBy(
      sql`case when ${some(words, exact)} then 0 when ${every(words, own)} then 1 else 2 end`,
      desc(releaseTasks.updatedAt),
      desc(releaseTasks.id),
    )
    .limit(limit);
}
