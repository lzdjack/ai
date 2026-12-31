import { it, expect } from 'vitest';
import { Type } from 'typebox';
import { checkLayout, type UiElement } from './index.ts';
const catalog = {
  item_fields: [{ key: 'severity' }],
  tools: ['read_ticket'],
  queries: [
    {
      name: 'find_tickets',
      parameters: Type.Object({ project: Type.Optional(Type.String()) }),
      fields: { no: 'ly.field.no' },
      shapes: ['rows'],
    },
  ],
};
const list = {
  bind: { query: 'find_tickets', args: {} },
  title_fields: ['no'],
  sub_fields: [],
  limit: 5,
};
function check(type: string, props: UiElement['props'], slot = 'board') {
  return checkLayout(
    {
      root: 'p',
      elements: {
        p: { type: 'page', props: {}, children: ['c'] },
        c: { type: 'card', props: {}, children: ['x'] },
        x: { type, props },
      },
    },
    { catalog, slot },
  );
}
it.each([
  ['future', {}, 'unknown'],
  ['group', {}, 'parent'],
  [
    'table',
    { columns: Array(5).fill({ label: '单号', field: 'no' }), bind: list.bind, limit: 5 },
    'table_too_many_columns',
  ],
  ['list', { ...list, bind: { query: 'wrong', args: {} } }, 'query'],
  ['list', { ...list, title_fields: ['wrong'] }, 'field'],
  ['list', { ...list, bind: { ...list.bind, args: { project: '$ticket.project' } } }, 'context'],
  ['button', { label: '测试', tool: 'computer_click', args: {} }, 'button_tool_not_allowed'],
  ['link', { label: '测试', href: '//other.test' }, 'link'],
  ['link', { label: '测试', href: '/\\other.test' }, 'link'],
  ['list', { ...list, bind: { ...list.bind, args: { hidden: 1 } } }, 'args'],
  // 跟着一件事走的，看板上没有
  ['fields', { fields: [{ key: 'severity' }] }, 'context'],
  ['image', { from: 'report' }, 'context'],
] as const)('拒绝 %s 的不合法设置 %s', (type, props, code) => {
  expect(check(type, props)).toMatchObject({
    ok: false,
    problems: [{ element: 'x', code: 'layout.' + code }],
  });
});
it('清理文字，工单可以引用当前项目', () => {
  expect(check('text', { text: '<b>**说明**</b>' })).toMatchObject({
    ok: true,
    spec: { elements: { x: { props: { text: '说明' } } } },
  });
  expect(
    check(
      'list',
      { ...list, bind: { ...list.bind, args: { project: '$ticket.project' } } },
      'ticket_side',
    ).ok,
  ).toBe(true);
});

it('插件行必须声明引用才能放按钮', () => {
  const query = { ...catalog.queries[0]!, name: 'demo.records', title: '查记录' };
  const props = {
    ...list,
    bind: { query: query.name, args: {} },
    button: { label: '查看', tool: 'read_ticket', args: { ticket: '$item.id' } },
  };
  const spec = {
    root: 'p',
    elements: {
      p: { type: 'page', props: {}, children: ['c'] },
      c: { type: 'card', props: {}, children: ['l'] },
      l: { type: 'list', props },
    },
  };
  const test = (ref?: string) =>
    checkLayout(spec, { slot: 'board', catalog: { ...catalog, queries: [{ ...query, ref }] } });
  expect(test()).toMatchObject({
    ok: false,
    problems: [{ element: 'l', code: 'layout.list_button_needs_ref' }],
  });
  expect(test('id').ok).toBe(true);
});

it('事项页上能放填字段、图片、长文字；字段要是登记过的，不重复', () => {
  const at = (type: string, props: UiElement['props']) => check(type, props, 'item_page');
  expect(at('fields', { fields: [{ key: 'severity', name: '急不急' }] }).ok).toBe(true);
  expect(at('image', { from: 'evidence' }).ok).toBe(true);
  expect(at('longtext', { text: '先问客户\n再改' })).toMatchObject({
    ok: true,
    spec: { elements: { x: { props: { text: '先问客户\n再改' } } } },
  });
  for (const fields of [[{ key: 'nope' }], [{ key: 'severity' }, { key: 'severity' }]])
    expect(at('fields', { fields })).toMatchObject({
      ok: false,
      problems: [{ code: 'layout.item_field' }],
    });
});
