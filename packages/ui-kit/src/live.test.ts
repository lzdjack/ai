// The first connection goes on from what the page has just read; only a gap makes it read again.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createLive } from './live.ts';

interface Change {
  seq: number;
  what: string;
}

class FakeSocket {
  static OPEN = 1;
  static all: FakeSocket[] = [];
  readyState = 1;
  sent: string[] = [];
  onmessage: (e: { data: string }) => void = () => {};
  onclose: () => void = () => {};
  constructor(readonly url: string) {
    FakeSocket.all.push(this);
  }
  send(x: string) {
    this.sent.push(x);
  }
  close() {
    this.readyState = 3;
    this.onclose();
  }
  say(op: string, data: unknown) {
    this.onmessage({ data: JSON.stringify({ op, data }) });
  }
}

let closing: (() => void)[] = [];
beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal('WebSocket', FakeSocket);
  FakeSocket.all = [];
});
afterEach(() => {
  for (const close of closing) close();
  closing = [];
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

/** a page with one screen, its ticket taking `ticketMs` to come */
function page(o: { ticketMs?: number; read?: () => Promise<unknown> } = {}) {
  const { live, connect } = createLive<Change>();
  const read = vi.fn(o.read ?? (() => Promise.resolve()));
  live.follow(read, (c) => c.what === 'mine');
  closing.push(
    connect(async () => {
      await new Promise((r) => setTimeout(r, o.ticketMs ?? 700));
      return 'wss://x/v1/ws?ticket=t';
    }),
  );
  return { live, read };
}
const socket = async (n = 1) => {
  while (FakeSocket.all.length < n) await vi.advanceTimersByTimeAsync(100);
  return FakeSocket.all[n - 1]!;
};
const recentOf = (s: FakeSocket) => new URL(s.url).searchParams.get('recent');

describe('change stream', () => {
  it('connecting does not read the screens again: it asks for the changes since they were read', async () => {
    const { read } = page();
    const s = await socket();
    // 700 ms for the ticket, and the slack
    expect(Number(recentOf(s))).toBeGreaterThanOrEqual(15_700);
    await vi.advanceTimersByTimeAsync(900);
    s.say('hello', { head: 5 });
    await vi.advanceTimersByTimeAsync(10);
    expect(read).toHaveBeenCalledTimes(1);
  });

  it('a first connection slow to open is not one that is down: nothing is read twice', async () => {
    const { read } = page({ ticketMs: 2000 });
    const s = await socket();
    await vi.advanceTimersByTimeAsync(7500);
    s.say('hello', { head: 5 });
    await vi.advanceTimersByTimeAsync(10);
    expect(read).toHaveBeenCalledTimes(1);
  });

  it('while it is slow to open, only what failed is asked for again', async () => {
    const { live, read } = page();
    const failing = vi.fn().mockRejectedValueOnce(new Error('no')).mockResolvedValue(null);
    live.follow(failing, () => false);
    await vi.advanceTimersByTimeAsync(9000);
    expect(failing).toHaveBeenCalledTimes(2);
    expect(read).toHaveBeenCalledTimes(1);
  });

  it('a first connection that never opens, or fails: the screens ask on a timer', async () => {
    const stuck = page();
    await vi.advanceTimersByTimeAsync(12_500);
    expect(stuck.read).toHaveBeenCalledTimes(2);

    const refused = page();
    (await socket(2)).close();
    await vi.advanceTimersByTimeAsync(4000);
    expect(refused.read).toHaveBeenCalledTimes(2);
  });

  it('a change from while it was being opened is read for, but not told as news', async () => {
    const { live, read } = page();
    const news = vi.fn();
    live.onChange(news);
    const s = await socket();
    s.say('hello', { head: 5 });
    s.say('change', { seq: 5, what: 'mine' });
    await vi.advanceTimersByTimeAsync(10);
    expect(read).toHaveBeenCalledTimes(2);
    expect(news).not.toHaveBeenCalled();
    s.say('change', { seq: 6, what: 'other' });
    await vi.advanceTimersByTimeAsync(10);
    expect(read).toHaveBeenCalledTimes(2);
    expect(news).toHaveBeenCalledTimes(1);
  });

  it('a read that failed is made again on connecting', async () => {
    const read = vi.fn().mockRejectedValueOnce(new Error('no')).mockResolvedValue(null);
    page({ read });
    const s = await socket();
    s.say('hello', { head: 0 });
    await vi.advanceTimersByTimeAsync(10);
    expect(read).toHaveBeenCalledTimes(2);
  });

  it('opening that took too long, or a gap too large: everything is read again', async () => {
    const slow = page();
    const s = await socket();
    await vi.advanceTimersByTimeAsync(11_000);
    const before = slow.read.mock.calls.length;
    s.say('hello', { head: 0 });
    await vi.advanceTimersByTimeAsync(10);
    expect(slow.read).toHaveBeenCalledTimes(before + 1);

    const far = page();
    const s2 = await socket(2);
    s2.say('resync_required', { from: 1 });
    s2.say('hello', { head: 2000 });
    await vi.advanceTimersByTimeAsync(10);
    expect(far.read).toHaveBeenCalledTimes(2);
  });

  it('a ticket that took more than a minute: from now on, with everything read again', async () => {
    page({ ticketMs: 61_000 });
    const s = await socket();
    expect(recentOf(s)).toBeNull();
  });

  it('back after losing the connection: everything is read again', async () => {
    const { live, read } = page();
    const hello = vi.fn();
    live.attach({ hello, message: () => {} });
    const s = await socket();
    s.say('hello', { head: 5 });
    expect(hello.mock.lastCall![1]).toBe(Number(recentOf(s)));
    s.close();
    const again = await socket(2);
    expect(recentOf(again)).toBeNull();
    const before = read.mock.calls.length;
    again.say('hello', { head: 9 });
    await vi.advanceTimersByTimeAsync(10);
    expect(read).toHaveBeenCalledTimes(before + 1);
    expect(hello.mock.lastCall![1]).toBeNull();
    // one that joins an open connection has missed nothing
    const late = vi.fn();
    live.attach({ hello: late, message: () => {} });
    expect(late.mock.lastCall![1]).toBe(0);
  });
});
