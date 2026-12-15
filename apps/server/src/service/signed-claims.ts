// Short-lived tokens the server signs and later reads back itself: what they say, a MAC with a key the
// master key derives for one purpose (the label), and an expiry. Nothing about them is stored; a token
// for one purpose never passes for another.
import crypto from 'node:crypto';

const macOf = (masterKey: Buffer, label: string, body: string) =>
  crypto
    .createHmac(
      'sha256',
      Buffer.from(crypto.hkdfSync('sha256', masterKey, Buffer.alloc(0), label, 32)),
    )
    .update(body)
    .digest('base64url');

export function signClaims<C extends { exp: number }>(
  masterKey: Buffer,
  label: string,
  c: C,
): string {
  const body = Buffer.from(JSON.stringify(c)).toString('base64url');
  return `${body}.${macOf(masterKey, label, body)}`;
}

/** What the token says; null when it is not ours, not for this purpose, or expired. */
export function readClaims<C extends { exp: number }>(
  masterKey: Buffer,
  label: string,
  token: string,
): C | null {
  const [body, mac] = token.split('.');
  if (!body || !mac) return null;
  const want = Buffer.from(macOf(masterKey, label, body));
  const got = Buffer.from(mac);
  if (want.length !== got.length || !crypto.timingSafeEqual(want, got)) return null;
  const c = JSON.parse(Buffer.from(body, 'base64url').toString()) as C;
  return c.exp > Date.now() ? c : null;
}
