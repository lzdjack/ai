// The enterprise admin `/admin` (docs/06 §10.1). The desktop asks for a handoff code with its Bearer
// token (`POST /v1/workspaces/:ws/admin-handoff`, in account-routes); the /admin page previews and
// trades it here for a same-origin `HttpOnly; SameSite=Lax; Path=/admin` cookie. Everything under
// /admin/api authenticates by that cookie only: a request carrying a Bearer token is refused, and
// every write must carry the CSRF token (header x-csrf-token). The /admin WebSocket ticket is in
// account-routes, next to the hub.
import {
  ADMIN_CSRF_HEADER,
  AdminHandoffRequest,
  type AdminHandoffPreview,
  type AdminSession,
} from '@cloudcraft/core-protocol';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { Db } from '../db/client.ts';
import type { AccountSettings } from '../service/account-service.ts';
import * as admin from '../service/admin-service.ts';
import type { AdminCtx } from '../service/admin-service.ts';
import { ApiFailure } from '../service/errors.ts';
import * as iam from '../service/iam-service.ts';
import * as org from '../service/org-service.ts';
import * as rbac from '../service/role-service.ts';

const COOKIE = 'cc_admin';
const SAFE = new Set(['GET', 'HEAD', 'OPTIONS']);

function cookieOf(req: FastifyRequest): string | null {
  const m = new RegExp(`(?:^|;\\s*)${COOKIE}=([A-Za-z0-9_-]+)`).exec(req.headers.cookie ?? '');
  return m ? m[1]! : null;
}

function setCookie(reply: FastifyReply, s: AccountSettings, value: string, maxAge: number) {
  const secure = s.publicUrl.startsWith('https:') ? '; Secure' : '';
  reply.header(
    'set-cookie',
    `${COOKIE}=${value}; Path=/admin; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${secure}`,
  );
}

/**
 * The /admin session of a request: cookie only (a Bearer token is refused, never mixed), and for
 * writes the CSRF token. Shared with the /admin WebSocket ticket in account-routes.
 */
export function adminAuth(db: Db, s: AccountSettings) {
  return async (req: FastifyRequest): Promise<AdminCtx> => {
    if (req.headers.authorization) throw new ApiFailure(400, 'admin.bearer_refused');
    const a = await admin.resolveSession(db, cookieOf(req));
    if (!SAFE.has(req.method)) admin.checkCsrf(s, a, req.headers[ADMIN_CSRF_HEADER] as string);
    return a;
  };
}

export function adminRoutes(app: FastifyInstance, db: Db, s: AccountSettings) {
  const auth = adminAuth(db, s);

  app.post(
    '/v1/auth/admin-handoff/preview',
    { schema: { body: AdminHandoffRequest } },
    async (req): Promise<AdminHandoffPreview> =>
      admin.previewHandoff(db, (req.body as AdminHandoffRequest).token),
  );
  app.post(
    '/v1/auth/admin-handoff/exchange',
    { schema: { body: AdminHandoffRequest } },
    async (req, reply): Promise<AdminSession> => {
      const r = await admin.exchangeHandoff(db, s, (req.body as AdminHandoffRequest).token);
      setCookie(reply, s, r.cookie, r.maxAge);
      return r.session;
    },
  );

  app.get('/admin/api/session', async (req) => admin.sessionView(db, s, await auth(req)));
  app.post('/admin/api/logout', async (req, reply) => {
    await admin.endSession(db, await auth(req));
    setCookie(reply, s, '', 0);
    return reply.code(204).send();
  });

  // 组织架构: read through the admin's own permissions, as the desktop settings page does
  const page = <T>(items: T[]) => ({ items, next_cursor: null, has_more: false });
  const read =
    <T>(fn: (userId: string, wsId: string) => Promise<T[]>) =>
    async (req: FastifyRequest) => {
      const a = await auth(req);
      await admin.asAdmin(db, a.userId, a.workspaceId, async () => {});
      return page(await fn(a.userId, a.workspaceId));
    };
  app.get(
    '/admin/api/org-units',
    read((u, w) => org.listOrgUnits(db, u, w)),
  );
  app.get(
    '/admin/api/members',
    read((u, w) => iam.listMembers(db, u, w)),
  );
  app.get(
    '/admin/api/roles',
    read((u, w) => rbac.listRoles(db, u, w)),
  );
}
