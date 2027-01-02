// 先看计划（docs/10 §17.15）：要一件事先写计划、不用看了、就按这个做。页面按钮、接口、对话里说都走这里；真正拦住的是
// repo/plan-repo.ts 问的那一处。
import { and, eq, isNull } from 'drizzle-orm';
import { Type } from 'typebox';
import type { ActorCtx, Tx } from '../../db/client.ts';
import { aiTasks, ticketRequests, tickets } from '../../db/schema/index.ts';
import { updateRow } from '../../db/write.ts';
import { planLocked } from '../../repo/plan-repo.ts';
import { ApiFailure } from '../../service/errors.ts';
import { tr } from '../../service/i18n.ts';
import { taskTitle } from '../../service/ai-task-service.ts';
import {
  agreeable,
  agreePlan as agree,
  askForPlan,
  planFirstOn,
} from '../../service/plan-service.ts';
import { mayCreateIn } from '../../service/request-places.ts';
import { ownerOf } from '../../service/ticket-owner.ts';
import { ticketNo } from '../../service/ticket-service.ts';
import { defineAction, refusalFrom, type TargetKind } from '../define.ts';
import { field, otherTicket } from '../item/ticket.ts';
import { ID } from '../settings/targets.ts';
import { closed, mine, taskPiece } from './targets.ts';

type Ticket = typeof tickets.$inferSelect;
type Request = typeof ticketRequests.$inferSelect;
/** 说的是哪件事：在做的任务、单子、还没变成单的问题，有哪样写哪样 */
interface Item {
  id: string;
  projectId: null;
  name: string;
  taskId: string | null;
  ticket: Ticket | null;
  request: Request | null;
}

const ofTicket = async (tx: Tx, t: Ticket): Promise<Item> => {
  const [doing] = await tx
    .select({ id: aiTasks.id })
    .from(aiTasks)
    .where(
      and(
        eq(aiTasks.workItemId, t.id),
        eq(aiTasks.kind, 'code'),
        eq(aiTasks.status, 'active'),
        isNull(aiTasks.parentTaskId),
        isNull(aiTasks.deletedAt),
      ),
    );
  const name = `${ticketNo(t)} ${t.title}`.trim();
  return { id: t.id, projectId: null, name, taskId: doing?.id ?? null, ticket: t, request: null };
};
const ofTask = async (tx: Tx, id: string): Promise<Item> => ({
  id,
  projectId: null,
  name: await taskTitle(tx, id),
  taskId: id,
  ticket: null,
  request: null,
});

/** 编号可以是任务的、单子的、刚提的问题的 */
async function byId(tx: Tx, id: string): Promise<Item> {
  const [task] = await tx
    .select({ id: aiTasks.id })
    .from(aiTasks)
    .where(and(eq(aiTasks.id, id), isNull(aiTasks.deletedAt)));
  if (task) return ofTask(tx, id);
  const [r] = await tx
    .select()
    .from(ticketRequests)
    .where(and(eq(ticketRequests.id, id), isNull(ticketRequests.deletedAt)));
  if (r && !r.ticketId && !r.joinedTo)
    return {
      id,
      projectId: null,
      name: r.text.slice(0, 60),
      taskId: null,
      ticket: null,
      request: r,
    };
  return ofTicket(tx, await otherTicket(tx, r?.ticketId ?? id));
}

const ITEM: TargetKind<Item> = {
  type: 'task',
  async find(tx, ref) {
    if (ID.test(ref)) return byId(tx, ref.toLowerCase());
    try {
      return await ofTicket(tx, await otherTicket(tx, ref));
    } catch (e) {
      if (!(e instanceof ApiFailure) || e.status !== 404) throw e;
      const p = await taskPiece(tx, ref);
      return p.type === 'ticket' ? ofTicket(tx, p.ticket) : ofTask(tx, p.task.id);
    }
  },
};

const Which = Type.String({
  minLength: 1,
  maxLength: 200,
  description: '哪件事：单号、任务编号、提问题时给的编号，或者任务标题里的几个字',
});

export const agreePlan = defineAction({
  ...mine,
  id: 'task.agree_plan',
  fix: 'plan',
  description:
    '人看过 AI 写的计划，同意照它做。点头以前 AI 改不了代码，点了就接着做。只有人自己说了才调，你不能替他同意。',
  use_when: '一件事停在「计划写好了，等你点头」，人说就按这个做、可以、开始吧。',
  not_for:
    '计划还没写好；人想改计划里的哪一条（到那个任务里说）；人说不用看计划了（用 task.plan_first）；确认修好的结果（用审核通过）。',
  examples: [
    { say: '导出报表那个计划没问题，开始吧', args: { task: '导出报表', version: 1 } },
    { say: '登录页的计划可以，就按这个做', args: { task: '登录页', version: 1 } },
  ],
  input: Type.Object(
    {
      task: Which,
      version: Type.Optional(
        Type.Integer({
          minimum: 1,
          description: '他看的是第几版，回报里写着；后来又改过的就不算同意。不知道就不写',
        }),
      ),
    },
    closed,
  ),
  level: 'direct',
  on: ITEM,
  ref: 'task',
  check: (tx, _userId, t, a) =>
    refusalFrom(async () => {
      if (!t.taskId) throw new ApiFailure(409, 'task.plan_not_written');
      return agreeable(tx, t.taskId, a?.version ?? (await latest(tx, t.taskId)));
    }),
  async run(tx, ctx, _userId, t, a, { spoken }) {
    const version = a.version ?? (await latest(tx, t.taskId!));
    const next = await agreeFrom(tx, ctx, t.taskId!, version, spoken?.sessionId);
    return { item: t.name, version, next };
  },
  card: async (tx, _userId, t) => ({
    text: tr('action.task.agree_plan.title'),
    fields: [field('item', t.name), ...(t.taskId ? await stepsOf(tx, t.taskId) : [])],
  }),
});

/** 在那个任务自己的会话里说的，AI 这一回合还在，不用另外叫它 */
async function agreeFrom(
  tx: Tx,
  ctx: ActorCtx,
  taskId: string,
  version: number,
  sessionId: string | undefined,
) {
  const [t] = await tx
    .select({ session: aiTasks.sessionId })
    .from(aiTasks)
    .where(eq(aiTasks.id, taskId));
  return agree(tx, ctx, taskId, version, !!sessionId && t?.session === sessionId);
}
const planIn = async (tx: Tx, taskId: string) =>
  (await tx.select({ plan: aiTasks.plan }).from(aiTasks).where(eq(aiTasks.id, taskId)))[0]?.plan;
/** 还没写过的是 0：哪一版都对不上，由 agreeable 说还没写好 */
const latest = async (tx: Tx, taskId: string) => (await planIn(tx, taskId))?.version ?? 0;
const stepsOf = async (tx: Tx, taskId: string) => {
  const plan = await planIn(tx, taskId);
  return plan ? [field('plan', plan.steps.map((s, i) => `${i + 1}. ${s}`).join('\n'))] : [];
};

export const planFirst = defineAction({
  ...mine,
  id: 'task.plan_first',
  fix: 'plan',
  description:
    '一件已经开始的事，改成先写计划给人看、点头以后再动手；或者人说不用看了，直接做。打开以后系统马上拦住改代码，AI 停下来写计划。',
  use_when: '事情已经提了、正在做，人才说先给他看计划；或者说过先看计划的，现在说不用看了。',
  not_for:
    '刚要提的新问题（提的时候一起说）；同意已经写好的计划（用 task.agree_plan）；做完了在等人看的（打回时说一句）。',
  examples: [
    { say: '注册页那个先别改，给我看计划', args: { task: '注册页', on: true } },
    { say: '导出报表那个不用看计划了，直接做', args: { task: '导出报表', on: false } },
  ],
  input: Type.Object(
    { task: Which, on: Type.Boolean({ description: 'true 先看计划，false 不用看了' }) },
    closed,
  ),
  level: 'direct',
  on: ITEM,
  ref: 'task',
  check: (tx, userId, t, a) => refusalFrom(async () => a && switchable(tx, userId, t, a.on)),
  async run(tx, ctx, _userId, t, a) {
    if (t.taskId)
      await (a.on ? askForPlan(tx, ctx, t.taskId) : agree(tx, ctx, t.taskId, null, false));
    else if (t.ticket) await planFirstOn(tx, ctx, t.ticket.id, a.on);
    else await updateRow(tx, ctx, ticketRequests, t.request!.id, { planFirst: a.on } as never);
    return { item: t.name, on: a.on ? 'yes' : 'no' };
  },
  card: (_tx, _userId, t, a) =>
    Promise.resolve({
      text: tr(a.on ? 'action.task.plan_first.title' : 'action.task.plan_first.off'),
      fields: [field('item', t.name)],
    }),
});

/** 做完的、发布中的不用先看；说不用看了的，和能回答这件事问题的是同一个人 */
async function switchable(tx: Tx, userId: string, t: Item, on: boolean): Promise<void> {
  if (t.ticket && !['pending', 'fixing', 'needs_help'].includes(t.ticket.status))
    throw new ApiFailure(409, 'task.plan_too_late');
  if (t.taskId) {
    if (!on) await agreeable(tx, t.taskId, null);
    else if (await planLocked(tx, t.taskId)) throw new ApiFailure(409, 'task.plan_first_already');
    return;
  }
  if (t.request) {
    if (t.request.createdBy !== userId) throw new ApiFailure(403, 'auth.forbidden');
    return;
  }
  const may = on
    ? await mayCreateIn(tx, userId, t.ticket!.projectId)
    : (await ownerOf(tx, t.ticket!)) === userId || t.ticket!.createdBy === userId;
  if (!may) throw new ApiFailure(403, 'auth.forbidden');
}
