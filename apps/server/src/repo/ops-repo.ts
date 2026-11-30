// SQL behind the operations metrics (docs/06 §13.5). Runs in a workspace transaction, so RLS keeps
// every number to that workspace; aggregates are computed on read, nothing is stored twice.
import { sql } from 'drizzle-orm';
import type { Tx } from '../db/client.ts';

const list = (xs: string[]) =>
  sql.join(
    xs.map((x) => sql`${x}`),
    sql`, `,
  );
const num = (v: unknown): number | null => (v === null || v === undefined ? null : Number(v));

/** Executor steps waiting for a runner: how many, and how long the oldest has waited (seconds). */
export async function queueStats(tx: Tx, kinds: string[]) {
  const r = await tx.execute<{ n: number; oldest: string | null; seq_no: number | null }>(sql`
    with waiting as (
      select run_after, payload from work_items
       where status = 'queued' and run_after <= now() and kind in (${list(kinds)})
    )
    select (select count(*)::int from waiting) as n,
           (select extract(epoch from now() - min(run_after)) from waiting) as oldest,
           (select t.seq_no from waiting w
              join flow_instances f on f.id = (w.payload->>'flow_instance_id')::uuid
              join tickets t on t.id = f.ticket_id
             where w.run_after = (select min(run_after) from waiting) limit 1) as seq_no`);
  const x = r.rows[0]!;
  return { length: x.n, oldestWait: num(x.oldest) ?? 0, oldestTicket: x.seq_no };
}

/**
 * Last 24 hours: average time of a round's execution nodes (first start to last finish), machine
 * checks that failed, host replays that passed; each with how many samples it is based on.
 */
export async function roundStats(tx: Tx, botKinds: string[]) {
  const r = await tx.execute<{
    rounds: number;
    avg_seconds: string | null;
    checks: number;
    checks_failed: number;
    replays: number;
    replays_passed: number;
  }>(sql`
    with spans as (
      select max(n.finished_at) - min(n.started_at) as d
        from node_runs n
        join rounds r on r.flow_instance_id = n.flow_instance_id
       where n.node_kind in (${list(botKinds)}) and n.started_at is not null
         -- a round a person took over spends its time with that person
         and r.executor_type = 'bot'
       group by r.id
      having max(n.finished_at) > now() - interval '24 hours'
         and count(*) filter (where n.status in ('pending', 'running')) = 0
    ),
    checks as (
      select status from node_runs
       where node_kind = 'deterministic_verify' and status in ('done', 'failed')
         and finished_at > now() - interval '24 hours'
    ),
    replays as (select passed from verify_runs where created_at > now() - interval '24 hours')
    select (select count(*)::int from spans) as rounds,
           (select extract(epoch from avg(d)) from spans) as avg_seconds,
           (select count(*)::int from checks) as checks,
           (select count(*)::int from checks where status = 'failed') as checks_failed,
           (select count(*)::int from replays) as replays,
           (select count(*)::int from replays where passed) as replays_passed`);
  const x = r.rows[0]!;
  return {
    rounds: x.rounds,
    avgRoundSeconds: num(x.avg_seconds),
    checks: x.checks,
    checksFailed: x.checks_failed,
    replays: x.replays,
    replaysPassed: x.replays_passed,
  };
}

/**
 * Connectors that collect (an active trigger): the one furthest past its own quiet threshold
 * (stale_after_sec of its triggers). Age counts from the last successful run, or from when the
 * connector was set up if it never succeeded.
 */
export async function collectStats(tx: Tx) {
  const r = await tx.execute<{ age: string; stale_after: number; name: string }>(sql`
    select age, stale_after, name from (
      select c.name, extract(epoch from now() - coalesce(
               (select max(cr.finished_at) from collect_runs cr where cr.connector_id = c.id and cr.ok),
               c.created_at)) as age,
             min(t.stale_after_sec)::int as stale_after
        from connectors c
        join triggers t on t.connector_id = c.id and t.deleted_at is null
       where c.deleted_at is null and c.status = 'enabled'
       group by c.id, c.name) x
     order by age / stale_after desc
     limit 1`);
  const x = r.rows[0];
  return x ? { age: Number(x.age), staleAfter: x.stale_after, name: x.name } : null;
}

/** How long the oldest committed change has waited for its stream number (seconds). */
export async function streamLag(tx: Tx) {
  const r = await tx.execute<{ lag: string | null }>(sql`
    select extract(epoch from now() - min(created_at)) as lag
      from change_stream where stream_seq is null`);
  return num(r.rows[0]!.lag) ?? 0;
}
