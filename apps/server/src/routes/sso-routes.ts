// 单点登录 (docs/06 §10.1, M3p): the client starts a sign-in and trades the code it gets back; the
// identity provider comes back to /sso/<slug>/callback (OIDC) or /sso/<slug>/acs (SAML), and the
// browser is shown the outcome (design PC-登录-单点登录 3): signed in, with 「打开云匠」 carrying the
// one-time code to `cloudcraft://sso`, or why it did not finish. The phone's sign-in session waits for
// that scheme, so for the phone the outcome is a redirect to it; the workbench opened in a browser
// gets it back on its own page in the same tab. /sso/<slug>/metadata is this
// deployment's SAML metadata, for the identity provider to read.
import crypto from 'node:crypto';
import querystring from 'node:querystring';
import {
  AddSsoProviderRequest,
  SsoConnection,
  SSO_WEB_CODE,
  SSO_WEB_ERROR,
  SsoExchangeRequest,
  SsoSignIn,
  SsoStart,
  SsoStartRequest,
  UpdateSsoProviderRequest,
} from '@cloudcraft/core-protocol';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { Type } from 'typebox';
import type { Db } from '../db/client.ts';
import { localeOf, tr, type Locale } from '../service/i18n.ts';
import * as sso from '../service/sso-service.ts';
import { adminAuth } from './admin-routes.ts';
import type { SsoOutcome, SsoSettings } from '../service/sso-service.ts';

const SlugParams = Type.Object({ slug: Type.String({ pattern: '^[a-z0-9]{4,32}$' }) });
const ACS_BODY_LIMIT = 1_000_000;
const Uuid = Type.String({ format: 'uuid' });
const IdParams = Type.Object({ id: Uuid });
const RevQuery = Type.Object({ rev: Type.Integer({ minimum: 0 }) });

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

/** why it did not finish, and the address the identity provider answered with when the reason names it */
const failedQuery = (o: Extract<SsoOutcome, { kind: 'failed' }>) =>
  `error=${encodeURIComponent(o.error)}${o.email ? `&email=${encodeURIComponent(o.email)}` : ''}`;

function linkOf(o: SsoOutcome) {
  return o.kind === 'login'
    ? `cloudcraft://sso?code=${encodeURIComponent(o.code)}`
    : o.kind === 'failed'
      ? `cloudcraft://sso?${failedQuery(o)}`
      : null;
}

/** the page the browser shows when the company's sign-in comes back */
function page(o: SsoOutcome, l: Locale, nonce: string) {
  const t = (k: string, v?: Record<string, string>) => esc(tr(k, v, l));
  const ok = o.kind !== 'failed';
  const title =
    o.kind === 'login'
      ? t('sso.page.done')
      : o.kind === 'test'
        ? t('sso.page.test_done')
        : t('sso.page.failed');
  const body =
    o.kind === 'login'
      ? t('sso.page.done_note')
      : o.kind === 'test'
        ? t('sso.page.test_note', { email: o.email })
        : esc(tr(`error.${o.error}`, o.email ? { email: o.email } : {}, l));
  const link =
    o.kind === 'test' || (o.kind === 'failed' && (o.test || !o.client)) ? null : linkOf(o);
  const button = link
    ? `<a class="btn" href="${esc(link)}">${o.kind === 'login' ? t('sso.page.open') : t('sso.page.back')}</a>
       <div class="hint">${o.kind === 'login' ? t('sso.page.open_hint') : t('sso.page.back_hint')}</div>`
    : '';
  // a successful sign-in opens the client by itself; the button is for when the browser asks first
  const auto =
    o.kind === 'login' && link
      ? `<script nonce="${nonce}">location.href=${JSON.stringify(link)}</script>`
      : '';
  return `<!doctype html><html lang="${l}"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1"><title>${t('app.name')}</title>
<style nonce="${nonce}">
:root{color-scheme:light dark;--bg:#F5F6FA;--card:#fff;--t1:#1D1D1F;--t2:#6E6E73;--pri:#0066CC;--ok:#1E8E3E;--bad:#C5221F}
@media (prefers-color-scheme:dark){:root{--bg:#121318;--card:#1C1D24;--t1:#F2F3F7;--t2:#A0A3AD;--pri:#3B8EF0;--ok:#4CC46A;--bad:#F2726B}}
body{margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;background:var(--bg);
  font:14px/1.6 -apple-system,BlinkMacSystemFont,"PingFang SC","Microsoft YaHei",sans-serif;color:var(--t1)}
.card{width:min(380px,calc(100vw - 48px));padding:40px 28px 32px;border-radius:22px;background:var(--card);
  box-shadow:0 18px 50px rgba(0,0,0,.08);text-align:center}
.ic{width:64px;height:64px;margin:0 auto 18px;border-radius:20px;display:flex;align-items:center;justify-content:center;
  background:color-mix(in srgb,${ok ? 'var(--ok)' : 'var(--bad)'} 14%,transparent);color:${ok ? 'var(--ok)' : 'var(--bad)'}}
h1{margin:0;font-size:20px;font-weight:700}
p{margin:8px 0 0;color:var(--t2)}
.btn{display:inline-flex;align-items:center;height:40px;margin-top:24px;padding:0 28px;border-radius:12px;
  background:var(--pri);color:#fff;font-weight:600;text-decoration:none}
.hint{margin-top:12px;font-size:12px;color:var(--t2)}
</style></head><body><main class="card">
<div class="ic"><svg width="30" height="30" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round">${
    ok
      ? '<path d="M5 12.5l4.5 4.5L19 7.5"/>'
      : '<path d="M12 8v5M12 16.5v.01M10.3 3.9L2.6 17.5a2 2 0 001.7 3h15.4a2 2 0 001.7-3L13.7 3.9a2 2 0 00-3.4 0z"/>'
  }</svg></div>
<h1>${title}</h1><p>${body}</p>${button}</main>${auto}</body></html>`;
}

/** the workbench page in a browser gets it back in the same tab, after `#` so no server logs it */
function webLinkOf(o: SsoOutcome, publicUrl: string) {
  const page = `${publicUrl.replace(/\/+$/, '')}/`;
  return o.kind === 'login'
    ? `${page}#${SSO_WEB_CODE}=${encodeURIComponent(o.code)}`
    : o.kind === 'failed'
      ? `${page}#${SSO_WEB_ERROR}=${failedQuery(o).slice('error='.length)}`
      : null;
}

function show(req: FastifyRequest, reply: FastifyReply, ss: SsoSettings, o: SsoOutcome) {
  reply.header('cache-control', 'no-store');
  reply.header('referrer-policy', 'no-referrer');
  const client = o.kind === 'login' ? o.client : o.kind === 'failed' ? o.client : null;
  const ownTest = o.kind === 'failed' && o.test;
  // the phone's sign-in session ends at the client's scheme, the code (or error) with it
  const link = linkOf(o);
  if (client === 'mobile' && link && !ownTest) return reply.redirect(link, 302);
  const web = webLinkOf(o, ss.accounts.publicUrl);
  if (client === 'web' && web && !ownTest) return reply.redirect(web, 302);
  const nonce = crypto.randomBytes(16).toString('base64');
  reply.header(
    'content-security-policy',
    `default-src 'none'; style-src 'nonce-${nonce}'; script-src 'nonce-${nonce}'; img-src data:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`,
  );
  return reply
    .type('text/html; charset=utf-8')
    .send(page(o, localeOf(req.headers['accept-language']), nonce));
}

export function ssoRoutes(app: FastifyInstance, db: Db, ss: SsoSettings) {
  app.post(
    '/v1/auth/sso/start',
    { schema: { body: SsoStartRequest, response: { 200: SsoStart } } },
    async (req) => sso.startSso(db, ss, req.body as SsoStartRequest, req.ip),
  );
  app.post(
    '/v1/auth/sso/exchange',
    { schema: { body: SsoExchangeRequest, response: { 200: SsoSignIn } } },
    async (req) => sso.exchangeSso(db, ss, req.body as SsoExchangeRequest, req.ip),
  );

  app.get(
    '/sso/:slug/callback',
    { schema: { params: SlugParams, hide: true } },
    async (req, reply) => {
      const { slug } = req.params as { slug: string };
      const q = req.url.includes('?') ? req.url.slice(req.url.indexOf('?') + 1) : '';
      return show(req, reply, ss, await sso.finishOidc(db, ss, slug, q));
    },
  );

  // SAML answers come as a form post from the identity provider's page
  app.register(async (f) => {
    f.addContentTypeParser(
      'application/x-www-form-urlencoded',
      { parseAs: 'string', bodyLimit: ACS_BODY_LIMIT },
      (_req, body, done) => done(null, querystring.parse(body as string)),
    );
    f.post('/sso/:slug/acs', { schema: { params: SlugParams, hide: true } }, async (req, reply) => {
      const { slug } = req.params as { slug: string };
      const b = (req.body ?? {}) as Record<string, unknown>;
      const str = (v: unknown) => (typeof v === 'string' ? v : '');
      return show(
        req,
        reply,
        ss,
        await sso.finishSaml(db, ss, slug, {
          SAMLResponse: str(b.SAMLResponse),
          RelayState: str(b.RelayState),
        }),
      );
    });
  });

  app.get(
    '/sso/:slug/metadata',
    { schema: { params: SlugParams, hide: true } },
    async (req, reply) => {
      const { slug } = req.params as { slug: string };
      return reply
        .type('application/samlmetadata+xml; charset=utf-8')
        .header('content-disposition', `attachment; filename="cloudcraft-${slug}.xml"`)
        .send(await sso.spMetadata(db, ss.accounts, slug));
    },
  );

  // 管理后台 · 单点登录: an organization workspace's providers, one per verified domain
  const auth = adminAuth(db, ss.accounts);
  app.get('/admin/api/sso', async (req) => {
    const a = await auth(req);
    return sso.listProviders(db, ss.accounts, a.userId, a.workspaceId);
  });
  app.post('/admin/api/sso', { schema: { body: AddSsoProviderRequest } }, async (req, reply) => {
    const a = await auth(req);
    const r = await sso.addProvider(
      db,
      ss.accounts,
      a.userId,
      a.workspaceId,
      req.body as AddSsoProviderRequest,
    );
    return reply.code(201).send(r);
  });
  app.patch(
    '/admin/api/sso/:id',
    { schema: { params: IdParams, body: UpdateSsoProviderRequest } },
    async (req) => {
      const a = await auth(req);
      const { id } = req.params as { id: string };
      return sso.updateProvider(
        db,
        ss,
        a.userId,
        a.workspaceId,
        id,
        req.body as UpdateSsoProviderRequest,
      );
    },
  );
  app.delete(
    '/admin/api/sso/:id',
    { schema: { params: IdParams, querystring: RevQuery } },
    async (req, reply) => {
      const a = await auth(req);
      const { id } = req.params as { id: string };
      await sso.deleteProvider(db, a.userId, a.workspaceId, id, (req.query as { rev: number }).rev);
      return reply.code(204).send();
    },
  );
  app.post(
    '/admin/api/sso/:id/test',
    { schema: { params: IdParams, body: SsoConnection } },
    async (req) => {
      const a = await auth(req);
      const { id } = req.params as { id: string };
      return sso.startTest(db, ss, a.userId, a.workspaceId, id, req.body as SsoConnection);
    },
  );
  app.get('/admin/api/sso/tests/:id', { schema: { params: IdParams } }, async (req) => {
    const a = await auth(req);
    return sso.testResult(db, a.userId, a.workspaceId, (req.params as { id: string }).id);
  });
}
