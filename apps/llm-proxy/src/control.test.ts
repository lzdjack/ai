import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { sealToRunner } from '@cloudcraft/core-protocol/envelope';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startLlmProxy, type RunningProxy } from './control.ts';
import { digitsPng } from './digits-png.ts';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-proxy-'));
const sock = path.join(dir, 'p.sock');
const seen: { url?: string; auth?: string; model: string }[] = [];
/** what a model that sees reads: the four digits, each a 5×7 grid of dots with one dot between */
function read(png: Buffer): string {
  const pixels = (b: Buffer) => {
    const len = b.readUInt32BE(33);
    return { width: b.readUInt32BE(16), raw: zlib.inflateSync(b.subarray(41, 41 + len)) };
  };
  const cut = ({ width, raw }: ReturnType<typeof pixels>, n: number) => {
    const dot = width / (n * 6 + 5);
    const lines = Array.from({ length: raw.length / (width + 1) }, (_, y) =>
      raw.subarray(y * (width + 1) + 1, (y + 1) * (width + 1)),
    );
    return Array.from({ length: n }, (_, i) =>
      Buffer.concat(lines.map((l) => l.subarray((3 + i * 6) * dot, (8 + i * 6) * dot))),
    );
  };
  const known = [...'0123456789'].map((d) => cut(pixels(digitsPng(d)), 1)[0]!);
  return cut(pixels(png), 4)
    .map((c) => known.findIndex((k) => k.equals(c)))
    .join('');
}
const upstream = http.createServer((req, res) => {
  let text = '';
  req.on('data', (d: Buffer) => (text += d.toString()));
  req.on('end', () => {
    const { model } = JSON.parse(text) as { model: string };
    const png = /iVBOR[\w+/=]+/.exec(text)?.[0];
    if (png) {
      const said =
        model === 'sees' ? `The number is ${read(Buffer.from(png, 'base64'))}.` : "I can't see it";
      const api = req.url!.replace(/^(\/v1)?\//, '');
      const answer = {
        'chat/completions': { choices: [{ message: { role: 'assistant', content: said } }] },
        responses: {
          output: [
            { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: said }] },
          ],
        },
        messages: { role: 'assistant', content: [{ type: 'text', text: said }] },
      }[api];
      return void res
        .writeHead(200, { 'content-type': 'application/json' })
        .end(JSON.stringify(answer));
    }
    seen.push({ url: req.url, auth: req.headers.authorization, model });
    if (req.headers.authorization === 'Bearer bad-key-1234')
      return void res.writeHead(401).end('no such key: bad-key-1234');
    res
      .writeHead(200, { 'content-type': 'application/json' })
      .end(JSON.stringify({ usage: { prompt_tokens: 60, completion_tokens: 50 } }));
  });
});
let base: string;
let p: RunningProxy;

const control = (url: string, body?: unknown, socketPath = sock) =>
  new Promise<{ status: number; body: Record<string, unknown> }>((resolve, reject) => {
    const req = http.request(
      { socketPath, method: body === undefined ? 'GET' : 'POST', path: url },
      (res) => {
        let text = '';
        res.on('data', (d: Buffer) => (text += d.toString()));
        res.on('end', () =>
          resolve({
            status: res.statusCode!,
            body: JSON.parse(text) as Record<string, unknown>,
          }),
        );
      },
    );
    req.on('error', reject);
    req.end(body === undefined ? undefined : JSON.stringify(body));
  });

const sealed = (apiKey: string, publicKey = p.info.key.public_key) => ({
  envelope: sealToRunner(publicKey, 'f', crypto.randomUUID(), {
    api: 'openai-completions',
    base_url: `${base}/v1/`,
    api_key: apiKey,
  }),
  model: 'own-model',
});
const token = () => crypto.randomBytes(32).toString('hex');
const ask = (t: string, model: string) =>
  fetch(`http://127.0.0.1:${p.info.port}/llm/chat/completions`, {
    method: 'POST',
    headers: { authorization: `Bearer ${t}`, 'content-type': 'application/json' },
    body: JSON.stringify({ model }),
  });

beforeAll(async () => {
  await new Promise<void>((r) => upstream.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${(upstream.address() as AddressInfo).port}`;
  p = await startLlmProxy({ upstream: null, port: 0, controlSocket: sock });
});
afterAll(async () => {
  await p.close();
  upstream.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

describe('模型代理的控制口', () => {
  it('没配服务器模型也能跑带自己模型的轮次：密钥在这里才解开，用完按次数封顶', async () => {
    expect((await control('/info')).body).toMatchObject({ api: null, model: null });
    expect((await control('/rounds/open', { token: token() })).status).toBe(409);
    const t = token();
    const opened = await control('/rounds/open', {
      token: t,
      max_requests: 1,
      gateway: sealed('own-key-1234'),
    });
    expect(opened.body).toEqual({ api: 'openai-completions', model: 'own-model' });
    expect((await ask(t, 'other')).status).toBe(400);
    const ok = await ask(t, 'own-model');
    expect(ok.status).toBe(200);
    await ok.text();
    expect(seen).toEqual([
      { url: '/v1/chat/completions', auth: 'Bearer own-key-1234', model: 'own-model' },
    ]);
    const over = await ask(t, 'own-model');
    expect(over.status).toBe(429);
    expect(await over.text()).toContain('request limit');
    const usage = (await control('/rounds/close', { token: t })).body;
    expect(usage).toMatchObject({ requests: 1, failed: 0, input: 60, output: 50 });
    expect(usage.ms).toBeGreaterThanOrEqual(0);
  });

  it('复核用服务器地址和密钥换一个模型：只放行登记的那个', async () => {
    const own = await startLlmProxy({
      upstream: { api: 'openai-completions', baseUrl: base, apiKey: 'server-key', model: 'main' },
      port: 0,
      controlSocket: `${sock}.2`,
    });
    try {
      const t = token();
      const body = JSON.stringify({ token: t, max_requests: 1, model: 'second' });
      const opened = await new Promise<string>((resolve, reject) => {
        const req = http.request(
          { socketPath: `${sock}.2`, method: 'POST', path: '/rounds/open' },
          (res) => {
            let text = '';
            res.on('data', (d: Buffer) => (text += d.toString()));
            res.on('end', () => resolve(text));
          },
        );
        req.on('error', reject);
        req.end(body);
      });
      expect(JSON.parse(opened)).toEqual({ api: 'openai-completions', model: 'second' });
      const post = (model: string) =>
        fetch(`http://127.0.0.1:${own.info.port}/llm/chat/completions`, {
          method: 'POST',
          headers: { authorization: `Bearer ${t}`, 'content-type': 'application/json' },
          body: JSON.stringify({ model }),
        });
      expect((await post('main')).status).toBe(400);
      await (await post('second')).text();
      expect(seen.at(-1)).toMatchObject({ auth: 'Bearer server-key', model: 'second' });
    } finally {
      await own.close();
    }
  });

  it('换了密钥对就打不开，轮次拒绝；试一下报连不上的原因且不带出密钥', async () => {
    const stranger = crypto
      .generateKeyPairSync('x25519')
      .publicKey.export({ type: 'spki', format: 'der' })
      .toString('base64');
    const foreign = sealed('own-key-1234', stranger);
    expect((await control('/rounds/open', { token: token(), gateway: foreign })).status).toBe(409);
    expect((await control('/try', { gateway: foreign })).body).toMatchObject({
      ok: false,
      error: 'sealed_to_another_key',
    });
    expect((await control('/try', {})).body).toMatchObject({ ok: false, error: 'no_model' });
    expect((await control('/try', { gateway: sealed('own-key-1234') })).body).toMatchObject({
      ok: true,
      error: null,
    });
    const bad = (await control('/try', { gateway: sealed('bad-key-1234') })).body;
    expect(bad).toMatchObject({ ok: false });
    expect(bad.error).toContain('401');
    expect(bad.error).not.toContain('bad-key-1234');
    // its key stays across restarts and only this user can read it
    expect(fs.statSync(`${sock}.key`).mode & 0o777).toBe(0o400);
  });

  it.each(['openai-completions', 'openai-responses', 'anthropic-messages'] as const)(
    '%s：带图测试认对数字才算能看图，答错带上它说的话',
    async (api) => {
      const socket = `${sock}.${api}`;
      const own = await startLlmProxy({
        upstream: { api, baseUrl: base, apiKey: 'server-key', model: 'blind' },
        port: 0,
        controlSocket: socket,
      });
      try {
        expect(own.info.address).toMatch(/^[0-9a-f]{16}$/);
        const no = (await control('/try', { look: true }, socket)).body;
        expect(no).toMatchObject({ ok: false, error: 'wrong_digits', said: "I can't see it" });
        const yes = (await control('/try', { look: true, model: 'sees' }, socket)).body;
        expect(yes).toMatchObject({ ok: true, error: null });
      } finally {
        await own.close();
      }
    },
  );

  it('失败的调用计入失败数', async () => {
    const t = token();
    await control('/rounds/open', { token: t, gateway: sealed('bad-key-1234') });
    expect((await ask(t, 'own-model')).status).toBe(401);
    expect((await control('/rounds/close', { token: t })).body).toMatchObject({
      requests: 1,
      failed: 1,
    });
  });
});
