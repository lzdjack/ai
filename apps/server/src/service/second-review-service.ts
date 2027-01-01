// The second look at a delivery (docs/06 §5.7 item 6): another model reads the report, the change and
// what the machine check saw — not how the Bot explains itself — and lists what it doubts. A soft gate:
// what it says is shown next to the delivery, nothing waits for it and nothing is decided by it.
//   delivered: the round's verify run is marked pending and a work item queued, same transaction
//   cc-sys:    reads the material, asks the model outside any transaction (a round token of its own at
//              the model proxy, like the assistants) and writes the conclusion back to the verify run
// No model for it, the same model as the fix, a slow or failing model: the delivery stays as it is.
import { REVIEW_FINDINGS_MAX, secondReviewInstructions } from '../ai/role-rules.ts';
import { resolveStageSkill, type StageSkill } from './skill-stages.ts';
import crypto from 'node:crypto';
import {
  type DeliveryCard,
  type MarkFindingRequest,
  type DiffSnapshot,
  diffName,
  EVIDENCE_TYPES,
  type SecondReview,
  type SecondReviewFinding,
  STEP_LOG_NAME,
  type StepLog,
} from '@cloudcraft/core-protocol';
import { askOnce } from '@cloudcraft/durable-session';
import { and, desc, eq, isNull, sql } from 'drizzle-orm';
import {
  LeaseLostError,
  withLeaseTx,
  type ActorCtx,
  type Db,
  type Lease,
  type Tx,
} from '../db/client.ts';
import { evidences, rounds, tickets, users, verifyRuns } from '../db/schema/index.ts';
import { redact } from '../db/write.ts';
import { claimWork, completeWork, enqueueWork } from '../orchestrator/queue.ts';
import { aiModels } from './ai-settings-service.ts';
import { countUsage, usedOf, usedUp, type Tokens } from './ai-usage-service.ts';
import { publish } from './changes.ts';
import { ApiFailure } from './errors.ts';
import { fixes } from './ticket-service.ts';
import { ModelProxyError, type ModelProxy } from './model-proxy.ts';
import { itemFieldsText } from './item-field-service.ts';
import { alsoSaid, fence, logText, readEvidence } from './ticket-material.ts';

export const DELIVERY_REVIEW = 'delivery_review';

export interface SecondReviewSettings {
  /** the model that reviews, at the server's own gateway; null: only workspaces that name one have it */
  model: string | null;
  timeoutMs: number;
  proxy: ModelProxy;
  /** where evidence files are kept */
  evidenceDir: string;
}

/** what goes to the model at most */
const MATERIAL_CHARS = 60_000;
const PATCH_CHARS = 8_000;
const LOG_CHARS = 6_000;
const ANSWER_TOKENS = 3_000;
const TEXT_CHARS = 400;
/** still pending after this long: whoever ran it is gone (the page says it could not be run) */
const STALE_MS = 30 * 60_000;

/** Which model looks at this workspace's deliveries; null: none is set up. */
async function reviewModel(tx: Tx, o: SecondReviewSettings) {
  const { gateway, review } = await aiModels(tx);
  if (review === '') return null;
  // the server's model name says nothing about a gateway of the workspace's own
  const model = review ?? (gateway ? null : o.model);
  return model ? { model, gateway: gateway ? { ...gateway, model } : null } : null;
}

/** A delivery with a change was recorded: queue its second look, when there is a model for it. */
export async function queueSecondReview(
  tx: Tx,
  ctx: ActorCtx,
  o: SecondReviewSettings | undefined,
  verifyRunId: string,
) {
  const m = o && (await reviewModel(tx, o));
  if (!m) return;
  await keep(tx, verifyRunId, { status: 'pending', model: m.model, findings: [] });
  await enqueueWork(tx, ctx, {
    kind: DELIVERY_REVIEW,
    singletonKey: `${DELIVERY_REVIEW}:${verifyRunId}`,
    payload: { verify_run_id: verifyRunId },
  });
}

const keep = (tx: Tx, id: string, r: Omit<SecondReview, 'at' | 'error'> & { error?: string }) =>
  tx
    .update(verifyRuns)
    .set({ secondReview: { error: null, ...r, at: new Date().toISOString() } })
    .where(eq(verifyRuns.id, id));

/** What the page reads of it. */
export function secondReviewView(r: SecondReview | null): SecondReview | null {
  return r?.status === 'pending' && Date.now() - Date.parse(r.at) > STALE_MS
    ? { ...r, status: 'failed', error: 'lost' }
    : r;
}

type Ticket = typeof tickets.$inferSelect;

/**
 * The verify run of the round under review, for a fixer of the ticket (M2g): marking a doubt and
 * running the look again only make sense while a person still decides on this delivery.
 */
export async function doubtable(tx: Tx, userId: string, t: Ticket, roundNo = t.currentRound) {
  if (!(await fixes(tx, userId, t.id))) throw new ApiFailure(403, 'review.not_assignee');
  if (t.status !== 'in_review') throw new ApiFailure(409, 'review.not_in_review');
  const [round] = await tx
    .select()
    .from(rounds)
    .where(and(eq(rounds.ticketId, t.id), eq(rounds.roundNo, t.currentRound)));
  if (!round || round.roundNo !== roundNo || round.status !== 'delivered')
    throw new ApiFailure(409, 'review.stale');
  const [v] = await tx
    .select()
    .from(verifyRuns)
    .where(eq(verifyRuns.roundId, round.id))
    .orderBy(desc(verifyRuns.createdAt))
    .limit(1);
  if (!v?.secondReview) throw new ApiFailure(409, 'review.second_none');
  return { v, second: v.secondReview as SecondReview };
}

/** 说的是哪条疑点：编号，或者里面的一句原话；对不上、对上好几条都不猜 */
export function doubtNamed(second: SecondReview, said: string): SecondReviewFinding {
  const want = said.trim().toLowerCase();
  const found = second.findings.filter(
    (f) => f.id.toLowerCase() === want || f.doubt.toLowerCase().includes(want),
  );
  const exact = found.find((f) => f.id.toLowerCase() === want);
  if (exact) return exact;
  if (found.length !== 1) throw new ApiFailure(404, 'review.finding_not_found');
  return found[0]!;
}

const touched = (tx: Tx, ctx: ActorCtx, t: Ticket) =>
  publish(tx, ctx, {
    entity: 'ticket',
    entityId: t.id,
    op: 'upsert',
    rev: t.rev,
    projectId: t.projectId,
    row: null,
  });

/** 不是问题 / 附到打回 on one doubt, or taking that back (null). Optional: nothing waits for it. */
export async function markDoubtIn(
  tx: Tx,
  ctx: ActorCtx,
  userId: string,
  t: Ticket,
  said: string,
  req: MarkFindingRequest,
  roundNo?: number,
): Promise<void> {
  const { v, second } = await doubtable(tx, userId, t, roundNo);
  const { id } = doubtNamed(second, said);
  const [me] = await tx.select({ name: users.displayName }).from(users).where(eq(users.id, userId));
  const mark = req.mark
    ? { kind: req.mark, by_name: me?.name ?? '', at: new Date().toISOString() }
    : null;
  await tx
    .update(verifyRuns)
    .set({
      secondReview: {
        ...second,
        findings: second.findings.map((f) => (f.id === id ? { ...f, mark } : f)),
      },
    })
    .where(eq(verifyRuns.id, v.id));
  await touched(tx, ctx, t);
}

/** 再跑一次: a look that could not be run is queued again; the worker picks the model afresh. */
export async function recheckIn(
  tx: Tx,
  ctx: ActorCtx,
  userId: string,
  t: Ticket,
  roundNo?: number,
): Promise<void> {
  const { v, second } = await doubtable(tx, userId, t, roundNo);
  // pending and not lost: it is still running (or a click from another device already queued it)
  if (secondReviewView(second)!.status !== 'failed') return;
  await keep(tx, v.id, { status: 'pending', model: second.model, findings: [] });
  await enqueueWork(tx, ctx, {
    kind: DELIVERY_REVIEW,
    singletonKey: `${DELIVERY_REVIEW}:${v.id}`,
    payload: { verify_run_id: v.id },
  });
  await touched(tx, ctx, t);
}

export async function runSecondReviews(db: Db, o: SecondReviewSettings, owner: string) {
  const leases = await claimWork(db, {
    kinds: [DELIVERY_REVIEW],
    limit: 3,
    owner,
    leaseSeconds: Math.ceil(o.timeoutMs / 1000) + 60,
  });
  const done = await Promise.allSettled(leases.map((l) => reviewOne(db, o, l)));
  for (const d of done)
    if (d.status === 'rejected' && !(d.reason instanceof LeaseLostError)) throw d.reason;
}

async function reviewOne(db: Db, o: SecondReviewSettings, lease: Lease) {
  const job = await withLeaseTx(db, lease, async (tx, ctx) => {
    const [item] = (
      await tx.execute<{ payload: { verify_run_id: string } }>(
        sql`select payload from work_items where id = ${lease.workItemId}`,
      )
    ).rows;
    const [v] = await tx
      .select()
      .from(verifyRuns)
      .where(eq(verifyRuns.id, item!.payload.verify_run_id));
    const [round] = v ? await tx.select().from(rounds).where(eq(rounds.id, v.roundId)) : [];
    const [ticket] = round
      ? await tx.select().from(tickets).where(eq(tickets.id, round.ticketId))
      : [];
    const card = round?.deliveryPayload as DeliveryCard | null | undefined;
    if (!v || !ticket || !card) return null;
    return {
      verifyRunId: v.id,
      ticket,
      card,
      model: await reviewModel(tx, o),
      full: await usedUp(tx, lease.workspaceId, null),
      skill: await resolveStageSkill(tx, ctx, 'second_review'),
      ...(await materialOf(tx, o.evidenceDir, lease.workspaceId, ticket, card, v)),
    };
  });
  let used: ({ model: string } & Tokens) | null = null;
  const r = job ? await conclude(o, job, (u) => (used = u)) : null;
  await withLeaseTx(db, lease, async (tx, ctx) => {
    if (job && r) {
      await keep(tx, job.verifyRunId, r);
      if (used)
        await countUsage(tx, lease.workspaceId, { ...used, userId: null, source: 'review' });
      const [t] = await tx.select().from(tickets).where(eq(tickets.id, job.ticket.id));
      await publish(tx, ctx, {
        entity: 'ticket',
        entityId: job.ticket.id,
        op: 'upsert',
        rev: t!.rev,
        projectId: t!.projectId,
        row: null,
      });
    }
    await completeWork(tx, lease);
  });
}

type Conclusion = Omit<SecondReview, 'at' | 'error'> & { error?: string };

/** the model was never reached; the message is the reason the page shows */
class NotAsked extends Error {}

/** Asks the model; whatever goes wrong is a conclusion too ("could not be run"), never an exception. */
async function conclude(
  o: SecondReviewSettings,
  job: {
    card: DeliveryCard;
    model: Awaited<ReturnType<typeof reviewModel>>;
    full: 'month' | 'day' | null;
    skill: StageSkill;
    material: string;
    files: Map<string, { repo: string; path: string }>;
  },
  onUsed: (u: { model: string } & Tokens) => void,
): Promise<Conclusion> {
  const failed = (error: string, model: string | null): Conclusion => ({
    status: 'failed',
    model,
    findings: [],
    error,
  });
  if (!job.model) return failed('no_model', null);
  const { model, gateway } = job.model;
  // the model that made the change does not check itself; an AI delivery with no model of its own was
  // made by the server's model (no route and no gateway of the workspace's own, 06 §16.2 D6)
  const made =
    job.card.model ??
    (job.card.executor === 'human'
      ? null
      : await o.proxy.info().then(
          (x) => x.model,
          () => null,
        ));
  if (model === made) return failed('same_model', model);
  if (job.full) return failed('used_up', model);
  const token = crypto.randomBytes(32).toString('hex');
  const signal = AbortSignal.timeout(o.timeoutMs);
  let api: string | null = null;
  try {
    const [{ port }, opened] = await Promise.all([
      o.proxy.info(),
      o.proxy.openRound(token, { max_requests: 1, ...(gateway ? { gateway } : { model }) }),
    ]).catch((e: unknown) => {
      const none = e instanceof ModelProxyError && e.status === 409;
      throw new NotAsked(none ? 'no_model' : 'proxy_offline', { cause: e });
    });
    api = opened.api;
    const text = await askOnce(
      {
        api: opened.api,
        model: opened.model,
        baseUrl: `http://127.0.0.1:${port}/llm`,
        apiKey: token,
      },
      {
        system: secondReviewInstructions(job.skill),
        text: job.material,
        maxTokens: ANSWER_TOKENS,
        signal,
      },
    );
    const findings = findingsOf(text, job.files);
    return findings ? { status: 'done', model, findings } : failed('answer_unreadable', model);
  } catch (e) {
    if (e instanceof NotAsked) return failed(e.message, model);
    return failed(signal.aborted ? 'timeout' : 'model_failed', model);
  } finally {
    const closed = await o.proxy.closeRound(token).catch(() => null);
    if (api && closed) onUsed({ model, ...usedOf(api, closed) });
  }
}

/** The model's list, checked: null when it is not one; a place it names must be in the change. */
export function findingsOf(
  text: string,
  files: Map<string, { repo: string; path: string }>,
): SecondReviewFinding[] | null {
  const m = /\{[\s\S]*\}/.exec(text);
  let list: unknown;
  try {
    list = m && (JSON.parse(m[0]) as { findings?: unknown }).findings;
  } catch {
    return null;
  }
  if (!Array.isArray(list)) return null;
  const str = (v: unknown) =>
    typeof v === 'string' ? (redact(v.trim()) as string).slice(0, TEXT_CHARS) : '';
  return (list as Record<string, unknown>[])
    .filter((x) => x && str(x.doubt))
    .slice(0, REVIEW_FINDINGS_MAX)
    .map((x, i) => {
      const at = typeof x.file === 'string' ? files.get(x.file) : undefined;
      return {
        id: `d${i + 1}`,
        doubt: str(x.doubt),
        basis: str(x.basis),
        location: at
          ? {
              ...at,
              line: Number.isInteger(x.line) && (x.line as number) > 0 ? (x.line as number) : null,
            }
          : null,
      };
    });
}

/** The report, the change and what the check saw; not the Bot's own words about them. */
async function materialOf(
  tx: Tx,
  dir: string,
  ws: string,
  t: typeof tickets.$inferSelect,
  card: DeliveryCard,
  v: typeof verifyRuns.$inferSelect,
) {
  const files = new Map<string, { repo: string; path: string }>();
  const parts: string[] = [];
  let room = MATERIAL_CHARS;
  const add = (kind: string, body: string) => {
    const block = `<material kind="${kind}">\n${fence(body)}\n</material>`;
    if (block.length > room) return false;
    room -= block.length;
    parts.push(block);
    return true;
  };
  const cut = (s: string, n: number) => (s.length > n ? `${s.slice(0, n)}\n…` : s);
  const steps = t.reproSteps.map((x, i) => `${i + 1}. ${x}`).join('\n');
  add('report', cut(`${t.title}\n${t.body}\n${steps}`, 12_000));
  const own = await itemFieldsText(tx, t);
  if (own) add('what the team filled in', own);
  const others = await alsoSaid(tx, t);
  if (others) add('others who said the same', others);
  add(
    'checks',
    [
      ...card.checks.map((c) => `${c.key}: ${c.ok ? 'ok' : 'failed'}`),
      `tests that reproduce it: ${card.repro.tests.join(', ') || 'none'}`,
      `screenshots: ${card.screenshots.length}`,
    ].join('\n'),
  );
  const evs = v.nodeRunId
    ? await tx
        .select()
        .from(evidences)
        .where(
          and(
            eq(evidences.nodeRunId, v.nodeRunId),
            eq(evidences.storageState, 'active'),
            isNull(evidences.deletedAt),
          ),
        )
        .orderBy(desc(evidences.createdAt))
    : [];
  const left: string[] = [];
  for (const [i] of card.repos.entries()) {
    const e = evs.find(
      (f) => f.contentType === EVIDENCE_TYPES.diff && f.name === diffName('base', i),
    );
    const snap = e && readEvidence<DiffSnapshot>(dir, ws, e);
    for (const f of snap?.files ?? []) {
      const full = `${snap!.repo}/${f.path}`;
      files.set(full, { repo: snap!.repo, path: f.path });
      const text = `${f.status} ${full} +${f.added} -${f.deleted}\n${f.patch ? cut(f.patch, PATCH_CHARS) : ''}`;
      if (!add('change', text)) left.push(full);
    }
  }
  if (left.length) parts.push(`Changed files not shown: ${cut(left.join(', '), 2000)}`);
  const e = evs.find((f) => f.contentType === EVIDENCE_TYPES.log && f.name === STEP_LOG_NAME);
  const log = e && readEvidence<StepLog>(dir, ws, e);
  if (log) add('check log', logText(log).slice(-LOG_CHARS));
  return { material: parts.join('\n\n'), files };
}
