// End-to-end tier crypto (docs/06 §2.10, docs/02「零知识恢复与端到端加密」): the same envelope as
// ./envelope.ts (X25519 ephemeral key + HKDF-SHA256 + AES-256-GCM, iv|tag|ciphertext in base64), made
// with WebCrypto so browsers, the desktop client and executors (Node) share one implementation.
// Keys travel as base64 SPKI (public) and PKCS#8 (private) DER.
import type { CredentialEnvelope } from './connectors.ts';

const subtle = () => globalThis.crypto.subtle;
const enc = new TextEncoder();
const dec = new TextDecoder();
const INFO = enc.encode('cloudcraft-envelope-v1');
const X = { name: 'X25519' } as const;

type Bytes = Uint8Array<ArrayBuffer>;

export const b64 = (b: ArrayBuffer | Uint8Array): string => {
  const u = b instanceof Uint8Array ? b : new Uint8Array(b);
  let s = '';
  for (let i = 0; i < u.length; i += 0x8000) s += String.fromCharCode(...u.subarray(i, i + 0x8000));
  return btoa(s);
};
export const unb64 = (s: string): Bytes => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
const rand = (n: number) => globalThis.crypto.getRandomValues(new Uint8Array(n));

/** AES-256-GCM in the envelope's layout: iv (12) | tag (16) | ciphertext. */
async function aesSeal(key: Bytes, plain: Bytes): Promise<string> {
  const k = await subtle().importKey('raw', key, 'AES-GCM', false, ['encrypt']);
  const iv = rand(12);
  const out = new Uint8Array(await subtle().encrypt({ name: 'AES-GCM', iv }, k, plain));
  const ct = out.subarray(0, out.length - 16);
  const tag = out.subarray(out.length - 16);
  const all = new Uint8Array(12 + 16 + ct.length);
  all.set(iv);
  all.set(tag, 12);
  all.set(ct, 28);
  return b64(all);
}

async function aesOpen(key: Bytes, sealed: string): Promise<Bytes> {
  const raw = unb64(sealed);
  const k = await subtle().importKey('raw', key, 'AES-GCM', false, ['decrypt']);
  const body = new Uint8Array(raw.length - 12);
  body.set(raw.subarray(28));
  body.set(raw.subarray(12, 28), raw.length - 28);
  return new Uint8Array(
    await subtle().decrypt({ name: 'AES-GCM', iv: raw.subarray(0, 12) }, k, body),
  );
}

async function kekOf(priv: CryptoKey, pub: CryptoKey, secretId: string): Promise<Bytes> {
  const shared = await subtle().deriveBits({ name: 'X25519', public: pub }, priv, 256);
  const ikm = await subtle().importKey('raw', shared, 'HKDF', false, ['deriveBits']);
  const salt = enc.encode(secretId);
  return new Uint8Array(
    await subtle().deriveBits({ name: 'HKDF', hash: 'SHA-256', salt, info: INFO }, ikm, 256),
  );
}

const importPublic = (spki: string) => subtle().importKey('spki', unb64(spki), X, true, []);

/** A private key from PKCS#8; `extractable` false for one kept on a device. */
export const importPrivate = (pkcs8: string, extractable = false) =>
  subtle().importKey('pkcs8', unb64(pkcs8), X, extractable, ['deriveBits']);

export interface KeyPair {
  /** base64 SPKI DER */
  publicKey: string;
  /** base64 PKCS#8 DER */
  privateKey: string;
}

export async function newKeyPair(): Promise<KeyPair> {
  const k = (await subtle().generateKey(X, true, ['deriveBits'])) as CryptoKeyPair;
  return {
    publicKey: b64(await subtle().exportKey('spki', k.publicKey)),
    privateKey: b64(await subtle().exportKey('pkcs8', k.privateKey)),
  };
}

/** sha256 of the public key, in hex: runner_keys.key_fingerprint and the key's id in envelopes. */
export async function keyHash(spki: string): Promise<string> {
  const h = new Uint8Array(await subtle().digest('SHA-256', unb64(spki)));
  return [...h].map((x) => x.toString(16).padStart(2, '0')).join('');
}

/** The fingerprint people compare: the first 24 hex digits of the key's hash in 6 groups of 4. */
export const fingerprintGroups = (hash: string): string[] =>
  (hash.slice(0, 24).toUpperCase().match(/.{4}/g) ?? []) as string[];

/** Seals `payload` to a public key; `secretId` binds it (the HKDF salt), the executor opens it. */
export async function sealTo(
  spki: string,
  secretId: string,
  payload: Record<string, unknown>,
): Promise<CredentialEnvelope> {
  const pub = await importPublic(spki);
  const eph = (await subtle().generateKey(X, true, ['deriveBits'])) as CryptoKeyPair;
  const kek = await kekOf(eph.privateKey, pub, secretId);
  const dek = rand(32);
  return {
    secret_id: secretId,
    key_fingerprint: await keyHash(spki),
    ephemeral_public_key: b64(await subtle().exportKey('spki', eph.publicKey)),
    wrapped_key: await aesSeal(kek, dek),
    ciphertext: await aesSeal(dek, enc.encode(JSON.stringify(payload))),
  };
}

/** Opens an envelope sealed to the public half of `priv`. */
export async function openWith(
  priv: CryptoKey,
  env: CredentialEnvelope,
): Promise<Record<string, unknown>> {
  const eph = await importPublic(env.ephemeral_public_key);
  const kek = await kekOf(priv, eph, env.secret_id);
  const dek = await aesOpen(kek, env.wrapped_key);
  return JSON.parse(dec.decode(await aesOpen(dek, env.ciphertext))) as Record<string, unknown>;
}

// ---------- recovery codes ----------

/** Crockford's base32: no I, L, O or U. */
const ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
export const RECOVERY_GROUPS = 6;
const PBKDF2_ROUNDS = 600_000;

/** 6 groups of 4 characters, 120 bits. */
export function newRecoveryCode(): string[] {
  const r = rand(24);
  const chars = [...r].map((x) => ALPHABET[x & 31]);
  return Array.from({ length: RECOVERY_GROUPS }, (_, i) => chars.slice(i * 4, i * 4 + 4).join(''));
}

/** What was typed, as the 24 characters of a code: case, spaces and dashes ignored; O→0, I/L→1. */
export function normalizeRecoveryCode(typed: string): string | null {
  const s = typed.toUpperCase().replace(/[\s-]/g, '').replace(/O/g, '0').replace(/[IL]/g, '1');
  return s.length === 24 && [...s].every((c) => ALPHABET.includes(c)) ? s : null;
}

interface CodeBox {
  v: 1;
  salt: string;
  rounds: number;
  box: string;
}

async function codeKey(code: string, salt: Bytes, rounds: number): Promise<Bytes> {
  const base = await subtle().importKey('raw', enc.encode(code), 'PBKDF2', false, ['deriveBits']);
  return new Uint8Array(
    await subtle().deriveBits(
      { name: 'PBKDF2', hash: 'SHA-256', salt, iterations: rounds },
      base,
      256,
    ),
  );
}

/** A private key under a key derived from the recovery code (recovery_keys.encrypted_private_key). */
export async function wrapWithCode(code: string[] | string, privateKey: string): Promise<string> {
  const norm = normalizeRecoveryCode(Array.isArray(code) ? code.join('') : code);
  if (!norm) throw new Error('not a recovery code');
  const salt = rand(16);
  const box: CodeBox = {
    v: 1,
    salt: b64(salt),
    rounds: PBKDF2_ROUNDS,
    box: await aesSeal(await codeKey(norm, salt, PBKDF2_ROUNDS), unb64(privateKey)),
  };
  return JSON.stringify(box);
}

/** The private key back, or null when the code is not the one it was wrapped with. */
export async function unwrapWithCode(typed: string, wrapped: string): Promise<string | null> {
  const norm = normalizeRecoveryCode(typed);
  if (!norm) return null;
  const box = JSON.parse(wrapped) as CodeBox;
  try {
    return b64(await aesOpen(await codeKey(norm, unb64(box.salt), box.rounds), box.box));
  } catch {
    return null;
  }
}

// ---------- the workspace key's own marks ----------

/**
 * A mark on an executor key made with the workspace private key: whoever holds the workspace key
 * vouches for it. Replacing the workspace key seals the new one only to keys whose mark checks out, so
 * a key the platform slipped in gets nothing.
 */
export async function vouch(workspacePrivateKey: string, executorKeyHash: string): Promise<string> {
  const ikm = await subtle().importKey('raw', unb64(workspacePrivateKey), 'HKDF', false, [
    'deriveBits',
  ]);
  const raw = await subtle().deriveBits(
    {
      name: 'HKDF',
      hash: 'SHA-256',
      salt: new Uint8Array(0),
      info: enc.encode('cloudcraft-vouch-v1'),
    },
    ikm,
    256,
  );
  const k = await subtle().importKey('raw', raw, { name: 'HMAC', hash: 'SHA-256' }, false, [
    'sign',
  ]);
  return b64(await subtle().sign('HMAC', k, enc.encode(executorKeyHash)));
}

/** The secret id an envelope of a stored secret is bound to: the workspace and what it is for. */
export const sealedId = (workspaceId: string, purpose: string) => `${workspaceId}:${purpose}`;

/** A credential the platform holds only sealed: passed through untouched to whoever can open it. */
export const SEALED = 'cloudcraft/sealed';
/** beside SEALED: the opened value is this field of what was sealed (a setting sealed as `{ value }`) */
export const SEALED_PICK = 'cloudcraft/pick';
export type Sealed = { [SEALED]: CredentialEnvelope; [SEALED_PICK]?: string };
export const isSealed = (v: unknown): v is Sealed =>
  !!v && typeof v === 'object' && SEALED in (v as Record<string, unknown>);

/** Whether a value anywhere in `v` is one the platform holds only sealed. */
export function hasSealed(v: unknown): boolean {
  if (!v || typeof v !== 'object') return false;
  if (isSealed(v)) return true;
  return (Array.isArray(v) ? v : Object.values(v)).some(hasSealed);
}

/**
 * Every sealed value in `v` replaced by what `open` makes of its envelope (an executor's side: with its
 * own key or the workspace key, by the envelope's key_fingerprint).
 */
export async function unsealDeep(
  v: unknown,
  open: (env: CredentialEnvelope) => Promise<Record<string, unknown>>,
): Promise<unknown> {
  if (!v || typeof v !== 'object') return v;
  if (isSealed(v)) {
    const opened = await open(v[SEALED]);
    const pick = v[SEALED_PICK];
    return typeof pick === 'string' ? opened[pick] : opened;
  }
  if (Array.isArray(v)) return Promise.all(v.map((x) => unsealDeep(x, open)));
  const out: Record<string, unknown> = {};
  for (const [k, x] of Object.entries(v)) out[k] = await unsealDeep(x, open);
  return out;
}

/**
 * In a call to a plugin service on an executor (`_meta`): the answer carries a credential, so the
 * executor seals it to the workspace key before it goes back (a connector service's code.git_auth).
 */
export const SEAL_ANSWER = 'cloudcraft/seal_answer';
