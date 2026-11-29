// The model proxy as the API process sees it (docs/06 §1.2, §2.10): over its control Unix socket it
// tells which model the server was set up with and the public key credentials are sealed to, and sends
// one short request to the model when someone presses 再试一下. No model credential passes through here
// in the clear, except on its way into the seal.
import http from 'node:http';
import type { CredentialEnvelope } from '@cloudcraft/core-protocol';

export interface ModelProxyInfo {
  /** the model this server was set up with; null: none */
  api: string | null;
  model: string | null;
  key: { public_key: string; fingerprint: string };
}

export interface ModelGateway {
  /** {api, base_url, api_key} sealed to the proxy's key */
  envelope: CredentialEnvelope;
  model: string;
}

export interface ModelProxy {
  info(): Promise<ModelProxyInfo>;
  /** the server default when no gateway is given */
  try(gateway?: ModelGateway): Promise<{ ok: boolean; ms: number; error: string | null }>;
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
            : reject(new Error(`model proxy ${path}: ${res.statusCode}`)),
        );
      });
      req.on('timeout', () => req.destroy(new Error('timeout')));
      req.on('error', reject);
      req.end(body === undefined ? undefined : JSON.stringify(body));
    });
  return {
    info: () => call('GET', '/info'),
    try: (gateway) => call('POST', '/try', gateway ? { gateway } : {}, 35_000),
  };
}
