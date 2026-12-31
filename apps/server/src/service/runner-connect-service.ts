// 执行器连的地址 (01 §14.5; 06 §16.14): the one address executors connect to — saved per workspace by
// whoever manages it, else the deployment's CC_PUBLIC_URL, else (on the page) the browser's address.
// 检查能否打开 connects to it from the server and, when its certificate is not one the usual roots
// trust, reads the fingerprints the enrollment command carries: the install script trusts that
// certificate only after the fingerprint matches; there is no way to skip the check.
import crypto from 'node:crypto';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import tls from 'node:tls';
import type {
  RunnerConnectCheck,
  RunnerConnectError,
  RunnerConnectInfo,
} from '@cloudcraft/core-protocol';
import { grants } from '@cloudcraft/core-protocol';
import { eq, sql } from 'drizzle-orm';
import type { ActorCtx, Db, Tx } from '../db/client.ts';
import { workspaces } from '../db/schema/index.ts';
import { onTopOf, recordEvent } from '../db/write.ts';
import { ApiFailure } from './errors.ts';
import { inWorkspace, permissionsOf } from './iam-service.ts';

const MANAGE = 'core:workspace:manage';

async function need(tx: Tx, userId: string) {
  if (!grants(await permissionsOf(tx, userId), MANAGE))
    throw new ApiFailure(403, 'auth.forbidden', { permission: MANAGE });
}

/** what is kept: the origin plus any path prefix, no trailing slash */
export function normalizeRunnerUrl(raw: string): string {
  let u: URL;
  try {
    u = new URL(raw.trim());
  } catch {
    throw new ApiFailure(400, 'runner.connect_url_invalid');
  }
  if (!/^https?:$/.test(u.protocol) || u.username || u.password || u.search || u.hash)
    throw new ApiFailure(400, 'runner.connect_url_invalid');
  return `${u.origin}${u.pathname.replace(/\/+$/, '')}`;
}

export function runnerConnect(
  db: Db,
  deploymentUrl: string | null,
  userId: string,
  ws: string,
): Promise<RunnerConnectInfo> {
  return inWorkspace(db, userId, ws, async (tx) => {
    await need(tx, userId);
    const [w] = await tx
      .select({ url: workspaces.runnerServerUrl, at: workspaces.updatedAt })
      .from(workspaces)
      .where(eq(workspaces.id, ws));
    if (w?.url) return { url: w.url, source: 'workspace', updated_at: w.at.toISOString() };
    if (deploymentUrl)
      return { url: normalizeRunnerUrl(deploymentUrl), source: 'deployment', updated_at: null };
    return { url: null, source: 'none', updated_at: null };
  });
}

/** The address saved in this workspace; null: the deployment's. */
export async function savedRunnerUrl(tx: Tx, ws: string): Promise<string | null> {
  const [w] = await tx
    .select({ url: workspaces.runnerServerUrl })
    .from(workspaces)
    .where(eq(workspaces.id, ws));
  return w?.url ?? null;
}

export async function saveRunnerConnect(
  tx: Tx,
  ctx: ActorCtx,
  raw: string | null,
  seen?: string | null,
) {
  const ws = ctx.workspaceId;
  const was = await savedRunnerUrl(tx, ws);
  const { runner_server_url: url } = await onTopOf(
    tx,
    ctx,
    { type: 'workspaces', id: ws },
    seen === undefined ? undefined : { runner_server_url: seen },
    { runner_server_url: was },
    { runner_server_url: raw === null ? null : normalizeRunnerUrl(raw) },
  );
  if (was === url) return;
  await tx
    .update(workspaces)
    .set({ runnerServerUrl: url, rev: sql`rev + 1`, updatedAt: sql`now()` })
    .where(eq(workspaces.id, ws));
  await recordEvent(tx, ctx, {
    category: 'security_audit',
    action: 'update',
    entityType: 'workspaces',
    entityId: ws,
    before: { runner_server_url: was },
    after: { runner_server_url: url },
    revertMode: 'non_revertible',
  });
}

/** a failed connection, as the kind the page explains */
function why(e: Error): RunnerConnectError {
  const code = (e as NodeJS.ErrnoException).code ?? '';
  if (code === 'ENOTFOUND' || code === 'EAI_AGAIN') return 'dns';
  if (code === 'ECONNREFUSED') return 'refused';
  if (code === 'EHOSTUNREACH' || code === 'ENETUNREACH') return 'unreachable';
  if (code === 'ETIMEDOUT' || e.message === 'timeout') return 'timeout';
  if (code === 'EPROTO' || code.startsWith('ERR_SSL') || code.startsWith('ERR_TLS')) return 'tls';
  return 'other';
}

const sha256 = (b: Buffer) => crypto.createHash('sha256').update(b).digest();
const colons = (b: Buffer) => b.toString('hex').toUpperCase().match(/../g)!.join(':');

/** the certificates an https address sends, leaf first, without trusting them */
function peerChain(host: string, port: number, timeoutMs: number) {
  return new Promise<{
    chain: tls.DetailedPeerCertificate[];
    trusted: boolean;
    error: string | null;
  }>((resolve, reject) => {
    const s = tls.connect({
      host,
      port,
      ...(net.isIP(host) ? {} : { servername: host }),
      rejectUnauthorized: false,
    });
    const t = setTimeout(() => s.destroy(new Error('timeout')), timeoutMs);
    s.once('secureConnect', () => {
      clearTimeout(t);
      const chain: tls.DetailedPeerCertificate[] = [];
      let c: tls.DetailedPeerCertificate | undefined = s.getPeerCertificate(true);
      while (c?.raw && !chain.some((x) => x.raw.equals(c!.raw))) {
        chain.push(c);
        c = c.issuerCertificate;
      }
      const error = s.authorizationError ? String(s.authorizationError) : null;
      resolve({ chain, trusted: s.authorized, error });
      s.end();
    });
    s.once('error', (e) => {
      clearTimeout(t);
      reject(e);
    });
  });
}

/**
 * 检查能否打开. The server opens the address itself: the install script and the executors' traffic
 * go there, and the server answers there behind whatever proxy the deployment puts in front.
 */
export async function checkRunnerConnect(
  raw: string,
  timeoutMs = 5000,
): Promise<RunnerConnectCheck> {
  const url = normalizeRunnerUrl(raw);
  const u = new URL(url);
  let self_signed: RunnerConnectCheck['self_signed'] = null;
  let ca: string | undefined;
  if (u.protocol === 'https:') {
    try {
      const p = await peerChain(u.hostname, Number(u.port || 443), timeoutMs);
      if (!p.trusted && p.chain.length) {
        const leaf = p.chain[0]!;
        const top = p.chain[p.chain.length - 1]!;
        const spki = new crypto.X509Certificate(leaf.raw).publicKey.export({
          type: 'spki',
          format: 'der',
        });
        ca = new crypto.X509Certificate(top.raw).toString();
        self_signed = {
          ca_sha256: colons(sha256(top.raw)),
          pin_sha256: sha256(spki).toString('base64'),
          leaf_sha256: colons(sha256(leaf.raw)),
        };
      }
    } catch (e) {
      return { reachable: false, error: why(e as Error), self_signed: null };
    }
  }
  const status = await new Promise<number | Error>((resolve) => {
    const req = (u.protocol === 'https:' ? https : http).get(
      `${url}/runner/install.sh`,
      // the top of the chain is trusted as it is, as the installed executor will (often an intermediate:
      // proxies seldom send their root)
      { timeout: timeoutMs, ...(ca ? { ca, allowPartialTrustChain: true } : {}) },
      (res) => {
        res.resume();
        resolve(res.statusCode ?? 0);
      },
    );
    req.on('timeout', () => req.destroy(new Error('timeout')));
    req.on('error', resolve);
  });
  if (status instanceof Error) return { reachable: false, error: why(status), self_signed };
  if (status !== 200) return { reachable: false, error: 'not_cloudcraft', self_signed };
  return { reachable: true, error: null, self_signed };
}
