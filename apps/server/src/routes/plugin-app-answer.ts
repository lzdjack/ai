// The answer that hands over a plugin's own interface (docs/06 §12.2 「两种渲染」): one HTML of several
// hundred KB, the same for everyone until the plugin changes it. The plugin is still asked and the
// caller's permission still checked on every opening; what is saved is sending it again: a browser that
// holds this very answer gets a 304, and any other gets it compressed. Unlike the built pages
// (static-pages.ts) it is not there at build time, so it is compressed once per content and kept.
import type { PluginAppResource } from '@cloudcraft/core-protocol';
import type { FastifyReply, FastifyRequest } from 'fastify';
import crypto from 'node:crypto';
import { promisify } from 'node:util';
import zlib from 'node:zlib';

const brotli = promisify(zlib.brotliCompress);
const gzip = promisify(zlib.gzip);

const CODERS = {
  br: (b: Buffer) =>
    brotli(b, {
      params: {
        // the highest takes about a second for one interface; this one a tenth of it for a few KB more
        [zlib.constants.BROTLI_PARAM_QUALITY]: 9,
        [zlib.constants.BROTLI_PARAM_SIZE_HINT]: b.length,
      },
    }),
  gzip: (b: Buffer) => gzip(b),
};
type Coding = keyof typeof CODERS;

/** compressed answers kept, the longest unused dropped first */
const KEPT = 16;
const kept = new Map<string, Promise<Buffer>>();

function packed(tag: string, coding: Coding, body: Buffer): Promise<Buffer> {
  const key = `${coding}:${tag}`;
  const made = kept.get(key) ?? CODERS[coding](body);
  kept.delete(key);
  kept.set(key, made);
  if (kept.size > KEPT) kept.delete(kept.keys().next().value!);
  made.catch(() => kept.delete(key));
  return made;
}

/** The best coding the browser takes; null: the plain answer. */
export function codingFor(accept: string | undefined): Coding | null {
  const taken = new Map(
    (accept ?? '').split(',').map((x) => {
      const [name = '', ...params] = x
        .trim()
        .toLowerCase()
        .split(/\s*;\s*/);
      const q = params.find((v) => v.startsWith('q='));
      return [name, q ? Number(q.slice(2)) : 1] as const;
    }),
  );
  const ok = (name: string) => (taken.get(name) ?? taken.get('*') ?? 0) > 0;
  return ok('br') ? 'br' : ok('gzip') ? 'gzip' : null;
}

export async function sendPluginApp(
  req: FastifyRequest,
  reply: FastifyReply,
  res: PluginAppResource,
) {
  const body = Buffer.from(JSON.stringify(res));
  const tag = crypto.createHash('sha256').update(body).digest('base64url');
  // weak: the same content whichever way it is coded. no-cache: kept, but asked for each time
  void reply.headers({
    etag: `W/"${tag}"`,
    'cache-control': 'private, no-cache',
    vary: 'accept-encoding',
  });
  const held = (req.headers['if-none-match'] ?? '').split(',').map((x) => x.trim());
  if (held.includes(`W/"${tag}"`)) return reply.code(304).send();
  void reply.type('application/json; charset=utf-8');
  const coding = codingFor(req.headers['accept-encoding'] as string | undefined);
  if (!coding) return reply.send(body);
  return reply.header('content-encoding', coding).send(await packed(tag, coding, body));
}
