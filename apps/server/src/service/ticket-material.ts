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
  type IntakeSnapshot,
  STEP_LOG_NAME,
  type StepLog,
  type TicketAttachment,
  type TicketFile,
} from '@cloudcraft/core-protocol';
import { and, asc, desc, eq, inArray, isNull } from 'drizzle-orm';
import type { Tx } from '../db/client.ts';
import {
  evidences,
  flowInstances,
  nodeRuns,
  reviews,
  rounds,
  type StoredSame,
  type tickets,
} from '../db/schema/index.ts';
import { redact } from '../db/write.ts';
import type { Plan } from '../orchestrator/advance.ts';
import { tr } from './i18n.ts';
import { itemFieldsText } from './item-field-service.ts';
import { sourceFieldsText } from './source-fields.ts';
import { reportsOf } from '../repo/request-repo.ts';
import { filesOf } from './request-ticket.ts';
import { wordsOf } from './round-notice.ts';

/** one report as the model reads it */
export const REPORT_CHARS = 1_000;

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

/** One name each, in order: a second 截图.png is 截图.png (2), so a name says which one is meant. */
export function named<T extends { name: string }>(files: T[]): T[] {
  const used = new Map<string, number>();
  return files.map((f) => {
    const n = (used.get(f.name) ?? 0) + 1;
    used.set(f.name, n);
    return n === 1 ? f : { ...f, name: `${f.name} (${n})` };
  });
}

/** The names of the files a ticket was made with, as the model reads them; '' without any. */
export const filesText = (files: TicketFile[]) =>
  files.length
    ? `${tr('ticket.files')}\n${named(files)
        .map((f) => `- ${f.name}`)
        .join('\n')}`
    : '';

/**
 * The files a ticket came with, for intake triage: those uploaded when it was made here and those its
 * source lists. Names and sizes only: triage opens none of them.
 */
export const triageFiles = (t: typeof tickets.$inferSelect) => [
  ...t.attachments.map((f) => ({ name: f.name, size: f.size_bytes })),
  ...((t.sourceSnapshot as IntakeSnapshot | null)?.attachments ?? []).map((f) => ({
    name: f.name,
    size: f.size,
  })),
];

/**
 * Every file people gave with a ticket: those it was made with, the pictures of its send-backs, then those
 * of whoever said the same later (with `request_id`: kept with what they said, not with the ticket). The
 * names are the ones the model was told (`filesText`, a round's review), so it can ask for one by name.
 */
export async function ticketFiles(
  tx: Tx,
  t: typeof tickets.$inferSelect,
): Promise<{ id: string; name: string; sent_back: number | null; request_id?: string }[]> {
  const back = await tx
    .select({ files: reviews.attachments, no: rounds.roundNo })
    .from(reviews)
    .innerJoin(rounds, eq(rounds.id, reviews.roundId))
    .where(and(eq(rounds.ticketId, t.id), isNull(rounds.deletedAt)))
    .orderBy(asc(rounds.roundNo), asc(reviews.createdAt));
  return named([
    ...t.attachments.map(({ id, name }) => ({ id, name, sent_back: null })),
    ...back.flatMap((r) =>
      (r.files as TicketAttachment[]).map(({ id, name }) => ({ id, name, sent_back: r.no })),
    ),
    ...(await othersOf(tx, t.id)).flatMap((r) =>
      r.files.map(({ id, name }) => ({ id, name, sent_back: null, request_id: r.id })),
    ),
  ]);
}

const REPORTS_MAX = 10;

/** The latest of those who said the same later (docs/06 §16.22 第 23 条), and which one in the row they are. */
async function othersOf(tx: Tx, ticketId: string) {
  const all = await reportsOf(tx, ticketId);
  const later = all
    .map((r, i) => ({ r, no: i + 1 }))
    .filter(({ r }) => r.joinedTo)
    .slice(-REPORTS_MAX);
  return Promise.all(
    later.map(async ({ r, no }) => ({ id: r.id, no, r, files: await filesOf(tx, r.id) })),
  );
}

/** 合过来之前那张单上填的团队字段 */
export const filledText = (r: { same: StoredSame | null }): string[] =>
  (r.same?.filled ?? []).map((x) => `${x.name}: ${x.text}`);

/** What the others said of the same problem, for whoever fixes it; '' when there is only one. */
export async function alsoSaid(tx: Tx, t: typeof tickets.$inferSelect): Promise<string> {
  const others = await othersOf(tx, t.id);
  if (!others.length) return '';
  const files = others.some((o) => o.files.length) ? await ticketFiles(tx, t) : [];
  return others
    .map((o) => {
      const names = files.filter((f) => f.request_id === o.id).map((f) => f.name);
      return [
        tr('same.also_said', { n: o.no }),
        cut(redact(wordsOf(o.r)) as string, REPORT_CHARS),
        ...filledText(o.r),
        ...(names.length ? [`${tr('ticket.files')} ${names.join(', ')}`] : []),
      ].join('\n');
    })
    .join('\n\n');
}

/** A ticket as the model reads it: its report, deliveries, reviews, changes and logs. */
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
    [t.title, t.body, steps && `${tr('ticket.repro_steps')}\n${steps}`, filesText(t.attachments)]
      .filter(Boolean)
      .join('\n\n'),
  );
  // what its source's custom fields say (06 §4.8 item 15): the platform's words, fenced like its report
  const fields = await sourceFieldsText(tx, t);
  if (fields) add('ticket_fields', `${tr('ticket.source_fields')}\n${fields}`);
  const own = await itemFieldsText(tx, t);
  if (own) add('item_fields', `${tr('ticket.item_fields')}\n${own}`);
  const others = await alsoSaid(tx, t);
  if (others) add('reports', others);
  const given = await ticketFiles(tx, t);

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
    const shown = given.filter((f) => f.sent_back === r.roundNo).map((f) => f.name);
    if (rv)
      add(
        `review:${r.roundNo}`,
        `${rv.result}${rv.rejectCategory ? ` · ${rv.rejectCategory}` : ''}\n${rv.comment ?? ''}${shown.length ? `\npictures: ${shown.join(', ')}` : ''}`,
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
