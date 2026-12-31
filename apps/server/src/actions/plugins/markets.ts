// 外部市场：加一个、马上再读一次、移除。做事的代码在 service/plugin-market-service.ts。
import { AddMarketRequest } from '@cloudcraft/core-protocol';
import { eq, sql } from 'drizzle-orm';
import { Type } from 'typebox';
import { pluginPackages } from '../../db/schema/index.ts';
import { tr } from '../../service/i18n.ts';
import {
  addMarket as add,
  assertNewMarket,
  removeMarket as remove,
  syncMarketNow,
  type MarketRead,
  type Read,
} from '../../service/plugin-market-service.ts';
import { defineAction, refusalFrom } from '../define.ts';
import { Rev, row, said } from '../settings/targets.ts';
import { SPACE } from '../space.ts';
import { MARKET, settingsOf } from './targets.ts';

const closed = { additionalProperties: false };
const same = { page: 'plugins', permission: 'core:plugins:import', whole_space: true } as const;
const MarketRef = said('哪个外部市场，用人说的名字或地址；人没说就先问');
const A = AddMarketRequest.properties;

export const addMarket = defineAction({
  ...same,
  id: 'plugins.add_market',
  fix: 'remove',
  description:
    '加一个外部插件市场：读一个 Git 仓库里的插件清单，里面的插件会出现在市场里，以后每天自动再读。私有仓库的令牌由人在页面上填。',
  use_when: '人给了一个仓库地址，说把它当插件市场加进来。',
  not_for: '安装某一个插件；接入一个服务；给项目接代码仓库。',
  examples: [
    {
      say: '把 https://git.example.com/tools/plugins.git 加成插件市场',
      args: { url: 'https://git.example.com/tools/plugins.git' },
    },
    {
      say: '加一个外部市场 https://git.example.com/tools/plugins.git，用 stable 分支',
      args: { url: 'https://git.example.com/tools/plugins.git', branch: 'stable' },
    },
    {
      say: '我们组的插件都放在 https://git.example.com/team/market.git，导进来',
      args: { url: 'https://git.example.com/team/market.git' },
    },
  ],
  input: Type.Object(
    {
      url: { ...A.url, description: '仓库的地址，照人给的写' },
      branch: Type.Optional({ ...A.branch, description: '哪个分支；人没说就不写' }),
      token: A.token,
    },
    closed,
  ),
  by_person: ['token'],
  level: 'confirm',
  on: SPACE,
  ref: null,
  check: (tx, _userId, _w, a) => refusalFrom(async () => a && (await assertNewMarket(tx, a))),
  repeat: 'safe',
  prepare: (host, who, _w, a): Promise<MarketRead> => host.vault.setting(who, 'market_new', a),
  async run(tx, ctx, userId, _w, a, { host, prepared }) {
    const req = { url: a.url, ...(a.branch ? { branch: a.branch } : {}) };
    const m = await add(tx, ctx, settingsOf(host), userId, req, prepared);
    return { name: m.name, market_id: m.id };
  },
  card: async (_tx, _userId, _w, a) => ({
    text: tr('ai.card.plugin.add_market'),
    fields: [
      row('address', a.url),
      ...(a.branch ? [row('plugin_branch', a.branch)] : []),
      row('note', tr('ai.card.plugin.market_note')),
    ],
  }),
});

export const syncMarket = defineAction({
  ...same,
  id: 'plugins.sync_market',
  fix: 'none',
  description: '马上再读一次外部插件市场，新加的、改过的插件现在就出现；不用等每天自动读的那一次。',
  use_when: '人说刷新、同步某个外部市场，或者说市场里还没看到刚加的插件。',
  not_for: '升级装着的插件；加一个新的市场；收一次工单。',
  examples: [
    { say: '刷新一下团队插件市场', args: { market: '团队插件' } },
    { say: '团队插件那个市场再读一次，我刚加了新的', args: { market: '团队插件' } },
    { say: '同步团队插件市场', args: { market: '团队插件' } },
  ],
  input: Type.Object({ market: MarketRef }, closed),
  level: 'direct',
  repeat: 'safe',
  on: MARKET,
  ref: 'market',
  check: async () => null,
  prepare: (host, who, m): Promise<Read> => host.vault.setting(who, 'market', m.id),
  async run(tx, ctx, userId, m, _a, { host, prepared }) {
    const after = await syncMarketNow(tx, ctx, settingsOf(host), userId, m.id, prepared);
    return { name: after.name, market_id: m.id };
  },
  card: async (_tx, _userId, m) => ({
    text: tr('ai.card.plugin.sync_market', { name: m.name }),
    fields: [row('address', m.url)],
  }),
});

export const removeMarket = defineAction({
  ...same,
  id: 'plugins.remove_market',
  fix: 'again',
  description:
    '移除一个外部插件市场，它的插件从市场里消失，存着的令牌一起删掉。已经装上的还能用，直到卸载。',
  use_when: '人说某个外部市场不要了、去掉。',
  not_for: '卸载插件；删掉自己做的插件；断开连接器。',
  examples: [
    { say: '把团队插件这个市场去掉', args: { market: '团队插件' } },
    { say: '外部市场「团队插件」不用了', args: { market: '团队插件' } },
    { say: '移除团队插件市场', args: { market: '团队插件' } },
  ],
  input: Type.Object({ market: MarketRef, rev: Rev }, closed),
  page_only: ['rev'],
  level: 'confirm',
  on: MARKET,
  ref: 'market',
  check: async () => null,
  async run(tx, ctx, userId, m, a) {
    await remove(tx, ctx, userId, m.id, a.rev);
    return { name: m.name };
  },
  async card(tx, _userId, m) {
    const [n] = await tx
      .select({ n: sql<number>`count(*)::int` })
      .from(pluginPackages)
      .where(sql`${eq(pluginPackages.marketId, m.id)} and ${pluginPackages.deletedAt} is null`);
    return {
      text: tr('ai.card.plugin.remove_market', { name: m.name }),
      fields: [
        row('address', m.url),
        row('removed', tr('ai.card.plugin.market_takes', { n: n!.n })),
        row('plugin_kept', tr('ai.card.plugin.market_keeps')),
      ],
    };
  },
});
