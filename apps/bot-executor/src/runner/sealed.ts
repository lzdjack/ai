// What the platform hands over sealed (数据加密, docs/06 §2.10 end-to-end tier, M3r). An envelope from
// the server is sealed to this executor's own key; inside it, a value the platform holds only sealed
// (`cloudcraft/sealed`) is opened here too: with the own key (a person's account sealed to this
// executor) or with the workspace key, whose copy a holder sealed to this executor's key after checking
// its fingerprint. Neither key leaves this host.
import crypto from 'node:crypto';
import fs from 'node:fs';
import {
  SEALED,
  unsealDeep,
  vouch,
  type CredentialEnvelope,
  type RotateKeysRequest,
  type Sealed,
} from '@cloudcraft/core-protocol';
import { openFromServer, sealToRunner } from '@cloudcraft/core-protocol/envelope';
import type { RunnerCredentials, RunnerTransport } from './transport.ts';

const hashOf = (spkiDer: Buffer) => crypto.createHash('sha256').update(spkiDer).digest('hex');
const spkiOf = (k: crypto.KeyObject) =>
  crypto.createPublicKey(k).export({ type: 'spki', format: 'der' });

interface WorkspaceKey {
  id: string;
  publicKey: string;
  hash: string;
  key: crypto.KeyObject;
  /** its raw PKCS#8, for the mark on a new key of this executor (rotation) */
  pkcs8: string;
}

export function sealedOpener(o: {
  transport: RunnerTransport;
  creds: RunnerCredentials;
  /** this executor's own X25519 key (bot_exec.key / release_exec.key); read each time: rotation replaces it */
  keyFile: string;
}) {
  const own = () => crypto.createPrivateKey(fs.readFileSync(o.keyFile, 'utf8'));
  let ws: WorkspaceKey | null = null;

  /** The workspace key as given to this executor, opened with its own key; null when not given. */
  async function workspaceKey(): Promise<WorkspaceKey | null> {
    const r = await o.transport.sealedKeys(o.creds);
    if (!r.workspace_key) return (ws = null);
    const p = openFromServer(own(), r.workspace_key.envelope);
    const pkcs8 = String(p.private_key ?? '');
    const key = crypto.createPrivateKey({
      key: Buffer.from(pkcs8, 'base64'),
      format: 'der',
      type: 'pkcs8',
    });
    const hash = hashOf(Buffer.from(r.workspace_key.public_key, 'base64'));
    if (hashOf(spkiOf(key)) !== hash)
      throw new Error('the workspace key given to this executor is not the live one');
    return (ws = {
      id: r.workspace_key.id,
      publicKey: r.workspace_key.public_key,
      hash,
      key,
      pkcs8,
    });
  }

  async function open(env: CredentialEnvelope): Promise<Record<string, unknown>> {
    const mine = own();
    if (env.key_fingerprint === hashOf(spkiOf(mine))) return openFromServer(mine, env);
    // a key replaced since: ask again
    if (ws?.hash !== env.key_fingerprint) await workspaceKey();
    if (!ws || ws.hash !== env.key_fingerprint)
      throw new Error(
        'sealed with a key this executor was not given: a holder checks it under data encryption',
      );
    return openFromServer(ws.key, env);
  }

  return {
    /** An envelope from the server, with every sealed value inside it opened. */
    async opened(env: CredentialEnvelope): Promise<Record<string, unknown>> {
      return (await unsealDeep(openFromServer(own(), env), open)) as Record<string, unknown>;
    },
    /** Every sealed value in `v` opened (a plugin call's arguments). */
    unseal: (v: unknown) => unsealDeep(v, open),
    /** `payload` sealed to the workspace key: an answer that carries a credential goes back so. */
    async sealToWorkspace(payload: Record<string, unknown>): Promise<Sealed> {
      const k = ws ?? (await workspaceKey());
      if (!k) throw new Error('this executor was not given the workspace key');
      return { [SEALED]: sealToRunner(k.publicKey, k.hash, `${k.id}:answer`, payload) };
    },
    /**
     * At a key rotation: this executor's copy of the workspace key and the personal accounts sealed to
     * it, sealed again to its new key, with the workspace key's mark on the new one.
     */
    async carry(
      newPublicKey: string,
    ): Promise<Pick<RotateKeysRequest, 'workspace_key' | 'personal'>> {
      const r = await o.transport.sealedKeys(o.creds);
      const hash = hashOf(Buffer.from(newPublicKey, 'base64'));
      const mine = own();
      const out: Pick<RotateKeysRequest, 'workspace_key' | 'personal'> = {
        personal: r.personal.map((p) => ({
          secret_id: p.secret_id,
          envelope: sealToRunner(
            newPublicKey,
            hash,
            p.envelope.secret_id,
            openFromServer(mine, p.envelope),
          ),
        })),
      };
      if (r.workspace_key) {
        const k = await workspaceKey();
        if (k)
          out.workspace_key = {
            id: k.id,
            envelope: sealToRunner(newPublicKey, hash, r.workspace_key.envelope.secret_id, {
              private_key: k.pkcs8,
            }),
            vouch: await vouch(k.pkcs8, hash),
          };
      }
      return out;
    },
  };
}

export type SealedOpener = ReturnType<typeof sealedOpener>;
