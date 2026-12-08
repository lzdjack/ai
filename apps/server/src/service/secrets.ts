// Credentials at rest (docs/06 §2.10). Standard managed tier: the secret under a fresh data key
// (AES-256-GCM), the data key under the master key (locally ~/.cloudcraft-dev/keys/dev-master.key, a
// KMS key in production). End-to-end tier (M3r): the client seals it to the workspace key and the
// platform keeps the envelope it can't open; whoever needs it is handed the envelope (credentialOf).
// Delivery to executors is @cloudcraft/core-protocol/envelope.
import crypto from 'node:crypto';
import {
  SEALED,
  SEALED_HINT,
  isSealed,
  type CredentialEnvelope,
  type Sealed,
} from '@cloudcraft/core-protocol';
import { aesOpen as open, aesSeal as seal } from '@cloudcraft/core-protocol/envelope';
import { and, eq, isNull } from 'drizzle-orm';
import type { Tx } from '../db/client.ts';
import { recoveryKeys } from '../db/schema/index.ts';
import { ApiFailure } from './errors.ts';

export interface SealedSecret {
  ciphertext: string;
  wrappedDek: string;
  hint: string;
}

/** Encrypts a credential (any JSON) for storage; the hint is the last 4 characters of its first value. */
export function sealSecret(masterKey: Buffer, value: Record<string, unknown>): SealedSecret {
  const dek = crypto.randomBytes(32);
  const first = String(Object.values(value)[0] ?? '');
  return {
    ciphertext: seal(dek, Buffer.from(JSON.stringify(value))),
    wrappedDek: seal(masterKey, dek),
    hint: first.length >= 8 ? first.slice(-4) : '',
  };
}

export function openSecret(masterKey: Buffer, s: { ciphertext: string; wrappedDek: string }) {
  const dek = open(masterKey, s.wrappedDek);
  return JSON.parse(open(dek, s.ciphertext).toString()) as Record<string, unknown>;
}

export { openFromServer, sealToRunner } from '@cloudcraft/core-protocol/envelope';

/** sha256 of a base64 SPKI key, in hex: an envelope's key_fingerprint */
export const keyHashOf = (spki: string) =>
  crypto.createHash('sha256').update(Buffer.from(spki, 'base64')).digest('hex');

/** The workspace's live workspace key: set when the end-to-end tier is on. */
export async function liveWorkspaceKey(tx: Tx) {
  const [k] = await tx
    .select({
      id: recoveryKeys.id,
      publicKey: recoveryKeys.publicKey,
      createdAt: recoveryKeys.createdAt,
    })
    .from(recoveryKeys)
    .where(
      and(
        eq(recoveryKeys.scope, 'workspace_recovery'),
        isNull(recoveryKeys.retiredAt),
        isNull(recoveryKeys.deletedAt),
      ),
    );
  return k ?? null;
}

/** A secret row as read: what can be made of it. */
export interface StoredSecret {
  protection: string;
  ciphertext: string | null;
  wrappedDek: string | null;
}

/**
 * The credential for a call or a step: in clear under the managed tier, or the envelope sealed to the
 * workspace key (`{ "cloudcraft/sealed": … }`), which only an executor holding the key opens. Null
 * when there is none (revoked, or a personal account sealed to executors).
 */
export function credentialOf(masterKey: Buffer, s: StoredSecret): Record<string, unknown> | null {
  if (!s.ciphertext) return null;
  if (s.protection === 'workspace')
    return { [SEALED]: JSON.parse(s.ciphertext) as CredentialEnvelope } satisfies Sealed;
  if (s.protection !== 'platform' || !s.wrappedDek) return null;
  return openSecret(masterKey, { ciphertext: s.ciphertext, wrappedDek: s.wrappedDek });
}

/** Columns of secret_items for a value as the client sent it, under the workspace's tier. */
export interface SecretColumns {
  protection: 'platform' | 'workspace';
  recoveryKeyId: string | null;
  ciphertext: string;
  wrappedDek: string | null;
  hint: string;
}

/**
 * What to store for a credential sent by a client. With the end-to-end tier on, only one sealed to the
 * live workspace key is taken: the platform never sees one in clear. Off, a sealed one is refused.
 */
export async function secretColumns(
  tx: Tx,
  masterKey: Buffer,
  value: Record<string, unknown>,
  /** a person's own account: with the tier on, sealed only to release executors (personal-accounts.ts) */
  o: { personal?: boolean } = {},
): Promise<SecretColumns> {
  const key = await liveWorkspaceKey(tx);
  if (key && o.personal) throw new ApiFailure(400, 'encryption.account_runner');
  if (isSealed(value)) {
    if (!key) throw new ApiFailure(409, 'encryption.off');
    const env = value[SEALED];
    if (env.key_fingerprint !== keyHashOf(key.publicKey))
      throw new ApiFailure(409, 'encryption.key_changed');
    return {
      protection: 'workspace',
      recoveryKeyId: key.id,
      ciphertext: JSON.stringify(env),
      wrappedDek: null,
      hint: String((value as Record<string, unknown>)[SEALED_HINT] ?? '').slice(-4),
    };
  }
  if (key) throw new ApiFailure(400, 'encryption.plaintext_refused');
  return { protection: 'platform', recoveryKeyId: null, ...sealSecret(masterKey, value) };
}

/** Platform columns for a secret the platform keeps in any tier (model token, market token). */
export const platformColumns = (masterKey: Buffer, value: Record<string, unknown>) =>
  ({ protection: 'platform', recoveryKeyId: null, ...sealSecret(masterKey, value) }) as const;
