// Looking in a server's log (docs/06 §16.23.1 第 5、6、7、18、21 条): files on an executor's computer are
// asked for down its tunnel, a service's own logs through logs.search@1. What comes back is masked here,
// whoever masked it before, and how it went is one of LOG_LOOKUP_OUTCOMES, never an error. Call outside
// any transaction.
import {
  KERNEL_LOGS,
  LOG_SLOTS,
  LOG_PATH_PROBLEMS,
  RunnerLogCheck,
  SLOT_SCHEMAS,
  cutLog,
  maskLog,
  maskedHit,
  type LogEntry,
  type LogLookupOutcome,
  type LogPathProblem,
  type LogSlot,
  type RunnerLogPlace,
  type RunnerLogSearch,
  type SlotResult,
} from '@cloudcraft/core-protocol';
import { eq } from 'drizzle-orm';
import Value from 'typebox/value';
import type { Tx } from '../db/client.ts';
import { logSources, projects } from '../db/schema/index.ts';
import { logSourcesOf, type LogSourceIn } from '../repo/log-repo.ts';
import { callSlot, serviceOf, type FilledService } from './code-slots.ts';
import { ApiFailure } from './errors.ts';
import { relayCall } from './runner-relay.ts';
import { canSeeProject } from './ticket-owner.ts';

const SEARCH = LOG_SLOTS[0];
/** the executor stops after 20 seconds and says what it has by then */
const WAIT_MS = 25_000;
/** the longest answer taken from a service, as JSON */
const ANSWER_CHARS = 4_000_000;
const REASON_CHARS = 300;

/**
 * The logs of a project the AI may look in now for this person: those turned on, none when they do not see
 * the project (第 14 条). Read again for every search.
 */
export async function openLogs(
  tx: Tx,
  userId: string,
  projectId: string,
): Promise<{ logs: LogSourceIn[]; fields: string[] }> {
  if (!(await canSeeProject(tx, userId, projectId))) return { logs: [], fields: [] };
  const [p] = await tx
    .select({ settings: projects.logSettings })
    .from(projects)
    .where(eq(projects.id, projectId));
  return {
    logs: await logSourcesOf(tx, projectId, eq(logSources.enabled, true)),
    fields: p?.settings.mask_fields ?? [],
  };
}

/** ISO times, null for no bound */
export interface LogAsk {
  query: string;
  from: string | null;
  to: string | null;
  limit: number;
}

export interface Looked {
  outcome: LogLookupOutcome;
  /** masked, newest first */
  items: LogEntry[];
  /** there is more than was given back, or not all of it was read */
  truncated: boolean;
  /** what is wrong with the files, when that is why nobody looked */
  problem: LogPathProblem | null;
  /** what the service said about why, masked */
  said: string | null;
}

type Found = SlotResult<'logs.search@1'>;

export const nobodyLooked = (
  outcome: Exclude<LogLookupOutcome, 'found' | 'none'>,
  why: Partial<Pick<Looked, 'problem' | 'said'>> = {},
): Looked => ({ outcome, items: [], truncated: false, problem: null, said: null, ...why });

const isoOf = (at: string | null) => {
  const t = at === null ? NaN : Date.parse(at);
  return Number.isNaN(t) ? null : new Date(t).toISOString();
};

/** What may be given on of an answer: masked, only what was found by words still to be seen. */
function given(r: Found, ask: LogAsk, fields: readonly string[]): Looked {
  const hits = r.items.flatMap((x) => {
    const text = maskedHit(x.text, ask.query, fields);
    return text === null ? [] : [{ at: isoOf(x.at), text: cutLog(text, ask.query) }];
  });
  const items = hits.slice(0, ask.limit);
  return {
    outcome: items.length ? 'found' : 'none',
    items,
    truncated: r.truncated || hits.length > items.length,
    problem: null,
    said: null,
  };
}

/** One call to an executor's computer: what it answered, or that nobody answered. */
async function askRunner(
  runnerId: string,
  method: '/check' | '/search',
  body: RunnerLogPlace | RunnerLogSearch,
  signal?: AbortSignal,
): Promise<{ ok: unknown } | { failed: 'offline' | 'timeout' | 'failed' }> {
  const late = AbortSignal.timeout(WAIT_MS);
  let a;
  try {
    a = await relayCall(
      runnerId,
      {
        moduleId: KERNEL_LOGS,
        path: method,
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: Buffer.from(JSON.stringify(body)),
      },
      signal ? AbortSignal.any([signal, late]) : late,
    );
  } catch {
    signal?.throwIfAborted();
    return { failed: late.aborted ? 'timeout' : 'offline' };
  }
  if (a.status === 502 || a.status === 503) return { failed: 'offline' };
  if (a.status === 504) return { failed: 'timeout' };
  if (a.status !== 200) return { failed: 'failed' };
  try {
    return { ok: JSON.parse(a.body.toString('utf8')) };
  } catch {
    return { failed: 'failed' };
  }
}

const problemOf = (x: unknown): LogPathProblem | undefined =>
  LOG_PATH_PROBLEMS.find((p) => p === (x as { problem?: unknown } | null)?.problem);

/** Files on an executor's computer; `online`: whether its executor is connected as far as is known. */
export async function searchFiles(
  runner: { id: string; online: boolean },
  place: RunnerLogPlace,
  ask: LogAsk,
  signal?: AbortSignal,
): Promise<Looked> {
  if (!runner.online) return nobodyLooked('offline');
  const a = await askRunner(runner.id, '/search', { ...place, ...ask }, signal);
  if ('failed' in a) return nobodyLooked(a.failed);
  const problem = problemOf(a.ok);
  if (problem)
    return nobodyLooked(problem === 'path_not_allowed' ? 'not_allowed' : 'failed', { problem });
  if (!Value.Check(SLOT_SCHEMAS[SEARCH][1], a.ok)) return nobodyLooked('failed');
  return given(a.ok, ask, place.mask_fields);
}

/** What is at the locations now. */
export async function checkFiles(runnerId: string, place: RunnerLogPlace): Promise<RunnerLogCheck> {
  const a = await askRunner(runnerId, '/check', place);
  if ('failed' in a || !Value.Check(RunnerLogCheck, a.ok))
    throw new ApiFailure(409, 'log_source.runner_offline');
  const last = a.ok.last && {
    at: isoOf(a.ok.last.at),
    text: cutLog(maskLog(a.ok.last.text, place.mask_fields)),
  };
  return { ...a.ok, last };
}

/** The service a log is in, ready to be called. */
export const logServiceOf = (tx: Tx, masterKey: Buffer, ws: string, moduleId: string) =>
  serviceOf(tx, masterKey, ws, moduleId, LOG_SLOTS, SEARCH);

const callService = (
  svc: FilledService<LogSlot>,
  source: string,
  ask: LogAsk,
  signal?: AbortSignal,
) =>
  callSlot<Found, LogSlot>(
    svc,
    SEARCH,
    { source, ...ask },
    { timeoutMs: WAIT_MS, maxChars: ANSWER_CHARS, signal },
  );

/** A service's own logs. */
export async function searchService(
  svc: FilledService<LogSlot>,
  source: string,
  ask: LogAsk,
  fields: readonly string[],
  signal?: AbortSignal,
): Promise<Looked> {
  try {
    return given(await callService(svc, source, ask, signal), ask, fields);
  } catch (e) {
    signal?.throwIfAborted();
    if (!(e instanceof ApiFailure)) throw e;
    const { error, error_kind: kind } = (e.data ?? {}) as { error?: string; error_kind?: string };
    return nobodyLooked(
      kind === 'unreachable' ? 'offline' : kind === 'timeout' ? 'timeout' : 'failed',
      { said: error ? maskLog(error, fields).slice(0, REASON_CHARS) : null },
    );
  }
}

/**
 * Whether a service has a log of that name, and its last record. The slot has no way to ask for just that:
 * a colon is looked for, which nearly every record has; that none is found still says it can be read.
 */
export async function checkService(
  svc: FilledService<LogSlot>,
  source: string,
  fields: readonly string[],
): Promise<LogEntry | null> {
  const r = await callService(svc, source, { query: ':', from: null, to: null, limit: 1 });
  const x = r.items[0];
  return x ? { at: isoOf(x.at), text: cutLog(maskLog(x.text, fields)) } : null;
}
