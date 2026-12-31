// 部门：各过一遍共用的检查，再看部门里已经有人了，新建它的那次就撤不回来。
import { expect, it } from 'vitest';
import { memberDepartments } from '../../src/actions/members/people.ts';
import { addUnit, deleteUnit, editUnit, unitProjects } from '../../src/actions/members/units.ts';
import { checkActions, useBench } from './action-checks.ts';

const bench = useBench();
checkActions([addUnit, editUnit, unitProjects, deleteUnit]);

it('新部门里已经有人，撤不回来', async () => {
  const b = bench();
  const s = await b.demoSpace(addUnit);
  expect(await b.talk(s, s.userId, addUnit, { name: '运维组' })).toBeNull();
  const [made] = await b.runs(s);
  expect(
    await b.talk(s, s.userId, memberDepartments, { member: '周宁', primary: '运维组' }),
  ).toBeNull();
  expect(await b.undo(s, s.userId, made!.id)).toBe('action.changed_since');
}, 60_000);
