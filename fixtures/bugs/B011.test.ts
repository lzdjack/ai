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

describe('B011 建单接口只认表单字段', () => {
  it('状态、申请人、流程由服务端决定，不能从请求里带进来', async () => {
    const call = server();
    const forged = {
      title: '团建',
      amount: 100,
      reason: '团建',
      id: 'A001',
      status: 'approved',
      applicant_id: 'u2',
      applicant_name: '李四',
      nodes: [],
    };
    const created = await call('POST', '/', forged);
    expect(created.status).toBe(201);
    expect(created.body).toMatchObject({ title: '团建', amount: 100, status: 'pending', applicant_id: 'u1', applicant_name: '张三' });
    expect(created.body.id).not.toBe('A001');
    expect(created.body.nodes.length).toBeGreaterThan(0);
  });
});
