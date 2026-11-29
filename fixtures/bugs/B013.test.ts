import { formatDate } from '@demo/lib';
import { describe, expect, it } from 'vitest';
import { translate } from '../i18n';

describe('B013 英文界面', () => {
  it('「全部状态」有英文，英文日期的日不补零', () => {
    expect(translate('en-US', 'list.status.all')).not.toMatch(/\p{Script=Han}/u);
    expect(translate('en-US', 'list.status.all')).toMatch(/all/i);
    expect(translate('zh-CN', 'list.status.all')).toBe('全部状态');
    expect(formatDate('2026-11-04T20:00:00Z', 'en-US')).toBe('Nov 5, 2026');
    expect(formatDate('2026-11-26T17:30:00Z', 'en-US')).toBe('Nov 27, 2026');
  });
});
