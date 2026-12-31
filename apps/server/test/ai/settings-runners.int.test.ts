// 执行器的操作：各过一遍共用的检查，再看停用的不能再改、别的空间的碰不到、令牌不给 AI。
import { expect, it } from 'vitest';
import {
  drainRunner,
  renameRunnerAction,
  revokeRunnerAction,
  runnerAddress,
  runnerComputers,
} from '../../src/actions/settings/runners.ts';
import { checkActions, useBench } from './action-checks.ts';

const bench = useBench();
checkActions([renameRunnerAction, drainRunner, runnerComputers]);

it('停用以后就不能再改了；说名字也找不到它', async () => {
  const b = bench();
  const s = await b.demoSpace(drainRunner);
  const id = s.picked.get('一号机')!;
  expect(await b.talk(s, s.userId, revokeRunnerAction, { runner: '一号机' })).toBeNull();
  for (const [a, more] of [
    [drainRunner, { pause: true }],
    [renameRunnerAction, { name: '新名字' }],
    [runnerComputers, { enabled: true }],
    [revokeRunnerAction, {}],
  ] as const) {
    expect(await b.talk(s, s.userId, a, { runner: id, ...more }), a.id).toBe('runner.revoked');
    expect(await b.talk(s, s.userId, a, { runner: '一号机', ...more }), a.id).toBe(
      'runner.named_not_found',
    );
  }
}, 60_000);

it('地址写得不对的不存；别的空间的执行器，说名字、给编号都找不到', async () => {
  const b = bench();
  const [mine, other] = [await b.demoSpace(drainRunner), await b.demoSpace(drainRunner)];
  await b.su.query("update runners set name = '别家的' where id = $1", [
    other.picked.get('一号机'),
  ]);
  expect(await b.talk(mine, mine.userId, runnerAddress, { url: 'https://me:pw@cc.test' })).toBe(
    'runner.connect_url_invalid',
  );
  const theirs = await b.watching(other, async () => {
    for (const runner of ['别家的', other.picked.get('一号机')!])
      expect(await b.talk(mine, mine.userId, drainRunner, { runner, pause: true })).toMatch(
        /^runner\.(named_)?not_found$/,
      );
    return null;
  });
  expect(theirs.changes).toEqual({});
}, 60_000);
