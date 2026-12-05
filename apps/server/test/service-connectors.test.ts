// Connectors of a connector service (docs/06 §12.5, M2u-3a): what the core makes of a service's catalog
// and what it sends on each call — the connection in `_meta`, the slot's arguments, the merge refusal
// it reacts to — and the short-lived links a release connector of a service fetches built files by.
// A fake MCP service over plain HTTP; no database.
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import {
  CATALOG_URI,
  CONNECTION_META,
  CONNECTOR_META,
  MergeRefused,
  SLOT_META,
  isCodeSource,
  isReleaseProvider,
  isTicketSource,
} from '@cloudcraft/core-protocol';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { artifactLinks, artifactOfLink } from '../src/service/artifact-links.ts';
import { isServed, isServedRelease, serviceConnectors } from '../src/service/service-connectors.ts';

type Obj = Record<string, unknown>;
const TOKEN = 'service-token-for-tests';
const json = { type: 'object', properties: {} };

const catalog = {
  contract: '1.0.0',
  connectors: [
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
  ],
};
const slots: [string, string][] = [
  ['connector-code', 'code.verify@1'],
  ['connector-code', 'code.merge@1'],
  ['connector-code', 'code.git_auth@1'],
  ['connector-tickets', 'tickets.query_text@1'],
  ['connector-release', 'release.publish@1'],
  ['connector-release', 'release.current@1'],
  ['connector-release', 'release.history@1'],
  ['connector-release', 'release.snapshot@1'],
  ['connector-release', 'release.rollback@1'],
];
const tools = slots.map(([type, slot]) => ({
  name: `${type}__${slot.replace(/@\d+$/, '').replace('.', '_')}`,
  inputSchema: { type: 'object' },
  _meta: { [SLOT_META]: slot, [CONNECTOR_META]: type },
}));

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
        result = { protocolVersion: '2025-06-18', capabilities: {}, serverInfo: { name: 'f' } };
      else if (m.method === 'tools/list') result = { tools };
      else if (m.method === 'resources/read')
        result = { contents: [{ uri: CATALOG_URI, text: JSON.stringify(catalog) }] };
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

const load = () => serviceConnectors({ url, token: TOKEN }, 5000);

describe('代理连接器（M2u-3a）', () => {
  it('按目录生成同编号的连接器：分类、能力位、回滚范围照模板填，没填的槽不出方法', async () => {
    const [code, tickets, release] = await load();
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
    await expect(serviceConnectors({ url, token: 'wrong' }, 5000)).rejects.toThrow();
  });

  it('每次调用带上设置和凭据；合并被拒照原因抛 MergeRefused，答非所问报错', async () => {
    const [code] = await load();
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

  it('发布带链接、本人账号和发布目标；收单的查询语句也经服务', async () => {
    const [, tickets, release] = await load();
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
