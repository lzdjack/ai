import { afterEach, describe, expect, it, vi } from 'vitest';
import { api } from '../api';

const reply = (status: number, body: unknown) =>
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => ({ ok: status >= 200 && status < 300, status, json: async () => body })),
  );

afterEach(() => vi.unstubAllGlobals());

describe('B009 接口出错', () => {
  it('4xx 和 5xx 都当作失败', async () => {
    reply(404, { error: 'not_found' });
    await expect(api.get('A999')).rejects.toMatchObject({ status: 404 });
    reply(403, { error: 'forbidden' });
    await expect(api.withdraw('A002')).rejects.toMatchObject({ status: 403 });
    reply(500, { error: 'boom' });
    await expect(api.list()).rejects.toMatchObject({ status: 500 });
    reply(200, { id: 'A001' });
    await expect(api.get('A001')).resolves.toEqual({ id: 'A001' });
  });
});
