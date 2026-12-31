// 测试连接、改连接设置、改 AI 能看哪些代码：各过一遍共用的检查，再看几条特别的规矩。
import { expect, it } from 'vitest';
import { aiCode, editConnector, testConnector } from '../../src/actions/settings/connectors.ts';
import { checkActions, useBench } from './action-checks.ts';
import { dialed } from './demo-platforms.ts';

const bench = useBench();
checkActions([testConnector, editConnector, aiCode]);

const of = async (b: ReturnType<typeof bench>, id: string) =>
  (await b.su.query('select config, status, ai_access from connectors where id = $1', [id]))
    .rows[0];

it('测试只连存着的地址，说了别的地址也不会把令牌发过去', async () => {
  const b = bench();
  const s = await b.demoSpace(testConnector);
  dialed.length = 0;
  expect(
    await b.talk(s, s.userId, testConnector, {
      connector: '示例工单源',
      config: { base_url: 'http://evil.test' },
    }),
  ).toBeTruthy();
  expect(dialed.map((x) => x.address)).not.toContain('http://evil.test');
}, 60_000);

it('连不上的设置不保存；没有的设置名说得出有哪几项；换了地址，AI 能看的分组清掉', async () => {
  const b = bench();
  const s = await b.demoSpace(editConnector);
  const id = s.picked.get('示例代码库')!;
  const edit = (config: object) =>
    b.talk(s, s.userId, editConnector, { connector: '示例代码库', config });
  const before = await of(b, id);
  expect(await edit({ base_url: 'http://down.test' })).toBe('connector.verify_failed');
  expect(await edit({ addr: 'http://new.test' })).toBe('connector.setting_unknown');
  expect(await of(b, id)).toEqual(before);
  expect(await edit({ base_url: 'http://new.test' })).toBeNull();
  expect(await of(b, id)).toMatchObject({
    config: { base_url: 'http://new.test' },
    ai_access: { mode: 'attached', groups: [] },
  });
}, 60_000);

it('列不出仓库的连接器没有 AI 能看哪些代码；一个分组不能套着另一个；去掉最后一个就只看接进来的', async () => {
  const b = bench();
  const s = await b.demoSpace(aiCode);
  const change = (connector: string, args: object) =>
    b.talk(s, s.userId, aiCode, { connector, ...args });
  const add = (path: string) => ({ add: [{ path, level: 'look' }] });
  expect(await change('示例工单源', add('web'))).toBe('connector.no_repo_list');
  expect(await change('示例代码库', add('shop/pay'))).toBe('connector.ai_groups_invalid');
  expect(await change('示例代码库', { remove: ['nobody'] })).toBe('connector.ai_group_not_found');
  expect(await change('示例代码库', { remove: ['shop'] })).toBeNull();
  expect((await of(b, s.picked.get('示例代码库')!)).ai_access).toEqual({
    mode: 'attached',
    groups: [],
  });
}, 60_000);
