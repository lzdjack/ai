// TeamAgentSettings 校验单测（docs/06 §16.18.3、07 §9.2 AC9a）：
// 缺字段补默认值、越界值拒收、问法清理并禁链接。
import { describe, expect, it } from 'vitest';
import {
  DEFAULT_TEAM_AGENT_SETTINGS,
  containsLink,
  parseTeamAgentSettings,
  readTeamAgentSettings,
} from './api-team-agent.ts';

describe('TeamAgentSettings 校验与默认值补齐', () => {
  it('空对象与缺字段补全默认值（含嵌套 apply / ask / ask.keys）', () => {
    expect(readTeamAgentSettings(null)).toEqual(DEFAULT_TEAM_AGENT_SETTINGS);
    expect(readTeamAgentSettings({})).toEqual(DEFAULT_TEAM_AGENT_SETTINGS);

    const partial = parseTeamAgentSettings({
      wait_before_fix_min: 0,
      apply: { severity: 'auto' },
      ask: {
        mode: 'confirm',
        keys: {
          account: { on: false },
          error_text: { on: true, wording: '请把 **报错文字** 复制过来' },
        },
      },
    });
    expect(partial.ok).toBe(true);
    if (!partial.ok) return;
    expect(partial.value).toEqual({
      ...DEFAULT_TEAM_AGENT_SETTINGS,
      wait_before_fix_min: 0,
      apply: { ...DEFAULT_TEAM_AGENT_SETTINGS.apply, severity: 'auto' },
      ask: {
        mode: 'confirm',
        max_per_ticket: 2,
        keys: {
          ...DEFAULT_TEAM_AGENT_SETTINGS.ask.keys,
          account: { on: false, wording: null },
          error_text: { on: true, wording: '请把 报错文字 复制过来' },
        },
      },
    });
  });

  it('越界值、非法枚举和未知字段全部拒收', () => {
    const cases: unknown[] = [
      'not-an-object',
      { unknown_key: 1 },
      { wait_before_fix_min: -1 },
      { wait_before_fix_min: 11 },
      { wait_before_fix_min: 1.5 },
      { hourly_limit: 0 },
      { hourly_limit: 501 },
      { apply: { labels: 'force' } },
      { apply: { extra: 'auto' } },
      { skill: { id: 'builtin', version: 0 } },
      { labels: Array.from({ length: 21 }, (_, i) => `标签${i}`) },
      { labels: ['一二三四五六七八九十甲乙丙'] }, // 13 字
      { labels: ['   '] },
      { ask: { mode: 'always' } },
      { ask: { max_per_ticket: 0 } },
      { ask: { max_per_ticket: 4 } },
      { ask: { keys: { unknown_key: { on: true } } } },
      { ask: { keys: { repro_steps: { wording: '字'.repeat(61) } } } },
    ];
    for (const c of cases) {
      const r = parseTeamAgentSettings(c);
      expect(r.ok, `expected rejection for ${JSON.stringify(c)}`).toBe(false);
    }
  });

  it('问法拒绝包含链接，普通文字做清理并去重标签', () => {
    for (const bad of [
      '请看 https://evil.example/doc',
      '访问 http://127.0.0.1:8080',
      '打开 www.example.com 填表',
      '点击 [这里](https://evil.example)',
      '<a href="https://evil.example">点我</a>',
      'mailto:admin@example.com',
    ]) {
      expect(containsLink(bad)).toBe(true);
      const r = parseTeamAgentSettings({
        ask: { keys: { repro_steps: { wording: bad } } },
      });
      expect(r.ok, `expected link rejection for ${bad}`).toBe(false);
    }

    const ok = parseTeamAgentSettings({
      name: '  <b>分诊助手</b>\u200b ',
      labels: ['前端', '前端', '`后端`'],
      ask: { keys: { account: { wording: '  请写一下 > 使用的账号  ' } } },
    });
    expect(ok.ok).toBe(true);
    if (!ok.ok) return;
    expect(ok.value.name).toBe('分诊助手');
    expect(ok.value.labels).toEqual(['前端', '后端']);
    expect(ok.value.ask.keys.account.wording).toBe('请写一下 > 使用的账号');
  });
});
