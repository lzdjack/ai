import { Readable } from 'node:stream';
import { describe, expect, it } from 'vitest';
import { mockApi } from '../../mock/api';

type Handler = (req: unknown, res: unknown) => void;
function server(): (method: string, url: string, body?: unknown) => Promise<{ status: number; body: any }> {
  let handler: Handler | undefined;
  (mockApi().configureServer as (s: unknown) => void)({
    middlewares: { use: (_path: string, fn: Handler) => (handler = fn) },
  });
  return (method, url, body) =>
    new Promise((resolve) => {
      const req = Object.assign(Readable.from(body === undefined ? [] : [JSON.stringify(body)]), { method, url });
      const res = {
        statusCode: 200,
        setHeader() {},
        end(text: string) {
          resolve({ status: this.statusCode, body: JSON.parse(text) });
        },
      };
      handler!(req, res);
    });
}

describe('B014 新建审批的编号', () => {
  it('新单的编号不和已有的单重复，按编号能取回刚建的单', async () => {
    const call = server();
    const before = (await call('GET', '/')).body as { id: string }[];
    const a = await call('POST', '/', { title: '团建费用', amount: 300, reason: '团建' });
    const b = await call('POST', '/', { title: '会议室预订', amount: 50, reason: '开会' });
    expect(before.map((x) => x.id)).not.toContain(a.body.id);
    expect(b.body.id).not.toBe(a.body.id);
    expect((await call('GET', `/${a.body.id}`)).body.title).toBe('团建费用');
    expect((await call('GET', `/${b.body.id}`)).body.title).toBe('会议室预订');
    const ids = ((await call('GET', '/')).body as { id: string }[]).map((x) => x.id);
    expect(new Set(ids).size).toBe(ids.length);
  });
});
