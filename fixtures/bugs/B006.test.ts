import { describe, expect, it } from 'vitest';
import { formatDateTime } from '../format/date';

describe('B006 提交时间的小时', () => {
  it('按 24 小时制显示北京时间', () => {
    expect(formatDateTime('2026-11-27T07:20:00Z')).toBe('2026-11-27 15:20');
    expect(formatDateTime('2026-11-27T04:05:00Z')).toBe('2026-11-27 12:05');
    expect(formatDateTime('2026-11-27T15:59:00Z')).toBe('2026-11-27 23:59');
    expect(formatDateTime('2026-11-26T17:30:00Z')).toBe('2026-11-27 01:30');
  });
});
