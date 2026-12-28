// 服务器日志的设置：各过一遍共用的检查，再看「让 AI 多看到一点」是不是每次都先确认。
import crypto from 'node:crypto';
import type { LogSourceList } from '@cloudcraft/core-protocol';
import { expect, it } from 'vitest';
import { deleteLog, logSettings, openLogs } from '../../src/actions/settings/logs.ts';
import { checkActions, useBench } from './action-checks.ts';

const bench = useBench();
checkActions([logSettings, openLogs, deleteLog]);

it('让 AI 多看到日志的，不能当成普通的改设置混过去；页面上存，按改了什么记成哪一种', async () => {
  const b = bench();
  const s = await b.demoSpace(logSettings);
  for (const more of [{ mask_less: ['traceId'] }, { on: ['订单日志'] }])
    expect(await b.talk(s, s.userId, logSettings, { project: '商城', ...more })).toBe(
      'action.bad_args',
    );
  expect(await b.talk(s, s.userId, logSettings, { project: '商城' })).toBe('action.nothing_said');
  const url = `/projects/${s.projectId}/log-s`;
  const now = (await b.call(s, s.userId, 'GET', `${url}ources`)).body as LogSourceList;
  const id = s.picked.get('订单日志')!;
  const body = { rev: now.rev, ...now.settings, enabled: { [id]: true } };
  const key = crypto.randomUUID();
  for (let i = 0; i < 2; i++) {
    // 网络不好又送来一遍，得到的是上次的结果
    const r = await b.call(s, s.userId, 'PUT', `${url}ettings`, { body, key });
    expect(b.refusal(r)).toBeNull();
    expect((r.body as LogSourceList).items.find((x) => x.id === id)!.enabled).toBe(true);
  }
  expect((await b.runs(s)).map((r) => r.action)).toEqual(['settings.open_logs']);
}, 60_000);
