// 检查代码、重新识别、添加代码仓：各过一遍共用的检查，再看几条特别的规矩。
import { expect, it } from 'vitest';
import { addRepos, checkCode, readRepoSetup } from '../../src/actions/settings/repos.ts';
import { checkActions, useBench } from './action-checks.ts';

const bench = useBench();
checkActions([checkCode, readRepoSetup, addRepos]);

it('没说加哪个：说得出平台上有哪些；平台上没有的加不了；同一个加两遍还是一个，只能看', async () => {
  const b = bench();
  const s = await b.demoSpace(addRepos);
  const add = (repos?: string[]) =>
    b.talk(s, s.userId, addRepos, { connector: '示例代码库', ...(repos ? { repos } : {}) });
  expect(await add()).toBe('repo.say_which');
  expect(await add(['web/nobody'])).toBe('repo.remote_not_found');
  expect(await add(['web'])).toBe('repo.remote_ambiguous');
  expect(await add(['web/pay'])).toBeNull();
  expect(await add(['web/pay'])).toBeNull();
  const { rows } = await b.su.query(
    "select access_mode from repos where workspace_id = $1 and path = 'web/pay' and deleted_at is null",
    [s.workspaceId],
  );
  expect(rows).toEqual([{ access_mode: 'read_only' }]);
}, 60_000);

it('没连平台的代码仓不能检查，也不能重新识别', async () => {
  const b = bench();
  const s = await b.demoSpace(checkCode);
  for (const a of [checkCode, readRepoSetup])
    expect(await b.talk(s, s.userId, a, { repo: 'demo/admin' })).toBe('repo.no_connector');
}, 60_000);
