// Slots of one executor (docs/06 §5.3a): a 4C8G machine gets the compact tier; runs past a kind's
// slots wait in line, first come first served, and get it as soon as one is given back; a run whose
// round is cancelled while it waits leaves the line without taking a slot.
import { expect, it } from 'vitest';
import { defaultSlots, SlotPool } from '../src/runner/slots.ts';

it('a 4C8G machine: two rounds, one browser, one build, one encode; the rest wait in line', async () => {
  expect(defaultSlots(4, 7.6)).toEqual({ fix: 2, browser: 1, build: 1, transcode: 1 });
  expect(defaultSlots(2, 4)).toEqual({ fix: 1, browser: 1, build: 1, transcode: 1 });
  expect(defaultSlots(16, 64).fix).toBe(10);

  const pool = new SlotPool(defaultSlots(4, 8));
  const log: string[] = [];
  const gates = new Map<string, () => void>();
  const build = (name: string, signal?: AbortSignal) =>
    pool.hold('build', signal, async () => {
      log.push(`${name} start`);
      await new Promise<void>((r) => gates.set(name, r));
      log.push(`${name} end`);
      return name;
    });
  const tick = () => new Promise((r) => setImmediate(r));

  const a = build('a');
  const cancel = new AbortController();
  const b = build('b', cancel.signal);
  const c = build('c');
  await tick();
  // one build slot: b and c wait; a browser is another kind and starts at once
  expect(log).toEqual(['a start']);
  const browser = await pool.take('browser');
  browser();

  // b's round is cancelled while it waits: it leaves the line, c is next
  cancel.abort();
  await expect(b).rejects.toThrow();
  gates.get('a')!();
  await a;
  await tick();
  expect(log).toEqual(['a start', 'a end', 'c start']);
  gates.get('c')!();
  expect(await c).toBe('c');

  // the slot is free again: a new build starts without waiting
  const d = build('d');
  await tick();
  expect(log.at(-1)).toBe('d start');
  gates.get('d')!();
  await d;
});
