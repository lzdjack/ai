import { it, expect } from 'vitest';
import {
  checkLayout,
  LAYOUT_QUERIES,
  LAYOUT_BUTTON_TOOLS,
  type UiSpec,
} from '@cloudcraft/core-protocol';
import { dropPart, insertPart } from './layout-editor-parts.ts';
it('从空看板加分栏、列表、按钮和标签，删掉多出来的一列后能保存', () => {
  const s: UiSpec = { root: 'p', elements: { p: { type: 'page', props: {}, children: [] } } };
  const add = (type: string, id: string) => insertPart(s, type, id, (k) => k.slice(3, 9));
  const cols = add('cols', 'p');
  const [a, b] = s.elements[cols]!.children!;
  const list = add('list', a!);
  s.elements[list]!.props.button = {
    tool: 'read_ticket',
    args: { ticket: '$item.id' },
    label: '查看',
  };
  const table = add('table', b!);
  const first = add('tabs', 'p');
  const stats = add('stats', first);
  const check = () =>
    checkLayout(s, {
      slot: 'board',
      catalog: { queries: LAYOUT_QUERIES, tools: LAYOUT_BUTTON_TOOLS },
    });
  expect(check().ok).toBe(true);
  const columns = s.elements[table]!.props.columns as object[];
  columns.push(...Array(4).fill(columns[0]));
  expect(check()).toMatchObject({
    ok: false,
    problems: [{ element: table, code: 'layout.table_too_many_columns' }],
  });
  columns.pop();
  dropPart(s, list);
  expect(s.elements[stats]).toBeDefined();
  expect(check().ok).toBe(true);
});
