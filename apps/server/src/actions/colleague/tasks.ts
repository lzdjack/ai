// 没有单号的任务：两件合成一件做（docs/10 §17.13 第 26 条）。做事的代码在 service/merge-service.ts，和单子合单子是同一个函数。
import { Type } from 'typebox';
import type { Tx } from '../../db/client.ts';
import { ApiFailure } from '../../service/errors.ts';
import { tr } from '../../service/i18n.ts';
import {
  mergeableTogether,
  mergeTogether,
  ofTicket,
  pairOf,
  pieceShort,
  type Pair,
  type Piece,
} from '../../service/merge-service.ts';
import { defineAction, refusalFrom } from '../define.ts';
import { otherTicket } from '../item/ticket.ts';
import { togetherFields } from '../together.ts';
import { closed, mine, TASK, taskPiece } from './targets.ts';

/** 单号，或者本人的一个任务 */
async function pieceNamed(tx: Tx, ref: string): Promise<Piece> {
  try {
    return ofTicket(await otherTicket(tx, ref));
  } catch (e) {
    if (!(e instanceof ApiFailure) || e.status !== 404) throw e;
    return taskPiece(tx, ref);
  }
}

interface Args {
  into: string;
  either?: boolean;
}
const pair = async (tx: Tx, t: { piece: Piece }, a: Args): Promise<Pair> =>
  pairOf(t.piece, await pieceNamed(tx, a.into), a.either);

export const mergeTask = defineAction({
  ...mine,
  id: 'task.merge',
  fix: 'again',
  description:
    '两件不一样的事合成一件做，其中有没有单号的任务：一件停掉，它的目标、说过的话、附件和写好的代码在哪条分支交给留下的那件。停之前先把没推的代码保存好。有单号的那件总是留下。同一个任务拆出来的两个子任务也能合。',
  use_when: '人说把两个任务合成一个做，或者把一个任务并到某张单里一起做。',
  not_for:
    '两件都有单号（用 item.merge）；合并代码；人没说要合、只是你觉得该合：只在话里提一句，不要调。',
  examples: [
    {
      say: '导出报表和导出明细那两个任务合成一个做，留导出报表',
      args: { task: '导出明细', into: '导出报表' },
    },
    {
      say: '改按钮颜色那个任务并到 M-12 里一起做',
      args: { task: '改按钮颜色', into: 'M-12' },
    },
    {
      say: '登录页和注册页这两个任务别分开做了，合成一个',
      args: { task: '登录页', into: '注册页', either: true },
    },
  ],
  input: Type.Object(
    {
      task: Type.String({
        minLength: 1,
        maxLength: 200,
        description: '要停掉的任务：任务编号，或者它标题里的几个字',
      }),
      into: Type.String({
        minLength: 1,
        maxLength: 200,
        description: '并到哪件，留下的是它：另一个任务，或者单号',
      }),
      either: Type.Optional(
        Type.Boolean({ description: '人没说留哪件时填 true，由系统挑：留先开的' }),
      ),
    },
    closed,
  ),
  level: 'confirm',
  on: TASK,
  ref: 'task',
  check: (tx, userId, t, a) =>
    refusalFrom(async () => a && mergeableTogether(tx, userId, await pair(tx, t, a))),
  async run(tx, ctx, userId, t, a, { spoken }) {
    const p = await pair(tx, t, a);
    const state = await mergeTogether(tx, ctx, userId, p, spoken?.sessionId ?? null);
    return { item: pieceShort(p.gone), into: pieceShort(p.kept), state };
  },
  async card(tx, _userId, t, a) {
    return {
      text: tr('action.task.merge.title'),
      fields: await togetherFields(tx, await pair(tx, t, a)),
    };
  },
});
