import type { AiItem } from '@cloudcraft/core-protocol';
import { expect, it } from 'vitest';
import { openWatch } from './opened.tsx';

const item = (id: number, x: Partial<AiItem>) => ({ id, ...x }) as AiItem;
const user = (id: number, text: string) => item(id, { kind: 'user', text });
const open = (id: number, page: 'runners' | 'ai') =>
  item(id, { kind: 'tool', open: { page, name: page } });

it('这台电脑上说的，答完才打开；一回合几个的只开最后一个，重读一遍不再开', () => {
  const w = openWatch();
  expect(w.heard('a', [user(1, '打开执行器'), open(2, 'ai')], false)).toBeNull();
  w.said('a', '打开执行器');
  const all = [user(3, '打开执行器'), open(4, 'ai'), open(5, 'runners')];
  expect(w.heard('a', all, true)).toBeNull();
  expect(w.heard('a', [], false)).toMatchObject({ page: 'runners' });
  expect(w.heard('a', all, false)).toBeNull();
});

it('手机上说的、没发出去的、别的会话里的不打开；换一个答法的打开', () => {
  const w = openWatch();
  w.said('a', '看执行器');
  w.unsaid('a', '看执行器');
  expect(w.heard('a', [user(1, '看执行器'), open(2, 'runners')], false)).toBeNull();
  w.said('a', '看执行器');
  expect(w.heard('a', [user(3, '在手机上说的'), open(4, 'runners')], false)).toBeNull();
  expect(w.heard('a', [user(5, '看执行器'), open(6, 'ai')], false)).toMatchObject({ page: 'ai' });
  w.again('a');
  expect(w.heard('a', [open(7, 'runners')], false)).toMatchObject({ page: 'runners' });
  expect(w.heard('b', [user(8, '看执行器'), open(9, 'ai')], false)).toBeNull();
});
