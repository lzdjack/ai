// 旧备份留哪些（docs/06 §13.5）：清错了就找不回来，所以按「每小时备一份、边备边清」走满一年多。
import { describe, expect, it } from 'vitest';
import { keptBackups, stampTime } from './retention.ts';

const RULE = { hours: 48, days: 30, months: 12 };
const HOUR = 3600_000;
const name = (t: number) => new Date(t).toISOString().replace(/[:.]/g, '-');

describe('旧备份的分级保留', () => {
  it('每小时备一份、每次都清：近两天每小时都在，30 天每天一份，12 个月每月一份', () => {
    let have: string[] = [];
    const start = Date.parse('2026-01-01T00:00:05.000Z');
    const end = start + 420 * 24 * HOUR;
    for (let t = start; t <= end; t += HOUR) {
      have.push(name(t));
      const kept = keptBackups(have, RULE);
      have = have.filter((n) => kept.has(n));
    }
    const age = (n: string) => (end - stampTime(n)!) / HOUR;
    expect(have).toContain(name(end));
    expect(have.filter((n) => age(n) <= 48)).toHaveLength(49);

    // 每天、每月留的是那天、那个月最后一份
    const older = have.filter((n) => age(n) > 48);
    expect(older.every((n) => n.slice(11, 13) === '23')).toBe(true);
    const days = new Set(have.filter((n) => age(n) <= 30 * 24).map((n) => n.slice(0, 10)));
    for (let d = 0; d < 30; d += 1) expect(days).toContain(name(end - d * 24 * HOUR).slice(0, 10));
    const months = new Set(have.map((n) => n.slice(0, 7)));
    expect(months.size).toBeGreaterThanOrEqual(12);
    expect(have.length).toBeLessThan(49 + 30 + 14);
  });

  it('备份停了很久也不清剩下的；不是备份的名字不算在内', () => {
    const old = ['2025-01-01T00-00-00-000Z', '2025-01-01T01-00-00-000Z'];
    expect(keptBackups(old, RULE)).toEqual(new Set(old));
    expect(keptBackups(['backup-20261226-1940', '.copied', 'x'], RULE)).toEqual(new Set());
  });
});
