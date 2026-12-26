// The built pages cc-app serves itself (admin-web.ts, desktop-web.ts), compressed: nothing in front of
// it does that (docs/07 §4.7). The build leaves a .br and a .gz beside each text file
// (tools/web/precompress.mjs) and @fastify/static picks one by Accept-Encoding, the plain file when
// there is none. Only files go through here: API answers and /v1/ws are not compressed,
// but for a plugin's own interface (plugin-app-answer.ts).
import path from 'node:path';
import fastifyStatic from '@fastify/static';
import type { FastifyInstance, FastifyReply } from 'fastify';

export const PAGE = 'index.html';

/** Once per app, before any page is sent: what `sendPage` sends with. */
export function pageFiles(app: FastifyInstance) {
  void app.register(fastifyStatic, { serve: false, preCompressed: true });
}

/** Sends one built page; the caller sets its headers, `cache-control` among them. */
export const sendPage = (reply: FastifyReply, file: string) =>
  reply.sendFile(path.basename(file), path.dirname(file), { cacheControl: false });

/** The hashed files of a build under `prefix`, cached for good; its page is served by the caller. */
export function builtAssets(app: FastifyInstance, prefix: string, dir: string) {
  void app.register(fastifyStatic, {
    root: dir,
    prefix,
    // only the files there at start-up, so the page's own paths are not shadowed
    wildcard: false,
    index: false,
    // the compressed copies are picked by header, never asked for by name
    globIgnore: [PAGE, '**/*.br', '**/*.gz'],
    preCompressed: true,
    decorateReply: false,
    maxAge: '365d',
    immutable: true,
    setHeaders: (reply) => void reply.header('x-content-type-options', 'nosniff'),
  });
}
