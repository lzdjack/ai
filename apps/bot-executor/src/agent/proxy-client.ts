// Talks to the model proxy process over its control Unix socket (apps/llm-proxy control.ts):
// registers the round token before the engine starts and reads the round's usage at the end.
import http from 'node:http';
import https from 'node:https';
import type { AddressInfo } from 'node:net';
import {
  RUNNER_MODEL_AUTH,
  RUNNER_PATHS,
  type CredentialEnvelope,
  type HeldLease,
  type ModelApi,
} from '@cloudcraft/core-protocol';
import type { RunnerCredentials, RunnerTransport } from '../runner/transport.ts';

export interface ProxyInfo {
  port: number;
}
/** The workspace's own gateway, still sealed: only the model proxy can open it (docs/06 §2.10). */
export interface SealedGateway {
  envelope: CredentialEnvelope;
  model: string;
}
export interface RoundOptions {
  max_requests?: number;
  max_tokens?: number | null;
  gateway?: SealedGateway;
  /** another model of the server's own upstream (a route of 按单选模型, the second look) */
  model?: string;
  /** the AI step's lease: a round through the server is opened only while it is held (M3j) */
  lease?: HeldLease;
}
export interface RoundUsage {
  requests: number;
  failed: number;
  /** the last request was not answered; proxies from before it say nothing */
  last_failed?: boolean;
  ms: number;
  input: number;
  output: number;
  cacheRead: number;
}

export interface ProxyClient {
  info(): Promise<ProxyInfo>;
  /** answers which model the round talks to */
  openRound(token: string, o?: RoundOptions): Promise<{ api: ModelApi; model: string }>;
  closeRound(token: string): Promise<RoundUsage | null>;
}

export function proxyClient(socketPath: string): ProxyClient {
  const call = <T>(method: string, path: string, body?: unknown) =>
    new Promise<T>((resolve, reject) => {
      const req = http.request({ socketPath, method, path }, (res) => {
        let text = '';
        res.on('data', (d: Buffer) => (text += d.toString()));
        res.on('end', () =>
          res.statusCode === 200
            ? resolve(JSON.parse(text) as T)
            : reject(new Error(`model proxy ${path}: ${res.statusCode} ${text}`)),
        );
      });
      req.on('error', (e) => reject(new Error(`model proxy not reachable: ${e.message}`)));
      req.end(body === undefined ? undefined : JSON.stringify(body));
    });
  return {
    info: () => call('GET', '/info'),
    openRound: (token, o = {}) =>
      call('POST', '/rounds/open', {
        token,
        max_requests: o.max_requests,
        max_tokens: o.max_tokens,
        gateway: o.gateway,
        model: o.model,
      }),
    closeRound: (token) => call('POST', '/rounds/close', { token }),
  };
}

/** request headers that belong to this hop, not the next */
const HOP = new Set(['host', 'connection', 'keep-alive', 'transfer-encoding']);

/**
 * The model proxy of the server, for an executor with none beside it (a team server, the one built
 * into a desktop client; M3j): rounds open and close through the tunnel, and a loopback port here
 * forwards the sandbox's model requests to the server, signed in as this runner. The model credential
 * stays on the server; the round token travels in the requests as it does to a proxy beside it.
 */
export function serverModel(o: {
  server: string;
  transport: RunnerTransport;
  creds: RunnerCredentials;
}): ProxyClient & { close(): void } {
  const base = new URL(RUNNER_PATHS.model, o.server);
  const client = base.protocol === 'https:' ? https : http;
  let port: Promise<number> | null = null;
  const forwarder = http.createServer((req, res) => {
    const url = req.url ?? '/';
    if (!url.startsWith('/llm/')) return void res.writeHead(404).end();
    const headers = Object.fromEntries(
      Object.entries(req.headers).filter(([k]) => !HOP.has(k.toLowerCase())),
    );
    const up = client.request(
      `${base.href}${url.slice('/llm'.length)}`,
      {
        method: req.method,
        headers: { ...headers, [RUNNER_MODEL_AUTH]: `${o.creds.runnerId}:${o.creds.secret}` },
      },
      (r) => {
        res.writeHead(r.statusCode ?? 502, r.headers);
        r.pipe(res);
      },
    );
    up.on('error', () => {
      if (!res.headersSent) res.writeHead(502);
      res.end();
    });
    res.on('close', () => up.destroy());
    req.pipe(up);
  });
  const listen = () =>
    new Promise<number>((resolve, reject) => {
      forwarder.once('error', reject);
      forwarder.listen(0, '127.0.0.1', () => resolve((forwarder.address() as AddressInfo).port));
    });
  return {
    info: async () => ({ port: await (port ??= listen()) }),
    openRound: async (token, { lease, ...round } = {}) => {
      if (!lease) throw new Error('a round through the server needs the step lease');
      const r = await o.transport.openModelRound(o.creds, {
        ...lease,
        token,
        ...(round.max_requests ? { max_requests: round.max_requests } : {}),
        ...(round.max_tokens !== undefined ? { max_tokens: round.max_tokens } : {}),
        ...(round.gateway ? { gateway: round.gateway } : {}),
        ...(round.model ? { model: round.model } : {}),
      });
      return { api: r.api as ModelApi, model: r.model };
    },
    closeRound: (token) => o.transport.closeModelRound(o.creds, { token }),
    close: () => void forwarder.close(),
  };
}
