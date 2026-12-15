// 出口代理拆 HTTPS 用的证书（docs/06 §16.2 D9，AC4d-3）：只有拆开才看得到路径、才能在请求头里换真值。CA 的私钥
// 由主密钥按用途推出来，同一个部署里谁起都是同一把，起电脑的一方（环境控制器）和出口代理不用互相传；电脑只认这个
// CA（所有 HTTPS 都经出口代理），站点证书按主机现签、缓存在内存里。
// the certificate library needs the metadata polyfill before it loads
import 'reflect-metadata';
import crypto from 'node:crypto';
import * as x509 from '@peculiar/x509';

x509.cryptoProvider.set(crypto.webcrypto as Crypto);

const ALG = { name: 'ECDSA', namedCurve: 'P-256', hash: 'SHA-256' } as const;
const CA_NAME = 'CN=CloudCraft egress proxy, O=CloudCraft';
/** P-256 的阶：推出来的私钥要小于它 */
const N = BigInt('0xffffffff00000000ffffffffffffffffbce6faada7179e84f3b9cac2fc632551');
const LEAF_DAYS = 30;
const MAX_LEAVES = 2_000;

const b64u = (b: Buffer) => b.toString('base64url');

/** 主密钥推出的 CA 私钥（JWK），同一个主密钥永远是同一把 */
function caJwk(masterKey: Buffer): JsonWebKey {
  for (let i = 0; ; i++) {
    const d = Buffer.from(
      crypto.hkdfSync('sha256', masterKey, Buffer.alloc(0), `egress-ca/${i}`, 32),
    );
    const n = BigInt(`0x${d.toString('hex')}`);
    if (n === 0n || n >= N) continue;
    const ecdh = crypto.createECDH('prime256v1');
    ecdh.setPrivateKey(d);
    const pub = ecdh.getPublicKey();
    return {
      kty: 'EC',
      crv: 'P-256',
      d: b64u(d),
      x: b64u(pub.subarray(1, 33)),
      y: b64u(pub.subarray(33, 65)),
    };
  }
}

export interface EgressCa {
  /** 给电脑装上的 CA 证书 */
  certPem: string;
  /** 这个主机的站点证书和私钥（PEM），给 tls 用 */
  leafFor(host: string): Promise<{ cert: string; key: string }>;
}

const pemOf = (label: string, der: ArrayBuffer) =>
  `-----BEGIN ${label}-----\n${Buffer.from(der)
    .toString('base64')
    .replace(/(.{64})/g, '$1\n')
    .trim()}\n-----END ${label}-----\n`;

export async function egressCa(masterKey: Buffer): Promise<EgressCa> {
  const subtle = crypto.webcrypto.subtle;
  const jwk = caJwk(masterKey);
  const pubJwk = { kty: jwk.kty, crv: jwk.crv, x: jwk.x, y: jwk.y };
  const caKeys = {
    privateKey: await subtle.importKey('jwk', jwk, ALG, true, ['sign']),
    publicKey: await subtle.importKey('jwk', pubJwk, ALG, true, ['verify']),
  } as CryptoKeyPair;
  // fixed name, serial and dates: every process makes the same certificate but for the signature, and
  // a run checks a leaf against the CA's name and key
  const ca = await x509.X509CertificateGenerator.createSelfSigned({
    serialNumber: crypto.createHash('sha256').update(jwk.x!).digest('hex').slice(0, 16),
    name: CA_NAME,
    notBefore: new Date('2026-01-01T00:00:00Z'),
    notAfter: new Date('2046-01-01T00:00:00Z'),
    signingAlgorithm: ALG,
    keys: caKeys,
    extensions: [
      new x509.BasicConstraintsExtension(true, 0, true),
      new x509.KeyUsagesExtension(
        x509.KeyUsageFlags.keyCertSign | x509.KeyUsageFlags.cRLSign,
        true,
      ),
      await x509.SubjectKeyIdentifierExtension.create(caKeys.publicKey),
    ],
  });
  const caKeyId = await x509.AuthorityKeyIdentifierExtension.create(caKeys.publicKey);

  // one key for every site this process signs for: only the certificate differs by host
  const leafKeys = (await subtle.generateKey(ALG, true, ['sign', 'verify'])) as CryptoKeyPair;
  const leafKeyPem = pemOf('PRIVATE KEY', await subtle.exportKey('pkcs8', leafKeys.privateKey));
  const leaves = new Map<string, Promise<{ cert: string; key: string; until: number }>>();

  async function sign(host: string) {
    const now = Date.now();
    const ip = net4or6(host);
    const cert = await x509.X509CertificateGenerator.create({
      serialNumber: crypto.randomBytes(8).toString('hex'),
      subject: ip ? 'CN=egress' : `CN=${host}`,
      issuer: ca.subject,
      notBefore: new Date(now - 3_600_000),
      notAfter: new Date(now + LEAF_DAYS * 86_400_000),
      signingAlgorithm: ALG,
      publicKey: leafKeys.publicKey,
      signingKey: caKeys.privateKey,
      extensions: [
        new x509.BasicConstraintsExtension(false, undefined, true),
        new x509.KeyUsagesExtension(x509.KeyUsageFlags.digitalSignature, true),
        new x509.ExtendedKeyUsageExtension([x509.ExtendedKeyUsage.serverAuth]),
        new x509.SubjectAlternativeNameExtension([
          ip ? { type: 'ip', value: host } : { type: 'dns', value: host },
        ]),
        caKeyId,
      ],
    });
    return {
      cert: cert.toString('pem'),
      key: leafKeyPem,
      until: now + (LEAF_DAYS - 1) * 86_400_000,
    };
  }

  return {
    certPem: ca.toString('pem'),
    async leafFor(host) {
      let got = leaves.get(host);
      if (got && (await got).until < Date.now()) got = undefined;
      if (!got) {
        if (leaves.size >= MAX_LEAVES) leaves.clear();
        got = sign(host);
        leaves.set(host, got);
        got.catch(() => leaves.delete(host));
      }
      const { cert, key } = await got;
      return { cert, key };
    },
  };
}

const net4or6 = (host: string) => /^[0-9.]+$/.test(host) || host.includes(':');
