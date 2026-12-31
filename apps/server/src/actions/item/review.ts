// 待审核的这一轮：通过、标看过、处理疑点、再复核一次。做事的代码在 service/ticket-service.ts、round-record-service.ts、
// second-review-service.ts。
import { MarkFindingRequest, ReviewRequest, SetReviewMark } from '@cloudcraft/core-protocol';
import { Type, type Static } from 'typebox';
import type { DeliveryCard } from '@cloudcraft/core-protocol';
import { hasText, tr } from '../../service/i18n.ts';
import { kernelConnectors } from '../../service/plugins.ts';
import { spokenVia } from '../../service/request-source.ts';
import { markNamed, markSeenIn, roundOf } from '../../service/round-record-service.ts';
import {
  doubtNamed,
  doubtable,
  markDoubtIn,
  recheckIn,
} from '../../service/second-review-service.ts';
import {
  approvable,
  approveIn,
  reviewable,
  ticketNo,
  type ApprovedWith,
} from '../../service/ticket-service.ts';
import { defineAction, refusalFrom } from '../define.ts';
import { field, itemCard, ItemRef, TICKET } from './ticket.ts';

const page = ReviewRequest.properties;
const Round = Type.Optional(
  Type.Integer({ minimum: 1, description: '人说的是第几轮；没说就不写，用最新一轮' }),
);

const Approve = Type.Object(
  {
    item: ItemRef,
    round: Type.Optional(
      Type.Integer({
        minimum: 1,
        description: '人看的是第几轮；看过这张单就写上，它后来又交付了新的一轮就不会通过',
      }),
    ),
    comment: Type.Optional(Type.String({ maxLength: 5000, description: '人说的意见；没说就不写' })),
    accept_failed_checks: Type.Optional(
      Type.Boolean({ description: '这一轮有检查没过，人知道了、说仍然通过，才写 true' }),
    ),
    /** 页面上看到的是哪一份交付、哪一版验收检查 */
    seen: Type.Optional(
      Type.Object({
        delivery_digest: page.delivery_digest,
        review_rev: page.review_rev,
        acceptance_version: page.acceptance_version,
      }),
    ),
  },
  { additionalProperties: false },
);
const seenOf = (a: Static<typeof Approve>) => ({
  round_no: a.round,
  delivery_digest: a.seen?.delivery_digest,
  review_rev: a.seen?.review_rev,
});
/** 页面说得出看到的是哪一版检查；没说的只会来自确认卡，卡上写的就是现在这一版 */
const withOf = (a: Static<typeof Approve>, client: ApprovedWith['client']): ApprovedWith => ({
  accept_failed_checks: a.accept_failed_checks,
  acceptance: a.seen ? a.seen.acceptance_version : 'card',
  comment: a.comment,
  client,
});
const checkName = (key: string) =>
  hasText(`wb.check_failed.${key}`) ? tr(`wb.check_failed.${key}`) : key;

export const approve = defineAction({
  id: 'item.approve',
  fix: 'ticket',
  page: 'tickets',
  description: '审核通过这一轮修复，接着按项目的流程合并、发测试；不用改代码的单确认结单。',
  use_when: '修好了等审核，人看过以后说可以、通过。',
  not_for: '发正式；测试环境的复测结果；高合规的放行；合回主分支的审核。',
  examples: [
    { say: 'M-8 没问题，审核通过', args: { item: 'M-8' } },
    { say: 'M-12 这个改法可以，过', args: { item: 'M-12' } },
    {
      say: 'M-3 类型检查没过我知道，还是通过吧',
      args: { item: 'M-3', accept_failed_checks: true },
    },
  ],
  input: Approve,
  page_only: ['seen'],
  level: 'confirm',
  repeat: 'safe',
  permission: null,
  on: TICKET,
  ref: 'item',
  async check(tx, userId, t, a) {
    if (a)
      return refusalFrom(() =>
        approvable(tx, userId, t, seenOf(a), withOf(a, spokenVia() === 'mobile' ? 'mobile' : 'pc')),
      );
    const now = await reviewable(tx, userId, t);
    return 'code' in now ? now : null;
  },
  async run(tx, ctx, userId, t, a, { host, client }) {
    const reg = host.connectors ?? kernelConnectors();
    const round = await approveIn(tx, ctx, userId, t, seenOf(a), withOf(a, client), reg);
    return { item: ticketNo(t.seqNo), round };
  },
  async card(tx, userId, t, a) {
    const { round, failed, acceptance } = await approvable(tx, userId, t, seenOf(a), {
      ...withOf(a, 'pc'),
      accept_failed_checks: true,
    });
    const d = round.deliveryPayload as DeliveryCard;
    const closes = round.deliveryMode === 'no_code_fix';
    return itemCard('item.approve', t, [
      // 指纹写在卡上：点之前又交付了新的，卡就对不上，不会通过没看过的
      field(
        'delivery',
        tr('ai.card.approve.delivery', {
          round: round.roundNo,
          digest: round.deliveryDigest!.slice(0, 7),
        }),
      ),
      field('summary', d.summary),
      ...(round.riskLevel ? [field('risk', round.riskLevel)] : []),
      ...(failed.length
        ? [field('failed_checks', failed.map(checkName).join(tr('ob.list_sep')))]
        : []),
      ...(acceptance ? [field('acceptance', acceptance.expectedOutcome)] : []),
      ...(a.comment ? [field('comment', a.comment)] : []),
      field('now', tr('ai.card.approve.now')),
      field('after', tr(closes ? 'ai.card.approve.after_close' : 'ai.card.approve.after')),
    ]);
  },
});

export const markSeen = defineAction({
  id: 'item.mark_seen',
  fix: 'none',
  page: 'tickets',
  description: '把这一轮里的一个改动文件或一张截图标成本人看过了，或者取消。',
  use_when: '人说某个文件、某张截图看过了。',
  not_for: '审核通过；处理独立复核提的疑点。',
  examples: [
    {
      say: 'M-8 的 src/form.ts 我看过了',
      args: { item: 'M-8', kind: 'file', key: 'src/form.ts', seen: true },
    },
    {
      say: 'M-12 那张 after-1.png 标成看过',
      args: { item: 'M-12', kind: 'evidence', key: 'after-1.png', seen: true },
    },
  ],
  input: Type.Object(
    {
      item: ItemRef,
      kind: { ...SetReviewMark.properties.kind, description: 'file 改动的文件；evidence 截图' },
      key: {
        ...SetReviewMark.properties.key,
        description: '文件写「仓库名/路径」，只写路径也行；截图写它的名字',
      },
      seen: Type.Boolean({ description: 'true 看过了；false 取消' }),
      round: Round,
    },
    { additionalProperties: false },
  ),
  level: 'direct',
  permission: null,
  on: TICKET,
  ref: 'item',
  check: (tx, _userId, t, a) =>
    refusalFrom(async () => {
      const round = await roundOf(tx, t.id, a?.round ?? t.currentRound);
      if (a) markNamed(round, a.kind, a.key);
    }),
  async run(tx, ctx, userId, t, a) {
    await markSeenIn(tx, ctx, userId, t.id, a.round ?? t.currentRound, a);
    return { item: ticketNo(t.seqNo), key: a.key, seen: a.seen };
  },
  card: async (tx, _userId, t, a) =>
    itemCard('item.mark_seen', t, [
      field('what', markNamed(await roundOf(tx, t.id, a.round ?? t.currentRound), a.kind, a.key)),
      field('how', tr(a.seen ? 'ai.card.mark_seen.on' : 'ai.card.mark_seen.off')),
    ]),
});

const Doubt = Type.String({
  minLength: 1,
  maxLength: 500,
  description: '哪条疑点：它的编号（d1、d2），或者疑点里的一句原话；先查工单看有哪些',
});

export const markDoubt = defineAction({
  id: 'item.mark_doubt',
  fix: 'none',
  page: 'tickets',
  description: '处理独立复核提的一条疑点：标成不是问题，或者打回时把它附上；也能取消标记。',
  use_when: '人说复核提的某一条不用管，或者打回时要带上它。',
  not_for: '现在就打回；让独立复核再看一次。',
  examples: [
    {
      say: 'M-8 复核提的第一条不是问题',
      args: { item: 'M-8', doubt: 'd1', mark: 'dismissed' },
    },
    {
      say: 'M-12 的第二条疑点，打回的时候附上',
      args: { item: 'M-12', doubt: 'd2', mark: 'attached' },
    },
  ],
  input: Type.Object(
    {
      item: ItemRef,
      doubt: Doubt,
      mark: {
        ...MarkFindingRequest.properties.mark,
        description: 'dismissed 不是问题；attached 打回时附上；null 取消标记',
      },
      round: Round,
    },
    { additionalProperties: false },
  ),
  level: 'direct',
  permission: null,
  on: TICKET,
  ref: 'item',
  check: (tx, userId, t, a) =>
    refusalFrom(async () => {
      const { second } = await doubtable(tx, userId, t, a?.round);
      if (a) doubtNamed(second, a.doubt);
    }),
  async run(tx, ctx, userId, t, a) {
    await markDoubtIn(tx, ctx, userId, t, a.doubt, a, a.round);
    return { item: ticketNo(t.seqNo), mark: a.mark };
  },
  async card(tx, userId, t, a) {
    const { second } = await doubtable(tx, userId, t, a.round);
    return itemCard('item.mark_doubt', t, [
      field('what', doubtNamed(second, a.doubt).doubt),
      field('how', tr(`ai.card.mark_doubt.${a.mark ?? 'off'}`)),
    ]);
  },
});

export const recheck = defineAction({
  id: 'item.recheck',
  fix: 'none',
  page: 'tickets',
  description: '独立复核没跑成，再让另一个模型看一次这一轮改动。',
  use_when: '待审核的单上写着独立复核没跑成，人要再跑一次。',
  not_for: '重新跑测试；让 AI 重新修。',
  examples: [
    { say: 'M-8 的独立复核再跑一次', args: { item: 'M-8' } },
    { say: 'M-12 复核没跑成，重试一下复核', args: { item: 'M-12' } },
  ],
  input: Type.Object({ item: ItemRef, round: Round }, { additionalProperties: false }),
  level: 'direct',
  permission: null,
  on: TICKET,
  ref: 'item',
  check: (tx, userId, t, a) => refusalFrom(() => doubtable(tx, userId, t, a?.round)),
  async run(tx, ctx, userId, t, a) {
    await recheckIn(tx, ctx, userId, t, a.round);
    return { item: ticketNo(t.seqNo) };
  },
  card: async (_tx, _userId, t) => itemCard('item.recheck', t),
});
