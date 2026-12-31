// AI 同事能访问的网址、放行被拦下的一次、看截图的模型、试模型、检查执行器连接地址：各过一遍共用的检查，再看几条特别的规矩。
import { expect, it } from 'vitest';
import type { AiEgressView } from '@cloudcraft/core-protocol';
import { aiSites, aiVision, releaseAiAction, tryAi } from '../../src/actions/settings/ai-reach.ts';
import { checkRunnerAddress } from '../../src/actions/settings/runners.ts';
import { checkActions, useBench } from './action-checks.ts';
import { demoProxy } from './settings-bench.ts';

const bench = useBench();
checkActions([aiSites, releaseAiAction, aiVision, tryAi, checkRunnerAddress]);

const TYPED = 'typed-by-a-person-4821';

it('密钥只有人能填：封好了存，操作记录里没有原文；AI 不能带密钥，也不能把带密钥的规则换到别的地址', async () => {
  const b = bench();
  const s = await b.demoSpace(aiSites);
  const egress = async () => (await b.call(s, s.userId, 'GET', '/ai-egress')).body as AiEgressView;
  const v = await egress();
  const [r] = v.rules;
  const saved = await b.call(s, s.userId, 'PUT', '/ai-egress', {
    body: {
      rev: v.rev,
      upload_limit_mb: v.upload_limit_mb,
      rules: [
        {
          id: r!.id,
          host: r!.host,
          path_prefix: '/',
          write: false,
          kinds: ['task'],
          secret_env: 'API_KEY',
          secret_value: TYPED,
          note: '',
        },
      ],
    },
  });
  expect(saved.status).toBe(200);
  expect((await egress()).rules[0]!.secret).toMatchObject({ env: 'API_KEY' });
  for (const table of ['action_runs', 'events', 'ai_settings', 'secret_items']) {
    const { rows } = await b.su.query(`select x::text as row from ${table} x`);
    expect(JSON.stringify(rows), table).not.toContain(TYPED);
  }

  const at = r!.host;
  expect(
    await b.talk(s, s.userId, aiSites, { change: [{ site: at, host: 'other.example.com' }] }),
  ).toBe('ai_egress.secret_moves');
  expect(await b.talk(s, s.userId, aiSites, { secrets: { 0: 'x' } })).toBe('action.bad_args');
  // 只改别的，原来的密钥还在
  expect(await b.talk(s, s.userId, aiSites, { change: [{ site: at, write: true }] })).toBeNull();
  expect((await egress()).rules[0]).toMatchObject({ write: true, secret: { env: 'API_KEY' } });
  expect(await b.talk(s, s.userId, aiSites, { remove: ['没有的地址'] })).toBe(
    'ai_egress.rule_not_found',
  );
  expect(await b.talk(s, s.userId, aiSites, {})).toBe('action.nothing_said');
}, 60_000);

it('能力开关、底线拦下的放不了；要验证本人的，跟 AI 说也放不了；别的空间的碰不到', async () => {
  const b = bench();
  const [s, other] = [await b.demoSpace(releaseAiAction), await b.demoSpace(releaseAiAction)];
  const id = s.picked.get('清理旧分支')!;
  await b.su.query(`update ai_blocked_actions set kind = 'capability' where id = $1`, [id]);
  expect(await b.talk(s, s.userId, releaseAiAction, { blocked: id })).toBe('ai.cannot_release');
  expect(await b.talk(s, s.userId, releaseAiAction, { blocked: '清理旧分支' })).toBe(
    'ai.blocked_not_found',
  );
  const irreversible = s.picked.get('给客户群发通知')!;
  await b.su.query(
    `update ai_blocked_actions set kind = 'later', tier = 'irreversible' where id = $1`,
    [irreversible],
  );
  expect(await b.talk(s, s.userId, releaseAiAction, { blocked: irreversible })).toBe(
    'ai.later_strong_auth',
  );
  const theirs = await b.watching(other, async () => {
    expect(
      await b.talk(s, s.userId, releaseAiAction, { blocked: other.picked.get('清理旧分支')! }),
    ).toBe('ai.blocked_not_found');
    return null;
  });
  expect(theirs.changes).toEqual({});
}, 60_000);

it('小图看不对的模型不打开，说出看成了什么', async () => {
  const b = bench();
  const s = await b.demoSpace(aiVision);
  const was = demoProxy.try;
  demoProxy.try = async () => ({ ok: false, ms: 5, error: 'wrong_digits', said: '12' });
  try {
    const r = await b.call(s, s.userId, 'PUT', '/ai-settings/vision', {
      body: { model: 'model-a', on: true },
    });
    expect(r.body).toMatchObject({ error: 'wrong_digits', said: '12' });
    const { rows } = await b.su.query<{ v: { model: string }[] }>(
      'select vision_models as v from ai_settings where workspace_id = $1',
      [s.workspaceId],
    );
    expect(rows[0]!.v.map((x) => x.model)).toEqual(['model-b']);
  } finally {
    demoProxy.try = was;
  }
}, 60_000);
