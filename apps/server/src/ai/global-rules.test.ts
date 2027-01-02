// 全局 AI 里能看到、能做什么（docs/10 §17.16 第 8、9 条）：把工具和操作清单全部列一遍。新加的一个不在两边任何一边，
// 这里就报错，去 global-rules.ts 写清楚它算哪边；没写以前一律不能做。
import os from 'node:os';
import { AI_SESSION_KINDS, type AiSessionKind } from '@cloudcraft/core-protocol';
import { expect, it } from 'vitest';
import { ACTIONS } from '../actions/index.ts';
import type { Db } from '../db/client.ts';
import { DO_ACTION, FIND_ACTION } from './action-names.ts';
import {
  ACTS,
  given,
  globalMay,
  HAND_TO_PROJECT_TOOL,
  hands,
  isComputerTool,
  listed,
  mayHere,
} from './global-rules.ts';
import { aiToolSet, shownTools } from './tool-set.ts';
import type { AiTool } from './tools.ts';

// 只读工具的名字和说明，不调用；没用到的依赖给空的
const none = {} as never;
const TOOLS = shownTools(
  aiToolSet({
    work: { db: none as Db, vault: none, plugins: undefined, evidenceDir: os.tmpdir() },
    layout: { timeoutMs: 1000, viewTimeoutMs: 1000 },
    taskRecallMax: 5,
    logs: none,
    computer: none,
    vault: none,
    codeLook: { maxSearches: 1, maxReads: 1 },
    findCode: none,
    triage: none,
  }),
).filter((t) => !t.triageOnly);
const named = (name: string) => TOOLS.find((t) => t.name === name)!;
const KEY = { id: 'k' };
/** 只查和分派的几种：全局 AI、拿登录钥匙说的、定时，还有换页面以前拿钥匙开的话题 */
const LOOKING: [AiSessionKind, object | null][] = [
  ['main', null],
  ['outside', KEY],
  ['routine_run', null],
  ['topic', KEY],
];

it('每个工具都登记过：要么只查和分派，要么要动手', () => {
  expect(TOOLS.filter((t) => listed(t) === undefined).map((t) => t.name)).toEqual([]);
  expect(listed({ name: 'brand_new' })).toBeUndefined();
  for (const [kind, key] of LOOKING) expect(given({ kind, key }, named('send_back'))).toBe(false);
  for (const [kind, key] of LOOKING)
    expect(given({ kind, key }, { name: 'brand_new' })).toBe(false);
});

it('操作清单里的每一个都登记过能不能在全局 AI 做；新加一段名字没登记，就报错', () => {
  expect(ACTIONS.filter((a) => globalMay(a) === undefined).map((a) => a.id)).toEqual([]);
  expect(globalMay({ id: 'brand.new' })).toBeUndefined();
  const no = ACTIONS.filter((a) => !globalMay(a)).map((a) => a.id);
  for (const id of ['item.send_back', 'item.approve', 'item.merge', 'release.to_production'])
    expect(no).toContain(id);
  expect(no).toContain('settings.trial_build');
  expect(no).not.toContain('item.move_project');
  expect(no).not.toContain('request.new');
  // 只有这几段名字里的不能做，别的都能
  expect([...new Set(no.map((id) => id.split('.')[0]))].sort()).toEqual(
    expect.arrayContaining(['item', 'release']),
  );
  for (const id of no)
    expect(/^(item|task|release)\./.test(id) || id === 'settings.trial_build').toBe(true);
});

it('哪种对话能动手：没写到的种类编不过去，全局 AI、登录钥匙、定时、分诊都不能', () => {
  expect(Object.fromEntries(AI_SESSION_KINDS.map((k) => [k, hands(k)]))).toEqual({
    main: 'none',
    outside: 'none',
    routine_run: 'none',
    triage: 'none',
    about: 'own',
    project: 'start',
    topic: 'start',
    task: 'task',
  });
  for (const k of AI_SESSION_KINDS) if (k !== 'task') expect(hands(k, true)).toBe('none');
});

it('给模型的工具：不能动手的对话里，电脑、开任务和只给任务用的都没有', () => {
  const acting = TOOLS.filter((t) => isComputerTool(t.name) || ACTS.includes(t.name));
  expect(acting.filter((t) => isComputerTool(t.name)).length).toBeGreaterThan(8);
  for (const [kind, key] of LOOKING)
    expect(acting.filter((t) => given({ kind, key }, t)).map((t) => t.name)).toEqual([]);
  expect(given({ kind: 'project' }, named('start_task'))).toBe(true);
  expect(given({ kind: 'about' }, named('start_task'))).toBe(false);
  expect(given({ kind: 'about' }, named('computer_run'))).toBe(true);
  const hand = (kind: AiSessionKind, key?: object) =>
    given({ kind, key }, named(HAND_TO_PROJECT_TOOL));
  expect(AI_SESSION_KINDS.filter((k) => k !== 'triage' && hand(k))).toEqual([
    'main',
    'project',
    'outside',
  ]);
  expect(hand('topic', KEY)).toBe(true);
  for (const name of ['list_code_places', 'search_code', 'read_code'])
    expect(
      AI_SESSION_KINDS.filter((k) => k !== 'triage' && given({ kind: k }, named(name))),
    ).toEqual(['main', 'project', 'outside']);
});

it('执行前再拦：每个不能做的操作都拦，插件的功能只看不改的才行；找操作照样能用', async () => {
  const act = named(DO_ACTION);
  const may = (args: object, reads = false, t: AiTool = act, s = { kind: 'main' as const }) =>
    mayHere(s, t, args, () => Promise.resolve(reads));
  for (const a of ACTIONS)
    expect(await may({ action: a.id, arguments: {} }), a.id).toBe(globalMay(a) === true);
  expect(await may({ action: 'someplugin.do_it' })).toBe(false);
  expect(await may({ action: 'someplugin.look' }, true)).toBe(true);
  expect(await may({}, false, named(FIND_ACTION))).toBe(true);
  expect(await may({}, true, named('computer_run'))).toBe(false);
});
