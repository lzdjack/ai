// Which changes the plugins' entries (Dock, top bar, ticket slots) read again for.
import type { ChangeData } from '@cloudcraft/core-protocol';
import { expect, it, vi } from 'vitest';
import { aboutPluginSlots } from './live.ts';

// the page's address and token: not needed to tell changes apart
vi.mock('./api.ts', () => ({ streamUrl: () => Promise.resolve('') }));

const change = (entity: string, entity_id: string): ChangeData => ({
  seq: 1,
  entity,
  entity_id,
  op: 'upsert',
  by_ai: false,
  rev: 1,
  row: null,
});

it('a plugin changed, or what the viewer may do: a role edited, given or taken', () => {
  const wants = aboutPluginSlots('me');
  expect(wants(change('module', 'm1'))).toBe(true);
  expect(wants(change('member', 'me'))).toBe(true);
  // someone else's permissions change nothing here
  expect(wants(change('member', 'other'))).toBe(false);
  expect(wants(change('ticket', 'me'))).toBe(false);
});
