// `pnpm runner:fingerprint` (cloudcraft-runner fingerprint): this executor's fingerprint, shown on its
// own machine so a holder of the workspace key can compare it with the one the platform received
// (数据加密 → 核对, docs/06 §2.10 end-to-end tier, M3r). The fingerprint is computed here from the
// public half of the key this executor generated; the private half never leaves the machine.
// CC_RUNNER_DIR picks the executor (default: the Bot executor's, then the release executor's).
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fingerprintGroups } from '@cloudcraft/core-protocol';
import { runnerTransport } from './runner/transport.ts';

// what it prints, from the same dictionaries as the clients: English when the shell's language is
const book = JSON.parse(
  fs.readFileSync(
    path.resolve(
      import.meta.dirname,
      `../../../i18n/${/^en/i.test(process.env.LANG ?? '') ? 'en-US' : 'zh-CN'}.json`,
    ),
    'utf8',
  ),
) as Record<string, string>;
const text = (key: string, values: Record<string, string> = {}) =>
  (book[key] ?? key).replace(/\{(\w+)\}/g, (_, k: string) => values[k] ?? '');

const data = process.env.CC_DATA_DIR ?? path.join(os.homedir(), '.cloudcraft-dev');
const dirs = process.env.CC_RUNNER_DIR
  ? [process.env.CC_RUNNER_DIR]
  : [path.join(data, 'runner'), path.join(data, 'release-runner')];
const dir = dirs.find((d) => fs.existsSync(path.join(d, 'credentials.json')));
if (!dir) {
  console.error(text('ex.fp.none'));
  process.exit(1);
}
const keyFile = ['bot_exec.key', 'release_exec.key']
  .map((f) => path.join(dir, f))
  .find((f) => fs.existsSync(f));
if (!keyFile) {
  console.error(text('ex.fp.no_key', { dir }));
  process.exit(1);
}

/** sha256 of the public key (SPKI DER), as the platform computes it */
function fingerprintOf(keyPem: string): string[] {
  const spki = crypto
    .createPublicKey(crypto.createPrivateKey(keyPem))
    .export({ type: 'spki', format: 'der' });
  return fingerprintGroups(crypto.createHash('sha256').update(spki).digest('hex'));
}

const groups = fingerprintOf(fs.readFileSync(keyFile, 'utf8'));
const c = JSON.parse(fs.readFileSync(path.join(dir, 'credentials.json'), 'utf8')) as {
  server: string;
  runnerId: string;
  secret: string;
};
// who it is and whether it holds the key: asked of the platform, the fingerprint never is
const r = await runnerTransport(c.server)
  .sealedKeys({ runnerId: c.runnerId, secret: c.secret, attestKey: '' })
  .catch(() => null);
const rows: [string, string][] = [
  [text('ex.fp.runner'), r?.runner.name ?? c.runnerId],
  ...(r ? ([[text('ex.fp.workspace'), r.runner.workspace_name]] as [string, string][]) : []),
  [
    text('ex.fingerprint'),
    `${groups.slice(0, 3).join(' ')}\n${' '.repeat(13)}${groups.slice(3).join(' ')}`,
  ],
  [
    text('ex.fp.key'),
    text(!r ? 'ex.fp.key.offline' : r.workspace_key ? 'ex.fp.key.given' : 'ex.fp.key.waiting'),
  ],
];
// a CJK character is two columns wide
const width = (s: string) => [...s].reduce((n, ch) => n + (ch.charCodeAt(0) > 0x2e80 ? 2 : 1), 0);
for (const [k, v] of rows) console.log(`${k}${' '.repeat(Math.max(1, 13 - width(k)))}${v}`);
process.exit(0);
