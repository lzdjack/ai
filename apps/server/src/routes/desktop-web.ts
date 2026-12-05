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
  'content-security-policy': `${ADMIN_PAGE_HEADERS['content-security-policy']}; media-src 'self' blob:; frame-src ${new URL(sandboxUrl).origin}`,
});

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
  fs.mkdirSync(dir, { recursive: true });
  void app.register(fastifyStatic, {
    root: dir,
    prefix: DESKTOP_UPDATES_PREFIX,
    // files copied in later are found too
    wildcard: true,
    index: false,
    decorateReply: false,
    // hidden files are not there as far as a client can tell
    dotfiles: 'ignore',
    // the feed says which version is newest: always ask again
    cacheControl: false,
    setHeaders: (reply) =>
      void reply.header('cache-control', 'no-cache').header('x-content-type-options', 'nosniff'),
  });
}
