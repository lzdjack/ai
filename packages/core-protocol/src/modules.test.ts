// Manifest parsing (docs/06 §12.2): what a plugin declares is checked before any workspace sees it.
import { describe, expect, it } from 'vitest';
import { VIEW_PAGE_TOOLS, manifestKeys, parseManifest } from './modules.ts';

const base = { id: 'demo', name: 'Demo', version: '1.0.0' };
const codes = (raw: unknown) => {
  const r = parseManifest(raw);
  return r.ok ? [] : r.issues.map((i) => `${i.path} ${i.code}`);
};

describe('parseManifest', () => {
  it('accepts the five contribution points and registers keys under the plugin', () => {
    const r = parseManifest({
      ...base,
      permissions: [
        { action: 'run', name: 'Run', risk_level: 'high' },
        { action: 'log:view', name: 'See' },
      ],
      host_scopes: ['tickets:read'],
      contributes: {
        connectors: [{ category: 'notify' }],
        runtimes: [{ id: 'engine' }],
        themes: [
          {
            id: 'night',
            name: 'Night',
            swatch: ['#1E1B4B', '#6D28D9'],
            tokens: { light: { '--blue': '#6D28D9' } },
          },
        ],
        views: [{ id: 'tab', slot: 'ticket.tabs', required_permission: 'log:view' }],
        capabilities: [
          { name: 'run', kind: 'command', required_permission: 'run' },
          { name: 'state', kind: 'tool', read_only: true },
          { name: 'ticket.code_approved', kind: 'event' },
        ],
        configuration: { type: 'object' },
      },
    });
    if (!r.ok) throw new Error(JSON.stringify(r.issues));
    expect([...manifestKeys(r.manifest)]).toEqual([
      ['ext:demo:run', 'high'],
      ['ext:demo:log:view', 'normal'],
    ]);
  });

  it('refuses reserved, wildcard, duplicate and unknown permissions, and unguarded writes', () => {
    const perm = (action: string) => ({ ...base, permissions: [{ action, name: 'x' }] });
    for (const a of ['core:x', 'admin:x', 'system:x', 'ext:other:run'])
      expect(codes(perm(a))).toEqual(['/permissions/0/action manifest.reserved_permission']);
    for (const a of ['*', 'run:*', 'Run', '']) expect(codes(perm(a))).not.toEqual([]);
    expect(
      codes({
        ...base,
        permissions: [
          { action: 'a', name: 'x' },
          { action: 'a', name: 'y' },
        ],
      }),
    ).toEqual(['/permissions/1/action manifest.duplicate_permission']);
    expect(
      codes({
        ...base,
        contributes: {
          views: [{ id: 'tab', slot: 'ticket.tabs', required_permission: 'none' }],
          capabilities: [{ name: 'run', kind: 'tool' }],
        },
      }),
    ).toEqual([
      '/contributes/views/0/required_permission manifest.unknown_permission',
      '/contributes/capabilities/0/required_permission manifest.permission_required',
    ]);
    const slot = { contributes: { views: [{ id: 'page', slot: 'settings.menu' }] } };
    expect(codes({ ...base, ...slot })).not.toEqual([]);
  });

  it('a page of the core sits where it may and comes with the tools it works through', () => {
    const page = (slot: string, names: string[]) => ({
      ...base,
      contributes: {
        views: [{ id: 'main', slot, page: 'token_cost' }],
        capabilities: names.map((name) => ({ name, kind: 'tool', read_only: true })),
      },
    });
    const at = '/contributes/views/0/page';
    const tools = [...VIEW_PAGE_TOOLS.token_cost];
    expect(codes(page('topbar.widgets', tools))).toEqual([]);
    expect(codes(page('dock.items', tools))).toEqual([`${at} manifest.page_slot`]);
    expect(codes(page('topbar.widgets', []))).toEqual([`${at} manifest.page_tools`]);
  });

  it("a plugin's own interface: its own ui:// address, only where an interface fits, not with a page", () => {
    const view = (v: object, names: string[] = []) => ({
      ...base,
      contributes: {
        views: [{ id: 'main', slot: 'dock.items', ...v }],
        capabilities: names.map((name) => ({ name, kind: 'tool', read_only: true })),
      },
    });
    const at = '/contributes/views/0/ui';
    expect(codes(view({ ui: 'ui://demo/main' }))).toEqual([]);
    expect(codes(view({ ui: 'ui://demo/pages/cost.v2', slot: 'ticket.tabs' }))).toEqual([]);
    expect(codes(view({ ui: 'ui://other/main' }))).toEqual([`${at} manifest.ui_uri`]);
    expect(codes(view({ ui: 'https://demo/main' }))).toEqual([`${at} manifest.ui_uri`]);
    expect(codes(view({ ui: 'ui://demo/main', slot: 'topbar.widgets' }))).toEqual([
      `${at} manifest.ui_slot`,
    ]);
    expect(
      codes(view({ ui: 'ui://demo/main', page: 'token_cost' }, [...VIEW_PAGE_TOOLS.token_cost])),
    ).toContain(`${at} manifest.ui_page`);
  });

  it('refuses events that do not exist or come without tickets:read, unknown scopes, dotted command names', () => {
    const cap = (c: object, scopes?: string[]) => ({
      ...base,
      ...(scopes ? { host_scopes: scopes } : {}),
      contributes: { capabilities: [c] },
    });
    const at = '/contributes/capabilities/0/name';
    const event = { name: 'test.passed', kind: 'event' };
    expect(codes(cap(event, ['tickets:read']))).toEqual([]);
    expect(codes(cap(event))).toEqual([`${at} manifest.scope_required`]);
    expect(codes(cap({ ...event, name: 'user.login' }, ['tickets:read']))).toEqual([
      `${at} manifest.unknown_event`,
    ]);
    expect(codes(cap({ name: 'a.b', kind: 'tool', read_only: true }))).toEqual([
      `${at} manifest.invalid`,
    ]);
    expect(codes({ ...base, host_scopes: ['reviews:write'] })).not.toEqual([]);
  });
});
