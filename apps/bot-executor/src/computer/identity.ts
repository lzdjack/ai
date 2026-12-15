// A computer's identity on this machine (docs/06 §16.8 本机登记, AC5-1): an Ed25519 device key made
// here; the server only ever gets its public half, once, with the one-time code the member got from
// 「连上我的电脑」. Every connection then proves itself by signing a line with the time in it.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {
  COMPUTER_PATHS,
  computerProofText,
  type ComputerEnrollAnswer,
  type ComputerEnrollRequest,
} from '@cloudcraft/core-protocol/computer';

export interface ComputerIdentity {
  server: string;
  envId: string;
  workspaceId: string;
  publicKey: string;
  /** signs a proof for this computer, now */
  prove(): { ts: number; sig: string };
}

interface Stored {
  server: string;
  env_id: string;
  workspace_id: string;
  public_key: string;
  private_key: string;
}

/** Replaces a file in one step, flushed, readable by this system user only. */
function put(file: string, data: string) {
  const tmp = `${file}.tmp`;
  fs.rmSync(tmp, { force: true });
  const fd = fs.openSync(tmp, 'w', 0o600);
  fs.writeSync(fd, data);
  fs.fsyncSync(fd);
  fs.closeSync(fd);
  fs.renameSync(tmp, file);
}

function identityOf(s: Stored): ComputerIdentity {
  const key = crypto.createPrivateKey(s.private_key);
  return {
    server: s.server,
    envId: s.env_id,
    workspaceId: s.workspace_id,
    publicKey: s.public_key,
    prove() {
      const ts = Date.now();
      const sig = crypto.sign(null, Buffer.from(computerProofText(s.env_id, ts)), key);
      return { ts, sig: sig.toString('base64') };
    },
  };
}

/**
 * The identity kept in `dir`; without one, enrolls with `code`. A new code always enrolls again (a new
 * key, the old one stops working), so a member can move the computer to another workspace or recover
 * from a lost key with the same command.
 */
export async function loadOrEnroll(o: {
  dir: string;
  server: string;
  code?: string;
  isolation: ComputerEnrollRequest['isolation'];
}): Promise<ComputerIdentity> {
  const file = path.join(o.dir, 'identity.json');
  if (!o.code) {
    if (!fs.existsSync(file))
      throw new Error(
        'this computer is not connected yet: start it once with a code (CC_COMPUTER_CODE)',
      );
    return identityOf(JSON.parse(fs.readFileSync(file, 'utf8')) as Stored);
  }
  const pair = crypto.generateKeyPairSync('ed25519');
  const publicKey = pair.publicKey.export({ type: 'spki', format: 'der' }).toString('base64');
  const body: ComputerEnrollRequest = {
    code: o.code,
    public_key: publicKey,
    isolation: o.isolation,
  };
  const res = await fetch(new URL(COMPUTER_PATHS.enroll, o.server), {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
  if (!res.ok) {
    const e = (await res.json().catch(() => ({}))) as { message?: string };
    throw new Error(`could not connect this computer: ${e.message ?? res.status}`);
  }
  const a = (await res.json()) as ComputerEnrollAnswer;
  const stored: Stored = {
    server: o.server,
    env_id: a.env_id,
    workspace_id: a.workspace_id,
    public_key: publicKey,
    private_key: pair.privateKey.export({ type: 'pkcs8', format: 'pem' }).toString(),
  };
  fs.mkdirSync(o.dir, { recursive: true, mode: 0o700 });
  put(file, JSON.stringify(stored, null, 2));
  return identityOf(stored);
}
