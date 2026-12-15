// How an executor reaches its server across the customer's network (06 §16.14 「执行器连服务端的网络条件」):
// - certificates: Node's own list, plus the machine's trust store (where a company installs its own CA),
//   plus a CA file when the executor is told one (CC_RUNNER_CA_FILE);
// - proxy: HTTPS_PROXY / HTTP_PROXY / NO_PROXY like other programs on the machine; this machine's own
//   addresses never go through it (the model proxy socket, the round relays, plugin services).
// Set once, before the first connection; covers fetch and WebSocket (Node's built-in client).
import fs from 'node:fs';
import http from 'node:http';
import tls from 'node:tls';

const LOCAL = ['localhost', '127.0.0.1', '::1'];

export function useServerNetwork(o: { caFile?: string | undefined }): { proxy: string | null } {
  const extra = o.caFile
    ? (fs
        .readFileSync(o.caFile, 'utf8')
        .match(/-----BEGIN CERTIFICATE-----[\s\S]+?-----END CERTIFICATE-----/g) ?? [])
    : [];
  if (o.caFile && extra.length === 0)
    throw new Error(`no certificate in CC_RUNNER_CA_FILE ${o.caFile}`);
  tls.setDefaultCACertificates([
    ...new Set([...tls.getCACertificates('default'), ...tls.getCACertificates('system'), ...extra]),
  ]);
  const env = process.env;
  const proxy = env.HTTPS_PROXY || env.https_proxy || env.HTTP_PROXY || env.http_proxy || null;
  if (proxy) {
    const noProxy = (env.NO_PROXY || env.no_proxy || '').split(',').filter(Boolean);
    http.setGlobalProxyFromEnv({
      ...env,
      NO_PROXY: [...new Set([...noProxy, ...LOCAL])].join(','),
    });
  }
  return { proxy };
}
