// The workbench page for the packaged desktop client (docs/06 §1.3, 07 M2m): cc-app serves the built
// renderer (apps/desktop/dist) at the root, so the client loads it from the server it is set up for
// and the page, /v1 and its WebSocket stay one origin, as under the renderer's dev server. Beside it
// the client's update feed: the files a packaging run leaves in the updates directory, read as they
// are now (a new version is published by copying files, without restarting cc-app).
import fs from 'node:fs';
import path from 'node:path';
import fastifyStatic from '@fastify/static';
import type { FastifyInstance, FastifyReply } from 'fastify';
import { ADMIN_PAGE_HEADERS } from './admin-web.ts';

const PAGE = 'index.html';
export const DESKTOP_UPDATES_PREFIX = '/desktop/updates/';

/**
 * The workbench's headers: /admin's, plus evidence videos played from blobs and the sandbox page that
 * plugin interfaces are rendered in (06 §12.2 「两种渲染」), on its own origin.
 */
const pageHeaders = (sandboxUrl: string): Record<string, string> => ({
  ...ADMIN_PAGE_HEADERS,
  'content-security-policy': `${ADMIN_PAGE_HEADERS['content-security-policy']}; media-src 'self' blob:; frame-src ${sandboxSource(sandboxUrl)}`,
});

/** The sandbox origins as a CSP source: with `{id}` (one origin for each plugin, M2t-3) a wildcard. */
export const sandboxSource = (sandboxUrl: string) =>
  new URL(sandboxUrl.replace('{id}', 'x')).origin.replace('://x.', '://*.');

/**
 * The phone's host page for plugin interfaces (06 §12.2, M2t-4): one file the App's WebView opens here,
 * so the sandbox page, which only the workbench's origins may frame, lets it frame it. Built by
 * `pnpm --filter @cloudcraft/workbench-ui build`; false when it is not.
 */
export function mobileHostRoutes(app: FastifyInstance, file: string, sandboxUrl: string): boolean {
  if (!fs.existsSync(file)) return false;
  app.get('/app-host/mobile.html', async (_req, reply) =>
    reply
      .headers({
        'cache-control': 'no-cache',
        'x-content-type-options': 'nosniff',
        'referrer-policy': 'origin',
        'content-security-policy': `default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data:; font-src data:; frame-src ${sandboxSource(sandboxUrl)}; frame-ancestors 'none'; base-uri 'none'; form-action 'none'`,
      })
      .type('text/html; charset=utf-8')
      .send(await fs.promises.readFile(file)),
  );
  return true;
}

/** Serves `dir` (the renderer's build) at the root; false when it has not been built. */
export function desktopWebRoutes(app: FastifyInstance, dir: string, sandboxUrl: string): boolean {
  const page = path.join(dir, PAGE);
  if (!fs.existsSync(page)) return false;
  const PAGE_HEADERS = pageHeaders(sandboxUrl);
  void app.register(fastifyStatic, {
    root: dir,
    prefix: '/',
    // only the files there at start-up, so the page's own paths below are not shadowed
    wildcard: false,
    index: false,
    globIgnore: [PAGE],
    decorateReply: false,
    maxAge: '365d',
    immutable: true,
    setHeaders: (reply) => void reply.header('x-content-type-options', 'nosniff'),
  });
  // the page's own paths: the workbench, an invitation link, a password reset link
  const send = async (_req: unknown, reply: FastifyReply) =>
    reply
      .headers({ ...PAGE_HEADERS, 'cache-control': 'no-cache' })
      .type('text/html; charset=utf-8')
      .send(await fs.promises.readFile(page));
  app.get('/', send);
  app.get('/join/*', send);
  app.get('/reset/*', send);
  return true;
}

/** Serves the desktop client's update feed (latest*.yml, packages, blockmaps) from `dir`. */
export function desktopUpdateRoutes(app: FastifyInstance, dir: string) {
  filesFrom(app, DESKTOP_UPDATES_PREFIX, dir);
}

/**
 * The files in `dir` under `prefix`, as they are when asked for: copying one in publishes it, without
 * restarting cc-app. No sign-in: only what is meant for anyone who can reach the server goes there.
 */
export function filesFrom(app: FastifyInstance, prefix: string, dir: string) {
  fs.mkdirSync(dir, { recursive: true });
  void app.register(fastifyStatic, {
    root: dir,
    prefix,
    // files copied in later are found too
    wildcard: true,
    index: false,
    decorateReply: false,
    // hidden files (and a package still being written, *.part) are not there as far as a client can tell
    dotfiles: 'ignore',
    allowedPath: (p) => !p.endsWith('.part'),
    // which version is there changes: always ask again
    cacheControl: false,
    setHeaders: (reply) =>
      void reply.header('cache-control', 'no-cache').header('x-content-type-options', 'nosniff'),
  });
}
