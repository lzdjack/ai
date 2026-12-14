// A ticket put together for a model to read (docs/06 §6.2, §16.16): the AI colleague's read_ticket and the
// second look at a delivery. Everything people, code and logs said is fenced as material.
import fs from 'node:fs';
import path from 'node:path';
import {
  type DeliveryCard,
  type DiffSnapshot,
  diffName,
  EVIDENCE_TYPES,
  evidenceFileName,
  STEP_LOG_NAME,
  type StepLog,
} from '@cloudcraft/core-protocol';
import { and, asc, desc, eq, inArray, isNull } from 'drizzle-orm';
import type { Tx } from '../db/client.ts';
import {
  botQuestions,
  evidences,
  flowInstances,
  nodeRuns,
  reviews,
  rounds,
  type tickets,
} from '../db/schema/index.ts';
import { redact } from '../db/write.ts';
import type { Plan } from '../orchestrator/advance.ts';
import { tr } from './i18n.ts';

const PATCH_CHARS = 8_000;
const LOG_CHARS = 4_000;
/** the latest rounds whose changes and logs are read (older ones by their delivery only) */
const DEEP_ROUNDS = 2;

const cut = (s: string, n: number) => (s.length > n ? `${s.slice(0, n)}\n…` : s);
export const fence = (s: string) => s.replace(/<\/?material/gi, (m) => m.replace('<', '‹'));

export function readEvidence<T>(
  dir: string,
  ws: string,
  e: typeof evidences.$inferSelect,
): T | null {
  try {
    const file = path.join(dir, ws, evidenceFileName(e.sha256, e.contentType));
    return JSON.parse(fs.readFileSync(file, 'utf8')) as T;
  } catch {
    return null;
  }
}

export const logText = (log: StepLog) =>
  log.sections
    .map((s) => {
      const head = [s.kind, s.repo, s.exit_code === undefined ? '' : `exit ${s.exit_code}`]
        .filter(Boolean)
        .join(' · ');
      return `## ${head}\n${s.lines.map((l) => `${l.level ? `[${l.level}] ` : ''}${l.text}`).join('\n')}`;
    })
    .join('\n');

/** A ticket as the model reads it: its report, deliveries, reviews, questions, changes and logs. */
export async function ticketMaterial(
  tx: Tx,
  dir: string,
  ws: string,
  t: typeof tickets.$inferSelect,
  o: { chars: number; prefix?: string },
): Promise<string> {
  const ticketId = t.id;
  const parts: string[] = [];
  let room = o.chars;
  const add = (ref: string, body: string) => {
    const name = `${o.prefix ?? ''}${ref}`;
    const block = `<material ref="${name}">\n${fence(body)}\n</material>`;
    if (block.length > room) return;
    room -= block.length;
    parts.push(block);
  };

  const steps = t.reproSteps.map((x, i) => `${i + 1}. ${x}`).join('\n');
  add(
    'ticket',
    `${t.title}\n\n${t.body}${steps ? `\n\n${tr('ticket.repro_steps')}\n${steps}` : ''}`,
  );

  const qs = await tx
    .select({ q: botQuestions, no: rounds.roundNo })
    .from(botQuestions)
    .innerJoin(rounds, eq(rounds.id, botQuestions.roundId))
    .where(eq(botQuestions.ticketId, ticketId))
    .orderBy(asc(botQuestions.createdAt));
  for (const { q, no } of qs)
    add(
      `question:${q.id}`,
      `round ${no} · ${q.status}\nasked: ${q.title}\nwhy: ${q.why}${q.tried ? `\ntried: ${q.tried}` : ''}${q.answer ? `\nanswer: ${q.answer}` : ''}`,
    );

  const rs = await tx
    .select()
    .from(rounds)
    .where(and(eq(rounds.ticketId, ticketId), isNull(rounds.deletedAt)))
    .orderBy(desc(rounds.roundNo));
  const rvs = rs.length
    ? await tx
        .select()
        .from(reviews)
        .where(
          inArray(
            reviews.roundId,
            rs.map((r) => r.id),
          ),
        )
    : [];
  for (const [i, r] of rs.entries()) {
    const card = r.deliveryPayload as DeliveryCard | null;
    const head = `round ${r.roundNo} · ${r.status}${r.helpReason ? ` · ${r.helpReason}` : ''}`;
    add(
      `delivery:${r.roundNo}`,
      card?.diagnosis
        ? `${head}\nno code change needed (${card.diagnosis.category}), ${card.diagnosis.verified ? 'checked by tests of the host' : 'not checked by the host'}\nroot cause: ${card.root_cause}\nwhy: ${card.summary}\ntried: ${card.diagnosis.attempts.join('; ')}\nnext step: ${card.diagnosis.next_step ?? ''}`
        : card
          ? `${head}\nroot cause: ${card.root_cause}\nchange: ${card.summary}\nverification: ${card.verification}\nrisk: ${card.risk_level} ${card.risk_reasons.join('; ')}\nchecks: ${card.checks.map((c) => `${c.key} ${c.ok ? 'ok' : 'failed'}`).join(', ')}\nfiles: ${card.repos.flatMap((x) => x.files.map((f) => `${x.repo}/${f}`)).join(', ')}`
          : head,
    );
    const rv = rvs.find((x) => x.roundId === r.id);
    if (rv)
      add(
        `review:${r.roundNo}`,
        `${rv.result}${rv.rejectCategory ? ` · ${rv.rejectCategory}` : ''}\n${rv.comment ?? ''}`,
      );
    if (i >= DEEP_ROUNDS || !r.flowInstanceId) continue;

    const [flow] = await tx
      .select()
      .from(flowInstances)
      .where(eq(flowInstances.id, r.flowInstanceId));
    const plan = flow?.plan as Plan | undefined;
    const runs = await tx
      .select()
      .from(nodeRuns)
      .where(eq(nodeRuns.flowInstanceId, r.flowInstanceId))
      .orderBy(asc(nodeRuns.attemptNo));
    const files = runs.length
      ? await tx
          .select()
          .from(evidences)
          .where(
            and(
              inArray(
                evidences.nodeRunId,
                runs.map((x) => x.id),
              ),
              eq(evidences.storageState, 'active'),
              isNull(evidences.deletedAt),
            ),
          )
          .orderBy(desc(evidences.createdAt))
      : [];
    // the change against where the fix started, one ref per file
    for (const [ri] of (card?.repos ?? plan?.repos ?? []).entries()) {
      const e = files.find(
        (f) => f.contentType === EVIDENCE_TYPES.diff && f.name === diffName('base', ri),
      );
      const snap = e && readEvidence<DiffSnapshot>(dir, ws, e);
      for (const f of snap?.files ?? []) {
        const target = `${snap!.repo}/${f.path}`;
        add(
          `diff:${r.roundNo}:${target}`,
          `${f.status} ${target} +${f.added} -${f.deleted}\n${f.patch ? cut(f.patch, PATCH_CHARS) : (f.not_loaded ?? '')}`,
        );
      }
    }
    // each step's last attempt: its error and the end of its log
    for (const n of (plan?.nodes ?? []).filter((x) => x.kind === 'auto')) {
      const last = runs.filter((x) => x.nodeKey === n.key).at(-1);
      if (!last || last.status === 'pending') continue;
      const e = files.find(
        (f) =>
          f.nodeRunId === last.id &&
          f.contentType === EVIDENCE_TYPES.log &&
          f.name === STEP_LOG_NAME,
      );
      const log = e && readEvidence<StepLog>(dir, ws, e);
      const text = log ? logText(log) : '';
      const error = last.errorRaw ? `error: ${redact(last.errorRaw) as string}\n` : '';
      if (!text && !error) continue;
      add(
        `log:${r.roundNo}:${n.key}`,
        `step ${n.title ?? n.key} · attempt ${last.attemptNo} · ${last.status}\n${error}${text.length > LOG_CHARS ? `…\n${text.slice(-LOG_CHARS)}` : text}`,
      );
    }
    for (const e of files.filter((f) => f.contentType === EVIDENCE_TYPES.screenshot))
      add(
        `evidence:${e.id}`,
        `screenshot ${e.name} (${e.name.startsWith('base-') ? 'before the fix' : 'after the fix'})`,
      );
  }

  return parts.join('\n\n');
}
