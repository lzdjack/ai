// 日志在哪里：检查、添加、改名换环境、改位置。各过一遍共用的检查，再看几条特别的规矩。
import { expect, it } from 'vitest';
import { addLog, checkLog, editLog, moveLog } from '../../src/actions/settings/logs.ts';
import { checkActions, useBench } from './action-checks.ts';
import { LOG_LINE } from './demo-logs.ts';

const bench = useBench();
checkActions([checkLog, addLog, editLog, moveLog]);

const stored = async (b: ReturnType<typeof bench>, ws: string) =>
  (
    await b.su.query(
      'select name, remote_source, enabled from log_sources where workspace_id = $1 and deleted_at is null order by name',
      [ws],
    )
  ).rows;

it('读不到的不加也不换；加好的先不给 AI 看；没说清在哪里、说了两处的不做', async () => {
  const b = bench();
  const s = await b.demoSpace(addLog);
  const before = await stored(b, s.workspaceId);
  const add = (more: Record<string, unknown>) =>
    b.talk(s, s.userId, addLog, { project: '商城', name: '新日志', environment: '测试', ...more });
  const at = (service_log: string) => ({ service: '日志平台', service_log });
  expect(await add(at('nothing'))).toBe('log_source.service_unavailable');
  expect(await add({})).toBe('log_source.place_unclear');
  expect(await add({ ...at('pay'), runner: '一号机', paths: ['/a.log'] })).toBe(
    'log_source.place_unclear',
  );
  expect(await add({ service: '没有的', service_log: 'x' })).toBe('log_source.service_not_found');
  expect(await add({ runner: '一号机', paths: ['/data/a.log'] })).toBe('log_source.runner_offline');
  expect(await b.talk(s, s.userId, moveLog, { log: '网关日志', ...at('nothing') })).toBe(
    'log_source.service_unavailable',
  );
  expect(await stored(b, s.workspaceId)).toEqual(before);
  expect(await add(at('pay'))).toBeNull();
  expect(await stored(b, s.workspaceId)).toContainEqual({
    name: '新日志',
    remote_source: 'pay',
    enabled: false,
  });
}, 60_000);

it('AI 试读只知道读不读得到，看不到日志里写了什么', async () => {
  const b = bench();
  const s = await b.demoSpace(checkLog);
  expect(await b.talk(s, s.userId, checkLog, { project: '商城', log: '订单日志' })).toBeNull();
  const { rows } = await b.su.query('select result from action_runs where workspace_id = $1', [
    s.workspaceId,
  ]);
  expect(rows).toHaveLength(1);
  expect(JSON.stringify(rows)).not.toContain(LOG_LINE.slice(5));
}, 60_000);
