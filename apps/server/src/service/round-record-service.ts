// What a round left for its reviewer (docs/06 §6.2; the ticket's 代码改动 / 证据 / 执行日志 tabs): the
// delivery's facts, the uploaded files (screenshots, diff snapshots, step logs) and what the caller
// has already looked at. The files themselves are read through evidence-service.
import {
  diffName,
  evidenceName,
  RECORDING_NAMES,
  STEP_LOG_NAME,
  type DeliveryCard,
  type RoundImage,
  type RoundRecord,
  type RoundVideo,
  type SetReviewMark,
  type TaskDelivery,
} from '@cloudcraft/core-protocol';
import { and, asc, desc, eq, inArray, isNull, lt, sql } from 'drizzle-orm';
import { SNAPSHOT_READ, type ActorCtx, type Db, type Tx } from '../db/client.ts';
import {
  environments,
  evidences,
  flowInstances,
  nodeRuns,
  releaseTasks,
  reviewMarks,
  roundRepoSlices,
  rounds,
  testRecords,
  tickets,
  users,
} from '../db/schema/index.ts';
import { redact } from '../db/write.ts';
import type { Plan } from '../orchestrator/advance.ts';
import type { AcceptanceOutcome } from './ai-node-service.ts';
import { retestPlanned } from './delivery-stages.ts';
import { ApiFailure } from './errors.ts';
import { tr } from './i18n.ts';
import { inWorkspace } from './iam-service.ts';

type Evidence = typeof evidences.$inferSelect;

interface BrowserSide {
  steps?: {
    step: number;
    ok: boolean;
    error?: string;
    actual?: string | null;
    start_ms?: number;
    end_ms?: number;
  }[];
  screenshots?: { name: string; sha256: string }[];
  /** M2i-1: the run was recorded */
  recording?: {
    duration_ms: number;
    video: boolean;
    trace: boolean;
    no_video?: NonNullable<RoundVideo['no_video']>;
  };
}

export async function roundOf(tx: Tx, ticketId: string, no: number) {
  const [r] = await tx
    .select({ round: rounds })
    .from(rounds)
    .innerJoin(tickets, eq(tickets.id, rounds.ticketId))
    .where(and(eq(rounds.ticketId, ticketId), eq(rounds.roundNo, no), isNull(tickets.deletedAt)));
  if (!r) throw new ApiFailure(404, 'round.not_found');
  return r.round;
}

const image = (e: Evidence): RoundImage => ({
  evidence_id: e.id,
  name: e.name,
  sha256: e.sha256,
  side: e.name.startsWith('base-') ? 'before' : 'after',
  captured_at: e.createdAt.toISOString(),
  purged: e.storageState !== 'active',
});

/** The diff snapshots against the base of a delivered round, in the order of its card's repos. */
export async function deliveredDiffs(
  tx: Tx,
  round: typeof rounds.$inferSelect,
): Promise<(Evidence | null)[]> {
  const count = (round.deliveryPayload as DeliveryCard | null)?.repos.length ?? 0;
  if (!round.flowInstanceId || !count) return [];
  const files = await tx
    .select({ e: evidences })
    .from(evidences)
    .innerJoin(nodeRuns, eq(nodeRuns.id, evidences.nodeRunId))
    .where(
      and(
        eq(nodeRuns.flowInstanceId, round.flowInstanceId),
        eq(nodeRuns.status, 'done'),
        eq(evidences.kind, 'diff'),
        eq(evidences.storageState, 'active'),
        isNull(evidences.deletedAt),
      ),
    )
    .orderBy(desc(nodeRuns.attemptNo));
  return Array.from(
    { length: count },
    (_, i) => files.find((f) => f.e.name === diffName('base', i))?.e ?? null,
  );
}

export function roundRecord(
  db: Db,
  userId: string,
  ws: string,
  ticketId: string,
  no: number,
): Promise<RoundRecord> {
  return inWorkspace(
    db,
    userId,
    ws,
    async (tx) => {
      const round = await roundOf(tx, ticketId, no);
      const [ticket] = await tx.select().from(tickets).where(eq(tickets.id, ticketId));
      const card = round.deliveryPayload as DeliveryCard | null;
      const [flow] = round.flowInstanceId
        ? await tx.select().from(flowInstances).where(eq(flowInstances.id, round.flowInstanceId))
        : [];
      const plan = flow?.plan as Plan | undefined;
      const runs = flow
        ? await tx
            .select()
            .from(nodeRuns)
            .where(eq(nodeRuns.flowInstanceId, flow.id))
            .orderBy(asc(nodeRuns.attemptNo))
        : [];
      const files = runs.length
        ? await tx
            .select()
            .from(evidences)
            .where(
              and(
                inArray(
                  evidences.nodeRunId,
                  runs.map((r) => r.id),
                ),
                isNull(evidences.deletedAt),
              ),
            )
            .orderBy(asc(evidences.createdAt))
        : [];
      const ofRun = (runId: string, kind: string) =>
        files.filter((f) => f.nodeRunId === runId && f.kind === kind);

      const kindOf = (key: string) => plan?.nodes.find((n) => n.key === key)?.node_kind;
      // the replay whose result was delivered: the last one that finished
      const verify = [...runs]
        .reverse()
        .find((r) => kindOf(r.nodeKey) === 'deterministic_verify' && r.status === 'done');
      const out = (verify?.structuredOutput ?? {}) as {
        results?: Record<string, number>;
        // no sides when it could not be opened at all (06 §16.21 第 9 条)
        browser?: { repo: string; env_url: string; base?: BrowserSide; head?: BrowserSide };
      };
      const ai = [...runs]
        .reverse()
        .find(
          (r) =>
            kindOf(r.nodeKey) === 'ai_agent' &&
            (r.status === 'done' || r.status === 'skipped_inherited'),
        );
      const task = (ai?.structuredOutput as { task_delivery?: TaskDelivery } | null)?.task_delivery;

      const [prev] = await tx
        .select({ id: rounds.id, no: rounds.roundNo })
        .from(rounds)
        .where(
          and(
            eq(rounds.ticketId, ticketId),
            lt(rounds.roundNo, no),
            sql`${rounds.deliveryPayload} is not null`,
            // a round without a code change has nothing to compare with
            sql`${rounds.deliveryMode} is distinct from 'no_code_fix'`,
          ),
        )
        .orderBy(desc(rounds.roundNo))
        .limit(1);
      const prevHeads = prev
        ? await tx
            .select({ repoId: roundRepoSlices.repoId, head: roundRepoSlices.headSha })
            .from(roundRepoSlices)
            .where(eq(roundRepoSlices.roundId, prev.id))
        : [];
      const repoId = (name: string) => plan?.repos?.find((r) => r.name === name)?.id;

      const diff = (vs: 'base' | 'prev', i: number) =>
        (verify &&
          ofRun(verify.id, 'diff').find(
            (f) => f.name === diffName(vs, i) && f.storageState === 'active',
          )?.id) ??
        null;
      const shots = (side: 'base' | 'head', s?: BrowserSide): RoundImage[] =>
        (s?.screenshots ?? []).map((x) => {
          const name = evidenceName(side, x.name);
          const f = verify && ofRun(verify.id, 'screenshot').find((e) => e.name === name);
          return f
            ? image(f)
            : {
                evidence_id: null,
                name,
                sha256: x.sha256,
                side: side === 'base' ? 'before' : 'after',
                captured_at: null,
                purged: false,
              };
        });
      const stepOf = (s: BrowserSide | undefined, i: number) => {
        const r = s?.steps?.find((x) => x.step === i);
        return r
          ? {
              ok: r.ok,
              error: r.error ?? null,
              actual: r.actual ?? null,
              start_ms: r.start_ms ?? null,
              end_ms: r.end_ms ?? null,
            }
          : null;
      };
      // the recorded runs (06 §5.2): the video, its replay.json, the trace of a run gone wrong
      const video = (side: 'base' | 'head'): RoundVideo[] => {
        const rec = out.browser?.[side]?.recording;
        if (!rec || !verify) return [];
        const file = (kind: string, name: string) =>
          ofRun(verify.id, kind).find((e) => e.name === evidenceName(side, name));
        const v = file('video', RECORDING_NAMES.video);
        const tr = file('trace', RECORDING_NAMES.trace);
        return [
          {
            side: side === 'base' ? 'before' : 'after',
            video_id: v?.id ?? null,
            replay_id: file('replay', RECORDING_NAMES.replay)?.id ?? null,
            trace_id: tr?.id ?? null,
            duration_ms: rec.duration_ms,
            no_video: rec.no_video ?? null,
            purged: !!v && v.storageState !== 'active',
            trace_purged: !!tr && tr.storageState !== 'active',
          },
        ];
      };
      const exit = (when: string, p: string) =>
        out.results?.[`${when}-repro-${p.split('/')[0]}`] ?? null;

      const marks = await tx
        .select({ kind: reviewMarks.kind, key: reviewMarks.key })
        .from(reviewMarks)
        .where(
          and(
            eq(reviewMarks.roundId, round.id),
            eq(reviewMarks.userId, userId),
            isNull(reviewMarks.deletedAt),
          ),
        );

      // the project may have turned the browser repro off for the round (aiStepConfig)
      const reproOff = plan?.nodes.some((n) => n.config?.browser_repro === false);
      const browserRepos = reproOff
        ? []
        : (plan?.repos ?? []).filter((r) => r.verify_strategy === 'browser_dist_replace');

      const tested = await tx
        .select({ rec: testRecords, url: environments.entryUrl, tester: users.displayName })
        .from(testRecords)
        .innerJoin(releaseTasks, eq(releaseTasks.id, testRecords.releaseTaskId))
        .innerJoin(environments, eq(environments.id, releaseTasks.environmentId))
        .innerJoin(users, eq(users.id, testRecords.testerId))
        .where(and(eq(releaseTasks.roundId, round.id), isNull(testRecords.deletedAt)))
        .orderBy(desc(testRecords.createdAt));
      // the last time it went to test: the records written with it (one transaction, one time)
      const latest = tested.filter((x) => x.rec.createdAt >= tested[0]!.rec.createdAt);
      const last = latest[0];
      const decided = latest.map((x) => x.rec.decidedAt).filter((d): d is Date => !!d);

      return {
        round_no: round.roundNo,
        prev_round_no: prev?.no ?? null,
        delivered_at: card?.delivered_at ?? null,
        repos: (card?.repos ?? []).map((r, i) => ({
          repo: r.repo,
          branch: r.branch,
          base_sha: r.base_sha,
          head_sha: r.head_sha,
          prev_sha: prevHeads.find((p) => p.repoId === repoId(r.repo))?.head ?? null,
          files: r.files,
          added: r.added,
          deleted: r.deleted,
          base_diff: diff('base', i),
          prev_diff: diff('prev', i),
        })),
        images: [...shots('base', out.browser?.base), ...shots('head', out.browser?.head)],
        videos: [...video('base'), ...video('head')],
        browser: out.browser
          ? {
              repo: out.browser.repo,
              env_url: out.browser.env_url,
              steps: (task?.browser_repro?.steps ?? []).map((plan, i) => ({
                plan,
                before: stepOf(out.browser!.base, i),
                after: stepOf(out.browser!.head, i),
              })),
            }
          : null,
        no_page: card?.repro.no_page ?? null,
        browser_repos: browserRepos.map((r) => r.name),
        retest: last
          ? {
              outcome: latest.some((x) => x.rec.result === 'pending')
                ? 'pending'
                : latest.some((x) => x.rec.result === 'rejected')
                  ? 'rejected'
                  : 'passed',
              version: last.rec.version,
              entry_url: last.url,
              tester: last.tester,
              mine: last.rec.testerId === userId,
              sent_at: last.rec.createdAt.toISOString(),
              decided_at: decided.length
                ? new Date(Math.max(...decided.map((d) => d.getTime()))).toISOString()
                : null,
              comment: latest.find((x) => x.rec.comment)?.rec.comment ?? null,
            }
          : null,
        retest_planned: await retestPlanned(tx, ticket!, round),
        tests: (card?.repro.tests ?? []).map((path) => ({
          path,
          before: exit('base', path),
          after: exit('head', path),
        })),
        checks: card?.checks ?? [],
        steps: (plan?.nodes ?? [])
          .filter((n) => n.kind === 'auto')
          .map((n) => {
            const mine = runs.filter((r) => r.nodeKey === n.key);
            return {
              key: n.key,
              title: n.title ?? null,
              node_kind: n.node_kind ?? '',
              status: mine.at(-1)?.status ?? 'pending',
              attempts: mine.map((r) => ({
                attempt_no: r.attemptNo,
                auto_retry: r.autoRetryNo > 0,
                returned: r.autoReturnNo > 0,
                status: r.status,
                started_at: r.startedAt?.toISOString() ?? null,
                finished_at: r.finishedAt?.toISOString() ?? null,
                error: r.errorRaw === null ? null : (redact(r.errorRaw) as string),
                skip_reason: r.skipReason,
                log_id:
                  ofRun(r.id, 'log').find(
                    (f) => f.name === STEP_LOG_NAME && f.storageState === 'active',
                  )?.id ?? null,
                output:
                  n.node_kind === 'plugin_step'
                    ? ((r.structuredOutput as { text?: string } | null)?.text ?? null)
                    : n.node_kind === 'acceptance_test'
                      ? acceptanceText(r.structuredOutput)
                      : null,
                images: ofRun(r.id, 'screenshot').map(image),
              })),
            };
          }),
        seen: marks.map((m) => `${m.kind}:${m.key}`),
      };
    },
    SNAPSHOT_READ,
  );
}

/** what the step that writes the acceptance tests came to: the tests, or why there are none */
function acceptanceText(output: unknown): string | null {
  const a = (output as { acceptance?: AcceptanceOutcome } | null)?.acceptance;
  if (!a) return null;
  if ('skipped' in a) return tr('ticket.acceptance.step.code_changed');
  if ('cannot' in a)
    return tr('ticket.acceptance.step.cannot', { why: redact(a.cannot) as string });
  return tr(a.kept ? 'ticket.acceptance.step.kept' : 'ticket.acceptance.step.written', {
    n: a.tests.length,
    tests: a.tests.join(tr('ob.list_sep')),
  });
}

/**
 * The file or screenshot of this round's delivery a person names: as the page writes it, or the end of
 * one path when only one ends so. A name of nothing there would be a tick nobody ever sees.
 */
export function markNamed(
  round: Pick<typeof rounds.$inferSelect, 'deliveryPayload'>,
  kind: SetReviewMark['kind'],
  said: string,
): string {
  const d = round.deliveryPayload as DeliveryCard | null;
  const all =
    kind === 'file'
      ? (d?.repos ?? []).flatMap((r) => r.files.map((f) => `${r.repo}/${f.slice(2)}`))
      : (d?.screenshots ?? []).map((x) => x.name);
  if (all.includes(said)) return said;
  const found = all.filter((x) => x.endsWith(`/${said}`));
  if (found.length === 1) return found[0]!;
  const problems = (found.length ? found : all).slice(0, 20);
  throw new ApiFailure(404, 'review.mark_not_found', { problems });
}

/** Ticks or unticks something the caller has looked at, in the ticket's round `no`. */
export async function markSeenIn(
  tx: Tx,
  ctx: ActorCtx,
  userId: string,
  ticketId: string,
  no: number,
  req: SetReviewMark,
): Promise<void> {
  const round = await roundOf(tx, ticketId, no);
  const key = markNamed(round, req.kind, req.key);
  const deletedAt = req.seen ? null : new Date();
  await tx
    .insert(reviewMarks)
    .values({
      workspaceId: ctx.workspaceId,
      projectId: round.projectId,
      roundId: round.id,
      userId,
      kind: req.kind,
      key,
      deletedAt,
    })
    .onConflictDoUpdate({
      target: [reviewMarks.roundId, reviewMarks.userId, reviewMarks.kind, reviewMarks.key],
      set: { deletedAt, updatedAt: new Date() },
    });
}
