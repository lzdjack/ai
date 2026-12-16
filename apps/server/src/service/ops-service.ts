// Operations baseline (docs/06 §13.5): health numbers of a workspace with alert thresholds from the
// config, the cc-sys watch that tells workspace admins when one goes past its threshold.
import fs from 'node:fs';
import os from 'node:os';
import type { OpsMetric, OpsMetrics } from '@cloudcraft/core-protocol';
import { grants } from '@cloudcraft/core-protocol';
import { withLeaseTx, type ActorCtx, type Db, type Lease, type Tx } from '../db/client.ts';
import { BOT_NODE_KINDS, BOT_STEP, RELEASE_STEP } from '../orchestrator/flow.ts';
import { claimWork, completeWork, enqueueWork } from '../orchestrator/queue.ts';
import { collectStats, queueStats, roundStats, streamLag } from '../repo/ops-repo.ts';
import { ApiFailure } from './errors.ts';
import { tr } from './i18n.ts';
import { inWorkspace, membersWith, permissionsOf } from './iam-service.ts';
import { notify } from './notify-service.ts';
import { ticketNo } from './ticket-service.ts';

/** Who sees the numbers and gets the alerts. */
const MANAGE = 'core:workspace:manage';

export const OPS_WATCH = 'ops_watch';

export interface OpsSettings {
  /** where the data lives (its disk is watched) */
  dataDir: string;
  watchMinutes: number;
  queueMax: number;
  queueWaitMaxSeconds: number;
  roundMaxSeconds: number;
  checkFailureMax: number;
  replayPassMin: number;
  /** a rate is judged only on at least this many samples */
  minSamples: number;
  streamLagMaxSeconds: number;
  diskFreeMin: number;
  memoryFreeMin: number;
}

export const OPS_DEFAULTS: Omit<OpsSettings, 'dataDir'> = {
  watchMinutes: 5,
  queueMax: 20,
  queueWaitMaxSeconds: 600,
  roundMaxSeconds: 1800,
  checkFailureMax: 0.5,
  replayPassMin: 0.5,
  minSamples: 5,
  streamLagMaxSeconds: 30,
  diskFreeMin: 0.1,
  memoryFreeMin: 0.02,
};

async function need(tx: Tx, userId: string) {
  if (!grants(await permissionsOf(tx, userId), MANAGE))
    throw new ApiFailure(403, 'auth.forbidden', { permission: MANAGE });
}

/** what else a number carries; most carry nothing */
type About = Partial<Pick<OpsMetric, 'subject' | 'samples'>>;
const NOTHING = { subject: null, samples: null };
const above = (
  key: OpsMetric['key'],
  value: number | null,
  unit: OpsMetric['unit'],
  max: number,
  about: About = {},
): OpsMetric => ({
  key,
  value,
  unit,
  threshold: max,
  over: value !== null && value > max,
  ...NOTHING,
  ...about,
});
const below = (
  key: OpsMetric['key'],
  value: number | null,
  unit: OpsMetric['unit'],
  min: number,
  about: About = {},
): OpsMetric => ({
  key,
  value,
  unit,
  threshold: min,
  over: value !== null && value < min,
  ...NOTHING,
  ...about,
});

function hostFree(dir: string) {
  let disk: number | null = null;
  try {
    const st = fs.statfsSync(dir);
    disk = st.blocks > 0 ? st.bavail / st.blocks : null;
  } catch {
    // the data directory is not there (tests): nothing to measure
  }
  return { disk, memory: os.freemem() / os.totalmem() };
}

/** The numbers of the workspace the transaction is in, each against its threshold. */
export async function measure(tx: Tx, s: OpsSettings): Promise<OpsMetric[]> {
  const q = await queueStats(tx, [BOT_STEP, RELEASE_STEP]);
  // a round's time runs through its executor steps and the AI step's task
  const r = await roundStats(tx, [...BOT_NODE_KINDS, 'ai_agent']);
  const c = await collectStats(tx);
  const lag = await streamLag(tx);
  const host = hostFree(s.dataDir);
  const rate = (part: number, all: number) => (all >= s.minSamples ? part / all : null);
  return [
    above('queue_length', q.length, 'count', s.queueMax),
    above('queue_oldest_wait', q.oldestWait, 'seconds', s.queueWaitMaxSeconds, {
      subject: q.oldestTicket === null ? null : ticketNo(q.oldestTicket),
    }),
    above('round_duration', r.avgRoundSeconds, 'seconds', s.roundMaxSeconds, {
      samples: r.rounds,
    }),
    above('check_failure_rate', rate(r.checksFailed, r.checks), 'ratio', s.checkFailureMax, {
      samples: r.checks,
    }),
    below('replay_pass_rate', rate(r.replaysPassed, r.replays), 'ratio', s.replayPassMin, {
      samples: r.replays,
    }),
    c
      ? above('collect_age', c.age, 'seconds', c.staleAfter, { subject: c.name })
      : {
          key: 'collect_age',
          value: null,
          unit: 'seconds',
          threshold: null,
          over: false,
          ...NOTHING,
        },
    above('stream_lag', lag, 'seconds', s.streamLagMaxSeconds),
    below('disk_free', host.disk, 'ratio', s.diskFreeMin),
    below('memory_free', host.memory, 'ratio', s.memoryFreeMin),
  ];
}

export function opsMetrics(
  db: Db,
  s: OpsSettings,
  userId: string,
  ws: string,
): Promise<OpsMetrics> {
  return inWorkspace(db, userId, ws, async (tx) => {
    await need(tx, userId);
    return { items: await measure(tx, s), measured_at: new Date().toISOString() };
  });
}

// ---------- the watch (cc-sys) ----------

/** One watch item per workspace that has none queued (sys_ensure_workspace_item, a definer function). */
export async function ensureOpsWatch(db: Db) {
  await db.pool.query('select sys_ensure_workspace_item($1)', [OPS_WATCH]);
}

/**
 * Measures each due workspace, tells its admins about every metric past its threshold (at most once
 * an hour per metric: the dedupe key carries the hour) and queues the next look.
 */
export async function runOpsWatch(db: Db, s: OpsSettings, owner: string) {
  const leases = await claimWork(db, { kinds: [OPS_WATCH], limit: 20, owner, leaseSeconds: 60 });
  for (const lease of leases) await watchOne(db, s, lease);
}

async function watchOne(db: Db, s: OpsSettings, lease: Lease) {
  await withLeaseTx(db, lease, async (tx, ctx) => {
    const over = (await measure(tx, s)).filter((m) => m.over);
    if (over.length) await alert(tx, ctx, over);
    await completeWork(tx, lease, 'done');
    await enqueueWork(tx, ctx, {
      kind: OPS_WATCH,
      singletonKey: OPS_WATCH,
      runAfter: new Date(Date.now() + s.watchMinutes * 60_000),
    });
  });
}

const shown = (m: OpsMetric) => {
  if (m.value === null) return '';
  if (m.unit === 'ratio') return `${Math.round(m.value * 100)}%`;
  if (m.unit === 'seconds')
    return tr('ops.unit.minutes', { n: Math.max(1, Math.round(m.value / 60)) });
  return String(Math.round(m.value));
};

async function alert(tx: Tx, ctx: ActorCtx, over: OpsMetric[]) {
  const hour = new Date().toISOString().slice(0, 13);
  const admins = await membersWith(tx, MANAGE);
  for (const m of over)
    for (const u of admins)
      await notify(tx, ctx, u, {
        eventType: 'ops.alert',
        dedupeKey: `ops:${m.key}:${hour}`,
        title: tr(`ops.alert.${m.key}`),
        body: tr('ops.alert.body', {
          value: shown(m),
          threshold: shown({ ...m, value: m.threshold }),
        }),
      });
}
