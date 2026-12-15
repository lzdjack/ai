// How an executor reaches its server across the customer's network (06 §16.14 「执行器连服务端的网络条件」):
// - certificates: Node's own list, plus the machine's trust store (where a company installs its own CA),
//   plus a CA file when the executor is told one (CC_RUNNER_CA_FILE). The certificate in that file is
//   trusted as it is, also when it is not a root: the proxy in front of the server often sends only its
//   own certificate and an intermediate, so the top of the chain the install script pinned is that
//   intermediate, and the root behind it is nowhere to be had;
// - proxy: HTTPS_PROXY / HTTP_PROXY / NO_PROXY like other programs on the machine; this machine's own
//   addresses never go through it (the model proxy socket, the round relays, plugin services).
// Set once, before the first connection; covers fetch and WebSocket (Node's built-in client) and
// node:https (the model forwarder).
import fs from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import tls from 'node:tls';
import { EnvHttpProxyAgent, setGlobalDispatcher } from 'undici';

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
  const noProxy = [
    ...new Set([...(env.NO_PROXY || env.no_proxy || '').split(',').filter(Boolean), ...LOCAL]),
  ].join(',');
  if (proxy) http.setGlobalProxyFromEnv({ ...env, NO_PROXY: noProxy });
  if (extra.length) {
    // fetch and WebSocket take their connections from the global dispatcher (with the same proxy rules)
    setGlobalDispatcher(
      new EnvHttpProxyAgent({ noProxy, connect: { allowPartialTrustChain: true } }),
    );
    https.globalAgent.options.allowPartialTrustChain = true;
  }
  return { proxy };
}
