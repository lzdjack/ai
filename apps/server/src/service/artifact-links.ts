// Short-lived links to built files (docs/06 §12.5, M2u-3): a release connector of a connector service
// fetches what it publishes by these, never through the executor. A link names one file of one
// workspace, is signed with a key derived from the master key and expires after a few minutes.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { ArtifactLink } from '@cloudcraft/core-protocol';

export const ARTIFACT_LINK_PATH = '/v1/artifacts';
const TTL_MS = 10 * 60_000;

const keyOf = (masterKey: Buffer) =>
  Buffer.from(
    crypto.hkdfSync('sha256', masterKey, Buffer.alloc(0), 'cloudcraft artifact link', 32),
  );
const sign = (key: Buffer, body: string) =>
  crypto.createHmac('sha256', key).update(body).digest('base64url');

/** What a link names, as its path segments: `<ws>/<sha256>/<expires, ms>/<signature>`. */
export interface LinkParts {
  ws: string;
  sha: string;
  exp: string;
  mac: string;
}
// separate segments: a route parameter is held to 100 characters
const bodyOf = (ws: string, sha: string, exp: string) => `${ws}/${sha}/${exp}`;

export function artifactLinks(
  masterKey: Buffer,
  baseUrl: string,
  workspaceId: string,
  files: { path: string; sha256: string; size: number }[],
  now = Date.now(),
): ArtifactLink[] {
  const key = keyOf(masterKey);
  const base = baseUrl.replace(/\/+$/, '');
  return files.map((f) => {
    const body = bodyOf(workspaceId, f.sha256, String(now + TTL_MS));
    return { ...f, url: `${base}${ARTIFACT_LINK_PATH}/${body}/${sign(key, body)}` };
  });
}

/** The file a link names while it holds; null when it is not one of ours, expired or gone. */
export function artifactOfLink(
  masterKey: Buffer,
  artifactDir: string,
  l: LinkParts,
  now = Date.now(),
): string | null {
  if (!/^[0-9a-f-]{36}$/.test(l.ws) || !/^[0-9a-f]{64}$/.test(l.sha) || !/^\d{1,15}$/.test(l.exp))
    return null;
  const want = Buffer.from(sign(keyOf(masterKey), bodyOf(l.ws, l.sha, l.exp)));
  const got = Buffer.from(l.mac);
  if (want.length !== got.length || !crypto.timingSafeEqual(want, got)) return null;
  if (Number(l.exp) < now) return null;
  const file = path.join(artifactDir, l.ws, l.sha);
  return fs.existsSync(file) ? file : null;
}
