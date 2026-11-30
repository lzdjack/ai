import { describe, expect, it } from 'vitest';
import { ownerGone, ownerText, ownOwner, parseOwner } from './orphans.ts';

const own = { pid: 42, started: 1_000_000, host: 'mac.local' };
const here = (o: { alive: boolean; started?: number | null; host?: string }) => ({
  host: o.host ?? 'mac.local',
  alive: () => o.alive,
  startedAt: () => o.started ?? null,
});

describe('强杀执行器留下的容器（06 §5.3a）', () => {
  it('只有主进程确实没了才清：进程不在、pid 被别的进程用了；别的机器、看不出、没标签的都不动', () => {
    expect(ownerGone(own, here({ alive: false }))).toBe(true);
    expect(ownerGone(own, here({ alive: true, started: 1_000_000 }))).toBe(false);
    expect(ownerGone(own, here({ alive: true, started: 1_001_000 }))).toBe(false);
    expect(ownerGone(own, here({ alive: true, started: 9_000_000 }))).toBe(true);
    expect(ownerGone(own, here({ alive: true, started: null }))).toBe(false);
    expect(ownerGone(own, here({ alive: false, host: 'other' }))).toBe(false);
    expect(ownerGone(parseOwner(''), here({ alive: false }))).toBe(false);
  });

  it('标签来回一致；正在跑的自己不算没了', () => {
    expect(parseOwner(ownerText(own))).toEqual(own);
    const me = ownOwner();
    expect(me).not.toBeNull();
    expect(ownerGone(me)).toBe(false);
  });
});
