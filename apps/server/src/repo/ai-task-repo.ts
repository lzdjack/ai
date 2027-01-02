// 任务从会话记录里读的（docs/06 §16.2 D6）：任务单（会话的第一条输入）、电脑写文件时记下的行数、这一轮问过人的，
// 和回合停下时停在哪。
// 以会话主人的身份读：隔离策略只放出他自己的记录。
import {
  AI_TASK_BRIEF_ENTRY,
  AI_TURN_END_ENTRY,
  AI_WORKFLOW_MATERIAL_ENTRY,
  type AiFileChange,
  type AiQuestion,
  type AiTaskBrief,
} from '@cloudcraft/core-protocol';
import { eq, sql, type SQLWrapper } from 'drizzle-orm';
import { ASK_PERSON_TOOL, TASK_STEPS_TOOL } from '../ai/task-brief.ts';
import type { StepNote } from '../ai/task-steps.ts';
import type { Orm, Tx } from '../db/client.ts';
import { aiDurableSessions, aiSessions } from '../db/schema/index.ts';

/** 这个写入单位里的任务单；子任务、重开都只有第一份算数 */
export async function taskBriefOf(tx: Tx | Orm, durableSessionId: string) {
  const r = await tx.execute<{ data: AiTaskBrief }>(sql`
    select record->'data' as data from ai_record_entries
     where durable_session_id = ${durableSessionId} and record->>'kind' = ${AI_TASK_BRIEF_ENTRY}
     order by id limit 1`);
  return r.rows[0]?.data ?? null;
}

/** 每个文件改了多少行：电脑写文件时按前后内容算的（computer_write_file、computer_edit_file 的结果） */
export async function taskFileChanges(
  tx: Tx | Orm,
  durableSessionId: string,
): Promise<AiFileChange[]> {
  const r = await tx.execute<AiFileChange>(sql`
    select c->>'path' as path, sum((c->>'added')::int)::int as added,
           sum((c->>'removed')::int)::int as removed
      from (select record->'model'->0->'details'->'change' as c from ai_record_entries
             where durable_session_id = ${durableSessionId} and record->>'kind' = 'pi.tool-result'
               and record->'model'->0->'details'->'change' is not null) x
     group by c->>'path'
     order by c->>'path'`);
  return r.rows;
}

/**
 * AI 现列的步骤（docs/10 §17.15 第 1 条）：这一轮里 task_steps 最新那次的结果；新一轮的材料投进来以后重新列。
 * `durable` 是写入单位的那一列
 */
export const stepsSql = (durable: SQLWrapper | string) =>
  sql<StepNote[] | null>`(select e.record->'model'->0->'details'->'steps'
    from ai_record_entries e
    where e.durable_session_id = ${durable} and e.record->>'kind' = 'pi.tool-result'
      and e.record->'model'->0->>'toolName' = ${TASK_STEPS_TOOL}
      and e.record->'model'->0->'details'->'steps' is not null
      and e.id > coalesce((select max(m.id) from ai_record_entries m
        where m.durable_session_id = ${durable} and m.record->>'kind' = ${AI_WORKFLOW_MATERIAL_ENTRY}
          and m.record->'data'->>'hidden' is null and m.record->'data'->>'merged' is null), 0)
    order by e.id desc limit 1)`;

export async function stepsOf(tx: Tx | Orm, sessionId: string): Promise<StepNote[]> {
  const [s] = await tx
    .select({ steps: stepsSql(aiSessions.durableSessionId) })
    .from(aiSessions)
    .where(eq(aiSessions.id, sessionId));
  return s?.steps ?? [];
}

/** 一轮里问过的一件事（ask_person 的结果）：自己定的（chose）、停下来问的（blocked），或没让它再停的（missing） */
export interface RoundAsk {
  question: AiQuestion | null;
  /** 名额用完又想停下来问：缺的是什么 */
  missing: string | null;
}

/**
 * 这一轮里做这张单的任务（盲写检查的、改代码的、它们的子任务）用 ask_person 问过的，先问的在前（§16.20.1 U2）。
 * 同一个任务接着做下一轮，所以从这一轮的材料（第一轮是任务单）往后算；不挂工作流的任务从头算。
 */
export async function roundAsks(tx: Tx | Orm, taskId: string): Promise<RoundAsk[]> {
  const r = await tx.execute<{ question: AiQuestion | null; missing: string | null }>(sql`
    with me as (
      select coalesce(p.id, t.id) as root, coalesce(p.workflow_instance_id, t.workflow_instance_id) as flow
        from ai_tasks t left join ai_tasks p on p.id = t.parent_task_id
       where t.id = ${taskId}::uuid),
    round as (
      select r.round_no, r.created_at from rounds r, me where r.flow_instance_id = me.flow),
    tasks as (
      select s.durable_session_id as sid
        from me join ai_tasks t on true join ai_sessions s on s.id = t.session_id
        left join ai_tasks p on p.id = t.parent_task_id
       where (coalesce(p.id, t.id) = me.root or coalesce(p.workflow_instance_id, t.workflow_instance_id) = me.flow)
         and (t.parent_task_id is null
              or t.created_at >= coalesce((select created_at from round), '-infinity')))
    select e.record->'model'->0->'details'->'question' as question,
           e.record->'model'->0->'details'->>'missing' as missing
      from tasks join ai_record_entries e on e.durable_session_id = tasks.sid
     where e.record->>'kind' = 'pi.tool-result'
       and e.record->'model'->0->>'toolName' = ${ASK_PERSON_TOOL}
       and (e.record->'model'->0->'details'->'question' is not null or e.record->'model'->0->'details'->'missing' is not null)
       and e.id >= coalesce((
         select min(b.id) from ai_record_entries b
          where b.durable_session_id = tasks.sid
            and ((b.record->>'kind' = ${AI_WORKFLOW_MATERIAL_ENTRY}
                  and b.record->'data'->>'round_no' = (select round_no::text from round))
              or (b.record->>'kind' = ${AI_TASK_BRIEF_ENTRY}
                  and b.record->'data'->>'workflow_round' = (select round_no::text from round)))), 0)
     order by e.id`);
  return r.rows;
}

/** 这些写入单位停下来问的、还没人答的那件事（§16.20.1 U2） */
export async function openAsks(
  tx: Tx | Orm,
  durableSessionIds: string[],
): Promise<Map<string, AiQuestion>> {
  if (!durableSessionIds.length) return new Map();
  const ids = sql.join(
    durableSessionIds.map((id) => sql`${id}`),
    sql`, `,
  );
  const r = await tx.execute<{ sid: string; question: AiQuestion }>(sql`
    select distinct on (e.durable_session_id) e.durable_session_id as sid,
           e.record->'model'->0->'details'->'question' as question
      from ai_record_entries e
     where e.durable_session_id in (${ids})
       and e.record->>'kind' = 'pi.tool-result'
       and e.record->'model'->0->>'toolName' = ${ASK_PERSON_TOOL}
       and e.record->'model'->0->'details'->'question'->>'blocked' is not null
       and e.id > coalesce((
         select max(u.id) from ai_record_entries u
          where u.durable_session_id = e.durable_session_id
            and u.record->'model'->0->>'role' = 'user'
            and u.record->>'kind' <> ${AI_TURN_END_ENTRY}), 0)
     order by e.durable_session_id, e.id desc`);
  return new Map(r.rows.map((x) => [x.sid, x.question]));
}

/** 一个回合停下以后要看的几样：最后一条记录、停下来问的还没答、想问没让问的、电脑连不上 */
export interface TurnTail {
  last: number;
  asked: boolean;
  missing: string | null;
  computer: boolean;
}

/** 连不上电脑时工具给模型的原因（computer-tools.ts） */
const COMPUTER_AWAY = 'computer\\.(runner_offline|offline|busy)';

export async function turnTail(tx: Tx | Orm, durableSessionId: string): Promise<TurnTail> {
  const r = await tx.execute<{
    last: string | null;
    asked: boolean | null;
    missing: string | null;
    computer: boolean | null;
  }>(sql`
    with e as (select id, record, record->'model'->0 as m from ai_record_entries
                where durable_session_id = ${durableSessionId}),
    done as (
      select id, m, m->>'toolName' as tool, m->'details' as details from e
       where record->>'kind' = 'pi.tool-result'
         and id > coalesce((select max(id) from e where m->>'role' = 'user'
                             and record->>'kind' <> ${AI_TURN_END_ENTRY}), 0))
    select (select max(id) from e) as last,
      exists (select 1 from done where tool = ${ASK_PERSON_TOOL}
               and details->'question'->>'blocked' is not null) as asked,
      (select details->>'missing' from done where tool = ${ASK_PERSON_TOOL}
        order by id desc limit 1) as missing,
      (select m::text ~ ${COMPUTER_AWAY} and coalesce(m->>'isError', 'false') = 'true'
         from done where tool like 'computer\\_%' order by id desc limit 1) as computer`);
  const x = r.rows[0]!;
  return {
    last: Number(x.last ?? 0),
    asked: x.asked === true,
    missing: x.missing,
    computer: x.computer === true,
  };
}

/** 某一条记录之后有没有做成过事：断了又接上、真干了活的，下次再断重新数 */
export async function workedSince(
  tx: Tx | Orm,
  durableSessionId: string,
  entryId: number,
): Promise<boolean> {
  const r = await tx.execute<{ ok: boolean }>(sql`
    select exists (select 1 from ai_record_entries
      where durable_session_id = ${durableSessionId} and id > ${entryId}
        and record->>'kind' = 'pi.tool-result'
        and coalesce(record->'model'->0->>'isError', 'false') <> 'true') as ok`);
  return r.rows[0]?.ok === true;
}

/**
 * 改任务以前先锁住它的会话，和 AI 工作进程一个顺序：那边拿着会话去记任务的「最后活动」，这边先改任务再往会话里投，
 * 两边就互相等死了
 */
export const lockSessionOf = (tx: Tx, sessionId: string) =>
  tx
    .select({ id: aiDurableSessions.id })
    .from(aiDurableSessions)
    .innerJoin(aiSessions, eq(aiSessions.durableSessionId, aiDurableSessions.id))
    .where(eq(aiSessions.id, sessionId))
    .for('update', { of: aiDurableSessions });
