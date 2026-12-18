import { expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { BoardRow, LayoutContent, type LayoutHost } from '@cloudcraft/workbench-ui';
import type { LayoutView } from '@cloudcraft/core-protocol';
const state = {
  view: { can_edit: false, resolved_at: '', layout: null, spec: null } as LayoutView,
  reload: () => {},
  error: undefined,
};
const host = {} as LayoutHost;
it('没有管理权限不显示空位，认不出的零件只降级所在卡', () => {
  expect(renderToStaticMarkup(<BoardRow state={state} active={false} host={host} />)).toBe('');
  const view: LayoutView = {
    ...state.view,
    layout: { version_no: 1, saved_by: 'A', saved_at: '' },
    spec: {
      root: 'p',
      elements: {
        p: { type: 'page', props: {}, children: ['a', 'b', 'c', 'd'] },
        a: { type: 'card', props: { title: '未知卡' }, children: ['x', 't'] },
        b: { type: 'card', props: {}, children: ['t'] },
        c: { type: 'card', props: { state: 'failed' } },
        d: { type: 'card', props: { state: 'empty', empty: '暂时没有' } },
        x: { type: 'future', props: {} },
        t: { type: 'text', props: { text: '正常卡' } },
      },
    },
  };
  const html = renderToStaticMarkup(
    <LayoutContent state={{ ...state, view }} host={host} slot="board" />,
  );
  expect(html).toContain('未知卡');
  expect(html).toContain('uis.old');
  expect(html.match(/正常卡/g)).toHaveLength(1);
  expect(html).toContain('ly.retry');
  expect(html).toContain('暂时没有');
});
