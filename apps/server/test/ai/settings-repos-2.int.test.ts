// 改构建设置、允许改代码、换代码来源：各过一遍共用的检查，再看几条特别的规矩。
import { expect, it } from 'vitest';
import { codeSource, repoAccess, repoSettings } from '../../src/actions/settings/repos.ts';
import { checkActions, useBench } from './action-checks.ts';
import type { Args } from './action-stages.ts';
import { dialed } from './demo-platforms.ts';

const bench = useBench();
checkActions([repoSettings, repoAccess, codeSource]);

it('没说改什么不做；没放进项目的代码仓没有构建设置，只读时也不能换项目', async () => {
  const b = bench();
  const s = await b.demoSpace(repoSettings);
  const say = (a: Parameters<typeof b.talk>[2], args: Args) => b.talk(s, s.userId, a, args);
  expect(await say(repoSettings, { repo: 'demo/web' })).toBe('action.nothing_said');
  expect(await say(repoAccess, { repo: 'demo/web' })).toBe('action.nothing_said');
  expect(await say(repoSettings, { repo: 'demo/admin', test_command: 'x' })).toBe(
    'repo.no_project',
  );
  expect(await say(repoAccess, { repo: 'demo/lib', access_mode: 'read_only' })).toBeNull();
  expect(await say(repoAccess, { repo: 'demo/admin', project: '商城' })).toBe('repo.read_only');
}, 60_000);

it('连不上的地址不换；共用的连接器不动，也不把它的令牌带到新地址', async () => {
  const b = bench();
  const s = await b.demoSpace(codeSource);
  const move = (repo: string, url: string) => b.talk(s, s.userId, codeSource, { repo, url });
  const shared = () =>
    b.su
      .query('select config, secret_id from connectors where id = $1', [s.picked.get('示例代码库')])
      .then((r) => r.rows[0]);
  const before = await shared();
  expect(await move('demo/lib', 'https://down.test/lib.git')).toBe('connector.verify_failed');
  dialed.length = 0;
  expect(await move('demo/lib', 'https://git.new.test/lib.git')).toBeNull();
  expect(dialed.map((x) => x.token)).toEqual([undefined]);
  expect(await shared()).toEqual(before);
  // 自己的 Git 连接就地改，存着的令牌接着用
  dialed.length = 0;
  expect(await move('demo/shop', 'https://git.new.test/shop.git')).toBeNull();
  expect(dialed).toMatchObject([{ address: 'https://git.new.test/shop.git' }]);
  expect(dialed[0]!.token).toBeTruthy();
}, 60_000);
