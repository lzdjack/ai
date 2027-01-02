// 换地方记进浏览器历史（docs/10 §17.16 第 28、29 条）：点全局 AI 里的一件跳到它的项目，后退回到原来的地方
import type { WorkRef } from '@cloudcraft/core-protocol';
import { expect, it } from 'vitest';
import { keep, spotKey, spotOf, type Spot } from './spot.ts';

const ref: WorkRef = { type: 'ticket', id: 't1' };
const home: Spot = { dock: 'ai', gl: { at: 'chat' }, project: null, work: null };

/** 浏览器历史：一叠状态，和停在第几个 */
function past() {
  const all: unknown[] = [null];
  let at = 0;
  return {
    get state() {
      return all[at];
    },
    pushState(x: unknown) {
      all.splice(++at, all.length, x);
    },
    replaceState(x: unknown) {
      all[at] = x;
    },
    back: () => (all[--at] as { cloudcraft_spot: Spot }).cloudcraft_spot,
    steps: () => all.length,
  };
}

it('点全局 AI 里的一件：跳到它自己的项目并打开它；后退回到全局 AI 原来那一页', () => {
  const h = past();
  const all: Spot = { ...home, gl: { at: 'all' }, project: 'p1' };
  keep(h, home, false);
  keep(h, all, false);
  const there = { ...all, ...spotOf(ref, { project: { id: 'p2', name: '考勤' } }) };
  expect(there).toMatchObject({ dock: 'project', project: 'p2', work: ref });
  keep(h, there, false);
  const back = h.back();
  expect(back).toEqual(all);
  // 后退到这里不算又走了一步
  keep(h, back, true);
  expect(h.steps()).toBe(3);
  expect(h.back()).toEqual(home);
});

it('还不知道放哪的没有项目，留在全局 AI；只知道编号的先打开，项目后来才补上', () => {
  expect(spotOf({ type: 'request', id: 'r1' }, { project: null })).toEqual({
    dock: 'ai',
    gl: { at: 'request', id: 'r1' },
  });
  expect(spotOf(ref)).toEqual({ dock: 'project', work: ref });
  const h = past();
  keep(h, home, false);
  const open: Spot = { ...home, ...spotOf(ref) };
  keep(h, open, false);
  keep(h, { ...open, project: 'p2' }, false);
  expect(h.steps()).toBe(2);
});

it('第一个项目是自己选上的，后退不会停在一个空的项目页', () => {
  const h = past();
  keep(h, { ...home, dock: 'project' }, false);
  keep(h, { ...home, dock: 'project', project: 'p1' }, false);
  expect(h.steps()).toBe(1);
  keep(h, { ...home, dock: 'project', project: 'p2' }, false);
  expect(h.steps()).toBe(2);
  expect(spotKey(h.back())).toBe('project:p1');
});
