// 电脑（06 §16.3 ai_environments，AC5-1）。读写都在调用方的事务里：成员的请求以成员身份进空间，执行器以
// app_enter_computer 进它那台电脑的空间和主人。
import { and, eq, isNull, ne, sql } from 'drizzle-orm';
import type { ComputerIsolation, ComputerState } from '@cloudcraft/core-protocol';
import type { Tx } from '../db/client.ts';
import { aiEnvironments, aiSessions, aiTasks, workspaces } from '../db/schema/index.ts';
import { HEARTBEAT_FRESH } from './runner-repo.ts';

export type ComputerRow = typeof aiEnvironments.$inferSelect;

/** 成员自己的电脑在空间里的键：一人一台 */
export const deviceKey = (userId: string) => `device:${userId}`;

export async function computerByKey(tx: Tx, envKey: string): Promise<ComputerRow | null> {
  const [row] = await tx
    .select()
    .from(aiEnvironments)
    .where(and(eq(aiEnvironments.envKey, envKey), isNull(aiEnvironments.deletedAt)))
    .limit(1);
  return row ?? null;
}

/** 本人看得到的电脑，移除了的不算 */
export async function myComputers(tx: Tx, userId: string): Promise<ComputerRow[]> {
  return tx
    .select()
    .from(aiEnvironments)
    .where(
      and(
        eq(aiEnvironments.ownerUserId, userId),
        ne(aiEnvironments.state, 'removed'),
        isNull(aiEnvironments.deletedAt),
      ),
    )
    .orderBy(aiEnvironments.createdAt);
}

/** 登记（或换一把设备钥匙重新登记）成员自己的电脑；登记完是离线的，执行器连上来才在线 */
export async function enrollDevice(
  tx: Tx,
  o: { workspaceId: string; userId: string; fpr: string; isolation: ComputerIsolation },
): Promise<string> {
  const r = await tx.execute<{ id: string }>(sql`
    insert into ai_environments (workspace_id, env_key, owner_user_id, kind, provider, isolation_level,
      state, device_key_fpr)
    values (${o.workspaceId}, ${deviceKey(o.userId)}, ${o.userId}, 'device', 'local-host',
      ${o.isolation}, 'offline', ${o.fpr})
    on conflict (workspace_id, env_key) do update
    set device_key_fpr = excluded.device_key_fpr, isolation_level = excluded.isolation_level,
        state = 'offline', executor_version = null, deleted_at = null, updated_at = now(),
        rev = ai_environments.rev + 1
    returning id`);
  return r.rows[0]!.id;
}

/**
 * 执行器连上、断开时：在不在线、它说自己是哪个版本、能隔离到什么程度（服务端电脑的隔离程度由环境控制器定，不按
 * 执行器说的改）。断开只把在线的记成离线：环境控制器让它休眠、删掉时已经记过了
 */
export async function setComputerState(
  tx: Tx,
  envId: string,
  o: { state: ComputerState; executorVersion?: string; isolation?: ComputerIsolation },
): Promise<void> {
  await tx
    .update(aiEnvironments)
    .set({
      state: o.state,
      ...(o.executorVersion ? { executorVersion: o.executorVersion } : {}),
      ...(o.isolation
        ? {
            isolationLevel: sql`case when ${aiEnvironments.provider} = 'local-host' then ${o.isolation} else ${aiEnvironments.isolationLevel} end`,
          }
        : {}),
      lastActiveAt: new Date(),
      updatedAt: new Date(),
    })
    .where(
      and(
        eq(aiEnvironments.id, envId),
        o.state === 'offline'
          ? eq(aiEnvironments.state, 'online')
          : ne(aiEnvironments.state, 'removed'),
      ),
    );
}

export async function computerById(tx: Tx, envId: string): Promise<ComputerRow | null> {
  const [row] = await tx
    .select()
    .from(aiEnvironments)
    .where(and(eq(aiEnvironments.id, envId), isNull(aiEnvironments.deletedAt)))
    .limit(1);
  return row ?? null;
}

/** 服务端电脑的执行器拿登记码登记：记下这次开机的钥匙（环境控制器起它时清空过，所以一串码只用一次） */
export async function enrollServerComputer(tx: Tx, envId: string, fpr: string): Promise<boolean> {
  const rows = await tx
    .update(aiEnvironments)
    .set({ deviceKeyFpr: fpr, updatedAt: new Date() })
    .where(
      and(
        eq(aiEnvironments.id, envId),
        ne(aiEnvironments.provider, 'local-host'),
        eq(aiEnvironments.state, 'starting'),
        isNull(aiEnvironments.deviceKeyFpr),
      ),
    )
    .returning({ id: aiEnvironments.id });
  return rows.length > 0;
}

/** 一台受管电脑（没有就建一行、休眠着）；回收过或从未起过的在切换提供方时更新到新提供方 */
export async function serverComputer(
  tx: Tx,
  o: {
    workspaceId: string;
    envKey: string;
    ownerUserId: string;
    kind: string;
    provider: string;
    isolation: ComputerIsolation;
  },
): Promise<ComputerRow> {
  await tx.execute(sql`
    insert into ai_environments (workspace_id, env_key, owner_user_id, kind, provider, isolation_level,
      state, last_active_at)
    values (${o.workspaceId}, ${o.envKey}, ${o.ownerUserId}, ${o.kind}, ${o.provider}, ${o.isolation},
      'suspended', now())
    on conflict (workspace_id, env_key) do update
    set provider = excluded.provider,
        isolation_level = excluded.isolation_level,
        provider_ref = null,
        runner_id = null,
        state = 'suspended',
        updated_at = now(),
        rev = ai_environments.rev + 1
    where ai_environments.provider_ref is null
      and ai_environments.state in ('removed', 'suspended')
      and (ai_environments.provider <> excluded.provider or ai_environments.state = 'removed')`);
  return (await computerByKey(tx, o.envKey))!;
}

/**
 * 本空间有没有能开 AI 同事电脑的团队执行器（AC8c）：scope=team、角色带 computer、机器有可用 Docker 运行时。
 * 优先返回在线且未排空的；全离线时也返回一台，好让上层知道「有团队执行器只是离线了」。
 */
export async function teamComputerRunner(tx: Tx): Promise<{
  id: string;
  online: boolean;
  isolation: ComputerIsolation;
} | null> {
  const r = await tx.execute<{ id: string; online: boolean; isolation: ComputerIsolation }>(sql`
    select r.id,
           coalesce(r.status = 'online' and not r.drain_mode and ${HEARTBEAT_FRESH}, false) as online,
           r.host->'computers'->>'isolation' as isolation
    from runners r
    where r.deleted_at is null
      and r.status <> 'revoked'
      and r.scope = 'team'
      and 'computer' = any(r.runner_roles)
      and r.host->'computers'->>'isolation' is not null
    order by 2 desc, r.priority desc, r.created_at asc
    limit 1`);
  return r.rows[0] ?? null;
}

/** 某台绑定的团队执行器现在能不能开电脑（在线、未排空、未解绑、仍带着 computer 角色且有可用运行时） */
export async function runnerCanHostComputers(tx: Tx, runnerId: string): Promise<boolean> {
  const r = await tx.execute<{ ok: boolean }>(sql`
    select exists (
      select 1 from runners r
      where r.id = ${runnerId}::uuid
        and r.deleted_at is null
        and r.status = 'online'
        and ${HEARTBEAT_FRESH}
        and not r.drain_mode
        and r.scope = 'team'
        and 'computer' = any(r.runner_roles)
        and r.host->'computers'->>'isolation' is not null
    ) as ok`);
  return r.rows[0]?.ok === true;
}

/** 这个会话上一次真正成功用过的电脑（AC8c：中途换了电脑时给模型带一句提示，不搬文件） */
export async function lastSessionComputer(
  tx: Tx,
  sessionId: string,
  excludeCallKey: string,
): Promise<string | null> {
  const r = await tx.execute<{ env_id: string }>(sql`
    select env_id from ai_outlet_claims
    where session_id = ${sessionId}::uuid
      and env_id is not null
      and status = 'succeeded'
      and call_key <> ${excludeCallKey}
    order by claimed_at desc
    limit 1`);
  return r.rows[0]?.env_id ?? null;
}

/**
 * 会话要用这台服务端电脑：占着它到 `until`（会话一行，用一次续一次），记一次「用过」；休眠着、回收了的排上队。
 * 返回现在的状态
 */
export async function wantComputer(
  tx: Tx,
  o: { workspaceId: string; envId: string; sessionId: string; until: Date },
): Promise<ComputerState> {
  await tx.execute(sql`
    insert into ai_env_leases (workspace_id, env_id, holder_kind, holder_id, expires_at)
    values (${o.workspaceId}, ${o.envId}, 'session', ${o.sessionId}, ${o.until})
    on conflict (workspace_id, env_id, holder_kind, holder_id) do update
    set expires_at = greatest(ai_env_leases.expires_at, excluded.expires_at), updated_at = now()`);
  const r = await tx.execute<{ state: ComputerState }>(sql`
    update ai_environments set
      state = case when state in ('suspended', 'removed') then 'queued' else state end,
      queued_at = case when state in ('suspended', 'removed') then now() else queued_at end,
      last_active_at = now(),
      -- only a change of state counts: the controller reads it as how long since it was started
      updated_at = case when state in ('suspended', 'removed') then now() else updated_at end
    where id = ${o.envId} and provider <> 'local-host'
    returning state`);
  return r.rows[0]!.state;
}

/** 会话是哪种、是哪个任务的（任务会话用任务的工作区） */
export async function sessionTask(
  tx: Tx,
  sessionId: string,
): Promise<{ kind: string; taskId: string | null; taskEnvId: string | null }> {
  const [s] = await tx
    .select({ kind: aiSessions.kind })
    .from(aiSessions)
    .where(eq(aiSessions.id, sessionId))
    .limit(1);
  const [t] = await tx
    .select({ id: aiTasks.id, envId: aiTasks.envId })
    .from(aiTasks)
    .where(and(eq(aiTasks.sessionId, sessionId), isNull(aiTasks.deletedAt)))
    .orderBy(aiTasks.createdAt)
    .limit(1);
  return { kind: s?.kind ?? '', taskId: t?.id ?? null, taskEnvId: t?.envId ?? null };
}

/** 任务的仓库里成员选的本机代码目录（AC6-7f）：在哪；没有就是空的 */
export async function taskFolders(tx: Tx, taskId: string): Promise<string[]> {
  const r = await tx.execute<{ local_path: string }>(sql`
    select r.local_path from ai_tasks t
    join repos r on r.id = any(t.repos) and r.workspace_id = t.workspace_id
    where t.id = ${taskId} and r.source_type = 'local' and r.local_path is not null
      and r.deleted_at is null
    order by r.local_path`);
  return r.rows.map((x) => x.local_path);
}

export async function setTaskComputer(tx: Tx, taskId: string, envId: string): Promise<void> {
  await tx.update(aiTasks).set({ envId, updatedAt: new Date() }).where(eq(aiTasks.id, taskId));
}

/** 移除：钥匙作废，执行器再也认不出；行留着，回收和审计还要用 */
export async function removeComputer(tx: Tx, envId: string, userId: string): Promise<boolean> {
  const rows = await tx
    .update(aiEnvironments)
    .set({ state: 'removed', deviceKeyFpr: null, updatedAt: new Date() })
    .where(
      and(
        eq(aiEnvironments.id, envId),
        eq(aiEnvironments.ownerUserId, userId),
        ne(aiEnvironments.state, 'removed'),
        isNull(aiEnvironments.deletedAt),
      ),
    )
    .returning({ id: aiEnvironments.id });
  return rows.length > 0;
}

/** 有人接手（AC5-4）：接手的人一行，到 `until`；前一次早到点了的，从现在重新算起 */
export async function takeOver(
  tx: Tx,
  o: { workspaceId: string; envId: string; userId: string; until: Date },
): Promise<void> {
  await tx.execute(sql`
    insert into ai_env_leases (workspace_id, env_id, holder_kind, holder_id, expires_at)
    values (${o.workspaceId}, ${o.envId}, 'human_takeover', ${o.userId}, ${o.until})
    on conflict (workspace_id, env_id, holder_kind, holder_id) do update
    set created_at = case when ai_env_leases.expires_at <= now() then now()
                          else ai_env_leases.created_at end,
        expires_at = excluded.expires_at, updated_at = now()`);
}

/** 交还：接手到此为止 */
export async function handBack(tx: Tx, envId: string, userId: string): Promise<boolean> {
  const r = await tx.execute<{ env_id: string }>(sql`
    update ai_env_leases set expires_at = now(), updated_at = now()
    where env_id = ${envId} and holder_kind = 'human_takeover' and holder_id = ${userId}
      and expires_at > now() and deleted_at is null
    returning env_id`);
  return r.rows.length > 0;
}

/** 这台电脑现在被谁接手着；没人是 null */
export async function takeoverOf(
  tx: Tx,
  envId: string,
): Promise<{ userId: string; since: Date } | null> {
  const r = await tx.execute<{ holder_id: string; created_at: string | Date }>(sql`
    select holder_id, created_at from ai_env_leases
    where env_id = ${envId} and holder_kind = 'human_takeover' and expires_at > now()
      and deleted_at is null
    order by created_at limit 1`);
  const row = r.rows[0];
  return row ? { userId: row.holder_id, since: new Date(row.created_at) } : null;
}

/** 空间的短名：托管时只给内部试点的空间开服务端电脑，按短名对（CC_COMPUTER_PILOT_WORKSPACES） */
export async function workspaceSlug(tx: Tx, ws: string): Promise<string> {
  const [r] = await tx
    .select({ slug: workspaces.slug })
    .from(workspaces)
    .where(eq(workspaces.id, ws));
  return r?.slug ?? '';
}
