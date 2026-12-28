// 发布配置：过一遍共用的检查，再看只说一半的、说不清的、锁住的。
import { expect, it } from 'vitest';
import type { ReleaseSettingsView } from '@cloudcraft/core-protocol';
import { releaseSetup } from '../../src/actions/settings/release.ts';
import { checkActions, useBench } from './action-checks.ts';

const bench = useBench();
checkActions([releaseSetup]);

it('只说一项的只改那一项；没说清哪个仓库、没有这个人、没选平台的不改；改成不发布，谁来做还留着', async () => {
  const b = bench();
  const s = await b.demoSpace(releaseSetup);
  const press = async (more: Record<string, unknown>) =>
    b.refusal(
      await b.call(s, s.userId, 'PUT', `/projects/${s.projectId}/release-config`, {
        body: { repo_id: s.picked.get('demo/web'), ...more },
      }),
    );
  const now = async () =>
    (
      (await b.call(s, s.userId, 'GET', `/projects/${s.projectId}/release-config`))
        .body as ReleaseSettingsView
    ).items[0]!;
  const ask = (more: Record<string, unknown>) =>
    b.talk(s, s.userId, releaseSetup, { project: '商城', ...more });

  const deploy = { test: './deploy.sh test', prod: './deploy.sh prod' };
  expect(
    await press({
      provider_connector_id: s.picked.get('自动发布'),
      target_ref: { deploy, timeout_minutes: 20 },
    }),
  ).toBeNull();
  // 只换测试环境的命令，正式环境的和超时照旧
  expect(await ask({ target: { deploy: { test: 'pnpm run deploy' } } })).toBeNull();
  expect((await now()).config!.target_ref).toEqual({
    deploy: { ...deploy, test: 'pnpm run deploy' },
    timeout_minutes: 20,
  });

  expect(await ask({})).toBe('action.nothing_said');
  expect(await ask({ main_reviewers: { type: 'users', users: ['没有这个人'] } })).toBe(
    'release_config.person_not_found',
  );
  expect(await ask({ main_reviewers: { type: 'users' } })).toBe('release_config.policy_invalid');
  expect(await ask({ retest_policy: { type: 'anyone' } })).toBe('release_config.policy_invalid');
  expect(await ask({ target: { timeout_minutes: 'x' } })).toBe('release_config.target_invalid');
  expect(await b.talk(s, s.userId, releaseSetup, { project: '会员', test_branch: 'dev' })).toBe(
    'release_config.repo_unclear',
  );
  expect(
    await b.talk(s, s.userId, releaseSetup, {
      project: '会员',
      repo: 'demo/shop',
      target: { timeout_minutes: 5 },
    }),
  ).toBe('release_config.no_connector');

  expect(await ask({ main_reviewers: { type: 'users', users: ['王敏'] } })).toBeNull();
  expect(await ask({ connector: null })).toBeNull();
  const after = await now();
  expect(after.config).toBeNull();
  expect(after.policies.main_reviewers).toEqual({
    type: 'users',
    users: [s.picked.get('王敏')],
  });
}, 60_000);
