// 我的账号：过一遍共用的检查；只动自己的；AI 说的话里没有「个性化」写了什么；密码、令牌不对的存不上。
import type { AiGuardView, Me, PersonalAccountRow } from '@cloudcraft/core-protocol';
import { expect, it } from 'vitest';
import { aiReach, changeMyPassword, changePreferences } from '../../src/actions/me/account.ts';
import {
  checkAccount,
  removeAccount,
  saveAccount,
} from '../../src/actions/me/platform-accounts.ts';
import { checkActions, useBench } from './action-checks.ts';
import { saveGuard } from './guard-setting.ts';

const bench = useBench();
checkActions([
  changePreferences,
  aiReach,
  saveAccount,
  checkAccount,
  removeAccount,
  changeMyPassword,
]);

it('语言和主题只改自己的；没有的主题说有哪些；「个性化」改了只说改了，不说写的什么', async () => {
  const b = bench();
  const s = await b.demoSpace(changePreferences);
  const me = async (who: string) => (await b.call(s, who, 'GET', '/v1/me')).body as Me;
  const was = await me(s.userId);
  expect(await b.talk(s, s.viewer, changePreferences, { locale: 'en-US' })).toBeNull();
  expect((await me(s.viewer)).locale).toBe('en-US');
  expect(await me(s.userId)).toEqual(was);
  const set = (args: object) => b.talk(s, s.userId, changePreferences, args as never);
  expect(await set({ theme_id: '星空' })).toBe('account.theme_not_found');
  expect(await set({ theme_id: null })).toBeNull();
  expect((await me(s.userId)).theme_id).toBeNull();
  expect(await set({ ai_instructions: '叫我老板' })).toBe('action.bad_args');

  const card = await b.cardFor(s, changePreferences, { ai_instructions: '说话短一点' });
  expect(JSON.stringify(card)).not.toContain('说话短一点');
  const saved = await b.call(s, s.userId, 'PATCH', '/v1/me/preferences', {
    body: { ai_instructions: '说话短一点' },
    key: 'only-once',
  });
  expect((saved.body as Me).ai_instructions).toBe('说话短一点');
  const { rows } = await b.su.query(
    "select 1 from action_runs where workspace_id = $1 and action_runs::text like '%说话短一点%'",
    [s.workspaceId],
  );
  expect(rows).toEqual([]);
}, 60_000);

it('AI 能替我做什么：只改说到的几项；空间没开的，卡上写明打开了也用不了', async () => {
  const b = bench();
  const s = await b.demoSpace(aiReach);
  const mine = async (who = s.userId) =>
    (await b.call(s, who, 'GET', '/ai-guard')).body as AiGuardView;
  const set = (args: object) => b.talk(s, s.userId, aiReach, args as never);
  expect(await set({ computer: false, external_messages: false })).toBeNull();
  expect(await set({ computer: true })).toBeNull();
  expect((await mine()).my_off).toEqual(['external_messages']);
  expect((await mine(s.viewer)).my_off).toEqual([]);
  const refused = await b.call(s, s.userId, 'PUT', '/ai-guard/mine/code-host-write', {
    body: { on: true },
  });
  expect(b.refusal(refused)).toBe('ai.code_host_write_unacknowledged');

  const { rev, guard } = await mine();
  await saveGuard(b.db, s.userId, s.workspaceId, {
    rev,
    guard: { ...guard, capabilities: { ...guard.capabilities, external_messages: false } },
  });
  const card = await b.cardFor(s, aiReach, { external_messages: true });
  expect(card.fields.map((f) => f.value).join()).toContain('空间没开');
}, 60_000);

it('平台账号：试不过的不存；没存过的试不了、删不了；别人看不到我存了没有', async () => {
  const b = bench();
  const s = await b.demoSpace(saveAccount);
  const args = { connector: '示例代码库' };
  expect(await b.talk(s, s.userId, checkAccount, args)).toBe('account.not_set');
  expect(await b.talk(s, s.userId, removeAccount, args)).toBe('account.not_set');
  // 没有个人账号这回事的平台，不出表单
  expect(await b.talk(s, s.userId, saveAccount, { connector: '自动发布' })).toBe(
    'account.not_supported',
  );
  const url = `/me/accounts/${s.picked.get('示例代码库')}`;
  const put = (credential: object) => b.call(s, s.userId, 'PUT', url, { body: { credential } });
  const lives = (at: string) =>
    b.su.query(
      "update connectors set config = jsonb_build_object('base_url', $2::text) where id = $1",
      [s.picked.get('示例代码库'), at],
    );
  await lives('http://down.test');
  expect(b.refusal(await put({ token: 'mine' }))).toBe('account.verify_failed');
  await lives('http://old.test');
  expect((await put({ token: 'mine' })).status).toBe(200);
  const set = async (who: string) =>
    ((await b.call(s, who, 'GET', '/me/accounts')).body as { items: PersonalAccountRow[] }).items
      .filter((x) => x.account)
      .map((x) => x.connector_id);
  expect(await set(s.userId)).toEqual([s.picked.get('示例代码库')]);
  expect(await set(s.viewer)).toEqual([]);
  expect(await b.talk(s, s.viewer, removeAccount, args)).not.toBeNull();
  expect(await set(s.userId)).toHaveLength(1);
}, 60_000);

it('登录密码：现在的密码不对、新的太简单，都改不了；改完给一份新的登录', async () => {
  const b = bench();
  const s = await b.demoSpace(changeMyPassword);
  const change = (current_password: string, password: string) =>
    b.call(s, s.userId, 'POST', '/v1/me/password', { body: { current_password, password } });
  expect(b.refusal(await change('not-it', 'another-Passw0rd-2'))).toBe('auth.password_wrong');
  expect(b.refusal(await change('old-Passw0rd-1', '12345678'))).toBe('auth.password_weak');
  expect(await b.runs(s)).toEqual([]);
  const done = await change('old-Passw0rd-1', 'another-Passw0rd-2');
  expect(done.status).toBe(200);
  expect(done.body).toMatchObject({ access_token: expect.any(String) });
  const { rows } = await b.su.query('select * from action_runs where workspace_id = $1', [
    s.workspaceId,
  ]);
  expect(rows).toHaveLength(1);
  expect(JSON.stringify(rows)).not.toContain('Passw0rd');
}, 60_000);
