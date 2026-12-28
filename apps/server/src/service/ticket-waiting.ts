// 单子上还等着人定的几样，给 AI 同事读（read_ticket）：没回答完的提问、还能采纳的分诊建议、独立复核的疑点、发布停在哪一步。
// 人说「第一条疑点不是问题」「按建议的来」时，AI 从这里知道说的是哪一条。没有的就不写。
import { and, desc, eq, inArray, isNull } from 'drizzle-orm';
import type { Tx } from '../db/client.ts';
import { infoRequests, rounds, type tickets, verifyRuns } from '../db/schema/index.ts';
import { releaseNow } from './delivery-service.ts';
import { ApiFailure } from './errors.ts';
import { fence } from './ticket-material.ts';
import { adoptable, adoptableKeys, fieldName } from './triage-service.ts';

type Ticket = typeof tickets.$inferSelect;

async function questions(tx: Tx, t: Ticket): Promise<string[]> {
  const open = await tx
    .select()
    .from(infoRequests)
    .where(
      and(
        eq(infoRequests.ticketId, t.id),
        inArray(infoRequests.status, ['pending_confirm', 'sent', 'failed']),
        isNull(infoRequests.deletedAt),
      ),
    )
    .orderBy(desc(infoRequests.createdAt))
    .limit(1);
  return open.map((q) => `${q.status} · asked for: ${q.keys.join(', ')}\n${q.body}`);
}

async function suggestions(tx: Tx, userId: string, t: Ticket): Promise<string[]> {
  const out: string[] = [];
  try {
    for (const key of await adoptableKeys(tx, userId, t)) {
      const { value } = await adoptable(tx, userId, t, key);
      out.push(`${key}: ${await fieldName(tx, key, value)}`);
    }
  } catch (e) {
    // 没分诊过，或者那一项后来被改了：没有能采纳的
    if (!(e instanceof ApiFailure)) throw e;
  }
  return out;
}

async function doubts(tx: Tx, t: Ticket): Promise<string[]> {
  const [last] = await tx
    .select({ second: verifyRuns.secondReview })
    .from(verifyRuns)
    .innerJoin(rounds, eq(rounds.id, verifyRuns.roundId))
    .where(and(eq(rounds.ticketId, t.id), eq(rounds.roundNo, t.currentRound)))
    .orderBy(desc(verifyRuns.createdAt))
    .limit(1);
  if (!last?.second) return [];
  if (last.second.status !== 'done') return [last.second.status];
  return last.second.findings.map((f) => `${f.id}${f.mark ? ` (${f.mark})` : ''}: ${f.doubt}`);
}

export async function waitingText(tx: Tx, userId: string, t: Ticket, prefix: string) {
  const parts = [
    ['questions_to_reporter', await questions(tx, t)],
    ['triage_suggestions', await suggestions(tx, userId, t)],
    ['second_review', await doubts(tx, t)],
    ['release', await releaseNow(tx, t)],
  ] as const;
  return parts
    .filter(([, lines]) => lines.length)
    .map(
      ([ref, lines]) =>
        `<material ref="${prefix}${ref}">\n${fence(lines.join('\n'))}\n</material>\n`,
    )
    .join('');
}
