// 顶栏搜索 (docs/06 §18): one question over tickets, merge requests and releases.
import {
  SEARCH_GROUP_MAX,
  type MergeRequestHit,
  type ReleaseHit,
  type SearchResult,
  type TicketHit,
} from '@cloudcraft/core-protocol';
import { SNAPSHOT_READ, type Db } from '../db/client.ts';
import { searchMergeRequests, searchReleases, searchTickets } from '../repo/search-repo.ts';
import { inWorkspace } from './iam-service.ts';
import { ticketNo } from './ticket-service.ts';

const WORDS_MAX = 6;
/** each word once; every one of them has to be found */
const wordsOf = (q: string) =>
  [...new Set(q.replaceAll('\0', ' ').split(/\s+/).filter(Boolean))].slice(0, WORDS_MAX);

const BEFORE = 12;
const AFTER = 40;
/** the report around the first word it has, on one line */
function excerptOf(report: string, words: string[]): string | null {
  const text = report.replace(/\s+/g, ' ').trim();
  const lower = text.toLowerCase();
  const at = words
    .filter((w) => [...w].length > 1)
    .map((w) => lower.indexOf(w.toLowerCase()))
    .filter((i) => i >= 0);
  if (!at.length) return null;
  const from = Math.max(0, Math.min(...at) - BEFORE);
  const to = Math.min(...at) + AFTER;
  return `${from ? '…' : ''}${text.slice(from, to)}${to < text.length ? '…' : ''}`;
}

/** one row more than is listed was read: there is more */
const page = <T>(rows: T[]) => ({
  items: rows.slice(0, SEARCH_GROUP_MAX),
  next_cursor: null,
  has_more: rows.length > SEARCH_GROUP_MAX,
});

export function search(db: Db, userId: string, ws: string, q: string): Promise<SearchResult> {
  const words = wordsOf(q);
  return inWorkspace(
    db,
    userId,
    ws,
    async (tx) => {
      if (!words.length) return { tickets: page([]), merge_requests: page([]), releases: page([]) };
      const limit = SEARCH_GROUP_MAX + 1;
      const found = await searchTickets(tx, words, limit);
      const merges = await searchMergeRequests(tx, words, limit);
      const releases = await searchReleases(tx, words, limit);
      const of = (r: (typeof merges)[number] | (typeof releases)[number]) => ({
        ticket_id: r.ticketId,
        ticket_no: ticketNo(r.ticketSeqNo),
        ticket_title: r.ticketTitle,
        round_no: r.roundNo,
        repo_path: r.repoPath,
        updated_at: r.updatedAt.toISOString(),
      });
      return {
        tickets: page(
          found.map((r) => ({
            id: r.id,
            no: ticketNo(r.seqNo),
            external_key: r.externalKey,
            title: r.title,
            status: r.status as TicketHit['status'],
            phase: r.phase,
            close_reason: r.closeReason,
            current_round: r.currentRound,
            project_name: r.projectName,
            excerpt: r.report === null ? null : excerptOf(r.report, words),
            updated_at: r.updatedAt.toISOString(),
          })),
        ),
        merge_requests: page(
          merges.map((r) => ({
            ...of(r),
            id: r.id,
            // a platform without merge requests puts an id of its own here
            number: /^\d+$/.test(r.externalIid ?? '') ? r.externalIid : null,
            state: r.state as MergeRequestHit['state'],
            source_branch: r.sourceBranch,
            target_branch: r.targetBranch,
            stage: r.direction === 'to_main' ? ('production' as const) : ('test' as const),
          })),
        ),
        releases: page(
          releases.map((r) => ({
            ...of(r),
            id: r.id,
            no: `R-${r.seqNo}`,
            status: r.status as ReleaseHit['status'],
            version: r.version,
            environment_name: r.environmentName,
            stage: r.envTier === 'production' ? ('production' as const) : ('test' as const),
          })),
        ),
      };
    },
    SNAPSHOT_READ,
  );
}
