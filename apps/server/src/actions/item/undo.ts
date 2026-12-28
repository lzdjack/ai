// 撤回：本人在一张单上刚做的、登记成「做完能撤回」的那件事。怎么撤写在那个操作自己的 undo 里，这里只找是哪一次。
import { TRIAGE_FIELD_KEYS } from '@cloudcraft/core-protocol';
import { and, desc, eq, inArray, sql } from 'drizzle-orm';
import { Type } from 'typebox';
import type { Tx } from '../../db/client.ts';
import { actionRuns } from '../../db/schema/index.ts';
import { ApiFailure } from '../../service/errors.ts';
import { tr } from '../../service/i18n.ts';
import { ticketNo } from '../../service/ticket-service.ts';
import { undoable, undoFieldIn } from '../../service/triage-service.ts';
import { defineAction, refusalFrom, type Action } from '../define.ts';
import { field, itemCard, ItemRef, RUNNING_TICKET, type Ticket } from './ticket.ts';

const ID = 'item.undo';

/** 能撤回的操作从总清单传进来：总清单引用这里，这里不能反过来引用它 */
export function undoItem(list: readonly Action[]) {
  const byId = new Map(list.map((a) => [a.id, a]));

  /** 本人在这张单上最近一次还没撤过的 */
  async function last(tx: Tx, userId: string, t: Ticket) {
    const [run] = await tx
      .select()
      .from(actionRuns)
      .where(
        and(
          eq(actionRuns.targetType, RUNNING_TICKET.type),
          eq(actionRuns.targetId, t.id),
          eq(actionRuns.userId, userId),
          inArray(actionRuns.action, [...byId.keys()]),
          sql`not exists (select 1 from action_runs u
            where u.target_id = ${t.id} and u.action = ${ID}
              and u.result ->> 'undoes' = ${actionRuns.id}::text)`,
        ),
      )
      .orderBy(desc(actionRuns.createdAt))
      .limit(1);
    if (!run) throw new ApiFailure(409, 'action.nothing_to_undo');
    return { run, action: byId.get(run.action)! };
  }

  return defineAction({
    id: ID,
    page: 'tickets',
    description:
      '撤回本人在这张单上最近做的一件能撤回的事：加附件、换项目、改类型、严重程度、负责人、标签，采纳分诊建议，接手。',
    use_when: '人说撤回、改回去、刚才那个不算。',
    not_for: '审核通过、发布、停止修复这些撤不回的；别人做的。',
    examples: [
      { say: 'M-12 的负责人改回原来的', args: { item: 'M-12', field: 'assignee' } },
      { say: 'M-3 的严重程度不改了，撤回', args: { item: 'M-3', field: 'severity' } },
      { say: '刚才对 M-8 的改动撤回', args: { item: 'M-8' } },
    ],
    input: Type.Object(
      {
        item: ItemRef,
        field: Type.Optional(
          Type.Enum([...TRIAGE_FIELD_KEYS], {
            description:
              '只撤哪一项：project 项目；kind 类型；severity 严重程度；assignee 负责人；labels 标签。没说是哪一项就不写',
          }),
        ),
        result_id: Type.Optional(Type.String({ format: 'uuid' })),
      },
      { additionalProperties: false },
    ),
    page_only: ['result_id'],
    level: 'direct',
    permission: null,
    on: RUNNING_TICKET,
    ref: 'item',
    async check(tx, userId, t, a) {
      if (a?.field) return refusalFrom(() => undoable(tx, userId, t, a.field, a.result_id));
      const no = await refusalFrom(() => last(tx, userId, t));
      // 分诊自己写上的不是他做的，指明那一项才能撤
      return no && !a ? refusalFrom(() => undoable(tx, userId, t)) : no;
    },
    async run(tx, ctx, userId, t, a) {
      const item = ticketNo(t.seqNo);
      if (a.field) {
        await undoFieldIn(tx, ctx, userId, t, a.field, a.result_id);
        return { item, what: tr(`triage.field.${a.field}`) };
      }
      const { run, action } = await last(tx, userId, t);
      await action.undo!(tx, ctx, userId, t, run.result);
      return { item, what: tr(`action.${action.id}.title`), undoes: run.id };
    },
    async card(tx, userId, t, a) {
      const what = a.field
        ? tr(`triage.field.${a.field}`)
        : tr(`action.${(await last(tx, userId, t)).action.id}.title`);
      return itemCard(ID, t, [field('what', what)]);
    },
  });
}
