// 全局 AI 的说明、安全规则、放行规则：各过一遍共用的检查，再看几条特别的规矩。
import { expect, it } from 'vitest';
import { changeAiSettings, changeAiGuard, revokeAiRule } from '../../src/actions/settings/ai.ts';
import { checkActions, useBench } from './action-checks.ts';

const bench = useBench();
checkActions([changeAiSettings, changeAiGuard, revokeAiRule]);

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
