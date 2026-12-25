// 点开一条已经删掉、或者自己看不到的提单：有一句说明，不是一整块空白；两种情况说同一句话（docs/06 §16.20.1 第 38 条）
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import { RequestUnread } from './request-dialog.tsx';
import { unreadOf } from './request-view.tsx';

const shown = (e: unknown) =>
  renderToStaticMarkup(<RequestUnread unread={unreadOf(e)} onRetry={() => {}} />);
const failed = (status: number, message: string) => Object.assign(new Error(message), { status });

it('没有这一条：只说一句，不给「再试一次」', () => {
  const html = shown(failed(404, '没有找到这条，可能已经处理过了'));
  expect(html).toContain('request.gone');
  expect(html).not.toContain('request.retry');
});

it('别的原因没读到：照实说原因，能再试一次', () => {
  for (const e of [failed(500, '服务出错了'), new TypeError('连不上')]) {
    const html = shown(e);
    expect(html).toContain(e.message);
    expect(html).toContain('request.retry');
    expect(html).not.toContain('request.gone');
  }
});
