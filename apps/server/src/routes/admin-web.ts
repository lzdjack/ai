// The enterprise admin's page (docs/06 §10.1): cc-app serves the built apps/web under /admin/, on the
// same origin as /admin/api, so the page, its HttpOnly cookie and the API stay one origin wherever
// /v1 already reaches cc-app. In development the desktop's Vite forwards /admin to apps/web instead.
// Hashed assets are cached for good; the page itself is never cached, refuses to be framed (its
// confirmation button must not be clickjacked) and loads scripts only from its own origin.
import fs from 'node:fs';
import path from 'node:path';
import fastifyStatic from '@fastify/static';
import type { FastifyInstance } from 'fastify';

const PAGE = 'index.html';

/** The page's own headers; themes add a <style>, so inline styles are allowed, inline scripts not. */
export const ADMIN_PAGE_HEADERS: Record<string, string> = {
  'content-security-policy': [
    "default-src 'self'",
    "script-src 'self'",
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob:",
    "font-src 'self' data:",
    "connect-src 'self'",
    "object-src 'none'",
    "base-uri 'none'",
    "form-action 'self'",
    "frame-ancestors 'none'",
  ].join('; '),
  'x-frame-options': 'DENY',
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'no-referrer',
};

/** Serves `dir` (apps/web's build) under /admin/; false when it has not been built. */
export function adminWebRoutes(app: FastifyInstance, dir: string): boolean {
  if (!fs.existsSync(path.join(dir, PAGE))) return false;
  void app.register(fastifyStatic, {
    root: dir,
    prefix: '/admin/',
    // only the files there at start-up, so the fallback below sees every other path
    wildcard: false,
    index: false,
    globIgnore: [PAGE],
    maxAge: '365d',
    immutable: true,
    setHeaders: (reply) => void reply.header('x-content-type-options', 'nosniff'),
  });
  app.get('/admin', (_req, reply) => reply.redirect('/admin/', 301));
  // the page's own paths all load the page; a missing file or API path is a plain 404
  app.get('/admin/*', (req, reply) => {
    const rest = (req.params as { '*': string })['*'];
    if (rest.startsWith('api/') || path.extname(rest)) return reply.callNotFound();
    return reply.headers(ADMIN_PAGE_HEADERS).sendFile(PAGE, { maxAge: 0, immutable: false });
  });
  return true;
}
