// 定时、主动检查：过一遍共用的检查；撤回以后下一次照改回来的时间算；工具和 Skill 改不了；没权限查的说清楚。
import type { AiRoutineList } from '@cloudcraft/core-protocol';
import { expect, it } from 'vitest';
import { checkNow, proactive } from '../../src/actions/colleague/proactive.ts';
import { dropRoutine, editRoutine, newRoutine } from '../../src/actions/colleague/routines.ts';
import { checkActions, useBench } from './action-checks.ts';

const bench = useBench();
checkActions([newRoutine, editRoutine, dropRoutine, proactive, checkNow]);

it('只管自己的定时；时间写得不对、没有这份 Skill，出卡以前就说', async () => {
  const b = bench();
  const s = await b.demoSpace(editRoutine);
  expect(await b.talk(s, s.viewer, editRoutine, { routine: '早报', title: '晚报' })).toBe(
    'routine.named_not_found',
  );
  const url = `/ai/routines/${s.picked.get('早报')}`;
  expect((await b.call(s, s.viewer, 'PATCH', url, { body: { status: 'paused' } })).status).toBe(
    404,
  );
  const base = { title: '看一眼', prompt: '看一眼', tools: ['find_tickets'] };
  const make = (more: object) => b.talk(s, s.userId, newRoutine, { ...base, ...more } as never);
  expect(await make({ kind: 'daily' })).toBe('routine.bad_rule');
  expect(await make({ kind: 'once', at: '2020-01-01T09:00:00+08:00' })).toBe('routine.never');
  expect(await make({ kind: 'daily', time: '09:00', skill: '没有这份' })).toBe('routine.no_skill');
  const { body } = await b.call(s, s.userId, 'GET', '/ai/routines');
  expect((body as AiRoutineList).items.map((x) => x.title).sort()).toEqual(
    ['早报', '周五查发布'].sort(),
  );
}, 60_000);

it('停着的时候改时间不会跑起来；接着跑才算下一次', async () => {
  const b = bench();
  const s = await b.demoSpace(editRoutine);
  const say = (args: object) =>
    b.talk(s, s.userId, editRoutine, { routine: '早报', ...args } as never);
  const now = async () =>
    ((await b.call(s, s.userId, 'GET', '/ai/routines')).body as AiRoutineList).items.find(
      (x) => x.title === '早报',
    )!;
  expect(await say({ status: 'paused' })).toBeNull();
  expect(await say({ kind: 'hourly', every_hours: 2, time: '08:00' })).toBeNull();
  expect(await now()).toMatchObject({
    status: 'paused',
    next_at: null,
    rule: { kind: 'hourly', every_hours: 2, time: '08:00' },
  });
  expect(await say({ status: 'active' })).toBeNull();
  const after = await now();
  expect(after.status).toBe('active');
  expect(Date.parse(after.next_at!) - Date.now()).toBeLessThanOrEqual(10 * 3_600_000);
}, 60_000);

it('采集和执行器出错的只有管理员能查；一分钟只能查一次', async () => {
  const b = bench();
  const s = await b.demoSpace(proactive);
  expect(await b.talk(s, s.viewer, proactive, { checks: ['ops_health'] })).toBe(
    'ai.proactive.admin_only',
  );
  expect(await b.talk(s, s.userId, checkNow, {})).toBeNull();
  expect(await b.talk(s, s.userId, checkNow, {})).toBe('ai.proactive.cooldown');
}, 60_000);
