// /v1 routes of accounts, workspaces, invitations, notifications and the WebSocket (docs/06 §2.3,
// §3.7, §10.1). Clients authenticate with `Authorization: Bearer <access token>`.
import {
  ActionHeaders,
  AcceptInvitationRequest,
  ChangePasswordRequest,
  CreateInvitationRequest,
  CreateOrgUnitRequest,
  CreateRoleRequest,
  CreateWorkspaceRequest,
  DeactivateMemberRequest,
  DeviceList,
  RegisterDeviceRequest,
  InitialPasswordRequest,
  LoginRequest,
  OtpRequest,
  RefreshRequest,
  RegisterRequest,
  ResetLinkRequest,
  ResetPasswordRequest,
  SetMemberOrgUnitsRequest,
  SetMemberRolesRequest,
  UpdateOrgUnitRequest,
  UpdatePreferencesRequest,
  UpdateRoleRequest,
  WsTicketRequest,
  AcceptedInvitation,
  Bootstrap,
  CreatedInvitation,
  CreatedWorkspace,
  InvitationList,
  InvitationPreview,
  Me,
  MemberHandover,
  MemberList,
  Ok,
  OrgUnitList,
  RegisterResult,
  ResetLinkPreview,
  RoleList,
  TokenPair,
  WorkspaceDetail,
  WsTicket,
  DomainJoin,
  MyDomainJoin,
  MyGroupList,
} from '@cloudcraft/core-protocol';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { Type, type Static } from 'typebox';
import type { Action, ActionHost } from '../actions/define.ts';
import {
  deactivate,
  invite,
  memberDepartments,
  memberRolesAction,
  resetPassword,
  revokeInvite,
} from '../actions/members/people.ts';
import { addRole, deleteRoleAction, editRole } from '../actions/members/roles.ts';
import { addUnit, deleteUnit, editUnit, unitProjects } from '../actions/members/units.ts';
import { changeMyPassword, changePreferences } from '../actions/me/account.ts';
import { acceptInvite, createSpace, joinSpace, withdrawJoin } from '../actions/me/spaces.ts';
import { runAction } from '../actions/run.ts';
import type { Tx } from '../db/client.ts';
import { RECENT_MAX_MS, startHub, type From, type Hub } from '../realtime/hub.ts';
import type { Notifications } from '../realtime/notifications.ts';
import * as accounts from '../service/account-service.ts';
import * as admin from '../service/admin-service.ts';
import * as devices from '../service/device-service.ts';
import * as domainJoins from '../service/domain-join-service.ts';
import * as groups from '../service/group-service.ts';
import type { AccountSettings } from '../service/account-service.ts';
import { readAccessToken, verifyAccessToken } from '../service/auth-crypto.ts';
import { ApiFailure } from '../service/errors.ts';
import * as iam from '../service/iam-service.ts';
import * as members from '../service/member-service.ts';
import * as org from '../service/org-service.ts';
import { uiSource } from '../service/request-source.ts';
import * as rbac from '../service/role-service.ts';
import { pressed } from './action-routes.ts';
import { adminAuth } from './admin-routes.ts';
import { personOrKey } from './key-auth.ts';

const WsParams = Type.Object({ ws: Type.String({ format: 'uuid' }) });
const OrgParams = Type.Object({ org: Type.String({ format: 'uuid' }) });
const ItemParams = Type.Object({
  ws: Type.String({ format: 'uuid' }),
  id: Type.String({ format: 'uuid' }),
});
const MemberParams = Type.Object({
  ws: Type.String({ format: 'uuid' }),
  user: Type.String({ format: 'uuid' }),
});
const RevQuery = Type.Object({ rev: Type.Optional(Type.Integer()) });
const ResetLinkQuery = Type.Object({ token: Type.String({ minLength: 20, maxLength: 200 }) });
const InvitationQuery = Type.Object({ invitation: Type.String({ minLength: 8, maxLength: 200 }) });
const WsQuery = Type.Object({
  ticket: Type.String(),
  since: Type.Optional(Type.Integer({ minimum: 0 })),
  /** a page that has just read its screens: the changes of the last so many ms, instead of `since` */
  recent: Type.Optional(Type.Integer({ minimum: 0, maximum: RECENT_MAX_MS })),
});

const from = (q: Static<typeof WsQuery>): From =>
  q.since !== undefined ? { since: q.since } : q.recent !== undefined ? { recent: q.recent } : null;

export function accountRoutes(
  app: FastifyInstance,
  host: ActionHost,
  s: AccountSettings,
  notes: Notifications,
) {
  const { db } = host;
  const user = (req: FastifyRequest): string => {
    const m = /^Bearer (.+)$/.exec(req.headers.authorization ?? '');
    const id = m ? verifyAccessToken(s, m[1]!) : null;
    if (!id) throw new ApiFailure(401, 'auth.unauthenticated');
    return id;
  };
  /** 人点了按钮：走操作清单里的那一个 */
  const act = (req: FastifyRequest, action: Action, args: object) =>
    runAction(
      host,
      { userId: user(req), ws: (req.params as Static<typeof WsParams>).ws },
      action,
      { ...args },
      pressed(req),
    );

  /** 不属于哪个空间的事，记在本人自己的空间里；一个空间都没有的人没地方记，照样能做 */
  const own = async (
    req: FastifyRequest,
    action: Action,
    args: object,
    noSpace: (tx: Tx, userId: string) => Promise<Record<string, unknown>>,
  ): Promise<{ result: Record<string, unknown>; again: boolean }> => {
    const userId = user(req);
    const ws = await accounts.homeOf(db, userId);
    return ws
      ? runAction(host, { userId, ws }, action, { ...args }, pressed(req))
      : { result: await db.orm.transaction((tx) => noSpace(tx, userId)), again: false };
  };

  // every route but signing in: a token from before the user's sessions ended is refused
  let hub: Hub | null = null;
  app.addHook('onRequest', async (req) => {
    if (!hub || req.url.startsWith('/v1/auth/')) return;
    const m = /^Bearer (.+)$/.exec(req.headers.authorization ?? '');
    const t = m ? readAccessToken(s, m[1]!) : null;
    if (t && hub.signedOut(t.userId, t.issuedAt)) throw new ApiFailure(401, 'auth.session_expired');
  });

  app.get(
    '/v1/bootstrap',
    { schema: { response: { 200: Bootstrap } } },
    async (): Promise<Bootstrap> => ({
      deploy_mode: s.deployMode,
      register_mode: s.registerMode,
      smtp_enabled: s.smtpEnabled,
    }),
  );

  app.post(
    '/v1/auth/otp',
    { schema: { body: OtpRequest, response: { 202: Ok } } },
    async (req, reply) => {
      await accounts.requestOtp(db, s, req.body as Static<typeof OtpRequest>, req.ip);
      return reply.code(202).send({ ok: true });
    },
  );
  app.post(
    '/v1/auth/register',
    { schema: { body: RegisterRequest, response: { 201: RegisterResult } } },
    async (req, reply) => {
      const r = await accounts.register(
        db,
        s,
        req.body as Static<typeof RegisterRequest>,
        req.ip,
        async (uid, inv) => {
          await accounts.limit(db, s, 'invite', [`ip:${req.ip}`, `user:${uid}`]);
          return db.orm.transaction((tx) => iam.acceptInvitation(tx, uid, inv, uiSource()));
        },
        (uid) => db.orm.transaction((tx) => domainJoins.joinByDomain(tx, s, uid, uiSource())),
      );
      return reply.code(201).send(r);
    },
  );
  app.post(
    '/v1/auth/login',
    { schema: { body: LoginRequest, response: { 200: TokenPair } } },
    async (req) => accounts.login(db, s, req.body as Static<typeof LoginRequest>, req.ip),
  );
  app.post(
    '/v1/auth/password-reset',
    { schema: { body: ResetPasswordRequest, response: { 200: TokenPair } } },
    async (req) =>
      accounts.resetPassword(db, s, req.body as Static<typeof ResetPasswordRequest>, req.ip),
  );
  app.post(
    '/v1/auth/initial-password',
    { schema: { body: InitialPasswordRequest, response: { 200: TokenPair } } },
    async (req) =>
      accounts.setInitialPassword(db, s, req.body as Static<typeof InitialPasswordRequest>, req.ip),
  );
  app.get(
    '/v1/auth/reset-link',
    { schema: { querystring: ResetLinkQuery, response: { 200: ResetLinkPreview } } },
    async (req) =>
      accounts.previewResetLink(db, s, (req.query as Static<typeof ResetLinkQuery>).token),
  );
  app.post(
    '/v1/auth/reset-link',
    { schema: { body: ResetLinkRequest, response: { 200: TokenPair } } },
    async (req) =>
      accounts.useResetLink(db, s, req.body as Static<typeof ResetLinkRequest>, req.ip),
  );
  app.post(
    '/v1/auth/refresh',
    { schema: { body: RefreshRequest, response: { 200: TokenPair } } },
    async (req) =>
      accounts.refresh(db, s, (req.body as Static<typeof RefreshRequest>).refresh_token),
  );
  app.post(
    '/v1/auth/logout',
    { schema: { body: RefreshRequest, response: { 204: Type.Null() } } },
    async (req, reply) => {
      await accounts.logout(db, (req.body as Static<typeof RefreshRequest>).refresh_token);
      return reply.code(204).send();
    },
  );
  app.get('/v1/me', { schema: { response: { 200: Me } } }, async (req) =>
    accounts.me(db, user(req)),
  );
  app.patch(
    '/v1/me/preferences',
    { schema: { headers: ActionHeaders, body: UpdatePreferencesRequest, response: { 200: Me } } },
    async (req) => {
      const b = req.body as UpdatePreferencesRequest;
      await own(req, changePreferences, b, async (tx, userId) => {
        await accounts.setPreferences(tx, null, userId, b);
        return {};
      });
      return accounts.me(db, user(req));
    },
  );
  app.get('/v1/me/sessions', async (req) => accounts.mySessions(db, user(req)));
  // 同域同事自动加入 (M3o): the latest join or request (or the one a notice names), withdraw, ask again
  app.get(
    '/v1/me/domain-join',
    {
      schema: {
        querystring: Type.Object({ id: Type.Optional(Type.String({ format: 'uuid' })) }),
        response: { 200: MyDomainJoin },
      },
    },
    async (req) => domainJoins.myJoin(db.orm, s, user(req), (req.query as { id?: string }).id),
  );
  const Join = { headers: ActionHeaders, response: { 200: DomainJoin } };
  app.delete('/v1/me/domain-join', { schema: Join }, async (req) => {
    const { result } = await own(req, withdrawJoin, {}, async (tx, userId) => ({
      join: await domainJoins.withdraw(tx, s, userId, uiSource()),
    }));
    return result.join;
  });
  app.post('/v1/me/domain-join', { schema: Join }, async (req) => {
    const { result } = await own(req, joinSpace, {}, async (tx, userId) => ({
      join: await domainJoins.askAgain(tx, s, userId, uiSource()),
    }));
    return result.join;
  });
  // the phone signs itself up for lock-screen pushes (06 §2.8 devices, §13.6 item 4; M3e)
  app.put(
    '/v1/me/devices/:id',
    {
      schema: {
        params: Type.Object({ id: Type.String({ format: 'uuid' }) }),
        body: RegisterDeviceRequest,
        response: { 204: Type.Null() },
      },
    },
    async (req, reply) => {
      await devices.registerDevice(
        db,
        user(req),
        (req.params as { id: string }).id,
        req.body as Static<typeof RegisterDeviceRequest>,
      );
      return reply.code(204).send();
    },
  );
  app.get('/v1/me/devices', { schema: { response: { 200: DeviceList } } }, async (req) =>
    devices.listDevices(db, user(req)),
  );
  app.post(
    '/v1/me/password',
    {
      schema: { headers: ActionHeaders, body: ChangePasswordRequest, response: { 200: TokenPair } },
    },
    async (req) => {
      await accounts.limit(db, s, 'password_change', [`ip:${req.ip}`]);
      const b = req.body as ChangePasswordRequest;
      const { again } = await own(req, changeMyPassword, b, async (tx, userId) => {
        await accounts.setPassword(tx, userId, await accounts.provePassword(db, s, userId, b));
        return {};
      });
      // 重送的不凭它再发一次登录
      if (again) throw new ApiFailure(401, 'auth.session_expired');
      return accounts.issueTokens(db, s, user(req));
    },
  );

  app.post(
    '/v1/workspaces',
    {
      schema: {
        headers: ActionHeaders,
        body: CreateWorkspaceRequest,
        response: { 201: CreatedWorkspace },
      },
    },
    async (req, reply) => {
      const b = req.body as Static<typeof CreateWorkspaceRequest>;
      const { result } = await own(req, createSpace, b, async (tx, userId) => ({
        workspace_id: (await iam.createOrgWorkspace(tx, userId, b, uiSource())).id,
      }));
      return reply.code(201).send({ id: result.workspace_id });
    },
  );
  // 企业管理后台 ↗: a 60-second one-time code for /admin/#token=… (06 §10.1)
  app.post(
    '/v1/workspaces/:ws/admin-handoff',
    { schema: { params: WsParams } },
    async (req, reply) =>
      reply
        .code(201)
        .send(await admin.issueHandoff(db, user(req), (req.params as Static<typeof WsParams>).ws)),
  );
  // 集团管理后台 ↗ (M3q): the groups the person looks after or is asked to, and a handoff code for one
  app.get('/v1/me/groups', { schema: { response: { 200: MyGroupList } } }, async (req) => ({
    items: await groups.myGroups(db, user(req)),
  }));
  app.post('/v1/groups/:org/admin-handoff', { schema: { params: OrgParams } }, async (req, reply) =>
    reply
      .code(201)
      .send(
        await admin.issueGroupHandoff(db, user(req), (req.params as Static<typeof OrgParams>).org),
      ),
  );
  app.get(
    '/v1/workspaces/:ws',
    { schema: { params: WsParams, response: { 200: WorkspaceDetail } } },
    async (req) => iam.workspaceDetail(db, user(req), (req.params as Static<typeof WsParams>).ws),
  );
  app.get(
    '/v1/workspaces/:ws/members',
    { schema: { params: WsParams, response: { 200: MemberList } } },
    async (req) => ({
      items: await iam.listMembers(db, user(req), (req.params as Static<typeof WsParams>).ws),
      next_cursor: null,
      has_more: false,
    }),
  );

  app.put(
    '/v1/workspaces/:ws/members/:user/org-units',
    { schema: { params: MemberParams, headers: ActionHeaders, body: SetMemberOrgUnitsRequest } },
    async (req, reply) => {
      const p = req.params as Static<typeof MemberParams>;
      await act(req, memberDepartments, {
        member: p.user,
        ...(req.body as SetMemberOrgUnitsRequest),
      });
      return reply.code(204).send();
    },
  );

  // 停用交接 (06 §2.3): what the member holds, then deactivate with a successor taking it over
  app.get(
    '/v1/workspaces/:ws/members/:user/handover',
    { schema: { params: MemberParams, response: { 200: MemberHandover } } },
    async (req) => {
      const p = req.params as Static<typeof MemberParams>;
      return members.handoverPreview(db, user(req), p.ws, p.user);
    },
  );

  app.post(
    '/v1/workspaces/:ws/members/:user/reset-link',
    { schema: { params: MemberParams, headers: ActionHeaders } },
    async (req, reply) => {
      const p = req.params as Static<typeof MemberParams>;
      if (!accounts.resetLinksAllowed(s)) throw new ApiFailure(403, 'auth.reset_link_forbidden');
      const done = await act(req, resetPassword, { member: p.user });
      // 链接只给一次；重送的同一次点击拿不到第二份
      if (done.again) throw new ApiFailure(409, 'member.reset_link_shown');
      return reply.code(201).send({
        url: accounts.resetUrl(s, done.prepared as string),
        expires_at: done.result.expires_at,
      });
    },
  );

  app.post(
    '/v1/workspaces/:ws/members/:user/deactivate',
    {
      schema: {
        params: MemberParams,
        headers: ActionHeaders,
        body: DeactivateMemberRequest,
        response: { 200: MemberHandover },
      },
    },
    async (req) => {
      const p = req.params as Static<typeof MemberParams>;
      const { successor_user_id } = req.body as Static<typeof DeactivateMemberRequest>;
      return (await act(req, deactivate, { member: p.user, successor: successor_user_id })).result
        .handed;
    },
  );

  app.put(
    '/v1/workspaces/:ws/members/:user/roles',
    { schema: { params: MemberParams, headers: ActionHeaders, body: SetMemberRolesRequest } },
    async (req, reply) => {
      const p = req.params as Static<typeof MemberParams>;
      await act(req, memberRolesAction, { member: p.user, ...(req.body as SetMemberRolesRequest) });
      return reply.code(204).send();
    },
  );

  // roles (06 §2.3, 01 §10.7 「角色与权限」)
  app.get(
    '/v1/workspaces/:ws/roles',
    { schema: { params: WsParams, response: { 200: RoleList } } },
    async (req) => ({
      items: await rbac.listRoles(db, user(req), (req.params as Static<typeof WsParams>).ws),
      next_cursor: null,
      has_more: false,
    }),
  );
  app.post(
    '/v1/workspaces/:ws/roles',
    { schema: { params: WsParams, headers: ActionHeaders, body: CreateRoleRequest } },
    async (req, reply) => {
      const { ws } = req.params as Static<typeof WsParams>;
      const { name, from_role_id } = req.body as Static<typeof CreateRoleRequest>;
      const { result } = await act(req, addRole, { name, from: from_role_id });
      return reply.code(201).send(await rbac.readRole(db, user(req), ws, result.role_id as string));
    },
  );
  app.patch(
    '/v1/workspaces/:ws/roles/:id',
    { schema: { params: ItemParams, headers: ActionHeaders, body: UpdateRoleRequest } },
    async (req) => {
      const p = req.params as Static<typeof ItemParams>;
      await act(req, editRole, { role: p.id, ...(req.body as Static<typeof UpdateRoleRequest>) });
      return rbac.readRole(db, user(req), p.ws, p.id);
    },
  );
  app.delete(
    '/v1/workspaces/:ws/roles/:id',
    { schema: { params: ItemParams, headers: ActionHeaders, querystring: RevQuery } },
    async (req, reply) => {
      const p = req.params as Static<typeof ItemParams>;
      await act(req, deleteRoleAction, {
        role: p.id,
        rev: (req.query as Static<typeof RevQuery>).rev,
      });
      return reply.code(204).send();
    },
  );

  // departments (06 §2.3, 01 §10.7)
  app.get(
    '/v1/workspaces/:ws/org-units',
    { schema: { params: WsParams, response: { 200: OrgUnitList } } },
    async (req) => ({
      items: await org.listOrgUnits(db, user(req), (req.params as Static<typeof WsParams>).ws),
      next_cursor: null,
      has_more: false,
    }),
  );
  app.post(
    '/v1/workspaces/:ws/org-units',
    { schema: { params: WsParams, headers: ActionHeaders, body: CreateOrgUnitRequest } },
    async (req, reply) => {
      const { ws } = req.params as Static<typeof WsParams>;
      const { result } = await act(req, addUnit, req.body as Static<typeof CreateOrgUnitRequest>);
      return reply
        .code(201)
        .send(await org.readOrgUnit(db, user(req), ws, result.unit_id as string));
    },
  );
  app.patch(
    '/v1/workspaces/:ws/org-units/:id',
    { schema: { params: ItemParams, headers: ActionHeaders, body: UpdateOrgUnitRequest } },
    async (req) => {
      const p = req.params as Static<typeof ItemParams>;
      const body = req.body as Static<typeof UpdateOrgUnitRequest>;
      // 带着能看哪些项目的，就是改权限；没带的，做完能撤回
      await act(req, body.default_package ? unitProjects : editUnit, { department: p.id, ...body });
      return org.readOrgUnit(db, user(req), p.ws, p.id);
    },
  );
  app.delete(
    '/v1/workspaces/:ws/org-units/:id',
    { schema: { params: ItemParams, headers: ActionHeaders, querystring: RevQuery } },
    async (req, reply) => {
      const p = req.params as Static<typeof ItemParams>;
      await act(req, deleteUnit, {
        department: p.id,
        rev: (req.query as Static<typeof RevQuery>).rev,
      });
      return reply.code(204).send();
    },
  );

  app.post(
    '/v1/workspaces/:ws/invitations',
    {
      schema: {
        params: WsParams,
        headers: ActionHeaders,
        body: CreateInvitationRequest,
        response: { 201: CreatedInvitation },
      },
    },
    async (req, reply) => {
      const done = await act(req, invite, req.body as Static<typeof CreateInvitationRequest>);
      // 链接和口令只给一次；重送的同一次点击拿不到第二份
      if (done.again) throw new ApiFailure(409, 'invitation.already_shown');
      const secrets = done.prepared as iam.InvitationSecrets;
      return reply.code(201).send({
        id: done.result.invitation_id as string,
        ...secrets,
        link: `${s.publicUrl.replace(/\/$/, '')}/join/${secrets.token}`,
        expires_at: done.result.expires_at as string,
      });
    },
  );
  app.get(
    '/v1/workspaces/:ws/invitations',
    { schema: { params: WsParams, response: { 200: InvitationList } } },
    async (req) => ({
      items: await iam.listInvitations(db, user(req), (req.params as Static<typeof WsParams>).ws),
      next_cursor: null,
      has_more: false,
    }),
  );
  app.delete(
    '/v1/workspaces/:ws/invitations/:id',
    { schema: { params: ItemParams, headers: ActionHeaders, querystring: RevQuery } },
    async (req, reply) => {
      const p = req.params as Static<typeof ItemParams>;
      await act(req, revokeInvite, {
        invitation: p.id,
        rev: (req.query as Static<typeof RevQuery>).rev,
      });
      return reply.code(204).send();
    },
  );
  app.get(
    '/v1/invitations/preview',
    { schema: { querystring: InvitationQuery, response: { 200: InvitationPreview } } },
    async (req) =>
      iam.previewInvitation(
        db,
        s,
        (req.query as Static<typeof InvitationQuery>).invitation,
        req.ip,
      ),
  );
  app.post(
    '/v1/invitations/accept',
    {
      schema: {
        headers: ActionHeaders,
        body: AcceptInvitationRequest,
        response: { 200: AcceptedInvitation },
      },
    },
    async (req) => {
      await accounts.limit(db, s, 'invite', [`ip:${req.ip}`]);
      const { invitation } = req.body as Static<typeof AcceptInvitationRequest>;
      const { result } = await own(req, acceptInvite, { invitation }, async (tx, userId) => {
        await accounts.limit(db, s, 'invite', [`user:${userId}`]);
        return { workspace_id: await iam.acceptInvitation(tx, userId, invitation, uiSource()) };
      });
      return { workspace_id: result.workspace_id };
    },
  );

  // the WebSocket and its tickets share the hub, started with the server
  app.register(async (f) => {
    const h = await startHub(db, notes);
    hub = h;
    f.addHook('onClose', async () => h.close());
    f.post(
      '/v1/ws-ticket',
      { schema: { body: WsTicketRequest, response: { 200: WsTicket } } },
      async (req) => {
        const ws = (req.body as Static<typeof WsTicketRequest>).workspace_id;
        const who = await personOrKey(db, s, req, ws);
        try {
          return await h.issueTicket(who.userId, ws, 'client', who.key);
        } catch (e) {
          if (e instanceof ApiFailure) throw e;
          throw new ApiFailure(404, 'workspace.not_found');
        }
      },
    );
    f.get('/v1/ws', { websocket: true, schema: { querystring: WsQuery } }, (socket, req) => {
      const q = req.query as Static<typeof WsQuery>;
      void h.attach(socket, q.ticket, from(q)).then(
        (ok) => !ok && socket.close(4001, 'invalid ticket'),
        () => socket.close(1011, 'error'),
      );
    });
    // /admin has its own tickets and change stream, by its cookie (06 §3.7, §10.1)
    const adminUser = adminAuth(db, s);
    f.post('/admin/api/ws-ticket', async (req) => {
      const a = await adminUser(req);
      await admin.asAdmin(db, a.userId, a.workspaceId, async () => {});
      return h.issueTicket(a.userId, a.workspaceId, 'admin');
    });
    f.get('/admin/api/ws', { websocket: true, schema: { querystring: WsQuery } }, (socket, req) => {
      const q = req.query as Static<typeof WsQuery>;
      void h.attach(socket, q.ticket, from(q), 'admin').then(
        (ok) => !ok && socket.close(4001, 'invalid ticket'),
        () => socket.close(1011, 'error'),
      );
    });
  });
}
