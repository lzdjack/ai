// The model proxy as its own process (docs/06 §1.2, §16.2 D14): the server's AI sessions send model
// requests to a loopback port, each under a round token registered beforehand over a control Unix
// socket that only this OS user can open.
// Control API (JSON): GET /info → {api, model, port, key}; POST /rounds/open {token, max_requests?,
// gateway?, model?, holder?} → {api, model}, 410 when the holder was taken over; POST /rounds/close {token} → usage; POST /try {gateway?, model?, look?}.
//
// A workspace's own gateway arrives as {envelope, model}: address, protocol and API key sealed to this
// process's X25519 key (docs/06 §2.10 llm_gateway), so whoever stores or forwards it cannot read it,
// and cannot point the key at another address. The private half stays in the data directory.
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import type { CredentialEnvelope } from '@cloudcraft/core-protocol';
import { openFromServer } from '@cloudcraft/core-protocol/envelope';
import { createLlmProxy, tryUpstream, type LlmApi, type LlmUpstream } from './proxy.ts';

export interface ProxyInfo {
  /** the server's own model; null: none was set up */
  api: LlmUpstream['api'] | null;
  model: string | null;
  /** which address that model is at, without telling it: changes when the address does */
  address: string | null;
  /** loopback port the AI sessions send /llm requests to */
  port: number;
  /** credentials for this proxy are sealed to it */
  key: { public_key: string; fingerprint: string };
}

export interface RunningProxy {
  info: ProxyInfo;
  close(): Promise<void>;
}

const TOKEN = /^[0-9a-f]{64}$/;

const APIS: readonly string[] = ['openai-completions', 'openai-responses', 'anthropic-messages'];

/** This proxy's key pair, made on its first start; readable by this system user only. */
function loadKey(file: string) {
  if (!fs.existsSync(file)) {
    fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
    const { privateKey } = crypto.generateKeyPairSync('x25519');
    fs.writeFileSync(file, privateKey.export({ type: 'pkcs8', format: 'pem' }), { mode: 0o400 });
  }
  const pem = fs.readFileSync(file, 'utf8');
  const der = crypto.createPublicKey(pem).export({ type: 'spki', format: 'der' });
  return {
    pem,
    public_key: der.toString('base64'),
    fingerprint: crypto.createHash('sha256').update(der).digest('hex'),
  };
}

interface GatewayRef {
  envelope: CredentialEnvelope;
  model: string;
}

/** Opens a workspace's gateway; throws when it was sealed to another key. */
function upstreamOf(pem: string, g: GatewayRef): LlmUpstream {
  const s = openFromServer(pem, g.envelope) as {
    api?: string;
    base_url?: string;
    api_key?: string;
  };
  if (!s.api || !APIS.includes(s.api) || !s.base_url || !s.api_key || typeof g.model !== 'string')
    throw new Error('bad gateway');
  return { api: s.api as LlmApi, baseUrl: s.base_url, apiKey: s.api_key, model: g.model };
}

export async function startLlmProxy(o: {
  /** the server's own model; null: only workspaces with their own gateway can run */
  upstream: LlmUpstream | null;
  /** this process's private key (made when it is not there); default: beside the control socket */
  keyFile?: string;
  port: number;
  controlSocket: string;
}): Promise<RunningProxy> {
  const key = loadKey(o.keyFile ?? `${o.controlSocket}.key`);
  const proxy = createLlmProxy(o.upstream);
  await new Promise<void>((r) => proxy.server.listen(o.port, '127.0.0.1', r));
  const info: ProxyInfo = {
    api: o.upstream?.api ?? null,
    model: o.upstream?.model ?? null,
    address: o.upstream
      ? crypto.createHash('sha256').update(o.upstream.baseUrl).digest('hex').slice(0, 16)
      : null,
    port: (proxy.server.address() as AddressInfo).port,
    key: { public_key: key.public_key, fingerprint: key.fingerprint },
  };

  const control = http.createServer((req, res) => {
    let body = '';
    req.on('data', (d: Buffer) => {
      if (body.length < 32 * 1024) body += d.toString();
    });
    req.on('end', () => {
      const json = (status: number, v: unknown) =>
        res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(v));
      if (req.method === 'GET' && req.url === '/info') return json(200, info);
      let p: {
        token?: unknown;
        max_requests?: unknown;
        gateway?: GatewayRef;
        /** another model of the server's own upstream (the second look at deliveries, 06 §5.7) */
        model?: unknown;
        /** /try: whether the model reads a picture */
        look?: unknown;
        /** the AI session the request is for, and its lease token (06 §16.5 第 4 条) */
        holder?: { id?: unknown; epoch?: unknown };
      };
      try {
        p = JSON.parse(body) as typeof p;
      } catch {
        return json(400, { error: 'body is not JSON' });
      }
      let own: LlmUpstream | undefined;
      try {
        own = p.gateway ? upstreamOf(key.pem, p.gateway) : undefined;
      } catch {
        return req.url === '/try'
          ? json(200, { ok: false, ms: 0, error: 'sealed_to_another_key' })
          : json(409, { error: 'the model credential cannot be opened here; enter it again' });
      }
      const u =
        own ??
        (o.upstream && typeof p.model === 'string' && p.model
          ? { ...o.upstream, model: p.model }
          : o.upstream);
      if (req.method === 'POST' && req.url === '/try') {
        if (!u) return json(200, { ok: false, ms: 0, error: 'no_model' });
        return void tryUpstream(u, { look: p.look === true }).then((r) => json(200, r));
      }
      if (typeof p.token !== 'string' || !TOKEN.test(p.token))
        return json(400, { error: 'bad token' });
      if (req.method === 'POST' && req.url === '/rounds/open') {
        const opened = proxy.openRound(
          p.token,
          {
            ...(typeof p.max_requests === 'number' ? { maxRequests: p.max_requests } : {}),
          },
          u ?? undefined,
          typeof p.holder?.id === 'string' && typeof p.holder.epoch === 'number'
            ? { id: p.holder.id, epoch: p.holder.epoch }
            : undefined,
        );
        if (opened === 'superseded') return json(410, { error: 'the session was taken over' });
        if (opened === 'no_upstream' || !u) return json(409, { error: 'no model is set up' });
        return json(200, { api: u.api, model: u.model });
      }
      if (req.method === 'POST' && req.url === '/rounds/close')
        return json(200, proxy.closeRound(p.token) ?? null);
      json(404, { error: 'not found' });
    });
  });
  fs.mkdirSync(path.dirname(o.controlSocket), { recursive: true, mode: 0o700 });
  fs.rmSync(o.controlSocket, { force: true });
  await new Promise<void>((r) => control.listen(o.controlSocket, r));
  fs.chmodSync(o.controlSocket, 0o600);

  return {
    info,
    close: async () => {
      await Promise.all([
        new Promise((r) => proxy.server.close(r)),
        new Promise((r) => control.close(r)),
      ]);
      fs.rmSync(o.controlSocket, { force: true });
    },
  };
}

export const proxyKeyPath = (dataDir: string) => path.join(dataDir, 'keys', 'llm-proxy.key');
