// The enterprise admin `/admin` (docs/06 §10.1). The desktop asks for a handoff code with its Bearer
// token (`POST /v1/workspaces/:ws/admin-handoff`, in account-routes); the /admin page previews and
// trades it here for a same-origin `HttpOnly; SameSite=Lax; Path=/admin` cookie. Everything under
// /admin/api authenticates by that cookie only: a request carrying a Bearer token is refused, and
// every write must carry the CSRF token (header x-csrf-token). The /admin WebSocket ticket is in
// account-routes, next to the hub.
import {
  ADMIN_CSRF_HEADER,
  AddDomainRequest,
  DomainJoinQuery,
  UpdateDomainJoinRequest,
  AuditExportRequest,
  AuditQuery,
  AuditTypesQuery,
  AdminHandoffRequest,
  PolicyRuleRequest,
  ScopedConfigRequest,
  UpdatePolicyRuleRequest,
  type AdminHandoffPreview,
  type AdminSession,
} from '@cloudcraft/core-protocol';
import { Type } from 'typebox';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { Db } from '../db/client.ts';
import type { AccountSettings } from '../service/account-service.ts';
import * as admin from '../service/admin-service.ts';
import * as audit from '../service/audit-service.ts';
import * as domainJoins from '../service/domain-join-service.ts';
import * as domains from '../service/domain-service.ts';
import type { AdminCtx } from '../service/admin-service.ts';
import { ApiFailure } from '../service/errors.ts';
import { localeOf } from '../service/i18n.ts';
import * as iam from '../service/iam-service.ts';
import * as org from '../service/org-service.ts';
import * as policy from '../service/policy-service.ts';
import * as rbac from '../service/role-service.ts';
import * as scoped from '../service/scoped-config-service.ts';

const COOKIE = 'cc_admin';
const Uuid = Type.String({ format: 'uuid' });
const IdParams = Type.Object({ id: Uuid });
const RevQuery = Type.Object({ rev: Type.Integer({ minimum: 0 }) });
const KeyParams = Type.Object({ key: Type.String({ maxLength: 80 }) });
const PolicyCheckQuery = Type.Object({ user_id: Uuid, project_id: Type.Optional(Uuid) });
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

  // 角色策略: allow and deny rules on one member, and what a member may do where
  app.get(
    '/admin/api/policies',
    read((u, w) => policy.listRules(db, u, w)),
  );
  app.get(
    '/admin/api/policy-permissions',
    read((u, w) => policy.listPermissions(db, u, w)),
  );
  app.get(
    '/admin/api/projects',
    read((u, w) => policy.listProjects(db, u, w)),
  );
  app.get('/admin/api/policy-check', { schema: { querystring: PolicyCheckQuery } }, async (req) => {
    const a = await auth(req);
    const q = req.query as { user_id: string; project_id?: string };
    return page(
      await policy.checkMember(db, a.userId, a.workspaceId, q.user_id, q.project_id ?? null),
    );
  });
  app.post('/admin/api/policies', { schema: { body: PolicyRuleRequest } }, async (req, reply) => {
    const a = await auth(req);
    const r = await policy.createRule(db, a.userId, a.workspaceId, req.body as PolicyRuleRequest);
    return reply.code(201).send(r);
  });
  app.put(
    '/admin/api/policies/:id',
    { schema: { params: IdParams, body: UpdatePolicyRuleRequest } },
    async (req) => {
      const a = await auth(req);
      const { id } = req.params as { id: string };
      return policy.updateRule(
        db,
        a.userId,
        a.workspaceId,
        id,
        req.body as UpdatePolicyRuleRequest,
      );
    },
  );
  app.delete(
    '/admin/api/policies/:id',
    { schema: { params: IdParams, querystring: RevQuery } },
    async (req, reply) => {
      const a = await auth(req);
      const { id } = req.params as { id: string };
      await policy.deleteRule(db, a.userId, a.workspaceId, id, (req.query as { rev: number }).rev);
      return reply.code(204).send();
    },
  );

  // 配置下发与锁定: non-secret settings the workspace hands down, and which projects may not change
  app.get(
    '/admin/api/configs',
    read((u, w) => scoped.listConfigs(db, u, w)),
  );
  app.get('/admin/api/configs/:key/projects', { schema: { params: KeyParams } }, async (req) => {
    const a = await auth(req);
    const { key } = req.params as { key: string };
    return page(await scoped.listConfigProjects(db, a.userId, a.workspaceId, key));
  });
  app.put(
    '/admin/api/configs/:key',
    { schema: { params: KeyParams, body: ScopedConfigRequest } },
    async (req) => {
      const a = await auth(req);
      const { key } = req.params as { key: string };
      return scoped.updateConfig(db, a.userId, a.workspaceId, key, req.body as ScopedConfigRequest);
    },
  );

  // 域名验证: claim a mail domain, prove it with a DNS TXT record
  app.get('/admin/api/domains', async (req) => {
    const a = await auth(req);
    return domains.listDomains(db, s, a.userId, a.workspaceId);
  });
  app.post('/admin/api/domains', { schema: { body: AddDomainRequest } }, async (req, reply) => {
    const a = await auth(req);
    const r = await domains.addDomain(db, a.userId, a.workspaceId, req.body as AddDomainRequest);
    return reply.code(201).send(r);
  });
  app.post('/admin/api/domains/:id/verify', { schema: { params: IdParams } }, async (req) => {
    const a = await auth(req);
    const { id } = req.params as { id: string };
    return domains.verifyDomain(db, s.dnsServers, a.userId, a.workspaceId, id);
  });
  app.delete(
    '/admin/api/domains/:id',
    { schema: { params: IdParams, querystring: RevQuery } },
    async (req, reply) => {
      const a = await auth(req);
      const { id } = req.params as { id: string };
      await domains.deleteDomain(
        db,
        a.userId,
        a.workspaceId,
        id,
        (req.query as { rev: number }).rev,
      );
      return reply.code(204).send();
    },
  );

  // 同域同事自动加入 (M3o): the settings of a verified domain, who joined, the requests waiting
  app.patch(
    '/admin/api/domains/:id',
    { schema: { params: IdParams, body: UpdateDomainJoinRequest } },
    async (req) => {
      const a = await auth(req);
      const { id } = req.params as { id: string };
      return domainJoins.updateDomainJoin(
        db,
        s,
        a.userId,
        a.workspaceId,
        id,
        req.body as UpdateDomainJoinRequest,
      );
    },
  );
  app.get(
    '/admin/api/domains/:id/joins',
    { schema: { params: IdParams, querystring: DomainJoinQuery } },
    async (req) => {
      const a = await auth(req);
      const { id } = req.params as { id: string };
      return domainJoins.listDomainJoins(
        db,
        s,
        a.userId,
        a.workspaceId,
        id,
        req.query as DomainJoinQuery,
      );
    },
  );
  app.post(
    '/admin/api/domains/:id/joins/approve-all',
    { schema: { params: IdParams } },
    async (req) => {
      const a = await auth(req);
      const { id } = req.params as { id: string };
      return domainJoins.approveAll(db, s, a.userId, a.workspaceId, id);
    },
  );
  for (const [verb, approve] of [
    ['approve', true],
    ['reject', false],
  ] as const)
    app.post(
      `/admin/api/domain-joins/:id/${verb}`,
      { schema: { params: IdParams } },
      async (req, reply) => {
        const a = await auth(req);
        const { id } = req.params as { id: string };
        await domainJoins.decideJoin(db, s, a.userId, a.workspaceId, id, approve);
        return reply.code(204).send();
      },
    );

  // 安全审计: the security_audit events by time and type; an export is recorded itself
  app.get('/admin/api/audit/types', { schema: { querystring: AuditTypesQuery } }, async (req) => {
    const a = await auth(req);
    const items = await audit.listAuditTypes(
      db,
      a.userId,
      a.workspaceId,
      req.query as AuditTypesQuery,
    );
    return page(items);
  });
  app.get('/admin/api/audit', { schema: { querystring: AuditQuery } }, async (req) => {
    const a = await auth(req);
    return audit.listAudit(db, s.auditExportMax, a.userId, a.workspaceId, req.query as AuditQuery);
  });
  app.post(
    '/admin/api/audit/export',
    { schema: { body: AuditExportRequest } },
    async (req, reply) => {
      const a = await auth(req);
      const f = await audit.exportAudit(
        db,
        s.auditExportMax,
        a.userId,
        a.workspaceId,
        req.body as AuditExportRequest,
        localeOf(req.headers['accept-language']),
      );
      return reply
        .header('content-type', f.contentType)
        .header('content-disposition', `attachment; filename="${f.filename}"`)
        .header('cache-control', 'no-store')
        .header('x-audit-count', String(f.count))
        .send(f.body);
    },
  );
}
