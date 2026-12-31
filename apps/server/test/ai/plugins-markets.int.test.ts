// 外部市场：加一个、再读一次、移除，各过一遍共用的检查；市场没了，从那里装的插件还能卸载。
import { expect, it } from 'vitest';
import type { ModuleList } from '@cloudcraft/core-protocol';
import { addMarket, removeMarket, syncMarket } from '../../src/actions/plugins/markets.ts';
import { checkActions, useBench } from './action-checks.ts';

const bench = useBench();
checkActions([addMarket, syncMarket, removeMarket]);

it('市场移除以后，从那里装的插件照样能卸载，卸完就不在列表里了', async () => {
  const b = bench();
  const s = await b.demoSpace(removeMarket);
  const list = async () =>
    ((await b.call(s, s.userId, 'GET', '/modules')).body as ModuleList).items;
  const notice = (await list()).find((m) => m.name === '发版通知')!;
  const url = `/modules/${notice.id}`;
  await b.call(s, s.userId, 'POST', `${url}/install`, { body: { host_scopes: [] } });
  await b.call(s, s.userId, 'DELETE', `/plugin-markets/${s.picked.get('团队插件')}`);
  expect((await list()).find((m) => m.id === notice.id)?.state).toBe('enabled');

  const gone = await b.call(s, s.userId, 'DELETE', url);
  expect([gone.status, gone.body ?? null]).toEqual([204, null]);
  expect((await list()).some((m) => m.id === notice.id)).toBe(false);
}, 60_000);
