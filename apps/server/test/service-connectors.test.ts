// Connectors of the connector types a plugin's manifest declares (docs/06 §12.5, §12.7 第 6 条): what the
// core makes of the types and the slot tools at the service, and what it sends on each call — the
// connection in `_meta`, the slot's arguments, the merge refusal it reacts to — and the short-lived links
// a release connector of a service fetches built files by. A plugin with capabilities, cards and pages
// (06 §12.7 第 2、3 条): checked against its tools, called with the Host API in `_meta`, its cards and
// pages fetched. A fake MCP service over plain HTTP; no database.
import { told } from '../../../fixtures/plugins/told.ts';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import {
  APP_HOST_META,
  CALL_META,
  CAPABILITY_META,
  CONNECTION_META,
  CONNECTOR_META,
  MCP_APP_MIME,
  MergeRefused,
  SLOT_META,
  VIEW_META,
  isCodeSource,
  isReleaseProvider,
  isTicketSource,
  type ConnectorType,
  type PluginManifest,
} from '@cloudcraft/core-protocol';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { artifactLinks, artifactOfLink } from '../src/service/artifact-links.ts';
import { declaredSpecOf } from '../src/service/custom-plugin-service.ts';
import { mcpResource, toolsOf } from '../src/service/mcp-client.ts';
import { remoteModule, runServed } from '../src/service/served-modules.ts';
import { isServed, isServedRelease, typeConnectors } from '../src/service/service-connectors.ts';

type Obj = Record<string, unknown>;
const TOKEN = 'service-token-for-tests';
const json = { type: 'object', properties: {} };

const PAGE = 'ui://module-cost/cost';
const manifest = told({
  id: 'module-cost',
  name: 'Cost',
  version: '1.0.0',
  permissions: [{ action: 'view', name: 'View' }],
  host_scopes: ['usage:read'],
  contributes: {
    views: [
      { id: 'cost', slot: 'dock.items', required_permission: 'view', ui: PAGE },
      { id: 'today', slot: 'topbar.widgets', required_permission: 'view' },
    ],
    capabilities: [
      { name: 'summary', kind: 'tool', read_only: true, required_permission: 'view', title: 'Sum' },
    ],
  },
});
const types = [
  {
    id: 'connector-code',
    name: 'Code',
    category: 'code_source',
    configSchema: json,
    authSchema: json,
  },
  {
    id: 'connector-tickets',
    name: 'Tickets',
    category: 'ticket_source',
    configSchema: json,
    authSchema: json,
    triggerSchema: { type: 'object', properties: { jql: { type: 'string', default: '' } } },
    capabilities: { requires_external_confirm: true },
  },
  {
    id: 'connector-release',
    name: 'Release',
    category: 'release',
    configSchema: json,
    authSchema: json,
    rollbackScope: {
      scope: '{app_id}/{cluster|default}',
      keys: ['{config_key}'],
      labels: ['{cluster|default}'],
    },
  },
] as ConnectorType[];
const slots: [string, string][] = [
  ['connector-code', 'code.verify@1'],
  ['connector-code', 'code.merge@1'],
  ['connector-code', 'code.git_auth@1'],
  ['connector-code', 'code.search@1'],
  ['connector-tickets', 'tickets.query_text@1'],
  ['connector-release', 'release.publish@1'],
  ['connector-release', 'release.current@1'],
  ['connector-release', 'release.history@1'],
  ['connector-release', 'release.snapshot@1'],
  ['connector-release', 'release.rollback@1'],
];
const slotTool = ([type, slot]: [string, string]) => ({
  name: `${type}__${slot.replace(/@\d+$/, '').replace('.', '_')}`,
  inputSchema: { type: 'object' },
  _meta: { [SLOT_META]: slot, [CONNECTOR_META]: type },
});
const tools = [
  ...slots.map(slotTool),
  {
    name: 'module-cost__summary',
    inputSchema: { type: 'object' },
    annotations: { readOnlyHint: true },
    _meta: { [CAPABILITY_META]: 'summary' },
  },
  {
    name: 'module-cost__view',
    inputSchema: { type: 'object' },
    _meta: { [VIEW_META]: true },
  },
];

/** what the service was called with, and what it answers next */
const calls: { name: string; args: Obj; meta: Obj }[] = [];
const answers = new Map<string, Obj>();

let server: http.Server;
let url = '';
beforeAll(async () => {
  server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c: Buffer) => (body += c.toString()));
    req.on('end', () => {
      if (req.headers.authorization !== `Bearer ${TOKEN}`) {
        res.writeHead(401).end();
        return;
      }
      const m = JSON.parse(body) as { id?: number; method: string; params?: Obj };
      if (m.id === undefined) {
        res.writeHead(202).end();
        return;
      }
      const p = m.params ?? {};
      let result: unknown;
      if (m.method === 'initialize')
        result = {
          protocolVersion: '2025-06-18',
          capabilities: {},
          serverInfo: { name: 'f', version: '1' },
        };
      else if (m.method === 'tools/list') result = { tools };
      else if (m.method === 'resources/read' && p.uri === PAGE)
        result = {
          contents: [{ uri: PAGE, mimeType: MCP_APP_MIME, text: '<!doctype html><p>cost</p>' }],
        };
      else {
        const name = String(p.name);
        calls.push({ name, args: p.arguments as Obj, meta: (p._meta ?? {}) as Obj });
        const out = answers.get(name) ?? {};
        result = out.isError
          ? out
          : { content: [{ type: 'text', text: JSON.stringify(out) }], structuredContent: out };
      }
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ jsonrpc: '2.0', id: m.id, result }));
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/mcp`;
});
afterAll(() => new Promise<void>((r) => server.close(() => r())));

const load = (token = TOKEN) => typeConnectors(types, toolsOf(tools), () => ({ url, token }), 5000);

describe('插件声明的连接器类型（M2u-3a、M2w-3）', () => {
  it('按类型生成同编号的连接器：分类、能力位、回滚范围照模板填，没填的槽不出方法', async () => {
    const [code, tickets, release] = load();
    expect([code, tickets, release].map((p) => p!.manifest.id)).toEqual([
      'connector-code',
      'connector-tickets',
      'connector-release',
    ]);
    expect(isCodeSource(code!) && isTicketSource(tickets!) && isReleaseProvider(release!)).toBe(
      true,
    );
    expect([code, tickets, release].every((p) => isServed(p!))).toBe(true);
    expect(isCodeSource(code!) && code.readLink).toBeUndefined();
    expect(isTicketSource(tickets!) && tickets.states).toBeUndefined();
    expect(tickets!.manifest.capabilities?.requires_external_confirm).toBe(true);
    expect(isServedRelease(release!)).toBe(true);
    if (!isServedRelease(release!)) return;
    expect(release.rollback!.scopeOf({ app_id: 'web', config_key: 'web' })).toEqual({
      scope: 'web/default',
      keys: ['web'],
      labels: ['default'],
    });
    const [wrong] = load('wrong');
    if (!isCodeSource(wrong!)) throw new Error('no code source');
    await expect(wrong.gitAuth({ token: 't' })).rejects.toThrow();
  });

  it('每次调用带上设置和凭据；合并被拒照原因抛 MergeRefused，答非所问报错', async () => {
    const [code] = load();
    if (!isCodeSource(code!)) throw new Error('no code source');
    const mr = {
      iid: '7',
      web_url: null,
      state: 'merged',
      source_branch: 'fix',
      target_branch: 'main',
      head_sha: 'a'.repeat(40),
      merge_sha: 'b'.repeat(40),
    };
    answers.set('connector-code__code_merge', mr);
    calls.length = 0;
    const r = await code.mergeMergeRequest(
      { base_url: 'http://g' },
      { token: 'mine' },
      'g/web',
      '7',
      {
        expected_sha: 'a'.repeat(40),
        message: 'Merge',
      },
    );
    expect(r.merge_sha).toBe('b'.repeat(40));
    expect(calls[0]!.args).toEqual({
      repo: 'g/web',
      iid: '7',
      expected_sha: 'a'.repeat(40),
      message: 'Merge',
    });
    expect(calls[0]!.meta[CONNECTION_META]).toEqual({
      config: { base_url: 'http://g' },
      credential: { token: 'mine' },
    });

    answers.set('connector-code__code_merge', {
      isError: true,
      content: [{ type: 'text', text: '406 Branch cannot be merged' }],
      structuredContent: { merge_refusal: 'conflict' },
    });
    const refused = await code
      .mergeMergeRequest({}, {}, 'g/web', '7', { expected_sha: 'a'.repeat(40), message: 'm' })
      .catch((e: unknown) => e);
    expect(refused).toBeInstanceOf(MergeRefused);
    expect((refused as MergeRefused).reason).toBe('conflict');

    answers.set('connector-code__code_git_auth', { header: 'Authorization' });
    await expect(code.gitAuth({ token: 't' })).rejects.toThrow(/answered code.git_auth@1/);
  });

  it('补了 code.search@1 的能自己搜，参数和结果都照契约；没补的没有这个方法（2.4.0，SE3a）', async () => {
    const [code] = load();
    const without = tools.filter((x) => x.name !== 'connector-code__code_search');
    const [bare] = typeConnectors(types, toolsOf(without), () => ({ url, token: TOKEN }), 5000);
    if (!isCodeSource(code!) || !isCodeSource(bare!)) throw new Error('no code source');
    expect(bare.searchCode).toBeUndefined();
    const items = [{ path: 'src/a.ts', line: 3, text: '导出' }];
    answers.set('connector-code__code_search', { items });
    calls.length = 0;
    const q = { ref: 'main', query: '导出', limit: 5 };
    expect(await code.searchCode!({ a: 1 }, { token: 'mine' }, 'g/web', q)).toEqual(items);
    expect(calls[0]!.args).toEqual({ repo: 'g/web', ...q });
    answers.set('connector-code__code_search', { items: [{ path: 'src/a.ts' }] });
    await expect(code.searchCode!({}, {}, 'g/web', q)).rejects.toThrow(/answered code.search@1/);
  });

  it('发布带链接、本人账号和发布目标；收单的查询语句也经服务', async () => {
    const [, tickets, release] = load();
    if (!isServedRelease(release!) || !isTicketSource(tickets!)) throw new Error('kinds');
    answers.set('connector-release__release_publish', {
      location: { k: 1 },
      uploaded: 1,
      skipped: 0,
    });
    calls.length = 0;
    const ctx = {
      config: { a: 1 },
      credential: { key: 'k' },
      personal: { user: 'me' },
      target: { app_id: 'web' },
    };
    const files = [{ path: 'index.html', sha256: 'c'.repeat(64), size: 3, url: 'http://core/x' }];
    expect(
      (await release.publishLinks(ctx, { version: '1.0.0', commit: 'd'.repeat(40), files }))
        .uploaded,
    ).toBe(1);
    expect(calls[0]!.args).toEqual({ version: '1.0.0', commit: 'd'.repeat(40), files });
    expect(calls[0]!.meta[CONNECTION_META]).toEqual(ctx);
    expect(() => release.publish(ctx, { version: '1', commit: 'x', files: [] })).toThrow();

    answers.set('connector-tickets__tickets_query_text', { text: 'status = "AI修复"' });
    expect(await tickets.queryText({ status: 'AI修复' })).toBe('status = "AI修复"');
  });
});

describe('自定义字段的契约（2.3.0，CF1a）', () => {
  const item = {
    external_id: '10001',
    key: 'DEMO-1',
    url: 'http://jira.test/browse/DEMO-1',
    title: 'Report',
    delivery_key: 'h-1',
    entered_at: '2026-12-22T08:00:00.000Z',
    still_in_target: true,
    priority_raw: null,
    env_raw: null,
    fixers: [],
    testers: [],
    snapshot: {
      body: 'body',
      environment: null,
      affected_version: null,
      comments: [],
      attachments: [],
    },
    matched: ['t1'],
  };
  const ask = {
    conditions: [{ id: 't1', condition: { jql: 'x' } }],
    since: null,
    limit: 50,
  };
  const ticketsOf = (...has: string[]) => {
    const more = has.map((slot) => slotTool(['connector-tickets', slot]));
    const at = () => ({ url, token: TOKEN });
    const c = typeConnectors(types, toolsOf([...tools, ...more]), at, 5000)[1]!;
    if (!isTicketSource(c)) throw new Error('kinds');
    return c;
  };

  it('2.2.0 的插件没有列字段的槽：照常收单，回的报文没有 fields 也收，不带 fields 去问', async () => {
    const old = ticketsOf('tickets.pull@1', 'tickets.states@1');
    expect(old.fields).toBeUndefined();
    answers.set('connector-tickets__tickets_pull', { items: [item], total: 1 });
    answers.set('connector-tickets__tickets_states', {
      items: [{ external_id: '10001', state: 'open' }],
    });
    calls.length = 0;
    expect(await old.collect({}, {}, ask)).toEqual({ items: [item], total: 1 });
    expect(await old.states!({}, {}, ['10001'])).toEqual([{ external_id: '10001', state: 'open' }]);
    expect(calls.map((c) => c.args)).toEqual([ask, { external_ids: ['10001'] }]);
  });

  it('2.3.0 的插件：列字段、按选中的取值、报告对方没有了的字段；形状不对报错', async () => {
    const now = ticketsOf('tickets.pull@1', 'tickets.states@1', 'tickets.fields@1');
    const def = {
      key: 'f1',
      name: '所属模块',
      type_label: '单选',
      options: [{ id: '1', text: '支付' }],
    };
    const fields = [{ key: 'f1', name: '所属模块', values: [{ id: '1', text: '支付' }] }];
    answers.set('connector-tickets__tickets_fields', { items: [def] });
    answers.set('connector-tickets__tickets_pull', {
      items: [{ ...item, fields }],
      total: 1,
      missing_fields: ['f2'],
    });
    answers.set('connector-tickets__tickets_states', {
      items: [{ external_id: '10001', state: 'open', fields }],
    });
    calls.length = 0;
    expect(await now.fields!({ a: 1 }, { token: 'k' })).toEqual([def]);
    const got = await now.collect({}, {}, { ...ask, fields: ['f1', 'f2'] });
    expect(got.items[0]!.fields).toEqual(fields);
    expect(got.missing_fields).toEqual(['f2']);
    expect((await now.states!({}, {}, ['10001'], ['f1']))[0]!.fields).toEqual(fields);
    expect(calls.map((c) => c.args)).toEqual([
      {},
      { ...ask, fields: ['f1', 'f2'] },
      { external_ids: ['10001'], fields: ['f1'] },
    ]);
    expect(calls[0]!.meta[CONNECTION_META]).toMatchObject({ config: { a: 1 } });

    answers.set('connector-tickets__tickets_fields', { items: [{ key: 'f1' }] });
    await expect(now.fields!({}, {})).rejects.toThrow();
  });
});

describe('服务上的插件（M2u-3b、M2w-4）', () => {
  const host = { url: 'http://core/v1/host', token: 'host-token', settings: { timezone: 'UTC' } };
  const call = {
    id: 'c1',
    tool: 'summary',
    arguments: { days: 7 },
    source: 'ui' as const,
    workspace_id: 'w',
    project_id: 'p',
    ticket: null,
    actor: { user_id: 'u' },
  };

  it('清单照服务的工具校验；调用带上 Host API 与调用本身，卡片和页面也经服务', async () => {
    const d = declaredSpecOf(manifest, toolsOf(tools));
    const module = remoteModule(d.manifest, d.tools, true);
    expect([[...module.tools], module.view]).toEqual([
      [['summary', 'module-cost__summary']],
      'module-cost__view',
    ]);
    const s = { target: { url, token: TOKEN }, timeoutMs: 5000, module };

    answers.set('module-cost__summary', { days: 7 });
    calls.length = 0;
    const r = await runServed(s, { call }, host);
    expect(r.error).toBeNull();
    expect((r.result as { structuredContent: Obj }).structuredContent).toEqual({ days: 7 });
    expect(calls[0]).toEqual({
      name: 'module-cost__summary',
      args: { days: 7 },
      meta: { [APP_HOST_META]: host, [CALL_META]: call },
    });
    expect((await runServed(s, { call: { ...call, tool: 'other' } }, host)).error).toBe(
      'capability.not_found',
    );

    answers.set('module-cost__view', { card: { text: '¥1.0' } });
    const view = {
      view_id: 'today',
      slot: 'topbar.widgets' as const,
      workspace_id: 'w',
      project_id: null,
      project_ids: ['p'],
      ticket: null,
      actor: { user_id: 'u' },
    };
    expect(await runServed(s, { view }, host)).toEqual({ error: null, result: { text: '¥1.0' } });
    expect(calls.at(-1)!.meta).toEqual({ [APP_HOST_META]: host, [VIEW_META]: view });

    // the interface is read with the resource call of any plugin (plugin-view-service pluginApp)
    expect(await mcpResource(s.target, 5000, PAGE)).toMatchObject({
      uri: PAGE,
      mimeType: MCP_APP_MIME,
    });
  });

  it('能力没有工具、订阅了事件没有事件工具、卡片没有视图工具的插件不收', () => {
    const own = toolsOf(tools.filter((t) => t.name.startsWith('module-cost__')));
    const refused = (m: unknown, ts = own) => {
      try {
        declaredSpecOf(m, ts);
        return null;
      } catch (e) {
        return (e as { code?: string }).code;
      }
    };
    expect(refused(manifest)).toBeNull();
    expect(
      refused(
        manifest,
        own.filter((t) => t.view),
      ),
    ).toBe('custom.tool_missing');
    expect(
      refused(
        manifest,
        own.filter((t) => !t.view),
      ),
    ).toBe('custom.no_view_tool');
    const evented = {
      ...manifest,
      host_scopes: ['usage:read', 'tickets:read'],
      contributes: {
        ...manifest.contributes,
        capabilities: [
          ...manifest.contributes.capabilities,
          { name: 'test.passed', kind: 'event' },
        ],
      },
    };
    expect(refused(evented)).toBe('custom.no_event_tool');
    const withEvents = [
      ...own,
      { ...own[0]!, name: 'module-cost__event', capability: null, event: true },
    ];
    const d = declaredSpecOf(evented, withEvents);
    expect(remoteModule(d.manifest as PluginManifest, d.tools, true).event).toBe(
      'module-cost__event',
    );
    expect(refused({ id: 'x' })).toBe('custom.manifest_invalid');
  });
});

describe('发布包短期链接', () => {
  const key = crypto.randomBytes(32);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-links-'));
  const ws = crypto.randomUUID();
  const data = Buffer.from('built');
  const sha = crypto.createHash('sha256').update(data).digest('hex');
  fs.mkdirSync(path.join(dir, ws));
  fs.writeFileSync(path.join(dir, ws, sha), data);
  afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));

  it('签名对、没过期才给文件；改了签名或期限、换了密钥、过期都不给', () => {
    const now = Date.now();
    const [l] = artifactLinks(
      key,
      'http://core/',
      ws,
      [{ path: 'a.js', sha256: sha, size: 5 }],
      now,
    );
    expect(l!.url.startsWith('http://core/v1/artifacts/')).toBe(true);
    const [w, s, exp, mac] = l!.url.split('/').slice(-4) as [string, string, string, string];
    const parts = { ws: w, sha: s, exp, mac };
    expect(artifactOfLink(key, dir, parts, now)).toBe(path.join(dir, ws, sha));
    expect(artifactOfLink(key, dir, { ...parts, mac: `${mac.slice(0, -2)}xx` }, now)).toBeNull();
    expect(artifactOfLink(key, dir, { ...parts, exp: String(now + 99 * 60_000) }, now)).toBeNull();
    expect(artifactOfLink(crypto.randomBytes(32), dir, parts, now)).toBeNull();
    expect(artifactOfLink(key, dir, parts, now + 11 * 60_000)).toBeNull();
  });
});
