// 执行器连服务端的证书（06 §16.14「执行器连服务端的网络条件」）：服务端前面的入口只发网站证书和中间证书、
// 不发根证书时，安装脚本钉住的是中间证书；执行器按 CC_RUNNER_CA_FILE 里的这张就要连得上（fetch 和 node:https），
// 不认识的证书照样拒绝。
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import https from 'node:https';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { useServerNetwork } from '../src/runner/network.ts';
import { git, trustServerCa } from '../src/steps/git.ts';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-net-'));
const f = (n: string) => path.join(dir, n);
const ssl = (...a: string[]) => execFileSync('openssl', a, { stdio: 'ignore' });
let site: https.Server;
let url: string;

/** root → intermediate → leaf for 127.0.0.1, under `prefix` */
function chain(prefix: string) {
  ssl(
    ...[
      'req',
      '-x509',
      '-newkey',
      'rsa:2048',
      '-nodes',
      '-days',
      '1',
      '-subj',
      `/CN=${prefix}root`,
    ],
    ...['-keyout', f(`${prefix}root.key`), '-out', f(`${prefix}root.pem`)],
  );
  for (const [name, issuer, ext] of [
    ['mid', 'root', 'ca.ext'],
    ['leaf', 'mid', 'leaf.ext'],
  ] as const) {
    const cn = name === 'leaf' ? '127.0.0.1' : `${prefix}${name}`;
    ssl(
      ...['req', '-newkey', 'rsa:2048', '-nodes', '-subj', `/CN=${cn}`],
      ...['-keyout', f(`${prefix}${name}.key`), '-out', f(`${prefix}${name}.csr`)],
    );
    ssl(
      ...['x509', '-req', '-in', f(`${prefix}${name}.csr`), '-days', '1'],
      ...['-CA', f(`${prefix}${issuer}.pem`), '-CAkey', f(`${prefix}${issuer}.key`)],
      ...['-CAcreateserial', '-extfile', f(ext), '-out', f(`${prefix}${name}.pem`)],
    );
  }
}

beforeAll(async () => {
  fs.writeFileSync(
    f('ca.ext'),
    'basicConstraints=critical,CA:true\nkeyUsage=keyCertSign,cRLSign\n',
  );
  fs.writeFileSync(f('leaf.ext'), 'subjectAltName=IP:127.0.0.1\n');
  chain('');
  chain('other-');
  site = https.createServer(
    {
      key: fs.readFileSync(f('leaf.key')),
      cert: Buffer.concat([fs.readFileSync(f('leaf.pem')), fs.readFileSync(f('mid.pem'))]),
    },
    (_req, res) => res.end('ok'),
  );
  await new Promise<void>((r) => site.listen(0, '127.0.0.1', r));
  url = `https://127.0.0.1:${(site.address() as AddressInfo).port}/`;
});

afterAll(() => {
  site?.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

const viaHttps = (u: string) =>
  new Promise<number>((resolve, reject) =>
    https
      // no kept-alive socket from the first round may carry the second one
      .get(u, { headers: { connection: 'close' } }, (res) => {
        res.resume();
        resolve(res.statusCode ?? 0);
      })
      .on('error', reject),
  );

it('CA 文件里是中间证书：别家的中间证书连不上；换成入口发来的那张，fetch 和 node:https 都连得上', async () => {
  // the default list keeps what an earlier call added (one call per process in the executor), so the
  // refusal goes first
  useServerNetwork({ caFile: f('other-mid.pem') });
  await expect(fetch(url)).rejects.toThrow();
  await expect(viaHttps(url)).rejects.toThrow();

  useServerNetwork({ caFile: f('mid.pem') });
  expect((await fetch(url)).status).toBe(200);
  expect(await viaHttps(url)).toBe(200);
});

it('git through the server takes the same certificate, and no other', async () => {
  const ask = () => git(dir, ['ls-remote', `${url}x.git`]);
  trustServerCa(url, f('other-mid.pem'));
  await expect(ask()).rejects.toThrow(/certificate|SSL|schannel/i);
  // past the certificate: what this site answers reads as a repository with nothing in it
  trustServerCa(url, f('mid.pem'));
  expect(await ask()).toBe('');
  trustServerCa(url, undefined);
});
