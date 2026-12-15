// The way out of a plugin service the executor runs (M3t), docs/06 §16.2 D9, §16.13 (AC4d-3b): one per
// service, on this machine's loopback. The service's sandbox reaches nothing else — a container sits on
// an --internal network whose relay forwards its proxy port here, a sandbox-exec process may connect
// to this port only — so what it reaches is what this lets through: the hosts its deployment notes
// declare (`host` or `host:port`; without a port, 443 and 80), as an HTTP proxy (CONNECT for HTTPS,
// absolute-form requests for plain HTTP). Nothing is opened up: it is the author's service talking
// to the author's hosts, with the values the workspace gave it.
// Never, declared or not: cloud metadata and link-local addresses, and loopback — this machine, where
// the executor's other services listen. A host is resolved once and connected to by the addresses
// checked, so a second DNS answer cannot point it elsewhere. While it starts, an npm service may also
// reach the registry npx downloads it from.
import http from 'node:http';
import net from 'node:net';
import type { Duplex } from 'node:stream';
import { addressKind, pinnedLookup, resolveHost } from '@cloudcraft/egress-net';

/** the same blocked host and reason is logged once a minute */
const LOG_MS = 60_000;
const HOP = [
  'connection',
  'keep-alive',
  'proxy-authorization',
  'proxy-authenticate',
  'proxy-connection',
  'te',
  'trailer',
  'transfer-encoding',
  'upgrade',
];

export interface PluginEgress {
  /** where the service's proxy is, on 127.0.0.1 */
  port: number;
  /** it answers on its port: what it may reach only while starting is closed */
  started(): void;
  close(): Promise<void>;
}

class Blocked extends Error {
  constructor(readonly reason: string) {
    super(reason);
  }
}

interface Allowed {
  host: string;
  port: number | null;
}

const allowedOf = (hosts: readonly string[]): Allowed[] =>
  hosts.map((h) => {
    const m = /^(.*?)(?::(\d{1,5}))?$/.exec(h.toLowerCase())!;
    return { host: m[1]!, port: m[2] ? Number(m[2]) : null };
  });

const matches = (list: Allowed[], host: string, port: number) =>
  list.some((a) => a.host === host && (a.port ? a.port === port : port === 443 || port === 80));

export async function pluginEgress(o: {
  /** which service, for the log */
  name: string;
  hosts: readonly string[];
  /** reachable only until it answers on its port (the npm registry) */
  whileStarting: readonly string[];
  log: (m: string) => void;
}): Promise<PluginEgress> {
  const declared = allowedOf(o.hosts);
  let starting = allowedOf(o.whileStarting);
  const logged = new Map<string, number>();
  const blocked = (host: string, reason: string) => {
    const key = `${host} ${reason}`;
    const now = Date.now();
    if ((logged.get(key) ?? 0) > now - LOG_MS) return;
    logged.set(key, now);
    o.log(`plugin ${o.name}: blocked ${host} (${reason})`);
  };

  async function addressFor(host: string, port: number): Promise<string[]> {
    if (!matches(declared, host, port) && !matches(starting, host, port))
      throw new Blocked('egress.not_allowed');
    let ips: string[];
    try {
      ips = await resolveHost(host);
    } catch {
      throw new Blocked('egress.unresolved');
    }
    if (!ips.length) throw new Blocked('egress.unresolved');
    for (const ip of ips) {
      const k = addressKind(ip);
      if (k === 'never') throw new Blocked('egress.metadata_address');
      if (k === 'loopback') throw new Blocked('egress.private_address');
    }
    return ips;
  }

  /** open tunnels: a socket taken over by CONNECT is no longer the server's to close */
  const tunnels = new Set<net.Socket>();
  const hostOf = (h: string) => h.toLowerCase().replace(/^\[|\]$/g, '');

  const server = http.createServer((req, res) => {
    void (async () => {
      let u: URL;
      try {
        u = new URL(req.url ?? '');
      } catch {
        u = new URL('x:');
      }
      const refuse = (reason: string) => {
        req.resume();
        res.writeHead(403, { 'content-type': 'text/plain', 'x-cc-egress': reason });
        res.end(`blocked by the plugin's egress: ${reason}\n`);
      };
      if (u.protocol !== 'http:') return refuse('egress.unsupported');
      const host = hostOf(u.hostname);
      const port = Number(u.port || 80);
      let ips: string[];
      try {
        ips = await addressFor(host, port);
      } catch (e) {
        if (!(e instanceof Blocked)) throw e;
        blocked(host, e.reason);
        return refuse(e.reason);
      }
      const headers = { ...req.headers };
      for (const h of HOP) delete headers[h];
      const up = http.request(
        {
          host,
          port,
          lookup: pinnedLookup(ips),
          method: req.method,
          path: u.pathname + u.search,
          headers,
        },
        (r) => {
          const back = { ...r.headers };
          for (const h of HOP) delete back[h];
          res.writeHead(r.statusCode ?? 502, back);
          r.pipe(res);
        },
      );
      up.on('error', () => {
        if (!res.headersSent) res.writeHead(502, { 'x-cc-egress': 'egress.upstream_failed' });
        res.end();
      });
      req.pipe(up);
    })().catch(() => res.destroy());
  });

  server.on('connect', (req: http.IncomingMessage, client: Duplex, head: Buffer) => {
    client.on('error', () => client.destroy());
    const m = /^\[?([^\]]+?)\]?:(\d{1,5})$/.exec(req.url ?? '');
    const say = (reason: string) =>
      client.end(
        `HTTP/1.1 403 Forbidden\r\nx-cc-egress: ${reason}\r\ncontent-length: 0\r\nconnection: close\r\n\r\n`,
      );
    if (!m) return say('egress.unsupported');
    const host = hostOf(m[1]!);
    const port = Number(m[2]);
    void addressFor(host, port).then(
      (ips) => {
        const up = net.connect({ host, port, lookup: pinnedLookup(ips), autoSelectFamily: true });
        tunnels.add(up);
        let open = false;
        const end = () => {
          tunnels.delete(up);
          client.destroy();
          up.destroy();
        };
        up.once('connect', () => {
          open = true;
          client.write('HTTP/1.1 200 Connection Established\r\n\r\n');
          if (head.length) up.write(head);
          client.pipe(up);
          up.pipe(client);
        });
        up.on('error', () => {
          if (!open) client.end('HTTP/1.1 502 Bad Gateway\r\ncontent-length: 0\r\n\r\n');
          end();
        });
        up.on('close', end);
        client.on('close', end);
      },
      (e: unknown) => {
        const reason = e instanceof Blocked ? e.reason : 'egress.not_allowed';
        blocked(host, reason);
        say(reason);
      },
    );
  });

  const port = await new Promise<number>((done, fail) => {
    server.once('error', fail);
    server.listen(0, '127.0.0.1', () => done((server.address() as net.AddressInfo).port));
  });
  return {
    port,
    started() {
      starting = [];
    },
    close: () =>
      new Promise<void>((done) => {
        for (const t of tunnels) t.destroy();
        server.closeAllConnections();
        server.close(() => done());
      }),
  };
}
