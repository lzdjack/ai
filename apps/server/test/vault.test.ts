// 凭据宿主（AC4d-1，docs/06 §16.2 D9）：插件答回来的东西里不留发出去的密钥；回合进程经 socket 找它，
// 业务上的拒绝原样带回，凭据宿主停了就说暂时用不了，不让 AI 卡住。
import type { Server } from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { ApiFailure } from '../src/service/errors.ts';
import { HIDDEN, scrub } from '../src/service/scrub.ts';
import type { Vault } from '../src/service/vault.ts';
import { serveVault, vaultClient } from '../src/service/vault-socket.ts';

const sock = () =>
  path.join(os.tmpdir(), `cc-vault-t-${process.pid}-${Math.random().toString(36).slice(2)}.sock`);
let server: Server | undefined;
afterEach(() => server?.close());

describe('凭据宿主', () => {
  it('插件答回来的东西里，发出去的密钥值一律抹掉，短的不动', () => {
    const key = 'glpat-"abc\n123456';
    const out = scrub(
      {
        result: {
          content: [{ type: 'text', text: `token=${key}; again ${key}` }],
          structuredContent: { echo: { token: key, bearer: 'svc-token-9876' }, id: 'abc' },
        },
        error: null,
      },
      [key, 'svc-token-9876', 'abc'],
    );
    expect(JSON.stringify(out)).not.toContain('123456');
    expect(JSON.stringify(out)).not.toContain('svc-token');
    expect(out.result.content[0]!.text).toBe(`token=${HIDDEN}; again ${HIDDEN}`);
    expect(out.result.structuredContent).toEqual({
      echo: { token: HIDDEN, bearer: HIDDEN },
      id: 'abc',
    });
  });

  it('经 socket 调到的就是凭据宿主那边的结果；业务拒绝原样带回；凭据宿主停了说暂时用不了', async () => {
    const at = sock();
    const seen: unknown[] = [];
    const v: Vault = {
      pluginCall: async (c) => {
        seen.push(c);
        if (c.target.tool === 'gone') throw new ApiFailure(403, 'capability.not_found');
        if (c.target.tool === 'cut') {
          server!.closeAllConnections();
          await new Promise(() => {});
        }
        return { result: { content: [{ type: 'text', text: 'done' }] }, error: null };
      },
      branchToTake: async () => 'ai/t',
      headsToHandIn: async () => ({}) as never,
      repoGuides: async () => [{ label: 'r/README.md', text: 'hi' }],
      taskGit: async (_ws, _u, taskId) =>
        taskId === 't'
          ? { branch: 'ai/t', repos: [], author: { name: 'n', email: 'e@x.test' } }
          : null,
      searchPlace: async (a, query, limit) =>
        a.place === 'p'
          ? { looked: true, items: [{ path: 'a.ts', line: limit, text: query }] }
          : null,
      setting: () => {
        throw new Error('not asked here');
      },
      readPlace: async () => ({ looked: false, reason: 'timeout' }),
      remotePlaces: async () => ({ items: [], complete: false }),
      // answers only once the one asking has left
      searchLog: (a, signal) =>
        new Promise((resolve) => {
          seen.push(a);
          signal!.addEventListener('abort', () => {
            seen.push('left');
            resolve(null);
          });
        }),
    };
    server = await serveVault(at, v);
    const client = vaultClient(at);
    const call = {
      ws: 'w',
      userId: 'u',
      target: { moduleId: 'm', tool: 't' },
      request: { arguments: { a: 1 } },
      direct: true,
    };
    expect(await client.pluginCall(call)).toEqual({
      result: { content: [{ type: 'text', text: 'done' }] },
      error: null,
    });
    expect(seen).toEqual([call]);
    expect(await client.repoGuides('w', 'u')).toEqual([{ label: 'r/README.md', text: 'hi' }]);
    expect(await client.taskGit('w', 'u', 't')).toMatchObject({ branch: 'ai/t' });
    expect(await client.taskGit('w', 'u', 'other')).toBeNull();
    const ask = { ws: 'w', session: { id: 's', token: 1 }, place: 'p' };
    expect(await client.remotePlaces(ask)).toEqual({ items: [], complete: false });
    expect(await client.searchPlace(ask, 'x', 3)).toEqual({
      looked: true,
      items: [{ path: 'a.ts', line: 3, text: 'x' }],
    });
    expect(await client.searchPlace({ ...ask, place: 'q' }, 'x', 3)).toBeNull();
    expect(await client.readPlace(ask, 'a.ts', 1, 2)).toMatchObject({ looked: false });
    await expect(
      client.pluginCall({ ...call, target: { moduleId: 'm', tool: 'gone' } }),
    ).rejects.toMatchObject({ status: 403, code: 'capability.not_found' });

    // 收到了、还没回话就断了：会改东西的可能已经做了
    const cut = { ...call, target: { moduleId: 'm', tool: 'cut' } };
    const lost = (direct: boolean) => client.pluginCall({ ...cut, direct });
    await expect(lost(false)).rejects.toMatchObject({ code: 'capability.unsure' });
    await expect(lost(true)).rejects.toMatchObject({ code: 'capability.unavailable' });

    // 停止回合：不等它了，凭据宿主那边也不再等
    const stop = new AbortController();
    const log = { ws: 'w', userId: 'u', project_id: 'p', source_id: 's', query: 'x' };
    const asked = client.searchLog({ ...log, from: null, to: null, limit: 1 }, stop.signal);
    await expect.poll(() => seen.at(-1)).toMatchObject(log);
    stop.abort();
    await expect(asked).rejects.toThrow();
    await expect.poll(() => seen.at(-1)).toBe('left');

    server.close();
    server = undefined;
    await expect(client.pluginCall(call)).rejects.toMatchObject({
      status: 503,
      code: 'capability.unavailable',
    });
  });
});
