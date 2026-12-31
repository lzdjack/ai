// 全局 AI 的说明、安全规则、放行规则：各过一遍共用的检查，再看几条特别的规矩。
import type { AiSettingsView } from '@cloudcraft/core-protocol';
import { expect, it } from 'vitest';
import { changeAiSettings, changeAiGuard, revokeAiRule } from '../../src/actions/settings/ai.ts';
import { switchAiAction } from '../../src/actions/index.ts';
import { checkActions, useBench } from './action-checks.ts';

const bench = useBench();
checkActions([changeAiSettings, changeAiGuard, switchAiAction, revokeAiRule]);

it('不让 AI 做的那一个：找得到但写着关了，叫了也不做，等人点的时候关掉的也不做；人点按钮照常，别的照做', async () => {
  const b = bench();
  const s = await b.demoSpace(changeAiGuard);
  const sw = (on: boolean, userId = s.userId) =>
    b.talk(s, userId, switchAiAction, { action: '改 AI 的说明、开关和上限', on });
  const change = { learn_from_feedback: false };
  expect(await sw(false, s.viewer)).toBe('auth.forbidden');

  // 出了卡还没点就关掉了
  expect(
    await b.talk(s, s.userId, changeAiSettings, change, {
      unasked: {
        by: 'pc',
        card: () =>
          b.call(s, s.userId, 'PUT', `/actions/${changeAiSettings.id}/ai`, { body: { on: false } }),
      },
    }),
  ).toBe('ai.action_off');
  expect(await b.talk(s, s.userId, changeAiSettings, change)).toBe('ai.action_off');
  expect(await b.find(s, s.userId, '别让 AI 从打回里自己学了')).toContain(changeAiSettings.id);
  // 别的不受影响，人自己点按钮也不受影响
  expect(await b.talk(s, s.userId, changeAiGuard, { max_changes: 5 })).toBeNull();
  const { rev } = (await b.call(s, s.userId, 'GET', '/ai-settings')).body as AiSettingsView;
  const pressed = await b.call(s, s.userId, 'PATCH', '/ai-settings', { body: { ...change, rev } });
  expect(pressed.status).toBe(200);

  expect(await sw(true)).toBeNull();
  expect(await b.talk(s, s.userId, changeAiSettings, { learn_from_feedback: true })).toBeNull();
}, 60_000);

it('「AI 只能看」打开以后，AI 自己关不掉，人在页面上能关；没有权限的只能收回自己的规则', async () => {
  const b = bench();
  const s = await b.demoSpace(changeAiGuard);
  await b.lookOnly(s, true);
  expect(await b.talk(s, s.userId, changeAiGuard, { read_only: false })).toBe('ai.read_only');
  await b.lookOnly(s, false);
  expect(await b.talk(s, s.viewer, revokeAiRule, { rule: '推送修复分支' })).toBe(
    'ai.rule_named_not_found',
  );
  await b.su.query("update ai_allow_rules set owner_user_id = $1 where action = '推送修复分支'", [
    s.viewer,
  ]);
  expect(await b.talk(s, s.viewer, revokeAiRule, { rule: '推送修复分支' })).toBeNull();
}, 60_000);

it('确认卡写着改之前和改之后；最近几次里被拦的次数不能比次数还多', async () => {
  const b = bench();
  const s = await b.demoSpace(changeAiGuard);
  const card = await b.cardFor(s, changeAiGuard, { tiers: { external_write: 'direct' } });
  expect(card.fields).toEqual([{ label: '对外写', value: '每次问发起人 → 直接做' }]);
  expect(
    await b.talk(s, s.userId, changeAiGuard, {
      auto_review: { stop_window: 10, stop_in_window: 11 },
    }),
  ).toBe('ai.guard_window');
}, 60_000);

it('说一句就能改用量上限；没写到的上限不动，用量只有管理员能看', async () => {
  const b = bench();
  const s = await b.demoSpace(changeAiSettings);
  const before = (await b.call(s, s.userId, 'GET', '/ai-settings')).body as AiSettingsView;
  const args = { limits: { month_tokens: 50_000_000 } };
  const card = await b.cardFor(s, changeAiSettings, args);
  expect(card.fields).toEqual([
    { label: '整个空间，每个月最多用', value: '不设上限 → 50,000,000 Token' },
  ]);
  expect(await b.talk(s, s.userId, changeAiSettings, args)).toBeNull();
  const after = (await b.call(s, s.userId, 'GET', '/ai-settings')).body as AiSettingsView;
  expect(after.limits).toEqual({ ...before.limits, month_tokens: 50_000_000 });
  expect((await b.call(s, s.userId, 'GET', '/ai-usage')).status).toBe(200);
  expect((await b.call(s, s.viewer, 'GET', '/ai-usage')).status).toBe(403);
}, 60_000);
