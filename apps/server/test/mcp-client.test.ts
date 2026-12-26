// The exchange with a plugin service (06 §12.3 item 4): what the official MCP client is not asked to
// decide — whose credential goes along, how much is read, how each failure is told to people.
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { McpError, mcpCall, mcpTools } from '../src/service/mcp-client.ts';

type Say = (r: { id?: number; method?: string }, res: http.ServerResponse) => void;
interface Seen {
  method: string;
  auth?: string;
  session?: string;
  rpc?: string;
}
let seen: Seen[] = [];
/** what the service does with everything but the handshake */
let say: Say = () => undefined;
const json = (res: http.ServerResponse, body: unknown, headers: Record<string, string> = {}) => {
  res.writeHead(200, { 'content-type': 'application/json', ...headers });
  res.end(typeof body === 'string' ? body : JSON.stringify(body));
};
const service = http.createServer((req, res) => {
  let raw = '';
  req.on('data', (c: Buffer) => (raw += c.toString()));
  req.on('end', () => {
    const r = raw ? (JSON.parse(raw) as { id?: number; method?: string }) : {};
    seen.push({
      method: req.method!,
      auth: req.headers.authorization,
      session: req.headers['mcp-session-id'] as string | undefined,
      rpc: r.method,
    });
    if (req.method === 'DELETE') return void res.writeHead(204).end();
    if (r.method === 'initialize')
      return json(
        res,
        {
          jsonrpc: '2.0',
          id: r.id,
          result: {
            protocolVersion: '2025-06-18',
            capabilities: { tools: {} },
            serverInfo: { name: 't', version: '1' },
          },
        },
        { 'mcp-session-id': 's1' },
      );
    if (r.method?.startsWith('notifications/')) return void res.writeHead(204).end();
    say(r, res);
  });
});
let target: { url: string; token: string | null };
beforeAll(async () => {
  await new Promise<void>((ok) => service.listen(0, '127.0.0.1', ok));
  target = { url: `http://127.0.0.1:${(service.address() as AddressInfo).port}/mcp`, token: 'k1' };
});
afterAll(() => {
  service.closeAllConnections();
  service.close();
});

const failure = async (p: Promise<unknown>) => {
  const e = await p.then(
    () => null,
    (x: unknown) => x,
  );
  expect(e).toBeInstanceOf(McpError);
  return e as McpError;
};
const call = (timeoutMs = 5000) => mcpCall(target, timeoutMs, 'echo', {});

it('one exchange: signed in on every request, one session, ended afterwards; a wrong tool is left out', async () => {
  seen = [];
  say = (r, res) =>
    json(res, {
      jsonrpc: '2.0',
      id: r.id,
      result: {
        tools: [
          { name: 'good', description: 'x', inputSchema: { type: 'object' } },
          { name: 42, inputSchema: 'nonsense' },
          { name: 'also_good', inputSchema: { type: 'object' } },
        ],
      },
    });
  const tools = await mcpTools(target, 5000);
  expect(tools.map((t) => t.name)).toEqual(['good', 'also_good']);
  await expect.poll(() => seen.at(-1)?.method).toBe('DELETE');
  expect(seen.map((x) => x.rpc ?? x.method)).toEqual([
    'initialize',
    'notifications/initialized',
    'tools/list',
    'DELETE',
  ]);
  expect(seen.every((x) => x.auth === 'Bearer k1')).toBe(true);
  expect(seen.map((x) => x.session)).toEqual([undefined, 's1', 's1', 's1']);
});

it('an answer in a stream that stays open is taken as soon as it is there', async () => {
  say = (r, res) => {
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    res.write('event: message\ndata: {"jsonrpc":"2.0","method":"notifications/message"}\n\n');
    const answer = { content: [{ type: 'text', text: '好' }], structuredContent: { any: 1 } };
    res.write(`data: ${JSON.stringify({ jsonrpc: '2.0', id: r.id, result: answer })}\n\n`);
  };
  const t0 = Date.now();
  expect(JSON.stringify(await call())).toContain('好');
  expect(Date.now() - t0).toBeLessThan(2000);
});

it('each failure is told apart, and none waits for the time limit when it is known sooner', async () => {
  const t0 = Date.now();
  const cases: [string, Say][] = [
    ['sign_in', (_r, res) => void res.writeHead(401).end()],
    ['sign_in', (_r, res) => void res.writeHead(403).end()],
    ['not_mcp', (_r, res) => void res.writeHead(500).end()],
    ['not_mcp', (_r, res) => json(res, '<html>hello</html>')],
    ['not_mcp', (_r, res) => json(res, { jsonrpc: '2.0', id: 999, result: {} })],
    ['not_mcp', (_r, res) => void res.writeHead(200, { 'content-type': 'text/html' }).end('hi')],
    [
      'not_mcp',
      (_r, res) => void res.writeHead(200, { 'content-type': 'text/event-stream' }).end('\n'),
    ],
    ['not_mcp', (_r, res) => void res.writeHead(204).end()],
    ['unreachable', (_r, res) => void res.destroy()],
    [
      'unreachable',
      (_r, res) => void res.writeHead(307, { location: 'http://127.0.0.1:1/' }).end(),
    ],
    [
      'too_large',
      (r, res) => json(res, { jsonrpc: '2.0', id: r.id, result: { x: 'a'.repeat(3 << 20) } }),
    ],
  ];
  const got: string[] = [];
  for (const [, how] of cases) {
    say = how;
    got.push((await failure(call(20_000))).code);
  }
  expect(got).toEqual(cases.map(([code]) => code));
  expect(Date.now() - t0).toBeLessThan(10_000);

  say = (r, res) =>
    json(res, { jsonrpc: '2.0', id: r.id, error: { code: -32000, message: '这张单已经关了' } });
  expect(await failure(call())).toMatchObject({ code: 'refused', reason: '这张单已经关了' });
  say = () => undefined;
  expect((await failure(call(300))).code).toBe('timeout');
});
