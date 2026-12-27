// Operations baseline (docs/06 §13.5): health numbers of a workspace with alert thresholds from the
// config, the cc-sys watch that tells workspace admins when one goes past its threshold.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { OpsMetric, OpsMetrics } from '@cloudcraft/core-protocol';
import { AI_TASK_NODE_KINDS, grants } from '@cloudcraft/core-protocol';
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
  /** where the backups are and how old the last one may get; an unset age is not checked */
  backup?: {
    dir: string;
    maxHours?: number | undefined;
    copyMaxHours?: number | undefined;
    drillMaxDays?: number | undefined;
  };
}

/** The other machine's copy of the newest backup was checked (infra/backup/serve.sh touches it). */
export const COPIED_FILE = '.copied';
/** A restore drill passed (tools/ops/restore-drill.ts writes it). */
export const DRILLED_FILE = '.drilled';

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
  // a round's time runs through its executor steps and the AI steps' tasks
  const r = await roundStats(tx, [...BOT_NODE_KINDS, ...AI_TASK_NODE_KINDS]);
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

// ---------- backups ----------

const HOUR = 3600_000;

const changedAt = (file: string) => fs.statSync(file, { throwIfNoEntry: false })?.mtimeMs ?? null;

function lastBackupAt(dir: string): number | null {
  if (!fs.existsSync(dir)) return null;
  // a name starting with a dot is a half-written backup or one of the marks
  const at = fs
    .readdirSync(dir)
    .filter((d) => !d.startsWith('.'))
    .flatMap((d) => changedAt(path.join(dir, d, 'manifest.json')) ?? []);
  return at.length ? Math.max(...at) : null;
}

interface Overdue {
  key: 'backup_age' | 'backup_copy_age' | 'backup_drill_age';
  /** null: it has never happened */
  hours: number | null;
  max: number;
}

/** What the backups of this deployment are late with (docs/06 §13.5). */
export function overdueBackups(s: OpsSettings, now = Date.now()): Overdue[] {
  const b = s.backup;
  if (!b) return [];
  const late = (key: Overdue['key'], max: number | undefined, at: () => number | null) => {
    if (max === undefined) return [];
    const last = at();
    const hours = last === null ? null : (now - last) / HOUR;
    return hours === null || hours > max ? [{ key, hours, max }] : [];
  };
  const days = b.drillMaxDays;
  return [
    ...late('backup_age', b.maxHours, () => lastBackupAt(b.dir)),
    ...late('backup_copy_age', b.copyMaxHours, () => changedAt(path.join(b.dir, COPIED_FILE))),
    ...late('backup_drill_age', days === undefined ? undefined : days * 24, () =>
      changedAt(path.join(b.dir, DRILLED_FILE)),
    ),
  ];
}

// ---------- the watch (cc-sys) ----------

/** One watch item per workspace that has none queued (sys_ensure_workspace_item, a definer function). */
export async function ensureOpsWatch(db: Db) {
  await db.pool.query('select sys_ensure_workspace_item($1)', [OPS_WATCH]);
}

/**
 * Measures each due workspace, tells its admins about every metric past its threshold (at most once
 * an hour per metric: the dedupe key carries the hour) and about late backups (once a day), and queues
 * the next look.
 */
export async function runOpsWatch(db: Db, s: OpsSettings, owner: string) {
  const leases = await claimWork(db, { kinds: [OPS_WATCH], limit: 20, owner, leaseSeconds: 60 });
  for (const lease of leases) await watchOne(db, s, lease);
}

async function watchOne(db: Db, s: OpsSettings, lease: Lease) {
  await withLeaseTx(db, lease, async (tx, ctx) => {
    const over = (await measure(tx, s)).filter((m) => m.over);
    if (over.length) await alert(tx, ctx, over);
    const late = overdueBackups(s);
    if (late.length) await alertBackups(tx, ctx, late);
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

const span = (hours: number) =>
  hours >= 48
    ? tr('ops.unit.days', { n: Math.floor(hours / 24) })
    : tr('ops.unit.hours', { n: Math.max(1, Math.floor(hours)) });

async function alertBackups(tx: Tx, ctx: ActorCtx, late: Overdue[]) {
  const day = new Date().toISOString().slice(0, 10);
  const admins = await membersWith(tx, MANAGE);
  for (const o of late)
    for (const u of admins)
      await notify(tx, ctx, u, {
        eventType: 'ops.alert',
        dedupeKey: `ops:${o.key}:${day}`,
        title: tr(`ops.alert.${o.key}`),
        body:
          o.hours === null
            ? tr('ops.alert.backup_never', { threshold: span(o.max) })
            : tr('ops.alert.backup_body', { value: span(o.hours), threshold: span(o.max) }),
      });
}
