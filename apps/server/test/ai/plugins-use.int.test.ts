// 给自己装上、回滚按钮用哪个、往插件里存记录、插件自己的设置和密钥：各过一遍共用的检查，再试只有这里有的规矩。
import { expect, it } from 'vitest';
import { keepRecord, link, slot, useMyself } from '../../src/actions/plugins/reach.ts';
import { fillSecret, settings } from '../../src/actions/plugins/settings.ts';
import { checkActions, useBench } from './action-checks.ts';
import { SECRET } from './settings-bench.ts';

const bench = useBench();
checkActions([useMyself, slot, link, keepRecord, settings, fillSecret]);

const VISITS = '客户回访';

it('密钥不经过 AI：说给它听也不填；人在表单里填的，做过的记录、操作记录、插件列表里都没有', async () => {
  const b = bench();
  const s = await b.demoSpace(settings);
  const told = { plugin: VISITS, values: { 回访密钥: SECRET } };
  expect(await b.talk(s, s.userId, settings, told)).toBe('plugin_settings.secret_by_person');

  expect(await b.talk(s, s.userId, fillSecret, { plugin: VISITS })).toBeNull();
  const put = await b.call(s, s.userId, 'PUT', '/modules/visits/settings', {
    body: { scope: 'workspace', values: { key: SECRET } },
  });
  expect(put.status).toBe(200);
  const listed = await b.call(s, s.userId, 'GET', '/modules');
  const { rows } = await b.su.query<{ all: string }>(
    `select (select string_agg(r::text, '') from action_runs r where workspace_id = $1) ||
            (select string_agg(e::text, '') from events e where workspace_id = $1) as all`,
    [s.workspaceId],
  );
  expect(rows[0]!.all).toContain('plugins.fill_secret');
  for (const x of [rows[0]!.all, JSON.stringify([put.body, listed.body])])
    expect(x).not.toContain(SECRET);
}, 60_000);

it('清空的设置能撤回来；清空以后又填过，就不动它', async () => {
  const b = bench();
  const every = async (s: Awaited<ReturnType<typeof b.demoSpace>>, value: unknown) =>
    b.talk(s, s.userId, settings, { plugin: VISITS, values: { 回访间隔: value } });
  const now = async (s: Awaited<ReturnType<typeof b.demoSpace>>) =>
    (
      (await b.call(s, s.userId, 'GET', '/modules/visits/settings')).body as {
        workspace: { values: Record<string, unknown> };
      }
    ).workspace.values;
  const undo = async (s: Awaited<ReturnType<typeof b.demoSpace>>) =>
    b.undo(s, s.userId, (await b.runs(s))[0]!.id);

  const s = await b.demoSpace(settings);
  expect(await every(s, null)).toBeNull();
  expect(await now(s)).toEqual({});
  expect(await undo(s)).toBeNull();
  expect(await now(s)).toEqual({ every: 5 });

  const other = await b.demoSpace(settings);
  await every(other, null);
  await every(other, 9);
  expect(await undo(other)).toBe('action.changed_since');
  expect(await now(other)).toEqual({ every: 9 });
}, 60_000);
