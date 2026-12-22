// The model proxy as the API process sees it (docs/06 §1.2, §2.10): over its control Unix socket it
// tells which model the server was set up with and the public key credentials are sealed to, and sends
// one short request to the model when someone presses 再试一下. The assistants (P11c) register a round
// token for each answer and send it through the proxy's loopback port like an executor does. No model
// credential passes through here in the clear, except on its way into the seal.
import http from 'node:http';
import type { CredentialEnvelope } from '@cloudcraft/core-protocol';
import type { LlmApi } from '@cloudcraft/llm-gateway';

export interface ModelProxyInfo {
  /** the model this server was set up with; null: none */
  api: string | null;
  model: string | null;
  /** which address that model is at, without telling it: changes when the address does */
  address: string | null;
  /** loopback port of model traffic (/llm…) */
  port: number;
  key: { public_key: string; fingerprint: string };
}

export interface ModelGateway {
  /** {api, base_url, api_key} sealed to the proxy's key */
  envelope: CredentialEnvelope;
  model: string;
}

export interface ModelProxy {
  info(): Promise<ModelProxyInfo>;
  /**
   * the server default when no gateway is given; model: another one of it. look: whether the model reads
   * a picture (error `wrong_digits` and what it said when it does not)
   */
  try(o: {
    gateway?: ModelGateway;
    model?: string;
    look?: boolean;
  }): Promise<{ ok: boolean; ms: number; error: string | null; said?: string }>;
  /**
   * registers a round token; rejects when no model is set up (409), the seal cannot be opened (409) or
   * the holder was taken over (410)
   */
  openRound(
    token: string,
    /** model: another one of the server's own gateway (not with gateway, which names its own) */
    o: {
      max_requests?: number;
      gateway?: ModelGateway;
      model?: string;
      /** the AI session and its lease token: opening under a newer one cuts off the older (06 §16.5) */
      holder?: { id: string; epoch: number };
    },
  ): Promise<{ api: LlmApi; model: string }>;
  /** what the round used; null when the token was not open */
  closeRound(token: string): Promise<ModelUsage | null>;
}

/** What the proxy counted for a round (apps/llm-proxy Usage). */
export interface ModelUsage {
  requests: number;
  failed: number;
  ms: number;
  input: number;
  output: number;
  cacheRead: number;
}

/** The proxy answered with something else than 200 (409: no model set up, or a seal it cannot open). */
export class ModelProxyError extends Error {
  constructor(
    path: string,
    readonly status: number,
  ) {
    super(`model proxy ${path}: ${status}`);
    this.name = 'ModelProxyError';
  }
}

export function modelProxy(socketPath: string): ModelProxy {
  const call = <T>(method: string, path: string, body?: unknown, timeoutMs = 3_000) =>
    new Promise<T>((resolve, reject) => {
      const req = http.request({ socketPath, method, path, timeout: timeoutMs }, (res) => {
        let text = '';
        res.on('data', (d: Buffer) => (text += d.toString()));
        res.on('end', () =>
          res.statusCode === 200
            ? resolve(JSON.parse(text) as T)
            : reject(new ModelProxyError(path, res.statusCode ?? 0)),
        );
      });
      req.on('timeout', () => req.destroy(new Error('timeout')));
      req.on('error', reject);
      req.end(body === undefined ? undefined : JSON.stringify(body));
    });
  return {
    info: () => call('GET', '/info'),
    try: (o) => call('POST', '/try', o, 35_000),
    openRound: (token, o) => call('POST', '/rounds/open', { token, ...o }),
    closeRound: (token) => call('POST', '/rounds/close', { token }),
  };
}
