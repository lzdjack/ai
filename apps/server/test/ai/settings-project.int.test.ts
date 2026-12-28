// 项目自己的几样设置、移除仓库、删项目：各过一遍共用的检查，再看后来又改过的不撤、有单在修的不删、只管这一个项目的人能做哪些。
import { expect, it } from 'vitest';
import { sendBack } from '../../src/actions/item/send-back.ts';
import { tryBuild } from '../../src/actions/settings/checks.ts';
import {
  keepEvidence,
  noOwner,
  removeProject,
  removeRepo,
  toggleSkill,
} from '../../src/actions/settings/project.ts';
import { checkActions, useBench } from './action-checks.ts';

const bench = useBench();
checkActions([noOwner, toggleSkill, keepEvidence, removeRepo, removeProject]);

it('后来又改过同一样的，不撤回，改的是别的不挡着', async () => {
  const b = bench();
  const s = await b.demoSpace(noOwner);
  const project = '商城';
  expect(await b.talk(s, s.userId, noOwner, { project, policy: 'wait' })).toBeNull();
  expect(await b.talk(s, s.userId, keepEvidence, { project, keep_days: 60 })).toBeNull();
  expect(await b.talk(s, s.userId, noOwner, { project, policy: 'auto' })).toBeNull();
  const [first, keep, last] = await b.runs(s);
  expect(await b.undo(s, s.userId, first!.id)).toBe('action.changed_since');
  expect(await b.undo(s, s.userId, keep!.id)).toBe('action.cannot_undo');
  expect(await b.undo(s, s.userId, last!.id)).toBeNull();
  expect(await b.nowOf(s, noOwner)).toContainEqual({
    t: 'projects',
    row: expect.objectContaining({ no_owner_policy: 'wait', evidence_keep_days: 60 }),
  });
}, 60_000);

it('说得不全、找不到的，说清楚，不猜', async () => {
  const b = bench();
  const s = await b.demoSpace(noOwner);
  const project = '商城';
  for (const [a, more, no] of [
    [keepEvidence, {}, 'action.nothing_said'],
    [noOwner, { policy: 'fallback' }, 'project.fallback_owner_required'],
    [noOwner, { policy: 'fallback', owner: '李四' }, 'project.owner_not_found'],
    [toggleSkill, { skill: '不存在的', on: true }, 'skill.named_not_found'],
    [removeProject, { project: '不存在的' }, 'project.named_not_found'],
  ] as const)
    expect(await b.talk(s, s.userId, a, { project, ...more }), a.id).toBe(no);
  expect(await b.runs(s)).toEqual([]);
}, 60_000);

it('还有单在修，项目删不了', async () => {
  const b = bench();
  const s = await b.demoSpace(sendBack);
  await b.su.query("update rounds set status = 'fixing' where workspace_id = $1", [s.workspaceId]);
  expect(await b.talk(s, s.userId, removeProject, { project: '商城' })).toBe('project.busy');
}, 60_000);

it('只能管这一个项目的人：改得了这个项目的设置，做不了要管整个空间的', async () => {
  const b = bench();
  const s = await b.demoSpace(noOwner);
  await b.su.query(
    `insert into role_bindings (workspace_id, user_id, permission_key, scope_type, scope_id)
     values ($1, $2, 'core:projects:manage', 'project', $3)`,
    [s.workspaceId, s.viewer, s.projectId],
  );
  const project = '商城';
  expect(await b.talk(s, s.viewer, noOwner, { project, policy: 'wait' })).toBeNull();
  for (const [a, more] of [
    [tryBuild, { project }],
    [removeProject, { project }],
    [removeRepo, { repo: 'demo/web' }],
  ] as const)
    expect(await b.talk(s, s.viewer, a, more), a.id).toBe('auth.forbidden');
}, 60_000);
