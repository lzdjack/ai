// 进别的空间：过一遍共用的检查；卡上写清楚是哪个空间、要不要等人同意；做完人还在原来的空间里。
import type { MyDomainJoin } from '@cloudcraft/core-protocol';
import { expect, it } from 'vitest';
import { acceptInvite, createSpace, joinSpace, withdrawJoin } from '../../src/actions/me/spaces.ts';
import { checkActions, useBench } from './action-checks.ts';

const bench = useBench();
checkActions([joinSpace, withdrawJoin, acceptInvite, createSpace]);

it('申请加入：要管理员同意的写明白，能直接进的马上进；没有空间认这个邮箱就做不了；看卡不算申请过', async () => {
  const b = bench();
  const s = await b.demoSpace(joinSpace);
  const said = async () => (await b.cardFor(s, joinSpace, {})).fields.map((f) => f.value).join();
  const asks = async () =>
    (await b.su.query('select 1 from workspace_domain_joins where user_id = $1', [s.userId]))
      .rowCount;
  expect(await said()).toBe('要等那边的管理员同意');
  expect((await b.cardFor(s, joinSpace, {})).text).toBe(`申请加入「${s.slug}co」`);
  await b.su.query("update workspace_domains set join_mode = 'direct' where workspace_id = $1", [
    s.picked.get('别的空间'),
  ]);
  expect(await said()).toBe('直接加入，不用等人同意');
  expect(await asks()).toBe(0);
  expect(await b.talk(s, s.viewer, joinSpace, {})).toBe('domain_join.none');

  expect(await b.talk(s, s.userId, joinSpace, {})).toBeNull();
  const now = (await b.call(s, s.userId, 'GET', '/v1/me/domain-join')).body as MyDomainJoin;
  expect(now.join?.status).toBe('joined');
  expect((await b.runs(s)).map((r) => r.action)).toEqual(['me.join_space']);
  // 已经在里面了
  expect(await b.talk(s, s.userId, joinSpace, {})).toBe('domain_join.none');
  expect(await b.talk(s, s.userId, withdrawJoin, {})).toBe('domain_join.not_waiting');
}, 60_000);

it('邀请码不对的不出卡；地址被占了的建不了，什么都没留下', async () => {
  const b = bench();
  const s = await b.demoSpace(acceptInvite);
  const wrong = await b.watching(s, () =>
    b.talk(s, s.userId, acceptInvite, { invitation: 'CC-AAAA-BBBB-CCCC' }),
  );
  expect(wrong).toEqual({ refused: expect.stringMatching(/^invitation\./), changes: {} });
  const card = await b.cardFor(s, acceptInvite, { invitation: s.picked.get('邀请码') });
  expect(card.text).toBe(`加入「${s.slug}co」`);
  expect(card.fields.map((f) => f.label)).toEqual(['邀请人', '角色', '能看的项目']);

  const taken = await b.watching(s, () =>
    b.talk(s, s.userId, createSpace, { name: '重名', slug: s.slug }),
  );
  expect(taken).toEqual({ refused: 'workspace.slug_taken', changes: {} });
}, 60_000);
