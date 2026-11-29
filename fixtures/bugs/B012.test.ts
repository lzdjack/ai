import { describe, expect, it } from 'vitest';
import { formatDate, formatDateTime } from '../format/date';

describe('B012 中文日期补零', () => {
  it('月和日都是两位', () => {
    expect(formatDate('2026-11-04T20:00:00Z')).toBe('2026-11-05');
    expect(formatDate('2026-01-01T02:00:00Z')).toBe('2026-01-01');
    expect(formatDateTime('2026-11-04T20:00:00Z').startsWith('2026-11-05 ')).toBe(true);
    expect(formatDate('2026-11-14T20:00:00Z')).toBe('2026-11-15');
  });
});
