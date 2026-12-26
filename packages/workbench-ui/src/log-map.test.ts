// 服务器日志怎么说（06 §16.23.1、01 §10.25）：没找到、没搜完、没查成是三件事，只有第一件能写「没找到」。
import type { LogLookup, LogSourceList, LogSourceRow } from '@cloudcraft/core-protocol';
import type { Translate } from '@cloudcraft/ui-kit';
import { expect, it } from 'vitest';
import zh from '../../../i18n/zh-CN.json';
import { NEW_LOG, changesOf, draftOf, locationOf, sameLocation } from './log-draft.ts';
import {
  codePlace,
  entryParts,
  foundShort,
  foundText,
  lastLookText,
  logSpan,
  lookupRail,
  lookupVM,
  noLogs,
} from './log-map.ts';

const t = ((k: string, v: Record<string, unknown> = {}) =>
  (zh as Record<string, string>)[k]!.replace(/\{(\w+)\}/g, (_, n: string) =>
    String(v[n]),
  )) as Translate;
const at = (d: number, h: number, m: number) => new Date(2026, 11, d, h, m).toISOString();
const now = new Date(2026, 11, 25, 14, 5);
const look = (over: Partial<LogLookup> = {}): LogLookup => ({
  id: 'l1',
  at: at(25, 14, 3),
  ticket_id: 'tk',
  ticket_no: 'M-1',
  source_name: 'OKR 接口',
  environment_name: '测试环境',
  env_tier: 'test_gate',
  place_name: 'Windows 笔记本',
  query: 'PatchService',
  time_from: at(25, 13, 50),
  time_to: at(25, 14, 10),
  first_at: at(25, 14, 1),
  found: 3,
  truncated: false,
  outcome: 'found',
  can_see_raw: true,
  ...over,
});
const none = { outcome: 'none', found: 0, first_at: null } as const;
const offline = { ...none, outcome: 'offline' } as const;

it('找到、只看了最近的、没找到、没搜完、没查成，各说各的', () => {
  const said = (x: Partial<LogLookup>) => [foundText(look(x), t), foundShort(look(x), t)];
  expect(said({})).toEqual(['找到 3 条', '3 条']);
  expect(said({ found: 100, truncated: true })).toEqual(['只看了最近 100 条', '100 条']);
  expect(said(none)).toEqual(['没找到', '没找到']);
  expect(said({ ...none, truncated: true })).toEqual(['没搜完，搜过的部分里没找到', '没搜完']);
  for (const outcome of ['offline', 'timeout', 'failed', 'not_allowed'] as const) {
    const x = look({ ...none, outcome });
    expect(foundShort(x, t)).toBe('没查成');
    const vm = lookupVM(x, t, now);
    expect(vm.title).toMatch(/^没查成：Windows 笔记本/);
    expect(vm.meta).toBe('按代码接着修，结果里会写明没看过日志');
    expect(vm.raw).toBe(false);
    expect(
      lastLookText({ at: x.at, outcome, found: 0 }, 'Windows 笔记本', false, t, now),
    ).not.toContain('没找到');
  }
});

it('对话里那一行：搜了什么、哪份日志、哪段时间；没权限或没找到就没有「看原文」', () => {
  expect(lookupVM(look(), t, now)).toEqual({
    title: '在日志里搜「PatchService」',
    meta: 'OKR 接口 · 测试环境 · 今天 13:50～14:10 · 找到 3 条',
    raw: true,
  });
  expect(lookupVM(look({ can_see_raw: false }), t, now).raw).toBe(false);
  expect(lookupVM(look(none), t, now).raw).toBe(false);
  expect(logSpan(at(24, 23, 50), at(25, 0, 10), t, now)).toBe('昨天 23:50～今天 00:10');
  expect(logSpan(null, null, t, now)).toBe('');
});

it('右栏每个词写一次、按最后一次写；这一轮一次都没查成才说没看到日志', () => {
  const xs = [
    look({ id: 'b', at: at(25, 14, 4), query: '/patch', ...none }),
    look({ id: 'a', at: at(25, 14, 2), ...offline }),
    look({ id: 'c', at: at(25, 14, 3) }),
  ];
  expect(lookupRail(xs, t, now)).toEqual({
    from: '测试环境日志 · 今天 14:01',
    words: [
      { query: 'PatchService', result: '3 条' },
      { query: '/patch', result: '没找到' },
    ],
  });
  expect(lookupRail([], t, now)).toBeNull();
  expect(noLogs(xs, t)).toBeNull();
  expect(noLogs([], t)).toBeNull();
  expect(noLogs([look(offline)], t)).toBe('没看到服务器日志：Windows 笔记本没连上');
});

it('原文一条拆成时间、级别、内容和下面几行；认不出时间的原样显示', () => {
  const x = entryParts({
    at: new Date(2026, 11, 25, 14, 1, 3).toISOString(),
    text: '2026-12-25 14:01:03.120 ERROR PatchService - NPE\n  at PatchService.java:88\n',
  });
  expect(x).toEqual({
    at: '14:01:03',
    level: 'ERROR',
    tone: 'red',
    text: 'PatchService - NPE',
    more: ['  at PatchService.java:88'],
  });
  expect(entryParts({ at: null, text: '14:01:03 hello' })).toMatchObject({
    at: null,
    text: '14:01:03 hello',
  });
  expect(codePlace('PatchService.java:88 没判空')).toBe('PatchService.java:88');
  expect(codePlace('今天 14:01 报错')).toBeNull();
});

it('保存只送动过的开关；位置没变不用再试', () => {
  const row = (id: string, enabled: boolean) =>
    ({
      id,
      enabled,
      kind: 'files',
      name: id,
      environment_id: 'e',
      location: {
        kind: 'files',
        runner_id: 'r',
        paths: ['/data/logs/a.log'],
        module_id: null,
        remote_source: null,
      },
    }) as unknown as LogSourceRow;
  const data = {
    items: [row('a', true), row('b', false), row('c', false)],
    settings: { raw_viewers: 'managers', mask_fields: ['uid'] },
  } as unknown as LogSourceList;
  // turned on and back off again is no change
  expect(changesOf(data, { on: { b: true, c: false } }, 7)).toEqual({
    rev: 7,
    raw_viewers: 'managers',
    mask_fields: ['uid'],
    enabled: { b: true },
  });
  const f = draftOf(row('a', true));
  expect(sameLocation(locationOf(f)!, row('a', true).location!)).toBe(true);
  expect(
    sameLocation(locationOf({ ...f, paths: ['/data/logs/b.log'] })!, row('a', true).location!),
  ).toBe(false);
  expect(locationOf(NEW_LOG)).toBeNull();
  expect(locationOf({ ...NEW_LOG, kind: 'service', module_id: 'm', remote_source: ' x ' })).toEqual(
    { kind: 'service', runner_id: null, paths: null, module_id: 'm', remote_source: 'x' },
  );
});
