// SQL for the server logs of a project and what was looked for in them (docs/06 §16.23.1).
import type { LogLookupOutcome } from '@cloudcraft/core-protocol';
import { and, asc, eq, isNull, sql, type SQL } from 'drizzle-orm';
import type { ActorCtx, Db, Tx } from '../db/client.ts';
import { environments, logLookups, logSources, runners } from '../db/schema/index.ts';

export type LogSource = typeof logSources.$inferSelect;
export type LogLookupRow = typeof logLookups.$inferSelect;

export function purgeLogLookups(db: Db, days: number) {
  return db.orm.execute(sql`select sys_purge_log_lookups(${days})`);
}

export interface LogSourceIn {
  s: LogSource;
  environmentName: string;
  envTier: string;
  /** the executor its files are on; null for a service, or an executor that is gone */
  runner: { name: string; online: boolean } | null;
}

/** The logs of a project, those of a deleted environment left out (第 1 条). */
export async function logSourcesOf(tx: Tx, projectId: string, where?: SQL): Promise<LogSourceIn[]> {
  const rows = await tx
    .select({
      s: logSources,
      environmentName: environments.name,
      envTier: environments.envTier,
      runnerName: runners.name,
      online: sql<boolean>`coalesce(${runners.status} = 'online'
        and ${runners.lastHeartbeatAt} > now() - interval '1 minute', false)`,
    })
    .from(logSources)
    .innerJoin(
      environments,
      and(eq(environments.id, logSources.environmentId), isNull(environments.deletedAt)),
    )
    .leftJoin(runners, and(eq(runners.id, logSources.runnerId), isNull(runners.deletedAt)))
    .where(and(eq(logSources.projectId, projectId), isNull(logSources.deletedAt), where))
    .orderBy(asc(environments.sortOrder), asc(logSources.createdAt), asc(logSources.id));
  return rows.map(({ runnerName, online, ...r }) => ({
    ...r,
    runner: runnerName === null ? null : { name: runnerName, online },
  }));
}

export interface LogRunnerRow {
  id: string;
  name: string;
  online: boolean;
  log_roots: string[] | null;
  log_command: string | null;
}

/**
 * Whose computer's files may be chosen (第 7 条): an executor that does the Bot's work, the team's, and in
 * a personal space the caller's own.
 */
export async function logRunners(tx: Tx, userId: string, personal: boolean) {
  const r = await tx.execute<LogRunnerRow & Record<string, unknown>>(sql`
    select r.id, r.name, r.host->'log_roots' as log_roots, r.host->>'log_command' as log_command,
           coalesce(r.status = 'online' and r.last_heartbeat_at > now() - interval '1 minute', false) as online
      from runners r
     where r.deleted_at is null and r.status = 'online'
       and (r.scope = 'team' or (${personal} and r.scope = 'personal' and r.owner_user_id = ${userId}::uuid))
       and exists (select 1 from runner_keys k
                    where k.runner_id = r.id and k.key_role = 'bot_exec' and k.status = 'active')
     order by online desc, r.created_at desc`);
  return r.rows;
}

/** The last time the AI looked in each log. */
export async function lastLookups(tx: Tx, projectId: string) {
  const r = await tx.execute<{
    log_source_id: string;
    created_at: string;
    outcome: LogLookupOutcome;
    found: number;
  }>(sql`
    select s.id as log_source_id, l.created_at, l.outcome, l.found
      from log_sources s
      cross join lateral (select created_at, outcome, found from log_lookups
                           where log_source_id = s.id order by created_at desc limit 1) l
     where s.project_id = ${projectId}::uuid and s.deleted_at is null`);
  return new Map(r.rows.map((x) => [x.log_source_id, x]));
}

export const recentLookups = (tx: Tx, projectId: string) =>
  tx.$count(
    logLookups,
    and(
      eq(logLookups.projectId, projectId),
      sql`${logLookups.createdAt} > now() - interval '30 days'`,
    ),
  );

export interface LookupIn {
  l: LogLookupRow;
  /** to the microsecond, as the page after it is asked for */
  at: string;
  seqNo: number | null;
  externalKey: string | null;
  envTier: string | null;
  runnerName: string | null;
  moduleId: string | null;
}

const LOOKUP = (where: SQL, limit: number) => sql`
  select l.id, l.created_at::text as at, t.seq_no, t.external_key, e.env_tier, r.name as runner_name, s.module_id
    from log_lookups l
    join tickets t on t.id = l.ticket_id
    join log_sources s on s.id = l.log_source_id
    left join environments e on e.id = s.environment_id
    left join runners r on r.id = s.runner_id
   where ${where}
   order by l.created_at desc, l.id desc
   limit ${limit}`;

/** What was looked for, newest first; `after`: the last one already read. */
export async function lookupsWhere(
  tx: Tx,
  where: { projectId: string } | { ticketId: string } | { ids: string[] },
  limit: number,
  after: { at: string; id: string } | null,
): Promise<LookupIn[]> {
  if ('ids' in where && !where.ids.length) return [];
  const of =
    'projectId' in where
      ? sql`l.project_id = ${where.projectId}::uuid`
      : 'ticketId' in where
        ? sql`l.ticket_id = ${where.ticketId}::uuid`
        : sql`l.id = any(${sql.param(where.ids)}::uuid[])`;
  const r = await tx.execute<{
    id: string;
    at: string;
    seq_no: number | null;
    external_key: string | null;
    env_tier: string | null;
    runner_name: string | null;
    module_id: string | null;
  }>(
    LOOKUP(
      after
        ? sql`${of} and (l.created_at, l.id) < (${after.at}::timestamptz, ${after.id}::uuid)`
        : of,
      limit,
    ),
  );
  if (!r.rows.length) return [];
  const rows = await tx
    .select()
    .from(logLookups)
    .where(sql`${logLookups.id} = any(${sql.param(r.rows.map((x) => x.id))}::uuid[])`);
  const byId = new Map(rows.map((x) => [x.id, x]));
  return r.rows.map((x) => ({
    l: byId.get(x.id)!,
    at: x.at,
    seqNo: x.seq_no,
    externalKey: x.external_key,
    envTier: x.env_tier,
    runnerName: x.runner_name,
    moduleId: x.module_id,
  }));
}

/** log_lookups is never changed, so it has no change event either: a plain insert. */
export async function recordLookup(
  tx: Tx,
  ctx: ActorCtx,
  row: Omit<typeof logLookups.$inferInsert, 'workspaceId' | 'id'>,
): Promise<string> {
  const [r] = await tx
    .insert(logLookups)
    .values({ ...row, workspaceId: ctx.workspaceId })
    .returning({ id: logLookups.id });
  return r!.id;
}

/** What the AI was given that time (app_log_lookup_result); null: the conversation is gone. */
export async function lookupResult(tx: Tx, id: string): Promise<string | null> {
  const r = await tx.execute<{ text: string | null }>(
    sql`select app_log_lookup_result(${id}::uuid) as text`,
  );
  return r.rows[0]?.text ?? null;
}

/** Who changed a row last, by name. */
export async function lastChangedBy(tx: Tx, type: string, id: string): Promise<string | null> {
  const r = await tx.execute<{ name: string | null }>(sql`
    select u.display_name as name from events e left join users u on u.id = e.actor_user_id
     where e.entity_type = ${type} and e.entity_id = ${id}::uuid
     order by e.seq desc limit 1`);
  return r.rows[0]?.name ?? null;
}
