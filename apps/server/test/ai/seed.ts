// AI 会话测试共用：准备一个会话、认领它，以及「外部世界」的两张账（test_effects、test_commits）。
import { queueOf, type AiSessionKind } from '@cloudcraft/core-protocol';
import pg from 'pg';
import { withWorkspaceTx, type Db } from '../../src/db/client.ts';
import { aiAgentProfiles, aiDurableSessions, aiSessions } from '../../src/db/schema/index.ts';
import { claimAiSession, type AiSessionLease } from '../../src/ai/sessions.ts';
import type { Space } from '../fixtures.ts';

export interface AiSession {
  sessionId: string;
  durableSessionId: string;
}

export async function newAiSession(
  db: Db,
  s: Space,
  kind: AiSessionKind = 'topic',
): Promise<AiSession> {
  return withWorkspaceTx(db, s, async (tx) => {
    const ws = { workspaceId: s.workspaceId };
    await tx
      .insert(aiAgentProfiles)
      .values({ ...ws, kind: 'personal', userId: s.userId, displayName: 'AI 同事' })
      .onConflictDoNothing();
    const [profile] = await tx.select({ id: aiAgentProfiles.id }).from(aiAgentProfiles);
    const [durable] = await tx
      .insert(aiDurableSessions)
      .values({ ...ws, ownerUserId: s.userId, queue: queueOf(kind) })
      .returning();
    const [session] = await tx
      .insert(aiSessions)
      .values({
        ...ws,
        durableSessionId: durable!.id,
        ownerUserId: s.userId,
        agentProfileId: profile!.id,
        kind,
      })
      .returning();
    return { sessionId: session!.id, durableSessionId: durable!.id };
  });
}

/** 让某个会话到点并认领它；别的会话都没到点时用 */
export async function claimOnly(
  su: pg.Client,
  db: Db,
  s: AiSession,
  o = {
    owner: 'test',
    workerVersion: 0,
    leaseMs: 60_000,
    stopAnswerMs: 60_000,
    queue: 'talk' as const,
  },
): Promise<AiSessionLease> {
  await su.query(
    'update ai_durable_sessions set wake_at = now(), lease_expires_at = null where id = $1',
    [s.durableSessionId],
  );
  const lease = await claimAiSession(db, o);
  if (lease?.durableSessionId !== s.durableSessionId) throw new Error('claimed another session');
  return lease;
}

/**
 * 外部世界：出口真正执行过的副作用，故意不加唯一约束，重复执行会留下两行；以及每次记录提交是哪个连接、凭哪个
 * 令牌写的（触发器记，工作进程自己不知道）。
 */
export async function outsideWorld(su: pg.Client | pg.Pool) {
  await su.query(`
    create table test_effects (id bigserial primary key, session_id uuid not null,
      call_key text not null, tool text not null, worker text not null);
    create table test_commits (id bigserial primary key, durable_session_id uuid not null,
      token bigint not null, worker text not null);
    create function test_note_commit() returns trigger language plpgsql security definer as $$
    begin
      insert into test_commits (durable_session_id, token, worker)
      values (new.id, new.lease_token, current_setting('application_name'));
      return null;
    end $$;
    create trigger test_commits after update of next_seq on ai_durable_sessions
      for each row execute function test_note_commit();
    grant select, insert on test_effects to cc_app;
    grant usage on all sequences in schema public to cc_app;`);
}
