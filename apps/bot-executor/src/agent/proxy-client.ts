// Talks to the model proxy process over its control Unix socket (apps/llm-proxy control.ts):
// registers the round token before the engine starts and reads the round's usage at the end.
import http from 'node:http';
import type { CredentialEnvelope, ModelApi } from '@cloudcraft/core-protocol';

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
    openRound: (token, round) => call('POST', '/rounds/open', { token, ...round }),
    closeRound: (token) => call('POST', '/rounds/close', { token }),
  };
}
