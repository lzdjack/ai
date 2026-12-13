// 模拟身份提供方（M3p 单点登录，07 §5）：公司的登录服务，OIDC 和 SAML 各一个。服务端只是把发行方地址 /
// 元数据地址填成这里，发现、跳转、换令牌、验签的代码和连真实的一样。
//   OIDC  发行方 <模拟服务>/sso/oidc：发现文档、登录页、令牌（校验 PKCE 和客户端密钥）、公钥（RS256）。
//         客户端固定一个：SIM_OIDC_CLIENT（密钥 SIM_OIDC_SECRET）。
//   SAML  元数据 <模拟服务>/sso/saml/metadata：登录页收 HTTP-Redirect 的 AuthnRequest，回一个签了名的
//         断言（NameID 是邮箱，另带 email 属性），自动 POST 到请求里的 ACS，RelayState 原样带回。
// 登录页随便填一个邮箱就算登录（可勾掉「邮箱已验证」），点「拒绝」回 access_denied / AuthnFailed。
// 测试不用解析页面：把登录页地址的查询参数原样 POST 回登录页，再加 email、decision 即可。
// 签名密钥第一次用到时生成并存进状态文件，重启后元数据不变；自签证书是自己拼的 X.509（只给 SAML 用）。
// 依据：OpenID Connect Core 1.0 §3.1、Discovery 1.0 §4；RFC 7636（PKCE）；SAML 2.0 Bindings §3.4（Redirect）、
// §3.5（POST）、Core §2–3。没做的：刷新令牌、userinfo、注销、加密断言、带签名的 AuthnRequest 校验。
import crypto from 'node:crypto';
import zlib from 'node:zlib';
import { DOMParser } from '@xmldom/xmldom';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { SignedXml } from 'xml-crypto';
import type { StateStore } from '../state.ts';

export const SIM_OIDC_CLIENT = 'cloudcraft';
export const SIM_OIDC_SECRET = 'sim-oidc-secret';

export interface SsoState {
  /** PKCS#8 PEM，签 id_token 和 SAML 断言 */
  key: string;
  /** 自签证书（DER 的 base64），SAML 元数据里给出 */
  cert: string;
}

interface Code {
  clientId: string;
  redirectUri: string;
  challenge: string | null;
  nonce: string | null;
  email: string;
  name: string;
  verified: boolean;
  expires: number;
}

const NS_SAMLP = 'urn:oasis:names:tc:SAML:2.0:protocol';
const NS_SAML = 'urn:oasis:names:tc:SAML:2.0:assertion';
const NS_MD = 'urn:oasis:names:tc:SAML:2.0:metadata';
const REDIRECT = 'urn:oasis:names:tc:SAML:2.0:bindings:HTTP-Redirect';

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const b64u = (b: Buffer | string) => Buffer.from(b).toString('base64url');
const subOf = (email: string) =>
  `sim-${crypto.createHash('sha256').update(email).digest('hex').slice(0, 16)}`;
const baseOf = (req: FastifyRequest) => `${req.protocol}://${req.headers.host}`;

// ── 自签证书：一张最小的 X.509 v3（RFC 5280 §4.1），够 SAML 的验签方读公钥 ──

function der(tag: number, body: Buffer): Buffer {
  const n = body.length;
  const len =
    n < 0x80
      ? Buffer.from([n])
      : n < 0x100
        ? Buffer.from([0x81, n])
        : Buffer.from([0x82, n >> 8, n & 0xff]);
  return Buffer.concat([Buffer.from([tag]), len, body]);
}
const seq = (...xs: Buffer[]) => der(0x30, Buffer.concat(xs));
/**
 * DER 的非负整数：最高位是 1 要补一个 0（不然是负数），多余的前导 0 要去掉。X.690 §8.3.2 只认最短的
 * 写法，多一个 0 整张证书就读不出来。
 */
const uint = (b: Buffer) => {
  let i = 0;
  while (i < b.length - 1 && b[i] === 0) i++;
  const min = b.subarray(i);
  return der(0x02, min[0]! & 0x80 ? Buffer.concat([Buffer.from([0]), min]) : min);
};
const oid = (s: string) => {
  const [a, b, ...rest] = s.split('.').map(Number);
  const out = [a! * 40 + b!];
  for (const v of rest) {
    const bytes = [v & 0x7f];
    for (let x = v >> 7; x > 0; x >>= 7) bytes.unshift((x & 0x7f) | 0x80);
    out.push(...bytes);
  }
  return der(0x06, Buffer.from(out));
};
const utc = (d: Date) =>
  der(0x17, Buffer.from(d.toISOString().replace(/[-:T]/g, '').slice(2, 14) + 'Z'));
const name = (cn: string) => seq(der(0x31, seq(oid('2.5.4.3'), der(0x0c, Buffer.from(cn)))));

export function selfSigned(
  key: crypto.KeyObject,
  pub: crypto.KeyObject,
  serial: Buffer = crypto.randomBytes(8),
): Buffer {
  const alg = seq(oid('1.2.840.113549.1.1.11'), Buffer.from([0x05, 0x00]));
  const now = new Date();
  const tbs = seq(
    der(0xa0, der(0x02, Buffer.from([2]))),
    uint(serial),
    alg,
    name('模拟身份提供方'),
    seq(
      utc(new Date(now.getTime() - 86_400_000)),
      utc(new Date(now.getTime() + 20 * 365 * 86_400_000)),
    ),
    name('模拟身份提供方'),
    pub.export({ type: 'spki', format: 'der' }),
  );
  const sig = crypto.sign('sha256', tbs, key);
  return seq(tbs, alg, der(0x03, Buffer.concat([Buffer.from([0]), sig])));
}

// ── 页面 ──

const STYLE = `body{font:14px system-ui;display:grid;place-items:center;min-height:100vh;margin:0;background:#eef1f6}
form{background:#fff;padding:28px;border-radius:12px;width:320px;display:grid;gap:12px}
input[type=email],input[type=text]{height:36px;padding:0 10px;font:inherit}
.row{display:flex;gap:8px}.row button{flex:1;height:36px;font:inherit}.tip{color:#666;font-size:12px}`;

function loginPage(title: string, action: string, hidden: Record<string, string>, hint: string) {
  const fields = Object.entries(hidden)
    .map(([k, v]) => `<input type="hidden" name="${esc(k)}" value="${esc(v)}">`)
    .join('');
  return `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><title>${esc(title)}</title>
<style>${STYLE}</style></head><body><form method="post" action="${esc(action)}">
<b>${esc(title)}</b><div class="tip">模拟的公司登录页：填一个邮箱就算登录</div>
<input type="email" name="email" value="${esc(hint)}" placeholder="工作邮箱" required autofocus>
<input type="text" name="name" placeholder="姓名（可不填）">
<label><input type="checkbox" name="verified" value="1" checked> 邮箱已验证</label>
${fields}<div class="row"><button name="decision" value="allow">登录</button>
<button name="decision" value="deny" formnovalidate>拒绝</button></div></form></body></html>`;
}

const autoPost = (acs: string, fields: Record<string, string>) =>
  `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><title>正在回到云匠</title></head>
<body onload="document.forms[0].submit()"><form method="post" action="${esc(acs)}">${Object.entries(
    fields,
  )
    .map(([k, v]) => `<input type="hidden" name="${esc(k)}" value="${esc(v)}">`)
    .join('')}<noscript><button>继续</button></noscript></form></body></html>`;

export class SsoSim {
  private codes = new Map<string, Code>();
  private keys: { key: crypto.KeyObject; pub: crypto.KeyObject; kid: string; cert: string } | null =
    null;

  constructor(private readonly store: StateStore) {}

  private signing() {
    if (this.keys) return this.keys;
    let st = this.store.data.sso;
    if (!st) {
      const { privateKey, publicKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
      st = {
        key: privateKey.export({ type: 'pkcs8', format: 'pem' }) as string,
        cert: selfSigned(privateKey, publicKey).toString('base64'),
      };
      this.store.data.sso = st;
      this.store.save();
    }
    const key = crypto.createPrivateKey(st.key);
    const pub = crypto.createPublicKey(key);
    const kid = crypto
      .createHash('sha256')
      .update(pub.export({ type: 'spki', format: 'der' }))
      .digest('base64url')
      .slice(0, 16);
    this.keys = { key, pub, kid, cert: st.cert };
    return this.keys;
  }

  register(app: FastifyInstance) {
    this.oidc(app);
    this.saml(app);
  }

  // ── OIDC ──

  private oidc(app: FastifyInstance) {
    const issuer = (req: FastifyRequest) => `${baseOf(req)}/sso/oidc`;
    app.get('/sso/oidc/.well-known/openid-configuration', async (req) => {
      const iss = issuer(req);
      return {
        issuer: iss,
        authorization_endpoint: `${iss}/authorize`,
        token_endpoint: `${iss}/token`,
        jwks_uri: `${iss}/jwks`,
        response_types_supported: ['code'],
        subject_types_supported: ['public'],
        id_token_signing_alg_values_supported: ['RS256'],
        scopes_supported: ['openid', 'email', 'profile'],
        token_endpoint_auth_methods_supported: ['client_secret_post', 'client_secret_basic'],
        code_challenge_methods_supported: ['S256'],
        claims_supported: ['sub', 'email', 'email_verified', 'name'],
      };
    });
    app.get('/sso/oidc/jwks', async () => {
      const k = this.signing();
      return {
        keys: [{ ...k.pub.export({ format: 'jwk' }), kid: k.kid, use: 'sig', alg: 'RS256' }],
      };
    });

    app.get('/sso/oidc/authorize', async (req, reply) => {
      const q = req.query as Record<string, string>;
      if (q.client_id !== SIM_OIDC_CLIENT || !q.redirect_uri || q.response_type !== 'code')
        return reply.code(400).type('text/plain; charset=utf-8').send('客户端或回调地址不对');
      return reply
        .type('text/html; charset=utf-8')
        .send(loginPage('公司登录（OIDC）', '/sso/oidc/authorize', q, q.login_hint ?? ''));
    });
    app.post('/sso/oidc/authorize', async (req, reply) => {
      const b = (req.body ?? {}) as Record<string, string>;
      if (b.client_id !== SIM_OIDC_CLIENT || !b.redirect_uri)
        return reply.code(400).send({ error: 'invalid_request' });
      const back = new URL(b.redirect_uri);
      if (b.state) back.searchParams.set('state', b.state);
      if (b.decision !== 'allow' || !b.email) {
        back.searchParams.set('error', 'access_denied');
        return reply.redirect(back.toString(), 302);
      }
      const code = crypto.randomBytes(24).toString('base64url');
      this.codes.set(code, {
        clientId: b.client_id,
        redirectUri: b.redirect_uri,
        challenge: b.code_challenge_method === 'S256' ? (b.code_challenge ?? null) : null,
        nonce: b.nonce ?? null,
        email: b.email.trim(),
        name: b.name?.trim() || b.email.split('@')[0]!,
        verified: b.verified === '1',
        expires: Date.now() + 120_000,
      });
      back.searchParams.set('code', code);
      return reply.redirect(back.toString(), 302);
    });

    app.post('/sso/oidc/token', async (req, reply) => {
      const b = (req.body ?? {}) as Record<string, string>;
      const bad = (error: string, status = 400) => reply.code(status).send({ error });
      let id = b.client_id;
      let secret = b.client_secret;
      const basic = /^Basic (.+)$/i.exec(req.headers.authorization ?? '');
      if (basic) {
        const [u, p] = Buffer.from(basic[1]!, 'base64').toString().split(':');
        id = decodeURIComponent(u ?? '');
        secret = decodeURIComponent(p ?? '');
      }
      if (id !== SIM_OIDC_CLIENT || secret !== SIM_OIDC_SECRET) return bad('invalid_client', 401);
      if (b.grant_type !== 'authorization_code') return bad('unsupported_grant_type');
      const c = this.codes.get(b.code ?? '');
      this.codes.delete(b.code ?? '');
      if (!c || c.expires < Date.now() || c.clientId !== id || c.redirectUri !== b.redirect_uri)
        return bad('invalid_grant');
      if (c.challenge) {
        const got = b64u(
          crypto
            .createHash('sha256')
            .update(b.code_verifier ?? '')
            .digest(),
        );
        if (got !== c.challenge) return bad('invalid_grant');
      }
      const k = this.signing();
      const now = Math.floor(Date.now() / 1000);
      const claims = {
        iss: issuer(req),
        sub: subOf(c.email.toLowerCase()),
        aud: id,
        iat: now,
        exp: now + 300,
        ...(c.nonce ? { nonce: c.nonce } : {}),
        email: c.email,
        email_verified: c.verified,
        name: c.name,
      };
      const head = b64u(JSON.stringify({ alg: 'RS256', typ: 'JWT', kid: k.kid }));
      const body = b64u(JSON.stringify(claims));
      const sig = b64u(crypto.sign('sha256', Buffer.from(`${head}.${body}`), k.key));
      return {
        access_token: crypto.randomBytes(24).toString('base64url'),
        token_type: 'Bearer',
        expires_in: 300,
        id_token: `${head}.${body}.${sig}`,
      };
    });
  }

  // ── SAML ──

  private saml(app: FastifyInstance) {
    const entity = (req: FastifyRequest) => `${baseOf(req)}/sso/saml`;
    app.get('/sso/saml/metadata', async (req, reply) => {
      const k = this.signing();
      return reply.type('application/samlmetadata+xml; charset=utf-8').send(
        `<?xml version="1.0"?>
<md:EntityDescriptor xmlns:md="${NS_MD}" entityID="${esc(entity(req))}">
  <md:IDPSSODescriptor protocolSupportEnumeration="${NS_SAMLP}" WantAuthnRequestsSigned="false">
    <md:KeyDescriptor use="signing"><ds:KeyInfo xmlns:ds="http://www.w3.org/2000/09/xmldsig#"><ds:X509Data><ds:X509Certificate>${k.cert}</ds:X509Certificate></ds:X509Data></ds:KeyInfo></md:KeyDescriptor>
    <md:NameIDFormat>urn:oasis:names:tc:SAML:1.1:nameid-format:emailAddress</md:NameIDFormat>
    <md:SingleSignOnService Binding="${REDIRECT}" Location="${esc(entity(req))}/login"/>
  </md:IDPSSODescriptor>
</md:EntityDescriptor>`,
      );
    });

    const request = (raw: string) => {
      try {
        const xml = zlib.inflateRawSync(Buffer.from(raw, 'base64')).toString('utf8');
        const doc = new DOMParser().parseFromString(xml, 'text/xml');
        const r = doc.getElementsByTagNameNS(NS_SAMLP, 'AuthnRequest')[0];
        const iss = r?.getElementsByTagNameNS(NS_SAML, 'Issuer')[0]?.textContent ?? '';
        const id = r?.getAttribute('ID') ?? '';
        const acs = r?.getAttribute('AssertionConsumerServiceURL') ?? '';
        return id && /^https?:\/\//.test(acs) ? { id, acs, sp: iss.trim() } : null;
      } catch {
        return null;
      }
    };

    app.get('/sso/saml/login', async (req, reply) => {
      const q = req.query as Record<string, string>;
      if (!request(q.SAMLRequest ?? ''))
        return reply.code(400).type('text/plain; charset=utf-8').send('登录请求读不出来');
      const hidden: Record<string, string> = { SAMLRequest: q.SAMLRequest! };
      if (q.RelayState) hidden.RelayState = q.RelayState;
      return reply
        .type('text/html; charset=utf-8')
        .send(loginPage('公司登录（SAML）', '/sso/saml/login', hidden, ''));
    });
    app.post('/sso/saml/login', async (req, reply: FastifyReply) => {
      const b = (req.body ?? {}) as Record<string, string>;
      const r = request(b.SAMLRequest ?? '');
      if (!r) return reply.code(400).type('text/plain; charset=utf-8').send('登录请求读不出来');
      const ok = b.decision === 'allow' && !!b.email;
      const xml = this.response(entity(req), r, ok ? b.email!.trim() : null, b.name?.trim() || '');
      const fields: Record<string, string> = { SAMLResponse: Buffer.from(xml).toString('base64') };
      if (b.RelayState) fields.RelayState = b.RelayState;
      return reply.type('text/html; charset=utf-8').send(autoPost(r.acs, fields));
    });
  }

  /** 一个 SAML Response；email 为空是拒绝（AuthnFailed，不带断言）。断言签名，Response 不签。 */
  private response(
    idp: string,
    r: { id: string; acs: string; sp: string },
    email: string | null,
    display: string,
  ): string {
    const now = new Date();
    const at = (ms: number) => new Date(now.getTime() + ms).toISOString();
    const rid = `_${crypto.randomBytes(16).toString('hex')}`;
    const aid = `_${crypto.randomBytes(16).toString('hex')}`;
    const status = email
      ? `<samlp:Status><samlp:StatusCode Value="urn:oasis:names:tc:SAML:2.0:status:Success"/></samlp:Status>`
      : `<samlp:Status><samlp:StatusCode Value="urn:oasis:names:tc:SAML:2.0:status:Responder"><samlp:StatusCode Value="urn:oasis:names:tc:SAML:2.0:status:AuthnFailed"/></samlp:StatusCode></samlp:Status>`;
    const assertion = email
      ? `<saml:Assertion ID="${aid}" Version="2.0" IssueInstant="${at(0)}"><saml:Issuer>${esc(idp)}</saml:Issuer><saml:Subject><saml:NameID Format="urn:oasis:names:tc:SAML:1.1:nameid-format:emailAddress">${esc(email)}</saml:NameID><saml:SubjectConfirmation Method="urn:oasis:names:tc:SAML:2.0:cm:bearer"><saml:SubjectConfirmationData InResponseTo="${esc(r.id)}" NotOnOrAfter="${at(300_000)}" Recipient="${esc(r.acs)}"/></saml:SubjectConfirmation></saml:Subject><saml:Conditions NotBefore="${at(-60_000)}" NotOnOrAfter="${at(300_000)}"><saml:AudienceRestriction><saml:Audience>${esc(r.sp)}</saml:Audience></saml:AudienceRestriction></saml:Conditions><saml:AuthnStatement AuthnInstant="${at(0)}" SessionIndex="${aid}"><saml:AuthnContext><saml:AuthnContextClassRef>urn:oasis:names:tc:SAML:2.0:ac:classes:PasswordProtectedTransport</saml:AuthnContextClassRef></saml:AuthnContext></saml:AuthnStatement><saml:AttributeStatement><saml:Attribute Name="email"><saml:AttributeValue>${esc(email)}</saml:AttributeValue></saml:Attribute>${
          display
            ? `<saml:Attribute Name="displayName"><saml:AttributeValue>${esc(display)}</saml:AttributeValue></saml:Attribute>`
            : ''
        }</saml:AttributeStatement></saml:Assertion>`
      : '';
    const xml = `<samlp:Response xmlns:samlp="${NS_SAMLP}" xmlns:saml="${NS_SAML}" ID="${rid}" Version="2.0" IssueInstant="${at(0)}" Destination="${esc(r.acs)}" InResponseTo="${esc(r.id)}"><saml:Issuer>${esc(idp)}</saml:Issuer>${status}${assertion}</samlp:Response>`;
    if (!email) return xml;
    const k = this.signing();
    const sx = new SignedXml({
      privateKey: k.key.export({ type: 'pkcs8', format: 'pem' }) as string,
      publicCert: `-----BEGIN CERTIFICATE-----\n${k.cert}\n-----END CERTIFICATE-----`,
      signatureAlgorithm: 'http://www.w3.org/2001/04/xmldsig-more#rsa-sha256',
      canonicalizationAlgorithm: 'http://www.w3.org/2001/10/xml-exc-c14n#',
    });
    sx.addReference({
      xpath: "//*[local-name(.)='Assertion']",
      transforms: [
        'http://www.w3.org/2000/09/xmldsig#enveloped-signature',
        'http://www.w3.org/2001/10/xml-exc-c14n#',
      ],
      digestAlgorithm: 'http://www.w3.org/2001/04/xmlenc#sha256',
    });
    sx.computeSignature(xml, {
      location: {
        reference: "//*[local-name(.)='Assertion']/*[local-name(.)='Issuer']",
        action: 'after',
      },
    });
    return sx.getSignedXml();
  }
}
