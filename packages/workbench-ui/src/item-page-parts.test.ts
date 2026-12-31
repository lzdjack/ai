// 编辑页面的名单（docs/10 §8.1）：放着的、还能放的、两版差在哪。
import { DEFAULT_ITEM_PAGE, type ItemPage } from '@cloudcraft/core-protocol';
import { expect, test } from 'vitest';
import { pageLines, shownRows, spareRows } from './item-page-parts.ts';

const t = (k: string, v?: Record<string, unknown>) =>
  v?.name === undefined ? k : `${k}:${String(v.name)}:${String(v.to)}`;
const plugins = { tabs: [{ id: 'fee.tab', name: '费用', from: '费用统计' }] };
const page: ItemPage = {
  ...DEFAULT_ITEM_PAGE,
  tabs: [
    { id: 'chat' },
    { id: 'evidence', name: '截图' },
    { id: 'fee.tab' },
    { id: 'old.tab' },
    { id: 'log', off: true },
  ],
};

test('what is on: a renamed one says what it was, the conversation is kept, a stopped plugin stays and says so', () => {
  const rows = shownRows(t, page, 'tabs', plugins);
  expect(rows.map((x) => x.id)).toEqual(['chat', 'evidence', 'fee.tab', 'old.tab']);
  expect(rows[0]!.kept).toBe(true);
  expect(rows[1]).toMatchObject({ name: '截图', was: 'ip.tabs.evidence' });
  expect(rows[2]!.from).toBe('费用统计');
  expect(rows[3]!.gone).toBe(true);
});

test('what can still be put there: what was taken off and what was never listed, not a stopped plugin', () => {
  const ids = spareRows(t, page, 'tabs', plugins).map((x) => x.id);
  expect(ids).toEqual(expect.arrayContaining(['log', 'code', 'release']));
  expect(ids).not.toContain('old.tab');
  expect(ids).not.toContain('fee.tab');
});

test('two versions: one line for each thing that changed', () => {
  const now = {
    ...page,
    tabs: page.tabs.map((e) => (e.id === 'evidence' ? { ...e, name: '图' } : e)),
  };
  expect(pageLines(t, page, page, plugins)).toEqual([]);
  expect(pageLines(t, page, now, plugins)).toEqual(['ip.did.rename:截图:图']);
});
