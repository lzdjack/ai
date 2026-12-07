// Where the core may call a plugin's service (docs/06 §12.7 第 9 条, M2w-0): judged by the address a name
// resolves to, on a cloud deployment never this machine or a private network unless the deployment
// lists it, never a cloud machine's metadata. The generic Git address is judged the same way, and git
// is pinned to the address that was judged. A plain HTTP server stands for the service; no database.
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { configureGitAddresses, lsRemote } from '@cloudcraft/kernel-git';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { McpError, mcpTools, mcpUrlAllowed } from '../src/service/mcp-client.ts';
import { addressAllowed, configureOutbound } from '../src/service/outbound.ts';

let server: http.Server;
let port = 0;

beforeAll(async () => {
  // not an MCP service: reaching it at all ends in `not_mcp`, a refused address in `refused`
  // not a Git repository either; `/moved` sends git to a cloud machine's metadata
  server = http.createServer((req, res) =>
    req.url?.startsWith('/moved')
      ? res.writeHead(302, { location: 'http://169.254.169.254/latest/meta-data' }).end()
      : res.writeHead(404).end(),
  );
  await new Promise<void>((ok) => server.listen(0, '127.0.0.1', ok));
  port = (server.address() as AddressInfo).port;
});
afterAll(() => new Promise<void>((ok) => server.close(() => ok())));
beforeAll(() => configureGitAddresses(addressAllowed));
afterEach(() => configureOutbound({ privateOk: true, allow: [] }));

const codeOf = async (url: string) => {
  try {
    await mcpTools({ url, token: null }, 3000);
    return 'ok';
  } catch (e) {
    return e instanceof McpError ? e.code : String(e);
  }
};

describe('plugin service addresses', () => {
  it('a cloud deployment refuses this machine however it is written, unless it lists it', async () => {
    configureOutbound({ privateOk: false, allow: [] });
    expect(await codeOf(`http://127.0.0.1:${port}/mcp`)).toBe('refused');
    // a name is judged by what it resolves to: the old check only looked at how it was written
    expect(await codeOf(`http://localhost:${port}/mcp`)).toBe('refused');
    expect(mcpUrlAllowed('http://10.1.2.3/mcp')).toBe(false);
    expect(mcpUrlAllowed('http://[::ffff:192.168.1.5]/mcp')).toBe(false);
    expect(mcpUrlAllowed('https://plugins.example.com/mcp')).toBe(true);

    configureOutbound({ privateOk: false, allow: ['localhost', '10.8.0.0/16'] });
    expect(await codeOf(`http://localhost:${port}/mcp`)).toBe('not_mcp');
    expect(await codeOf(`http://127.0.0.1:${port}/mcp`)).toBe('refused');
    expect(mcpUrlAllowed('http://10.8.3.4/mcp')).toBe(true);
    expect(mcpUrlAllowed('http://10.9.3.4/mcp')).toBe(false);
  });

  it('a self-hosted install reaches its own network, never a cloud machine metadata', async () => {
    configureOutbound({ privateOk: true, allow: [] });
    expect(await codeOf(`http://localhost:${port}/mcp`)).toBe('not_mcp');
    expect(await codeOf(`http://127.0.0.1:${port}/mcp`)).toBe('not_mcp');
    for (const url of [
      'http://169.254.169.254/latest/meta-data',
      'http://100.100.100.200/latest/meta-data',
      'http://[fd00:ec2::254]/',
      'http://[::ffff:169.254.169.254]/',
      'http://metadata.google.internal/',
      'http://0.0.0.0:80/',
      'file:///etc/passwd',
      'http://user:pw@example.com/',
    ])
      expect(mcpUrlAllowed(url), url).toBe(false);
  });
});

describe('generic Git addresses', () => {
  const gitOf = async (url: string) => {
    try {
      await lsRemote({ url, header: null });
      return 'ok';
    } catch (e) {
      return /address refused/.test(String(e)) ? 'refused' : 'reached';
    }
  };

  it('judged by what the name resolves to, as plugin services are', async () => {
    configureOutbound({ privateOk: false, allow: [] });
    expect(await gitOf(`http://localhost:${port}/a.git`)).toBe('refused');
    expect(await gitOf(`http://127.0.0.1:${port}/a.git`)).toBe('refused');
    configureOutbound({ privateOk: false, allow: ['localhost'] });
    // reached at the address that was checked: no such repository there
    expect(await gitOf(`http://localhost:${port}/a.git`)).toBe('reached');
    configureOutbound({ privateOk: true, allow: [] });
    expect(await gitOf(`http://169.254.169.254/a.git`)).toBe('refused');
  });

  it('does not follow a redirect away from the checked address', async () => {
    configureOutbound({ privateOk: true, allow: [] });
    const r = await lsRemote({ url: `http://127.0.0.1:${port}/moved.git`, header: null }).catch(
      (e: unknown) => String((e as { stderr?: string }).stderr ?? e),
    );
    expect(String(r)).toMatch(/error: 302/);
  });
});
