// 话题、确认卡、动态（docs/10 §6.2）：都是本人自己的，直接做。
import { Type } from 'typebox';
import type { Tx } from '../../db/client.ts';
import { openTopic, sendAiCardToPc, waitingCardsOf } from '../../service/ai-colleague-service.ts';
import { feedOf, markAllFeedRead, markFeedRead } from '../../service/ai-feed-service.ts';
import { ticketsNamed } from '../../service/assistant-tools.ts';
import { ApiFailure } from '../../service/errors.ts';
import { tr } from '../../service/i18n.ts';
import { namedIn } from '../../service/named.ts';
import { defineAction, refusalFrom } from '../define.ts';
import { ID, said } from '../settings/targets.ts';
import { SPACE } from '../space.ts';
import { closed, mine } from './targets.ts';

const space = { ...mine, level: 'direct', on: SPACE, ref: null } as const;

/** 说的是哪一条动态；没说就是没读的全部 */
const itemNamed = async (tx: Tx, userId: string, name: string) =>
  namedIn(await feedOf(tx, { userId }, !ID.test(name)), name, 'feed.named');
const itemText = async (tx: Tx, userId: string, name?: string) =>
  name ? (await itemNamed(tx, userId, name)).name : tr('ai.card.feed_all');

export const readFeed = defineAction({
  ...space,
  id: 'colleague.read_feed',
  fix: 'none',
  description: '把 AI 同事的动态标成已读：一条，或者还没读的全部。动态是定时和主动检查的结果。',
  use_when: '人说动态看过了、都标成已读。',
  not_for: '把铃铛里的通知标成已读；关掉主动检查；删定时。',
  examples: [
    { say: 'AI 的动态我都看过了，标成已读', args: {} },
    { say: '「早上的汇总」那条动态标成已读', args: { item: '早上的汇总' } },
  ],
  input: Type.Object(
    { item: Type.Optional(said('哪一条，用动态的标题；不写就是没读的全部')) },
    closed,
  ),
  check: (tx, userId, _w, a) => refusalFrom(async () => a?.item && itemNamed(tx, userId, a.item)),
  async run(tx, ctx, userId, _w, { item }) {
    const who = { userId, workspaceId: ctx.workspaceId };
    const what = await itemText(tx, userId, item);
    if (item) await markFeedRead(tx, who, (await itemNamed(tx, userId, item)).id);
    else await markAllFeedRead(tx, who);
    return { what };
  },
  card: async (tx, userId, _w, { item }) => ({
    text: tr('ai.card.read_feed', { what: await itemText(tx, userId, item) }),
    fields: [],
  }),
});

/** 说的是哪一张；没说就是最近的那张 */
async function cardNamed(tx: Tx, userId: string, name?: string) {
  const all = await waitingCardsOf(tx, userId);
  if (!all.length || (name && ID.test(name) && !all.some((x) => x.id === name)))
    throw new ApiFailure(404, 'ai.card_gone');
  return name ? namedIn(all, name, 'ai.card') : all[0]!;
}

export const sendCard = defineAction({
  ...space,
  id: 'colleague.send_card',
  fix: 'none',
  description:
    '给本人的电脑发一条提醒，点开就到等他确认的那张卡。卡还是要他自己点，这里不替他确认。',
  use_when: '人在手机上，说等确认的那件事到电脑上再点、发到电脑上。',
  not_for: '替他点确认；把一张单发到电脑上看；给别人发消息。',
  examples: [
    { say: '「删掉示例执行器」那张确认我回电脑上点，提醒我一下', args: { card: '删掉示例执行器' } },
    { say: '等我确认的那张卡发到我电脑上', args: {} },
  ],
  input: Type.Object(
    { card: Type.Optional(said('哪张确认卡，用卡上的话；不写就是最近的一张')) },
    closed,
  ),
  check: (tx, userId, _w, a) => refusalFrom(() => cardNamed(tx, userId, a?.card)),
  async run(tx, ctx, userId, _w, { card }) {
    const it = await cardNamed(tx, userId, card);
    await sendAiCardToPc(tx, ctx, userId, it);
    return { what: it.name };
  },
  card: async (tx, userId, _w, { card }) => ({
    text: tr('ai.card.send_card', { what: (await cardNamed(tx, userId, card)).name }),
    fields: [],
  }),
});

async function itemId(tx: Tx, item: string) {
  if (ID.test(item)) return item;
  const t = (await ticketsNamed(tx, [item])).found[0];
  if (!t) throw new ApiFailure(404, 'ticket.not_found');
  return t.id;
}

export const newTopic = defineAction({
  ...space,
  id: 'colleague.new_topic',
  fix: 'none',
  description:
    '开一个新话题，在话题列表里。可以是关于一张单的：同一张单只有一个话题，已经有了就是原来那个。开了以后要他自己点进去说。',
  use_when: '人说另开一个话题、单独聊某件事或者某张单。',
  not_for: '提一个新问题、建工单；开始修一张单；在后台派一个任务。',
  examples: [
    { say: '另开一个话题，叫「周报」', args: { title: '周报' } },
    { say: '再开一个话题聊接口改版', args: { title: '接口改版' } },
  ],
  input: Type.Object(
    {
      title: Type.Optional(
        Type.String({ minLength: 1, maxLength: 200, description: '话题叫什么' }),
      ),
      item: Type.Optional(said('关于哪张单，用单号，例如 M-8')),
      skill_id: Type.Optional(Type.String({ format: 'uuid' })),
      setup: Type.Optional(Type.Boolean()),
    },
    closed,
  ),
  page_only: ['skill_id', 'setup'],
  check: (tx, _userId, _w, a) => refusalFrom(async () => a?.item && itemId(tx, a.item)),
  async run(tx, ctx, userId, _w, { item, ...rest }) {
    const { row, fresh } = await openTopic(
      tx,
      { userId, workspaceId: ctx.workspaceId },
      { ...rest, ...(item ? { work_item_id: await itemId(tx, item) } : {}) },
    );
    return { topic_id: row.id, already: !fresh, what: row.title ?? tr('aic.topic.untitled') };
  },
  card: async (_tx, _userId, _w, { title, item }) => ({
    text: tr('ai.card.new_topic', { what: title ?? item ?? tr('aic.topic.untitled') }),
    fields: [],
  }),
});
