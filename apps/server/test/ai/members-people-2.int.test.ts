// 停用成员、作废邀请、关联外部账号各过一遍共用的检查。
import { expect, it } from 'vitest';
import { linkIdentity, unlinkIdentity } from '../../src/actions/members/identities.ts';
import { deactivate, revokeInvite } from '../../src/actions/members/people.ts';
import { checkActions, useBench } from './action-checks.ts';

const bench = useBench();
checkActions([deactivate, revokeInvite, linkIdentity, unlinkIdentity]);

it('没有权限的人说错名字，不告诉他有哪些同事；别的空间的人说名字、给编号都找不到', async () => {
  const b = bench();
  const [mine, other] = [await b.demoSpace(deactivate), await b.demoSpace(deactivate)];
  expect(
    await b.talk(mine, mine.viewer, deactivate, { member: '没这个人', successor: '王敏' }),
  ).toBe('auth.forbidden');
  await b.su.query("update users set display_name = '别家的' where id = $1", [
    other.picked.get('周宁'),
  ]);
  for (const member of ['别家的', other.picked.get('周宁')!])
    expect(await b.talk(mine, mine.userId, deactivate, { member, successor: '王敏' })).toMatch(
      /^member\.(named_)?not_found$/,
    );
}, 60_000);
