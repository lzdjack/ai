// 环境账号的操作：加账号、换密码只出表单，改名字和数据权限直接做；密码不进对话，也不进记录。
import { expect, it } from 'vitest';
import { accountPassword, addAccount, editAccount } from '../../src/actions/settings/accounts.ts';
import { checkActions, useBench } from './action-checks.ts';

const bench = useBench();
checkActions([addAccount, accountPassword, editAccount]);

it('没填密码的不算换过；用 Cookie 登录的没有账号名可改；别的空间的账号碰不到', async () => {
  const b = bench();
  const [s, other] = [await b.demoSpace(editAccount), await b.demoSpace(editAccount)];
  const url = `/projects/${s.projectId}/env-accounts/${s.picked.get('买家')}`;
  const patch = (body: object, at = url) => b.call(s, s.userId, 'PATCH', at, { body });
  expect(b.refusal(await patch({ credential_type: 'password' }))).toBe(
    'env_account.secret_required',
  );
  expect(b.refusal(await patch({ credential_type: 'cookie', secret: 'sid=1' }))).toBeNull();
  const rename = { account: '买家', account_name: 'buyer09' };
  expect(await b.talk(s, s.userId, editAccount, rename)).toBe('env_account.cookie_no_name');
  const theirs = await b.watching(other, async () => {
    const at = `/projects/${s.projectId}/env-accounts/${other.picked.get('买家')}`;
    expect(b.refusal(await patch({ role_name: '别家的' }, at))).toBe('env_account.not_found');
    return null;
  });
  expect(theirs.changes).toEqual({});
}, 60_000);
