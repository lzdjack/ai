// 说了先看计划、还没点头的任务（docs/10 §17.15 第 9 条）。带着单子的看那张单，没有的看任务自己，子任务看最上面拆它的
// 那个；写验收用例的只写测试，不拦。四层拦截都问这一处。
import { sql, type SQLWrapper } from 'drizzle-orm';
import type { Orm, Tx } from '../db/client.ts';
import { ApiFailure } from '../service/errors.ts';

/** 看不到那张单时当还没点头：宁可多拦 */
export const planLockedSql = (taskId: SQLWrapper | string) => sql<boolean>`coalesce((
  with recursive up as (
    select a.id, a.parent_task_id, a.work_item_id, a.kind, a.plan_first from ai_tasks a where a.id = ${taskId}
    union all
    select p.id, p.parent_task_id, p.work_item_id, p.kind, p.plan_first
      from ai_tasks p join up on p.id = up.parent_task_id
  )
  select up.kind <> 'acceptance' and case when up.work_item_id is null then up.plan_first
    else coalesce((select t.plan_first from tickets t where t.id = up.work_item_id), true) end
  from up where up.parent_task_id is null), false)`;

export async function planLocked(tx: Tx | Orm, taskId: string): Promise<boolean> {
  const { rows } = await tx.execute<{ locked: boolean }>(
    sql`select ${planLockedSql(taskId)} as locked`,
  );
  return rows[0]!.locked;
}

/** 这个会话做的任务还没点头 */
export async function planLockedIn(tx: Tx | Orm, sessionId: string): Promise<boolean> {
  const { rows } = await tx.execute<{ id: string }>(
    sql`select task_id as id from ai_sessions where id = ${sessionId} and task_id is not null`,
  );
  return !!rows[0] && planLocked(tx, rows[0].id);
}

/** 交检查、拆子任务以前再查一遍，不只靠工具那一层 */
export async function needPlanAgreed(tx: Tx | Orm, taskId: string): Promise<void> {
  if (await planLocked(tx, taskId)) throw new ApiFailure(409, 'task.plan_not_agreed');
}
