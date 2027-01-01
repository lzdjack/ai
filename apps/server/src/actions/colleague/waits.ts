// 登记等待（docs/10 §17.13 第 18 条）：几件事都到了、或者到了时间，再回这段对话接着做。等到以后要确认的照样出卡。
import { AI_WAIT_UNTIL } from '@cloudcraft/core-protocol';
import { Type, type Static } from 'typebox';
import type { Tx } from '../../db/client.ts';
import { NotFoundError } from '../../db/write.ts';
import {
  cancelWait,
  createWait,
  defaultHours,
  DEFAULT_WAIT_SETTINGS,
  plannedWait,
  waitText,
  whenText,
  type NewWait,
} from '../../service/wait-service.ts';
import { tr } from '../../service/i18n.ts';
import { defineAction, type ActionHost } from '../define.ts';
import { list, row, said } from '../settings/targets.ts';
import { SPACE } from '../space.ts';
import { closed, mine, WAIT } from './targets.ts';

const Input = Type.Object(
  {
    items: Type.Optional(
      Type.Array(said('单号，或者开任务时给的编号、任务的名字'), {
        minItems: 1,
        maxItems: 10,
        description: '等哪几件；和 at 只写一个',
      }),
    ),
    until: Type.Optional(
      Type.Enum([...AI_WAIT_UNTIL], {
        description:
          '等到什么程度，写了 items 就要写：ready 都做完了，等他看；approved 他都点了通过，接着要发测试、发布的用这个，没通过的发不了；usable 都发出去能用了。没有单号的任务只有 ready',
      }),
    ),
    at: Type.Optional(
      Type.String({
        format: 'date-time',
        description: '等到哪一刻，带时区的完整时间；只说「上午」的按 09:00',
      }),
    ),
    next: Type.String({
      minLength: 1,
      maxLength: 500,
      description: '等到以后做什么，照他的原话写全：做哪件事、对哪几张单',
    }),
    due_at: Type.Optional(
      Type.String({
        format: 'date-time',
        description: '等 items 最晚等到哪一刻，到了还没齐就告诉他；他没说就不写，是 1 天',
      }),
    ),
    chat: Type.Optional(Type.String({ format: 'uuid' })),
  },
  closed,
);
const asked = (a: Static<typeof Input>): NewWait => ({
  sessionId: a.chat ?? null,
  items: a.items,
  until: a.until,
  at: a.at,
  next: a.next,
  dueAt: a.due_at,
});
const limits = (host: ActionHost) => host.waits ?? DEFAULT_WAIT_SETTINGS;
const planned = (tx: Tx, a: Static<typeof Input>, host: ActionHost) =>
  plannedWait(tx, asked(a), limits(host));

export const wait = defineAction({
  ...mine,
  id: 'colleague.wait',
  fix: 'remove',
  description:
    '登记一条等待：几件事都到了，或者到了某个时间，系统在这段对话里叫你，你再接着做 next。登记完用一句话告诉他在等什么，不要自己守着反复查。等到以后要他确认的照样会问他。有一件不做了，或者到期还没齐，系统也会告诉你。最长 7 天，更久的提议建一个只跑一次的定时。',
  use_when: '人说这几件都好了再做什么、等它发完再做什么、到某个时候提醒他一句或者接着做。',
  not_for:
    '只想知道一件事做完了没有（从这段对话开的，做完自己会回来说，不用登记）；每天、每周重复的，到点在后台查一遍再汇总的（建定时）；现在就能做的。',
  examples: [
    {
      say: 'M-8 和 M-12 都做好了再发测试',
      args: { items: ['M-8', 'M-12'], until: 'approved', next: '把 M-8 和 M-12 发测试' },
    },
    {
      say: 'M-3、M-21 都能用了以后，提醒我去回复客户',
      args: { items: ['M-3', 'M-21'], until: 'usable', next: '提醒他去回复客户' },
    },
  ],
  input: Input,
  page_only: ['chat'],
  chat: 'chat',
  level: 'direct',
  on: SPACE,
  ref: null,
  check: async () => null,
  async run(tx, ctx, userId, _w, a, { host, spoken }) {
    // 只在对话里登记：等到了要回到那段对话
    if (!a.chat) throw new NotFoundError();
    const p = await planned(tx, a, host);
    const said = { sessionId: a.chat, next: a.next, entryId: spoken?.entryId ?? null };
    const id = await createWait(tx, ctx.workspaceId, said, p);
    return {
      wait_id: id,
      what: await waitText(tx, userId, p),
      items: p.items.map((x) => ({ item: x.no ?? x.title, state: x.state })),
      due_at: p.dueAt.toISOString(),
    };
  },
  async card(tx, userId, _w, a, host) {
    const p = await planned(tx, a, host);
    return {
      text: tr('ai.card.wait', { what: await waitText(tx, userId, p) }),
      fields: [
        ...(p.items.length ? [row('wait_items', list(p.items.map((x) => x.no ?? x.title)))] : []),
        row('wait_next', a.next),
        // 没说等多久的从点头那一刻算，卡上写多久，不写哪一刻
        ...(p.items.length
          ? [
              row(
                'wait_due',
                a.due_at
                  ? await whenText(tx, userId, p.dueAt)
                  : tr('ai.card.wait_hours', { hours: defaultHours(limits(host)) }),
              ),
            ]
          : []),
      ],
    };
  },
});

export const dropWait = defineAction({
  ...mine,
  id: 'colleague.cancel_wait',
  fix: 'again',
  description: '取消一条登记过的等待，以后不再为它叫你。等的那几件事照常做。',
  use_when: '人说不用等了、不用提醒了。',
  not_for: '停掉正在做的任务；删掉或者停掉一个定时。',
  examples: [
    { say: '等它们都好了再发测试那个，不用等了', args: { wait: '发测试' } },
    { say: '不用提醒我回复客户了', args: { wait: '回复客户' } },
  ],
  input: Type.Object({ wait: said('哪一条，用它的编号，或者等到以后要做的事里的几个字') }, closed),
  level: 'direct',
  on: WAIT,
  ref: 'wait',
  check: async () => null,
  async run(tx, _ctx, _userId, w) {
    await cancelWait(tx, w.id);
    return { what: w.text };
  },
  card: async (_tx, _userId, w) => ({
    text: tr('ai.card.cancel_wait', { what: w.text }),
    fields: [],
  }),
});
