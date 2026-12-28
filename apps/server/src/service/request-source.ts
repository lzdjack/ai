// Which app a person's request came from, for the operation log (docs/06 §2.8). The services open their
// transactions far from the route, so the request's own context carries it instead of every call.
import { AsyncLocalStorage } from 'node:async_hooks';
import { ACCESS_KEY_PREFIX, CLIENT_HEADER } from '@cloudcraft/core-protocol';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { ClientSource, LoginClient, SpokenVia } from '../db/events.ts';
import { readAccessToken, type AuthSecrets } from './auth-crypto.ts';

const source = new AsyncLocalStorage<SpokenVia>();

/** Where the person making this request signed in; `sdk`: a program holding one of their access keys. */
export const spokenVia = (): SpokenVia => source.getStore() ?? 'pc';

/** The two apps only: for what a key can never reach. */
export const loginClient = (): LoginClient => (spokenVia() === 'mobile' ? 'mobile' : 'pc');

/** What a write a person made is recorded as coming from. */
export const uiSource = (): ClientSource =>
  (({ pc: 'pc_ui', mobile: 'mobile_ui', sdk: 'api' }) as const)[spokenVia()];

/**
 * 按登录身份认（docs/10 §2.5 规矩 5）：登录时客户端说一次自己是电脑还是手机，之后签在令牌里，请求再怎么说都不算。
 */
const clientOf = (s: AuthSecrets, req: FastifyRequest): SpokenVia => {
  const token = /^Bearer (.+)$/.exec(req.headers.authorization ?? '')?.[1];
  if (token?.startsWith(ACCESS_KEY_PREFIX)) return 'sdk';
  const signedIn = token ? readAccessToken(s, token) : null;
  return signedIn?.client ?? (req.headers[CLIENT_HEADER] === 'mobile' ? 'mobile' : 'pc');
};

export function trackSource(app: FastifyInstance, s: AuthSecrets): void {
  // after the body is read: reading it leaves the context of an earlier hook
  app.addHook('preHandler', (req, _reply, done) => {
    source.run(clientOf(s, req), done);
  });
}
