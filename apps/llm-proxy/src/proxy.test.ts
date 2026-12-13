import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, describe, expect, it } from 'vitest';
import { createLlmProxy } from './proxy.ts';

const listen = (s: http.Server) =>
  new Promise<string>((r) =>
    s.listen(0, '127.0.0.1', () => r(`http://127.0.0.1:${(s.address() as AddressInfo).port}`)),
  );

describe('模型代理', () => {
  const seen: Array<{ url?: string; auth?: string }> = [];
  const upstream = http.createServer((req, res) => {
    seen.push({ url: req.url, auth: req.headers.authorization });
    req.resume();
    req.on('end', () => {
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      res.write('data: {"type":"response.created","response":{"usage":null}}\n\n');
      res.end(
        'data: {"type":"response.completed","response":{"usage":{"input_tokens":120,"output_tokens":7,"input_tokens_details":{"cached_tokens":100}}}}\n\n',
      );
    });
  });
  afterAll(() => upstream.close());

  it('只放行本轮令牌、钉死接口与模型、换成真实密钥、统计用量并按次数封顶', async () => {
    const proxy = createLlmProxy({
      api: 'openai-responses',
      baseUrl: `${await listen(upstream)}/v1/`,
      apiKey: 'real-key',
      model: 'm1',
    });
    const base = await listen(proxy.server);
    proxy.openRound('round-token', { maxRequests: 1 });
    const post = (path: string, token: string | null, model = 'm1') =>
      fetch(`${base}${path}`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          ...(token ? { authorization: `Bearer ${token}` } : {}),
        },
        body: JSON.stringify({ model, input: 'hi', stream: true }),
      });

    expect((await post('/llm/responses', null)).status).toBe(401);
    expect((await post('/llm/responses', 'other-token')).status).toBe(401);
    expect((await post('/llm/chat/completions', 'round-token')).status).toBe(404);
    expect((await post('/llm/responses', 'round-token', 'other-model')).status).toBe(400);
    expect(seen).toHaveLength(0);

    const ok = await post('/llm/responses', 'round-token');
    expect(ok.status).toBe(200);
    expect(await ok.text()).toContain('response.completed');
    expect(seen).toEqual([{ url: '/v1/responses', auth: 'Bearer real-key' }]);
    expect(proxy.usage('round-token')).toEqual({
      requests: 1,
      failed: 0,
      last_failed: false,
      ms: expect.any(Number) as number,
      input: 120,
      output: 7,
      cacheRead: 100,
    });

    expect((await post('/llm/responses', 'round-token')).status).toBe(429);
    expect(proxy.closeRound('round-token')?.requests).toBe(1);
    expect((await post('/llm/responses', 'round-token')).status).toBe(401);
    proxy.server.close();
  });

  it('会话换手：新的一登记，旧的正在收的回答就断开、上游也停，旧的再也登记不上；客户端自己走了上游也停', async () => {
    let hungUp = 0;
    const endless = http.createServer((req, res) => {
      req.resume();
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      const timer = setInterval(() => res.write('data: {}\n\n'), 10);
      res.on('close', () => {
        clearInterval(timer);
        hungUp++;
      });
    });
    const proxy = createLlmProxy({
      api: 'openai-completions',
      baseUrl: await listen(endless),
      apiKey: 'k',
      model: 'm1',
    });
    const base = await listen(proxy.server);
    const ask = (token: string, signal?: AbortSignal) =>
      fetch(`${base}/llm/chat/completions`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
        body: JSON.stringify({ model: 'm1' }),
        signal,
      });
    const open = (token: string, id: string, epoch: number) =>
      proxy.openRound(token, {}, undefined, { id, epoch });
    const stopped = (n: number) => expect.poll(() => hungUp).toBe(n);

    expect(open('old', 's1', 1)).toBe('opened');
    expect(open('bystander', 's2', 1)).toBe('opened');
    const reading = (await ask('old')).text();
    const other = new AbortController();
    const stays = (await ask('bystander', other.signal)).text();
    expect(open('new', 's1', 2)).toBe('opened');
    await expect(reading).rejects.toThrow();
    await stopped(1);
    expect((await ask('old')).status).toBe(401);
    expect(open('again', 's1', 1)).toBe('superseded');

    other.abort();
    await expect(stays).rejects.toThrow();
    await stopped(2);
    expect(proxy.usage('bystander')).toMatchObject({ requests: 1, failed: 0 });
    proxy.server.close();
    endless.close();
  });

  it('最后一次请求模型有没有答上来：答了、被轮次上限拦下、请求本身被拒不算；报错、半路断、连不上算', async () => {
    let answer: (res: http.ServerResponse) => void = (res) => res.end('{}');
    const model = http.createServer((req, res) => {
      req.resume();
      req.on('end', () => answer(res));
    });
    const proxy = createLlmProxy({
      api: 'openai-responses',
      baseUrl: `${await listen(model)}/v1/`,
      apiKey: 'k',
      model: 'm1',
    });
    const base = await listen(proxy.server);
    proxy.openRound('t', { maxRequests: 6 });
    const ask = async () => {
      await fetch(`${base}/llm/responses`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: 'Bearer t' },
        body: JSON.stringify({ model: 'm1', input: 'hi' }),
      })
        .then((r) => r.text())
        .catch(() => {});
      return proxy.usage('t')!.last_failed;
    };
    const status = (n: number) => (res: http.ServerResponse) => res.writeHead(n).end('{}');
    expect(await ask()).toBe(false);
    answer = status(503);
    expect(await ask()).toBe(true);
    answer = status(400);
    expect(await ask()).toBe(false);
    answer = (res) => {
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      res.write('data: {"type":"response.created"}\n\n');
      setTimeout(() => res.destroy(), 20);
    };
    expect(await ask()).toBe(true);
    answer = status(200);
    expect(await ask()).toBe(false);
    model.closeAllConnections();
    await new Promise((r) => model.close(r));
    expect(await ask()).toBe(true);
    // the round's own limit: not the model's failure
    expect(await ask()).toBe(false);
    proxy.server.close();
  });
});
