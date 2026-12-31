// 补充信息：回答、发出去、重发、跳过。做事的代码在 service/info-request-service.ts。
import {
  AnswerInfoRequestRequest,
  INFO_REQUEST_KEYS,
  type InfoRequestKey,
} from '@cloudcraft/core-protocol';
import { Type } from 'typebox';
import { tr } from '../../service/i18n.ts';
import {
  answerInfoRequestTx,
  confirmInfoRequestTx,
  questionAt,
  resendInfoRequestTx,
  skipInfoRequestTx,
} from '../../service/info-request-service.ts';
import { kernelConnectors } from '../../service/plugins.ts';
import { ticketNo } from '../../service/ticket-service.ts';
import { defineAction, refusalFrom } from '../define.ts';
import { field, itemCard, ItemRef, TICKET } from './ticket.ts';

/** 页面上点的是哪一条；没说就是最新的一条 */
const Question = Type.Object(
  { item: ItemRef, request: Type.Optional(Type.String({ format: 'uuid' })) },
  { additionalProperties: false },
);
const names = (keys: string[]) =>
  keys.map((k) => tr(`triage.ask.name.${k}`)).join(tr('ob.list_sep'));

export const answer = defineAction({
  id: 'item.answer',
  fix: 'ticket',
  page: 'tickets',
  description: '提单人回答 AI 同事问的补充信息，写进工单，修复接着往下走。',
  use_when: '工单在等提单人补充信息，他把答案说出来了。',
  not_for: '还没人问过就想补一句；回答修单的 AI 停下来的原因。',
  examples: [
    {
      say: 'M-8 问的那几项：用管理员账号，点保存就报错',
      args: { item: 'M-8', answers: { account: '管理员账号', repro_steps: '点保存就报错' } },
    },
    {
      say: '回答 M-12 的提问，应该显示 3 条',
      args: { item: 'M-12', answers: { expected: '应该显示 3 条' } },
    },
  ],
  input: Type.Object(
    {
      ...Question.properties,
      answers: {
        ...AnswerInfoRequestRequest.properties.answers,
        description: `只写问到的几项，用人的原话。${INFO_REQUEST_KEYS.map((k) => `${k} ${tr(`triage.ask.name.${k}`, undefined, 'zh-CN')}`).join('；')}`,
      },
    },
    { additionalProperties: false },
  ),
  page_only: ['request'],
  level: 'direct',
  permission: null,
  on: TICKET,
  ref: 'item',
  check: (tx, userId, t, a) => refusalFrom(() => questionAt(tx, userId, t, 'answer', a?.request)),
  async run(tx, ctx, userId, t, a) {
    await answerInfoRequestTx(tx, ctx, userId, t, a.request, { answers: a.answers });
    return { item: ticketNo(t.seqNo) };
  },
  card: async (_tx, _userId, t, a) =>
    itemCard(
      'item.answer',
      t,
      Object.entries(a.answers).map(([k, v]) => ({
        label: INFO_REQUEST_KEYS.includes(k as InfoRequestKey) ? tr(`triage.ask.name.${k}`) : k,
        value: String(v),
      })),
    ),
});

export const sendQuestion = defineAction({
  id: 'item.send_question',
  fix: 'outside',
  page: 'tickets',
  description: '把 AI 同事拟好的补充信息请求发到原单的评论里。',
  use_when: '补充信息的问题拟好了还没发，人说发出去。',
  not_for: '发送失败以后再发一次；自己另写一段话发到原单。',
  examples: [
    { say: 'M-8 要问的那几项发出去吧', args: { item: 'M-8' } },
    { say: '把 M-12 的补充信息请求发到原单', args: { item: 'M-12' } },
  ],
  input: Question,
  page_only: ['request'],
  level: 'direct',
  repeat: 'safe',
  permission: 'core:tickets:assign',
  on: TICKET,
  ref: 'item',
  check: (tx, userId, t, a) => refusalFrom(() => questionAt(tx, userId, t, 'confirm', a?.request)),
  async run(tx, ctx, userId, t, a, { host }) {
    const reg = host.connectors ?? kernelConnectors();
    await confirmInfoRequestTx(tx, ctx, reg, userId, t, a.request);
    return { item: ticketNo(t.seqNo) };
  },
  async card(tx, userId, t, a) {
    const q = await questionAt(tx, userId, t, 'confirm', a.request);
    return itemCard('item.send_question', t, [field('asks', names(q.keys))]);
  },
});

export const skipQuestion = defineAction({
  id: 'item.skip_question',
  fix: 'ticket',
  page: 'tickets',
  description: '提单人不补充信息了，AI 按已有的内容接着修。',
  use_when: '工单在等提单人补充信息，他说没有了、不补了、先修着。',
  not_for: '取消工单；提单人已经把答案说出来了。',
  examples: [
    { say: 'M-8 问的我也不知道，先修着吧', args: { item: 'M-8' } },
    { say: 'M-12 不补充了', args: { item: 'M-12' } },
  ],
  input: Question,
  page_only: ['request'],
  level: 'direct',
  permission: null,
  on: TICKET,
  ref: 'item',
  check: (tx, userId, t, a) => refusalFrom(() => questionAt(tx, userId, t, 'answer', a?.request)),
  async run(tx, ctx, userId, t, a) {
    await skipInfoRequestTx(tx, ctx, userId, t, a.request);
    return { item: ticketNo(t.seqNo) };
  },
  async card(tx, userId, t, a) {
    const q = await questionAt(tx, userId, t, 'answer', a.request);
    return itemCard('item.skip_question', t, [field('asks', names(q.keys))]);
  },
});

export const resendQuestion = defineAction({
  id: 'item.resend_question',
  fix: 'outside',
  page: 'tickets',
  description: '补充信息请求没发成功，再往原单的评论里发一次。',
  use_when: '补充信息请求显示发送失败，人要重发。',
  not_for: '第一次发出去；已经发成功的再催一遍。',
  examples: [
    { say: 'M-8 的提问没发出去，再发一次', args: { item: 'M-8' } },
    { say: '重发 M-12 的补充信息请求', args: { item: 'M-12' } },
  ],
  input: Question,
  page_only: ['request'],
  level: 'confirm',
  repeat: 'safe',
  permission: 'core:tickets:assign',
  on: TICKET,
  ref: 'item',
  check: (tx, userId, t, a) => refusalFrom(() => questionAt(tx, userId, t, 'resend', a?.request)),
  async run(tx, ctx, userId, t, a, { host }) {
    const reg = host.connectors ?? kernelConnectors();
    await resendInfoRequestTx(tx, ctx, reg, userId, t, a.request);
    return { item: ticketNo(t.seqNo) };
  },
  async card(tx, userId, t, a) {
    const q = await questionAt(tx, userId, t, 'resend', a.request);
    return itemCard('item.resend_question', t, [
      field('asks', names(q.keys)),
      field('now', tr('ai.card.resend.now')),
      field('after', tr('ai.card.resend.after', { no: t.externalKey ?? ticketNo(t.seqNo) })),
    ]);
  },
});
