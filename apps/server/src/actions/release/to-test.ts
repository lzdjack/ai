// 发测试：做事的代码在 service/delivery-service.ts，planDelivery 算出要做什么、有什么拦着，startDelivery 真正开始。
import { Type } from 'typebox';
import type { Tx } from '../../db/client.ts';
import type { tickets } from '../../db/schema/index.ts';
import {
  peopleOf,
  deliveryGoing,
  planDelivery,
  startDelivery,
  testEnvironmentNamed,
} from '../../service/delivery-service.ts';
import { ApiFailure } from '../../service/errors.ts';
import { tr } from '../../service/i18n.ts';
import { personNamed } from '../../service/named.ts';
import { ticketNo } from '../../service/ticket-service.ts';
import { defineAction, refusalFrom } from '../define.ts';
import { ItemRef, TICKET } from '../item/ticket.ts';

type Ticket = typeof tickets.$inferSelect;
interface Args {
  environment?: string;
  tester?: string;
  round?: number;
  straight?: boolean;
}

const going = (tx: Tx, t: Ticket, a: Args | null) =>
  a?.straight ? deliveryGoing(tx, t.id, a.round ?? t.currentRound) : null;

/** 说的名字换成真实的环境和人，再算这次发布 */
async function planned(tx: Tx, userId: string, t: Ticket, a: Args | null) {
  const p = await planDelivery(tx, userId, t, {
    round_no: a?.round ?? t.currentRound,
    ...(a?.environment
      ? { environment_id: await testEnvironmentNamed(tx, t.projectId, a.environment) }
      : {}),
    ...(a?.tester
      ? {
          tester_id: await personNamed(tx, userId, t.projectId, a.tester, 'delivery.tester'),
        }
      : {}),
  });
  // 流程里没有发测试的，页面上那个按钮直接合回主分支；说「发到测试」的不能变成那样
  if (a && !p.test && !a.straight) throw new ApiFailure(409, 'delivery.no_test_step');
  return p;
}

type Planned = Awaited<ReturnType<typeof planned>>;
const testerOf = async (tx: Tx, p: Planned) =>
  (p.testerId && (await peopleOf(tx, [p.testerId]))[p.testerId]) || '';
/** 发起以后会怎样：确认卡上给人看，做完了也告诉 AI，它不用猜 */
const nextOf = (who: string) =>
  tr(who ? 'ai.card.to_test.after' : 'ai.card.to_test.after_only', { who });

export const toTest = defineAction({
  id: 'release.to_test',
  fix: 'release',
  page: 'releases',
  description: '把审核通过的最新一轮发到测试环境。没说哪个环境，用第一个；没说谁复测，找提单人。',
  use_when: '人要在测试环境看效果。',
  not_for: '发正式；还没审核通过的工单。',
  examples: [
    { say: 'M-8 发到测试环境', args: { item: 'M-8' } },
    { say: '把 M-12 发测试，让王敏来测', args: { item: 'M-12', tester: '王敏' } },
    { say: '这张单部署到预发环境看看', args: { item: 'M-3', environment: '预发' } },
  ],
  input: Type.Object(
    {
      item: ItemRef,
      environment: Type.Optional(
        Type.String({
          minLength: 1,
          maxLength: 120,
          description: '哪个测试环境，用人说的名字；人没说就不写',
        }),
      ),
      tester: Type.Optional(
        Type.String({
          minLength: 1,
          maxLength: 120,
          description: '谁来复测，用人说的名字，说自己就写「我」；人没说就不写',
        }),
      ),
      round: Type.Optional(
        Type.Integer({ minimum: 1, description: '人说的是第几轮；没说就不写，用最新一轮' }),
      ),
      /** 页面上那个按钮：流程里没有发测试时直接合回主分支；这一轮已经在发了（别的电脑上点过），回到那一次 */
      straight: Type.Optional(Type.Boolean()),
    },
    { additionalProperties: false },
  ),
  page_only: ['straight'],
  level: 'confirm',
  repeat: 'safe',
  permission: null,
  on: TICKET,
  ref: 'item',
  check: async (tx, userId, t, args) =>
    (await going(tx, t, args)) ? null : refusalFrom(() => planned(tx, userId, t, args)),
  async run(tx, ctx, userId, t, args) {
    const already = await going(tx, t, args);
    if (already) return { item: ticketNo(t.seqNo), flow_id: already };
    const p = await planned(tx, userId, t, args);
    const started = await startDelivery(tx, ctx, userId, p);
    return { item: ticketNo(t.seqNo), ...started, next: nextOf(await testerOf(tx, p)) };
  },
  async card(tx, userId, t, args) {
    const p = await planned(tx, userId, t, args);
    const who = await testerOf(tx, p);
    const why = args.tester
      ? null
      : p.testerId === t.createdBy
        ? 'ai.card.to_test.reporter'
        : p.testerId === userId
          ? 'ai.card.to_test.you'
          : 'ai.card.to_test.set';
    const row = (label: string, value: string, note: string | null = null) => ({
      label: tr(`ai.card.f.${label}`),
      value: note ? `${value} · ${tr(note)}` : value,
    });
    const round = p.round.roundNo;
    return {
      text: tr('ai.card.to_test', { ticket: ticketNo(t.seqNo), round }),
      fields: [
        row('item', t.title),
        row(
          'to',
          p.testEnv?.name ?? '',
          !args.environment && p.testEnvs > 1 ? 'ai.card.to_test.first' : null,
        ),
        ...(who ? [row('tester', who, why)] : []),
        row('now', tr('ai.card.to_test.now', { round })),
        row('after', nextOf(who)),
      ],
    };
  },
});
