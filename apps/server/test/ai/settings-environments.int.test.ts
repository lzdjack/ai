// 环境、环境账号和三种检查：各过一遍共用的检查，再看代号怎么起、撤回会不会抽掉别人在用的、密码在不在记录里、别的空间的碰不碰得到。
import { expect, it } from 'vitest';
import { checkAccounts, recheck, tryBuild } from '../../src/actions/settings/checks.ts';
import {
  addEnvironment,
  addProduction,
  deleteAccount,
} from '../../src/actions/settings/environments.ts';
import { args, checkActions, useBench } from './action-checks.ts';
import { SECRET } from './settings-bench.ts';

const bench = useBench();
checkActions([recheck, checkAccounts, tryBuild, addEnvironment, addProduction, deleteAccount]);

const first = args(addEnvironment.examples[0]!);

it('代号照网址起，重了加数字；加上以后有人挂了账号，就不撤回，说清楚是哪个', async () => {
  const b = bench();
  const s = await b.demoSpace(addEnvironment);
  expect(await b.talk(s, s.userId, addEnvironment, first)).toBeNull();
  expect(await b.talk(s, s.userId, addEnvironment, { ...first, name: '灰度二' })).toBeNull();
  const { rows } = await b.su.query<{ id: string; code: string }>(
    `select id, env_code as code from environments where workspace_id = $1 and env_code like 'gray%' order by 2`,
    [s.workspaceId],
  );
  expect(rows.map((x) => x.code)).toEqual(['gray', 'gray-2']);
  // 自己说了代号、又重了的，不替他换
  expect(await b.talk(s, s.userId, addEnvironment, { ...first, env_code: 'gray' })).toBe(
    'environment.code_taken',
  );
  await b.su.query('update env_accounts set environment_id = $1 where id = $2', [
    rows[0]!.id,
    s.picked.get('客服'),
  ]);
  const runs = await b.runs(s);
  expect(await b.undo(s, s.userId, runs[0]!.id)).toBe('action.changed_since');
  expect(await b.undo(s, s.userId, runs[1]!.id)).toBeNull();
}, 60_000);

it('AI 填不了「把密码销毁」；对话、确认卡、操作记录里都没有密码', async () => {
  const b = bench();
  const s = await b.demoSpace(deleteAccount);
  expect(await b.talk(s, s.userId, deleteAccount, { account: '买家', purge_secret: true })).toBe(
    'action.bad_args',
  );
  expect(await b.talk(s, s.userId, deleteAccount, { account: '买家' })).toBeNull();
  expect(await b.talk(s, s.userId, checkAccounts, { project: '商城' })).toBeNull();
  const { rows } = await b.su.query<{ name: string }>(
    `select table_name as name from information_schema.columns
      where table_schema = 'public' and column_name = 'workspace_id'`,
  );
  const found: string[] = [];
  for (const { name } of rows) {
    const { rowCount } = await b.su.query(
      `select 1 from "${name}" x where workspace_id = $1 and position($2 in to_jsonb(x)::text) > 0`,
      [s.workspaceId, SECRET],
    );
    if (rowCount) found.push(name);
  }
  expect(found).toEqual([]);
}, 60_000);

it('别的空间的项目、账号：说名字、给编号都找不到，数据没变', async () => {
  const b = bench();
  const [mine, other] = [await b.demoSpace(recheck), await b.demoSpace(recheck)];
  await b.su.query("update projects set name = '别家' where id = $1", [other.projectId]);
  const theirs = await b.watching(other, async () => {
    for (const project of ['别家', other.projectId])
      expect(await b.talk(mine, mine.userId, addEnvironment, { ...first, project })).toMatch(
        /^project\.(named_)?not_found$/,
      );
    expect(
      await b.talk(mine, mine.userId, deleteAccount, { account: other.picked.get('买家')! }),
    ).toBe('env_account.not_found');
    const r = await b.call(mine, mine.userId, 'POST', `/projects/${other.projectId}/environments`, {
      body: { name: '灰度', entry_url: 'https://gray.test', env_code: 'x', env_tier: 'dev' },
    });
    expect(b.refusal(r)).toBe('project.not_found');
    return null;
  });
  expect(theirs.changes).toEqual({});
}, 60_000);
