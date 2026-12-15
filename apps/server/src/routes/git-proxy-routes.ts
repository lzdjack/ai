// `RUNNER_PATHS.git/<repo_id>/…` (06 §16.13, AC4d-2): git over smart HTTP for a repository of a step
// an executor holds, the credential added here. Fetches stream through; a push is read whole and
// checked first (service/git-proxy.ts), then passed on as it came.
import http from 'node:http';
import https from 'node:https';
import type { LookupFunction } from 'node:net';
import zlib from 'node:zlib';
import { RUNNER_PATHS } from '@cloudcraft/core-protocol';
import { addressesOf } from '@cloudcraft/kernel-git';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { Db } from '../db/client.ts';
import { ApiFailure } from '../service/errors.ts';
import {
  checkPush,
  proxiedStep,
  recordPassed,
  type GitProxySettings,
} from '../service/git-proxy.ts';
import type { SourceSettings } from '../service/source-service.ts';

/** Resolved once and checked: the connection goes to the address that was judged. */
const pinned =
  (addrs: { address: string; family: number }[]): LookupFunction =>
  (_host, opts, cb) => {
    if ((opts as { all?: boolean }).all) (cb as (e: null, a: typeof addrs) => void)(null, addrs);
    else cb(null, addrs[0]!.address, addrs[0]!.family);
  };

const PASSED_UP = ['content-type', 'accept', 'content-encoding', 'git-protocol', 'user-agent'];
const PASSED_DOWN = ['content-type', 'cache-control', 'expires', 'pragma', 'content-encoding'];

async function forward(
  req: FastifyRequest,
  reply: FastifyReply,
  url: string,
  header: string | null,
  body: Buffer | NodeJS.ReadableStream,
  /** a push: the platform's short answer is held until this ran, so what git sees is recorded */
  before?: () => Promise<void>,
) {
  const u = new URL(url);
  const addrs = await addressesOf(url);
  const headers: Record<string, string> = {};
  for (const k of PASSED_UP) if (req.headers[k]) headers[k] = String(req.headers[k]);
  if (Buffer.isBuffer(body)) {
    // read whole (and unzipped) to be checked: passed on as plain bytes
    delete headers['content-encoding'];
    headers['content-length'] = String(body.length);
  }
  if (header) {
    const i = header.indexOf(':');
    headers[header.slice(0, i).trim().toLowerCase()] = header.slice(i + 1).trim();
  }
  reply.hijack();
  const up = (u.protocol === 'https:' ? https : http).request(
    u,
    { method: req.method, headers, lookup: pinned(addrs) },
    (res) => {
      const down: Record<string, string> = {};
      for (const k of PASSED_DOWN) if (res.headers[k]) down[k] = String(res.headers[k]);
      const status = res.statusCode ?? 502;
      if (!before) {
        reply.raw.writeHead(status, down);
        return void res.pipe(reply.raw);
      }
      const parts: Buffer[] = [];
      res.on('data', (b: Buffer) => parts.push(b));
      res.on('end', () => {
        const done = () => {
          reply.raw.writeHead(status, down);
          reply.raw.end(Buffer.concat(parts));
        };
        if (status >= 300) return done();
        before().then(done, (e: unknown) => {
          req.log.error(e);
          done();
        });
      });
    },
  );
  up.on('error', () => {
    if (!reply.raw.headersSent) reply.raw.writeHead(502);
    reply.raw.end();
  });
  req.raw.on('aborted', () => up.destroy());
  if (Buffer.isBuffer(body)) up.end(body);
  else body.pipe(up);
}

async function readAll(req: FastifyRequest, limit: number): Promise<Buffer> {
  const gz = String(req.headers['content-encoding'] ?? '') === 'gzip';
  const src: AsyncIterable<Buffer> = gz ? req.raw.pipe(zlib.createGunzip()) : req.raw;
  const parts: Buffer[] = [];
  let n = 0;
  for await (const b of src) {
    n += b.length;
    if (n > limit) throw new ApiFailure(413, 'git_proxy.push_too_large');
    parts.push(b);
  }
  return Buffer.concat(parts);
}

const SERVICES = ['git-upload-pack', 'git-receive-pack'] as const;
type Req = FastifyRequest<{ Params: { repo: string }; Querystring: { service?: string } }>;

export function gitProxyRoutes(
  app: FastifyInstance,
  db: Db,
  sources: SourceSettings,
  o: GitProxySettings,
) {
  app.register(async (f) => {
    // bodies are read here as they come: streamed on, or (a push) read whole up to the limit
    f.removeAllContentTypeParsers();
    f.addContentTypeParser('*', (_req, _payload, done) => done(null));
    const serve = async (req: Req, reply: FastifyReply, service: string, refs: boolean) => {
      if (!(SERVICES as readonly string[]).includes(service))
        throw new ApiFailure(403, 'git_proxy.not_served');
      const p = await proxiedStep(db, sources, req.headers.authorization, req.params.repo);
      if (!p) throw new ApiFailure(401, 'git_proxy.token_invalid');
      const base = p.reach.url.replace(/\/+$/, '');
      const url = refs ? `${base}/info/refs?service=${service}` : `${base}/${service}`;
      if (service !== 'git-receive-pack' || refs)
        return forward(req, reply, url, p.reach.header, req.raw);
      const body = await readAll(req, o.pushLimit);
      const checked = await checkPush(db, o, p, body);
      if (checked.answer)
        return reply
          .header('content-type', 'application/x-git-receive-pack-result')
          .header('cache-control', 'no-cache')
          .send(checked.answer);
      return forward(req, reply, url, p.reach.header, body, () =>
        recordPassed(db, p, checked.updates),
      );
    };
    f.get<{ Params: { repo: string }; Querystring: { service?: string } }>(
      `${RUNNER_PATHS.git}/:repo/info/refs`,
      (req, reply) => serve(req, reply, req.query.service ?? '', true),
    );
    for (const service of SERVICES)
      f.post<{ Params: { repo: string }; Querystring: { service?: string } }>(
        `${RUNNER_PATHS.git}/:repo/${service}`,
        (req, reply) => serve(req, reply, service, false),
      );
  });
}
