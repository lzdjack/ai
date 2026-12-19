// Manifest parsing (docs/06 §12.2): what a plugin declares is checked before any workspace sees it.
import { describe, expect, it } from 'vitest';
import { manifestKeys, parseManifest } from './modules.ts';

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

  it("a plugin's own interface: its own ui:// address, only where an interface fits", () => {
    const view = (v: object) => ({
      ...base,
      contributes: { views: [{ id: 'main', slot: 'dock.items', ...v }] },
    });
    const at = '/contributes/views/0/ui';
    expect(codes(view({ ui: 'ui://demo/main' }))).toEqual([]);
    expect(codes(view({ ui: 'ui://demo/pages/cost.v2', slot: 'ticket.tabs' }))).toEqual([]);
    expect(codes(view({ ui: 'ui://other/main' }))).toEqual([`${at} manifest.ui_uri`]);
    expect(codes(view({ ui: 'https://demo/main' }))).toEqual([`${at} manifest.ui_uri`]);
    expect(codes(view({ ui: 'ui://demo/main', slot: 'topbar.widgets' }))).toEqual([
      `${at} manifest.ui_slot`,
    ]);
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

it('只允许声明了标题的只读工具输出，列表必须声明字段，区块权限必须已注册', () => {
  const cap = {
    name: 'records',
    kind: 'tool',
    title: '查记录',
    read_only: true,
    layout_output: { shape: 'rows', fields: { subject: '标题' }, ref: 'id' },
  };
  const manifest = (c: object) => ({
    ...base,
    permissions: [{ action: 'list', name: '查看' }],
    contributes: {
      capabilities: [c],
      layout_slots: [{ name: 'dashboard', required_permission: 'list' }],
    },
  });
  expect(codes(manifest(cap))).toEqual([]);
  expect(codes(manifest({ ...cap, read_only: false, required_permission: 'list' }))).toContain(
    '/contributes/capabilities/0/layout_output manifest.invalid',
  );
  expect(codes(manifest({ ...cap, layout_output: { shape: 'rows' } }))).toContain(
    '/contributes/capabilities/0/layout_output manifest.invalid',
  );
  expect(codes({ ...manifest(cap), permissions: [] })).not.toEqual([]);
});
