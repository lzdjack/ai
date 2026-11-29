import { describe, expect, it } from 'vitest';
import { translate } from '../i18n';

describe('B010 文案里的 0', () => {
  it('变量是 0 时照常显示 0', () => {
    expect(translate('zh-CN', 'list.page', { page: 1, pages: 1, total: 0 })).toBe('第 1 / 1 页，共 0 条');
    expect(translate('en-US', 'list.page', { page: 1, pages: 1, total: 0 })).toBe('Page 1 of 1, 0 total');
    expect(translate('zh-CN', 'list.page', { page: 2, pages: 3, total: 25 })).toBe('第 2 / 3 页，共 25 条');
  });
});
