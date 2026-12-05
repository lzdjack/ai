// The page plugin interfaces are rendered in (docs/06 §12.2 「两种渲染」; 02 「插件自带界面只用一套：MCP
// Apps」): MCP Apps' sandbox proxy, served alone on an origin of its own (CC_APP_SANDBOX_PORT) so an
// interface never shares the workbench's origin, its storage or its login. Only the workbench may frame
// it. Its policy is the standard's default and the inner frame inherits it: scripts and styles of the
// interface itself, images and fonts as data, no network at all, no frames; what an interface declares
// it wants beyond that (`_meta.ui.csp`) is not honoured in phase one.
import fs from 'node:fs';
import Fastify, { type FastifyInstance } from 'fastify';

const PROXY = fs.readFileSync(new URL('./app-sandbox/proxy.js', import.meta.url), 'utf8');

/** the sandbox page's policy, framed by `hosts` (origins) only */
export function sandboxPolicy(hosts: string[]): string {
  return [
    "default-src 'none'",
    "script-src 'self' 'unsafe-inline'",
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data:",
    "font-src 'self' data:",
    "media-src 'self' data:",
    "connect-src 'none'",
    "frame-src 'none'",
    "object-src 'none'",
    "base-uri 'none'",
    "form-action 'none'",
    `frame-ancestors ${hosts.length ? hosts.join(' ') : "'none'"}`,
  ].join('; ');
}

const page = (hosts: string[]) => `<!doctype html>
<html data-hosts='${JSON.stringify(hosts).replace(/'/g, '&#39;')}'>
<head>
<meta charset="utf-8">
<style>html,body{margin:0;height:100%;background:transparent}body{display:flex}iframe{flex:1;border:0;background:transparent}</style>
</head>
<body><script src="/proxy.js"></script></body>
</html>`;

/**
 * The host names the sandbox answers for: with `{id}` in the address, one name for each plugin (M2t-3),
 * so no two plugins' interfaces share an origin, their storage or each other's windows.
 */
export function sandboxHostPattern(url: string | undefined): RegExp | null {
  if (!url?.includes('{id}')) return null;
  const host = new URL(url.replace('{id}', 'x')).hostname.replace(/^x/, '');
  return new RegExp(`^[0-9a-f]{24}${host.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(:\\d+)?$`);
}

/** The sandbox's own server: the page at the root and its script, nothing else. */
export function buildSandboxApp(o: {
  hosts: string[];
  /** CC_APP_SANDBOX_URL: with `{id}`, only the names it makes are answered */
  url?: string;
  logger?: boolean;
}): FastifyInstance {
  const app = Fastify({ logger: o.logger ?? false });
  const names = sandboxHostPattern(o.url);
  if (names)
    app.addHook('onRequest', async (req, reply) => {
      if (!names.test(req.headers.host ?? '')) await reply.code(404).send();
    });
  const common = {
    'cache-control': 'no-cache',
    'x-content-type-options': 'nosniff',
    'referrer-policy': 'no-referrer',
  };
  const html = page(o.hosts);
  app.get('/', (_req, reply) =>
    reply
      .headers({ ...common, 'content-security-policy': sandboxPolicy(o.hosts) })
      .type('text/html; charset=utf-8')
      .send(html),
  );
  app.get('/proxy.js', (_req, reply) =>
    reply.headers(common).type('text/javascript; charset=utf-8').send(PROXY),
  );
  return app;
}
