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
  AddGroupAdminRequest,
  GroupInviteRequest,
  GroupNameRequest,
  GroupSummaryQuery,
  RenameGroupRequest,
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
import * as groups from '../service/group-service.ts';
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
 * writes the CSRF token. Shared with the /admin WebSocket ticket in account-routes. A 集团管理后台
 * session (M3q) reaches the group's pages only, a workspace one never them.
 */
export function adminAuth(
  db: Db,
  s: AccountSettings,
  kind: 'workspace' | 'group' | 'any' = 'workspace',
) {
  return async (req: FastifyRequest): Promise<AdminCtx> => {
    if (req.headers.authorization) throw new ApiFailure(400, 'admin.bearer_refused');
    const a = await admin.resolveSession(db, cookieOf(req));
    if (!SAFE.has(req.method)) admin.checkCsrf(s, a, req.headers[ADMIN_CSRF_HEADER] as string);
    if (kind === 'workspace' && a.organizationId) throw new ApiFailure(403, 'admin.forbidden');
    if (kind === 'group' && !a.organizationId) throw new ApiFailure(403, 'group.forbidden');
    return a;
  };
}

export function adminRoutes(app: FastifyInstance, db: Db, s: AccountSettings) {
  const auth = adminAuth(db, s);
  const anyAuth = adminAuth(db, s, 'any');
  const groupAuth = adminAuth(db, s, 'group');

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
      const b = req.body as AdminHandoffRequest;
      const r = await admin.exchangeHandoff(db, s, b.token, b.accept === true);
      setCookie(reply, s, r.cookie, r.maxAge);
      return r.session;
    },
  );

  // 暂不接受 a 集团管理员 invitation from its confirmation page (M3q)
  app.post(
    '/v1/auth/admin-handoff/decline',
    { schema: { body: AdminHandoffRequest } },
    async (req, reply) => {
      await admin.declineGroupHandoff(db, (req.body as AdminHandoffRequest).token);
      return reply.code(204).send();
    },
  );

  app.get('/admin/api/session', async (req) => admin.sessionView(db, s, await anyAuth(req)));
  app.post('/admin/api/logout', async (req, reply) => {
    await admin.endSession(db, await anyAuth(req));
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

  // 集团管理后台 (M3q, 06 §10.1): the group's numbers, invitations and admins
  app.get('/admin/api/group/summary', { schema: { querystring: GroupSummaryQuery } }, async (req) =>
    groups.summary(db, s, await groupAuth(req), (req.query as GroupSummaryQuery).period ?? '30d'),
  );
  app.patch('/admin/api/group', { schema: { body: RenameGroupRequest } }, async (req, reply) => {
    await groups.rename(db, await groupAuth(req), req.body as RenameGroupRequest);
    return reply.code(204).send();
  });
  app.post(
    '/admin/api/group/invites',
    { schema: { body: GroupInviteRequest } },
    async (req, reply) =>
      reply
        .code(201)
        .send(await groups.invite(db, s, await groupAuth(req), req.body as GroupInviteRequest)),
  );
  app.post(
    '/admin/api/group/invites/:id/resend',
    { schema: { params: IdParams } },
    async (req, reply) => {
      await groups.resendInvite(db, s, await groupAuth(req), (req.params as { id: string }).id);
      return reply.code(204).send();
    },
  );
  app.delete(
    '/admin/api/group/invites/:id',
    { schema: { params: IdParams } },
    async (req, reply) => {
      await groups.withdrawInvite(db, await groupAuth(req), (req.params as { id: string }).id);
      return reply.code(204).send();
    },
  );
  app.get('/admin/api/group/admins', async (req) => ({
    items: await groups.listAdmins(db, await groupAuth(req)),
  }));
  app.post('/admin/api/group/admins', { schema: { body: AddGroupAdminRequest } }, async (req) => ({
    items: await groups.addAdmin(
      db,
      await groupAuth(req),
      (req.body as AddGroupAdminRequest).email,
    ),
  }));
  app.delete('/admin/api/group/admins/:id', { schema: { params: IdParams } }, async (req) => ({
    items: await groups.removeAdmin(db, await groupAuth(req), (req.params as { id: string }).id),
  }));

  // 所属集团: the workspace's own admin creates, joins or leaves a group
  app.get('/admin/api/group-membership', async (req) => groups.membership(db, await auth(req)));
  app.post(
    '/admin/api/group-membership',
    { schema: { body: GroupNameRequest } },
    async (req, reply) =>
      reply
        .code(201)
        .send(await groups.createGroup(db, await auth(req), (req.body as GroupNameRequest).name)),
  );
  for (const [verb, accept] of [
    ['accept', true],
    ['reject', false],
  ] as const)
    app.post(
      `/admin/api/group-membership/invites/:id/${verb}`,
      { schema: { params: IdParams } },
      async (req) =>
        groups.decideInvite(db, await auth(req), (req.params as { id: string }).id, accept),
    );
  app.post('/admin/api/group-membership/leave', async (req) =>
    groups.leaveGroup(db, await auth(req)),
  );
}
