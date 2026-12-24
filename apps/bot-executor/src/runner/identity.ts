// The executor's identity on this host (docs/06 §2.3, §2.10): a long-term secret it signs in with,
// its X25519 key pair (bot_exec, or release_exec for the release executor) and the Ed25519 key it
// signs its results with (attest). All are generated here; the server only ever gets the secret's
// hash and the public keys. Files are readable by this system user only.
//
// Rotation writes the next identity to next.json first, then tells the server; whatever happens in
// between, the next start finds out which of the two the server accepts and keeps that one.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { RUNNER_SECRET_PREFIX, type RotateKeysRequest } from '@cloudcraft/core-protocol';
import type { RunnerCredentials, RunnerTransport } from './transport.ts';

type KeyRole = 'bot_exec' | 'release_exec';

interface Stored {
  server: string;
  runnerId: string;
  workspaceId: string;
  secret: string;
  /** sha256 of the one-time token this identity was enrolled with */
  enrolledWith?: string;
}

/** A fresh identity, before the server knows it. */
interface Fresh {
  secret: string;
  execKey: string;
  attestKey: string;
  execPublic: string;
  attestPublic: string;
}

const spki = (k: crypto.KeyObject) => k.export({ type: 'spki', format: 'der' }).toString('base64');
const pem = (k: crypto.KeyObject) => k.export({ type: 'pkcs8', format: 'pem' }).toString();
const sha256 = (s: string) => crypto.createHash('sha256').update(s).digest('hex');

function fresh(): Fresh {
  const exec = crypto.generateKeyPairSync('x25519');
  const attest = crypto.generateKeyPairSync('ed25519');
  return {
    secret: RUNNER_SECRET_PREFIX + crypto.randomBytes(32).toString('base64url'),
    execKey: pem(exec.privateKey),
    attestKey: pem(attest.privateKey),
    execPublic: spki(exec.publicKey),
    attestPublic: spki(attest.publicKey),
  };
}

/** Replaces a file in one step (a crash leaves the old or the new one, never half of it). */
function put(file: string, data: string, mode: number) {
  const tmp = `${file}.tmp`;
  fs.rmSync(tmp, { force: true });
  // on Windows a mode without write is the read-only attribute, and such a file cannot be replaced: the
  // next change of keys would fail. Who may read it is up to the folder there
  fs.writeFileSync(tmp, data, { mode: process.platform === 'win32' ? 0o600 : mode });
  fs.renameSync(tmp, file);
}

const files = (dir: string, role: KeyRole) => ({
  cred: path.join(dir, 'credentials.json'),
  exec: path.join(dir, `${role}.key`),
  attest: path.join(dir, 'attest.key'),
  next: path.join(dir, 'next.json'),
});

/** Makes `f` the identity on disk; next.json goes last, so an interrupted save is done again. */
function save(dir: string, role: KeyRole, stored: Stored, f: Pick<Fresh, 'execKey' | 'attestKey'>) {
  const p = files(dir, role);
  put(p.exec, f.execKey, 0o400);
  put(p.attest, f.attestKey, 0o400);
  put(p.cred, JSON.stringify(stored, null, 2), 0o600);
  fs.rmSync(p.next, { force: true });
}

export async function loadOrEnroll(o: {
  dir: string;
  server: string;
  transport: RunnerTransport;
  enrollToken?: string;
  /** which key domain this process holds (06 §2.10): the Bot executor or the release executor */
  keyRole?: KeyRole;
}): Promise<RunnerCredentials & { enrolled: boolean; workspaceId: string }> {
  const role = o.keyRole ?? 'bot_exec';
  const p = files(o.dir, role);
  // an installed service keeps its token in the environment: the same token again is a restart,
  // a different one is a reinstall that enrolls anew
  const c = fs.existsSync(p.cred) ? (JSON.parse(fs.readFileSync(p.cred, 'utf8')) as Stored) : null;
  if (c && (!o.enrollToken || c.enrolledWith === sha256(o.enrollToken))) {
    if (c.server === o.server) {
      // a rotation was cut short: keep whichever identity the server accepts
      if (fs.existsSync(p.next)) {
        const n = JSON.parse(fs.readFileSync(p.next, 'utf8')) as Fresh;
        if (
          await o.transport.accepts({
            runnerId: c.runnerId,
            secret: n.secret,
            attestKey: n.attestKey,
          })
        )
          save(o.dir, role, { ...c, secret: n.secret }, n);
        else fs.rmSync(p.next, { force: true });
      }
      const now = JSON.parse(fs.readFileSync(p.cred, 'utf8')) as Stored;
      if (!fs.existsSync(p.attest))
        throw new Error('this executor has no attest key: enroll it again with a new token');
      return {
        runnerId: now.runnerId,
        workspaceId: now.workspaceId,
        secret: now.secret,
        attestKey: fs.readFileSync(p.attest, 'utf8'),
        enrolled: false,
      };
    }
  }
  if (!o.enrollToken) throw new Error('not enrolled: pass a one-time enrollment token');

  fs.mkdirSync(o.dir, { recursive: true, mode: 0o700 });
  const f = fresh();
  const r = await o.transport.registerRunner({
    enroll_token: o.enrollToken,
    [`${role}_public_key`]: f.execPublic,
    attest_public_key: f.attestPublic,
    secret_sha256: sha256(f.secret),
  });
  save(
    o.dir,
    role,
    {
      server: o.server,
      runnerId: r.runner_id,
      workspaceId: r.workspace_id,
      secret: f.secret,
      enrolledWith: sha256(o.enrollToken),
    },
    f,
  );
  return {
    runnerId: r.runner_id,
    workspaceId: r.workspace_id,
    secret: f.secret,
    attestKey: f.attestKey,
    enrolled: true,
  };
}

/**
 * Replaces the runner's secret and keys (the server asked with rotate_keys; nothing is running).
 * `creds` is changed in place, so everything holding it signs in and signs with the new ones.
 */
export async function rotateIdentity(o: {
  dir: string;
  transport: RunnerTransport;
  creds: RunnerCredentials;
  keyRole?: KeyRole;
  /** 数据加密: what is sealed to the old key, sealed again to the new one (sealed.ts carry) */
  carry?: (newPublicKey: string) => Promise<Pick<RotateKeysRequest, 'workspace_key' | 'personal'>>;
}): Promise<void> {
  const role = o.keyRole ?? 'bot_exec';
  const p = files(o.dir, role);
  const stored = JSON.parse(fs.readFileSync(p.cred, 'utf8')) as Stored;
  const f = fresh();
  // read with the old key, before anything changes
  const carried = o.carry ? await o.carry(f.execPublic) : {};
  put(p.next, JSON.stringify(f), 0o600);
  const next = { runnerId: o.creds.runnerId, secret: f.secret, attestKey: f.attestKey };
  try {
    await o.transport.rotateKeys(o.creds, {
      exec_public_key: f.execPublic,
      attest_public_key: f.attestPublic,
      secret_sha256: sha256(f.secret),
      ...carried,
    });
  } catch (e) {
    // the answer may be lost after the server took the new keys: ask with them
    if (!(await o.transport.accepts(next).catch(() => false))) {
      fs.rmSync(p.next, { force: true });
      throw e;
    }
  }
  save(o.dir, role, { ...stored, secret: f.secret }, f);
  o.creds.secret = f.secret;
  o.creds.attestKey = f.attestKey;
}
