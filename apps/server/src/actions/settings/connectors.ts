// 连接器和来源采集：立即采集直接做；删规则、删连接器先确认，能在「操作记录」里恢复。连一个新的要填令牌，由人在页面上做。
import { Type } from 'typebox';
import type { Tx } from '../../db/client.ts';
import { tr } from '../../service/i18n.ts';
import { collectable, collectNow, deleteTrigger } from '../../service/intake-service.ts';
import { deleteConnector, removableConnector } from '../../service/source-service.ts';
import { defineAction, refusalFrom } from '../define.ts';
import { beforeAfter, CONNECTOR, row, said, TICKET_SOURCE, TRIGGER } from './targets.ts';

const closed = { additionalProperties: false };
const Reason = Type.Optional(
  Type.String({ maxLength: 200, description: '人说了为什么才写；没说就不写' }),
);

export const collectNowAction = defineAction({
  id: 'settings.collect_now',
  page: 'sources',
  description:
    '让一个收单的连接器现在就去平台上收一次新单，不等下一次定时。只是排上队，收到几张要过一会儿看「来源采集」。',
  use_when: '人说现在就收一次单、重试采集，或者刚在平台上提了单想马上进来。',
  not_for: '试一下采集条件能收到哪些单；改采集条件；手动新建一张工单。',
  examples: [
    { say: '示例工单源现在收一次单', args: { connector: '示例工单源' } },
    { say: '刚提了个 Bug，让示例工单源马上去采', args: { connector: '示例工单源' } },
    { say: '示例工单源采集失败了，重试一下', args: { connector: '示例工单源' } },
  ],
  input: Type.Object({ connector: said('哪个收单的连接器，用人说的名字；不止一个就先问') }, closed),
  level: 'direct',
  permission: 'core:connectors:manage',
  on: TICKET_SOURCE,
  ref: 'connector',
  check: (_tx, _userId, c) => refusalFrom(async () => collectable(c)),
  async run(tx, ctx, _userId, c) {
    await collectNow(tx, ctx, c);
    return { connector: c.name };
  },
  card: async (_tx, _userId, c) => ({
    text: tr('ai.card.collect_now', { name: c.name }),
    fields: [row('connector', c.name)],
  }),
});

export const deleteTriggerAction = defineAction({
  id: 'settings.delete_trigger',
  page: 'sources',
  description:
    '删掉一条采集规则，以后不再按它收单。已经收进来的工单不动；能在「操作记录」里恢复，恢复后从那时开始收，中间漏的不补。',
  use_when: '人说某个项目不用再从某个平台收单了。',
  not_for: '只是改采集条件；删掉整个连接器；删已经收进来的工单。',
  examples: [
    { say: '商城不用再从示例工单源收单了', args: { rule: '商城 · 示例工单源' } },
    { say: '不分项目的那条采集规则不要了', args: { rule: '不分项目' } },
    { say: '把商城的采集规则删了', args: { rule: '商城' } },
  ],
  input: Type.Object(
    { rule: said('哪一条采集规则：项目 · 连接器；没指定项目的叫「不分项目」'), reason: Reason },
    closed,
  ),
  level: 'confirm',
  permission: 'core:projects:manage',
  whole_space: true,
  on: TRIGGER,
  ref: 'rule',
  check: async () => null,
  async run(tx, ctx, _userId, t, a) {
    const { event_id } = await deleteTrigger(tx, ctx, t.id, a);
    return { rule: t.name, event_id };
  },
  card: async (_tx, _userId, t) => ({
    text: tr('ai.card.delete_trigger', { rule: t.name }),
    fields: beforeAfter(tr('ai.card.delete_trigger.now'), tr('ai.card.delete_trigger.after')),
  }),
});

const accountsUnder = (tx: Tx, id: string) => removableConnector(tx, id).then((x) => x.length);

export const deleteConnectorAction = defineAction({
  id: 'settings.delete_connector',
  page: 'connectors',
  description:
    '删掉一个共用的连接器，各人接在它下面的个人账号也一起删。还有仓库或发布配置在用就删不了。能在「操作记录」里恢复；人说密钥泄露了，就同时把存着的密钥销毁，这个恢复不了。',
  use_when: '人说某个连接器不要了、要断开，或者它的密钥泄露了要马上作废。',
  not_for: '先停用一阵子；换密钥；只删一条采集规则；把仓库从项目里移掉。',
  examples: [
    { say: '备用工单源不用了，删掉', args: { connector: '备用工单源' } },
    {
      say: '备用工单源的密钥泄露了，删掉它，密钥也销毁',
      args: { connector: '备用工单源', purge_secret: true },
    },
    { say: '断开备用工单源这个连接器', args: { connector: '备用工单源' } },
  ],
  input: Type.Object(
    {
      connector: said('哪个连接器，用人说的名字；不止一个就先问'),
      purge_secret: Type.Optional(
        Type.Boolean({ description: '人说密钥泄露了才写 true：马上销毁存着的密钥，恢复不了' }),
      ),
      reason: Reason,
    },
    closed,
  ),
  level: 'confirm',
  permission: 'core:connectors:manage',
  on: CONNECTOR,
  ref: 'connector',
  check: (tx, _userId, c) => refusalFrom(() => removableConnector(tx, c.id)),
  async run(tx, ctx, _userId, c, a) {
    const { event_id } = await deleteConnector(tx, ctx, c.id, a);
    return { connector: c.name, event_id };
  },
  card: async (tx, _userId, c, a) => ({
    text: tr('ai.card.delete_connector', { name: c.name }),
    fields: [
      ...beforeAfter(
        tr('ai.card.delete_connector.now', { count: await accountsUnder(tx, c.id) }),
        tr('ai.card.delete_connector.after'),
      ),
      row('secret', tr(`ai.card.delete_connector.${a.purge_secret ? 'purge' : 'keep'}`)),
    ],
  }),
});
