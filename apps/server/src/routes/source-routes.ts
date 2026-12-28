// /v1 routes of connectors, repositories, the probe, the trial build (docs/06 §10.3) and, from P4,
// environments and tickets (06 §2.5).
import fs from 'node:fs';
import {
  ActionHeaders,
  MergeTicketRequest,
  NotSameRequest,
  PlatformConfirmRequest,
  AttachReposRequest,
  AttachReposResponse,
  SetCodeSourceRequest,
  CreateEnvAccountRequest,
  EnvAccountList,
  EnvAccountSaved,
  EnvLoginStarted,
  CreateEnvironmentRequest,
  CreateConnectorRequest,
  ConnectorList,
  DeleteConfigQuery,
  DeleteResult,
  DeleteProjectQuery,
  CompleteTicketRequest,
  ProjectFixerList,
  EnvironmentList,
  EnvironmentRow,
  ReopenRoundRequest,
  ReviewRequest,
  UploadAttachmentQuery,
  TicketAttachment,
  ATTACHMENT_TYPES,
  SelfDeliveryRequest,
  RetryRoundRequest,
  UpdateConnectorRequest,
  UpdateEnvAccountRequest,
  RemoteBranchList,
  RemoteRepoList,
  RepoGroupList,
  RepoList,
  RepoRow,
  SaveAiAccessRequest,
  SaveAiAccessResponse,
  UpdateRepoRequest,
  VerifyConnectorRequest,
  SetReviewMark,
  MarkFindingRequest,
  SourceRecallRequest,
  DiffSnapshot,
  EVIDENCE_TYPES,
  FlowStatus,
  HealthCheckResponse,
  ProjectList,
  ProjectReadiness,
  ReplayFile,
  RoundRecord,
  StepLog,
  TicketDetail,
  TicketList,
  TicketListQuery,
  Ok,
  type VerifyResult,
} from '@cloudcraft/core-protocol';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { Type, type Static } from 'typebox';
import { sendBack } from '../actions/item/send-back.ts';
import type { Action } from '../actions/define.ts';
import { actionsOn, runAction, runOneOf } from '../actions/run.ts';
import {
  aiCode,
  deleteConnectorAction,
  editConnector,
  connectPlatform,
  testConnector,
} from '../actions/settings/connectors.ts';
import { checkAccounts, recheck, tryBuild } from '../actions/settings/checks.ts';
import { accountPassword, addAccount, editAccount } from '../actions/settings/accounts.ts';
import { addEnvironment, addProduction, deleteAccount } from '../actions/settings/environments.ts';
import { removeProject, removeRepo } from '../actions/settings/project.ts';
import {
  addRepos,
  checkCode,
  codeSource,
  readRepoSetup,
  repoAccess,
  repoSettings,
} from '../actions/settings/repos.ts';
import type { AccountSettings } from '../service/account-service.ts';
import { verifyAccessToken } from '../service/auth-crypto.ts';
import { ApiFailure } from '../service/errors.ts';
import { localeOf } from '../service/i18n.ts';
import { loginClient, uiSource } from '../service/request-source.ts';
import { actionKey, pressed } from './action-routes.ts';
import { evidenceFile, uploadAttachment, type Upload } from '../service/evidence-service.ts';
import * as acc from '../service/env-account-service.ts';
import * as aiAccess from '../service/ai-access-service.ts';
import type { ModelProxy } from '../service/model-proxy.ts';
import { getProjectReadiness } from '../service/project-readiness.ts';
import { roundRecord, setReviewMark } from '../service/round-record-service.ts';
import { markFinding, retrySecondReview } from '../service/second-review-service.ts';
import { decideSourceRecall } from '../service/source-recall-service.ts';
import * as src from '../service/source-service.ts';
import { listCodeServices } from '../service/code-source-service.ts';
import * as takeover from '../service/takeover-service.ts';
import * as tk from '../service/ticket-service.ts';
import { mergeTicket, notSame } from '../service/same-service.ts';
import type { ActionHost } from '../actions/define.ts';
import { DEFAULT_SAME_SETTINGS } from '../service/same-settings.ts';

const Ws = Type.Object({ ws: Type.String({ format: 'uuid' }) });
const Item = Type.Object({
  ws: Type.String({ format: 'uuid' }),
  id: Type.String({ format: 'uuid' }),
});
const Round = Type.Object({
  ws: Type.String({ format: 'uuid' }),
  id: Type.String({ format: 'uuid' }),
  no: Type.Integer({ minimum: 1 }),
});
const Finding = Type.Object({
  ws: Type.String({ format: 'uuid' }),
  id: Type.String({ format: 'uuid' }),
  no: Type.Integer({ minimum: 1 }),
  finding: Type.String({ minLength: 1, maxLength: 20 }),
});
/** what a ticket's actions answer: the ticket as it is now */
const Detail = { 200: TicketDetail };
/** an evidence file as uploaded: the JSON ones by their schema, the rest as they are */
const EVIDENCE_JSON: Record<string, unknown> = {
  [EVIDENCE_TYPES.diff]: DiffSnapshot,
  [EVIDENCE_TYPES.log]: StepLog,
  [EVIDENCE_TYPES.replay]: ReplayFile,
};
const Evidence = {
  200: {
    content: Object.fromEntries(
      Object.values(EVIDENCE_TYPES).map((t) => [
        t,
        { schema: EVIDENCE_JSON[t] ?? Type.String({ format: 'binary' }) },
      ]),
    ),
  },
};
const EnvItem = Type.Object({
  ws: Type.String({ format: 'uuid' }),
  id: Type.String({ format: 'uuid' }),
  env: Type.String({ format: 'uuid' }),
});
const AccountItem = Type.Object({
  ws: Type.String({ format: 'uuid' }),
  id: Type.String({ format: 'uuid' }),
  account: Type.String({ format: 'uuid' }),
});
const CheckAccountsRequest = Type.Object(
  { ids: Type.Optional(Type.Array(Type.String({ format: 'uuid' }), { maxItems: 200 })) },
  { additionalProperties: false },
);
const RemoteQuery = Type.Object({
  q: Type.Optional(Type.String({ maxLength: 100 })),
  page: Type.Optional(Type.Integer({ minimum: 1, default: 1 })),
  refresh: Type.Optional(Type.Integer({ minimum: 0, maximum: 1 })),
});
const BranchQuery = Type.Object({ q: Type.Optional(Type.String({ maxLength: 100 })) });
const PluginQuery = Type.Object({ category: Type.Optional(Type.String()) });

/** 页面审核时点打回：带上它看到的是哪一份交付，那份更新过就退回 */
const sendBackArgs = (id: string, r: ReviewRequest) => ({
  item: id,
  comment: r.comment ?? '',
  round: r.round_no,
  seen: { delivery_digest: r.delivery_digest, review_rev: r.review_rev },
  ...(r.reject_category ? { reject_category: r.reject_category } : {}),
  ...(r.restart_from ? { restart_from: r.restart_from } : {}),
  ...(r.location ? { location: r.location } : {}),
  ...(r.attachment_ids ? { attachment_ids: r.attachment_ids } : {}),
});

export function sourceRoutes(
  app: FastifyInstance,
  host: ActionHost,
  a: AccountSettings,
  s: src.SourceSettings,
  evidenceDir: string,
  proxy: ModelProxy | undefined,
) {
  const { db } = host;
  const same = host.find?.same ?? DEFAULT_SAME_SETTINGS;
  const user = (req: FastifyRequest): string => {
    const m = /^Bearer (.+)$/.exec(req.headers.authorization ?? '');
    const id = m ? verifyAccessToken(a, m[1]!) : null;
    if (!id) throw new ApiFailure(401, 'auth.unauthenticated');
    return id;
  };
  const p = <T>(req: FastifyRequest) => req.params as T;
  const press = async (req: FastifyRequest, ws: string, a: Action, args: object) =>
    (await runAction(host, { userId: user(req), ws }, a, { ...args }, pressed(req))).result;
  /** 一张单，加上看的人现在能对它做什么 */
  const detail = async (req: FastifyRequest, t: Promise<tk.TicketRecord>) => {
    const { ws } = p<Static<typeof Item>>(req);
    const { id, ...rest } = await t;
    const locale = localeOf(req.headers['accept-language']);
    return {
      id,
      ...rest,
      actions: await actionsOn(db, { userId: user(req), ws }, 'ticket', id, locale),
    };
  };

  // the connector types this workspace can connect: its plugins' own too (06 §12.7 第 6 条)
  app.get(
    '/v1/workspaces/:ws/plugins',
    { schema: { params: Ws, querystring: PluginQuery } },
    async (req) => ({
      items: await src.listPlugins(
        db,
        s,
        user(req),
        p<Static<typeof Ws>>(req).ws,
        (req.query as Static<typeof PluginQuery>).category,
      ),
    }),
  );
  app.post(
    '/v1/workspaces/:ws/connectors/verify',
    { schema: { params: Ws, body: VerifyConnectorRequest } },
    async (req) =>
      src.verifyConnector(
        db,
        s,
        user(req),
        p<Static<typeof Ws>>(req).ws,
        req.body as Static<typeof VerifyConnectorRequest>,
      ),
  );
  app.post(
    '/v1/workspaces/:ws/connectors',
    { schema: { params: Ws, headers: ActionHeaders, body: CreateConnectorRequest } },
    async (req, reply) => {
      const { ws } = p<Static<typeof Ws>>(req);
      const { plugin_id, ...rest } = req.body as Static<typeof CreateConnectorRequest>;
      const made = await press(req, ws, connectPlatform, { platform: plugin_id, ...rest });
      const verify = made.verify as VerifyResult;
      const { normalized_url } = verify;
      return reply.code(201).send({
        ...(await src.getConnector(db, user(req), ws, made.connector_id as string)),
        verify,
        ...(normalized_url ? { normalized_url } : {}),
      });
    },
  );
  app.get(
    '/v1/workspaces/:ws/connectors',
    { schema: { params: Ws, response: { 200: ConnectorList } } },
    async (req) => ({
      items: await src.listConnectors(db, s, user(req), p<Static<typeof Ws>>(req).ws),
      next_cursor: null,
      has_more: false,
    }),
  );
  // 编辑 / 停用 / 删除连接器 (06 §10.3 item 1, edit mode)
  app.patch(
    '/v1/workspaces/:ws/connectors/:id',
    { schema: { params: Item, headers: ActionHeaders, body: UpdateConnectorRequest } },
    async (req) => {
      const { ws, id } = p<Static<typeof Item>>(req);
      const { verify } = (await press(req, ws, editConnector, {
        connector: id,
        ...(req.body as UpdateConnectorRequest),
      })) as { verify?: VerifyResult };
      return {
        ...(await src.readConnector(db, user(req), ws, id)),
        ...(verify ? { verify } : {}),
        ...(verify?.normalized_url ? { normalized_url: verify.normalized_url } : {}),
      };
    },
  );
  // 测试连接：用存着的地址和令牌
  app.post(
    '/v1/workspaces/:ws/connectors/:id/verify',
    { schema: { params: Item, headers: ActionHeaders } },
    async (req) => {
      const { ws, id } = p<Static<typeof Item>>(req);
      return (await press(req, ws, testConnector, { connector: id })).verify;
    },
  );
  app.delete(
    '/v1/workspaces/:ws/connectors/:id',
    { schema: { params: Item, headers: ActionHeaders, querystring: DeleteConfigQuery } },
    async (req) => {
      const { ws, id } = p<Static<typeof Item>>(req);
      const { event_id } = await press(req, ws, deleteConnectorAction, {
        connector: id,
        ...(req.query as DeleteConfigQuery),
      });
      return { ok: true, event_id };
    },
  );
  app.get(
    '/v1/workspaces/:ws/connectors/:id/remote-repos',
    { schema: { params: Item, querystring: RemoteQuery, response: { 200: RemoteRepoList } } },
    async (req) => {
      const q = req.query as Static<typeof RemoteQuery>;
      const { ws, id } = p<Static<typeof Item>>(req);
      return src.remoteRepos(db, s, user(req), ws, id, {
        search: q.q,
        page: q.page ?? 1,
        refresh: q.refresh === 1,
      });
    },
  );
  // AI 能看哪些代码 (06 §16.20.1 第 39 条)
  app.get(
    '/v1/workspaces/:ws/connectors/:id/repo-groups',
    { schema: { params: Item, response: { 200: RepoGroupList } } },
    async (req) => {
      const { ws, id } = p<Static<typeof Item>>(req);
      return aiAccess.listRepoGroups(db, s, user(req), ws, id);
    },
  );
  app.put(
    '/v1/workspaces/:ws/connectors/:id/ai-access',
    {
      schema: {
        params: Item,
        headers: ActionHeaders,
        body: SaveAiAccessRequest,
        response: { 200: SaveAiAccessResponse },
      },
    },
    async (req) => {
      const { ws, id } = p<Static<typeof Item>>(req);
      const body = req.body as SaveAiAccessRequest;
      return (await press(req, ws, aiCode, { connector: id, ...body })).saved;
    },
  );
  app.get('/v1/workspaces/:ws/code-services', { schema: { params: Ws } }, async (req) =>
    listCodeServices(db, user(req), p<Static<typeof Ws>>(req).ws),
  );
  app.put(
    '/v1/workspaces/:ws/repos/:id/code-source',
    { schema: { params: Item, headers: ActionHeaders, body: SetCodeSourceRequest } },
    async (req) => {
      const { ws, id } = p<Static<typeof Item>>(req);
      const to = req.body as SetCodeSourceRequest;
      const place =
        to.kind === 'service'
          ? { service: to.module_id, service_repo: to.repo }
          : { url: to.url, token: to.token, username: to.username };
      const { normalized_url } = await press(req, ws, codeSource, { repo: id, ...place });
      const row = await src.readRepo(db, user(req), ws, id);
      return normalized_url ? { ...row, normalized_url } : row;
    },
  );
  app.post(
    '/v1/workspaces/:ws/repos/:id/code-source/check',
    { schema: { params: Item, headers: ActionHeaders } },
    async (req) => {
      const { ws, id } = p<Static<typeof Item>>(req);
      return (await press(req, ws, checkCode, { repo: id })).check;
    },
  );
  app.post(
    '/v1/workspaces/:ws/repos/batch-attach',
    {
      schema: {
        params: Ws,
        headers: ActionHeaders,
        body: AttachReposRequest,
        response: { 201: AttachReposResponse },
      },
    },
    async (req, reply) => {
      const { ws } = p<Static<typeof Ws>>(req);
      const { connector_id, remote_ids } = req.body as Static<typeof AttachReposRequest>;
      const { ids } = await press(req, ws, addRepos, { connector: connector_id, remote_ids });
      const { items } = await src.listRepos(db, user(req), ws);
      return reply.code(201).send({ items: items.filter((r) => (ids as string[]).includes(r.id)) });
    },
  );
  app.get(
    '/v1/workspaces/:ws/repos',
    { schema: { params: Ws, response: { 200: RepoList } } },
    async (req) => src.listRepos(db, user(req), p<Static<typeof Ws>>(req).ws),
  );
  app.patch(
    '/v1/workspaces/:ws/repos/:id',
    {
      schema: {
        params: Item,
        headers: ActionHeaders,
        body: UpdateRepoRequest,
        response: { 200: RepoRow },
      },
    },
    async (req) => {
      const { ws, id } = p<Static<typeof Item>>(req);
      const { settings, reset_overrides, access_mode, project_id, rev } = req.body as Static<
        typeof UpdateRepoRequest
      >;
      // 改构建设置和允许改代码是两个操作，一次只做一个
      const tune = !!settings || !!reset_overrides;
      if (tune && (access_mode || project_id)) {
        // 看不到这个仓库的，先回看不到
        await src.readRepo(db, user(req), ws, id);
        throw new ApiFailure(400, 'repo.one_change');
      }
      await (tune
        ? press(req, ws, repoSettings, {
            repo: id,
            ...settings,
            ...(reset_overrides ? { reset: reset_overrides } : {}),
          })
        : press(req, ws, repoAccess, {
            repo: id,
            rev,
            ...(access_mode ? { access_mode } : {}),
            ...(project_id ? { project: project_id } : {}),
          }));
      return src.readRepo(db, user(req), ws, id);
    },
  );
  app.delete(
    '/v1/workspaces/:ws/repos/:id',
    { schema: { params: Item, headers: ActionHeaders, response: { 200: DeleteResult } } },
    async (req) => {
      const { ws, id } = p<Static<typeof Item>>(req);
      const { event_id } = await press(req, ws, removeRepo, { repo: id });
      return { ok: true, event_id };
    },
  );
  app.get(
    '/v1/workspaces/:ws/repos/:id/branches',
    { schema: { params: Item, querystring: BranchQuery, response: { 200: RemoteBranchList } } },
    async (req) => {
      const { ws, id } = p<Static<typeof Item>>(req);
      const { q } = req.query as Static<typeof BranchQuery>;
      return src.repoBranches(db, s, user(req), ws, id, q);
    },
  );
  app.post(
    '/v1/workspaces/:ws/repos/:id/probe',
    { schema: { params: Item, headers: ActionHeaders } },
    async (req) => {
      const { ws, id } = p<Static<typeof Item>>(req);
      await press(req, ws, readRepoSetup, { repo: id });
      return src.readRepo(db, user(req), ws, id);
    },
  );
  app.post(
    '/v1/workspaces/:ws/projects/:id/trial-build',
    { schema: { params: Item, headers: ActionHeaders } },
    async (req, reply) => {
      const { ws, id } = p<Static<typeof Item>>(req);
      return reply.code(202).send(await press(req, ws, tryBuild, { project: id }));
    },
  );
  app.get(
    '/v1/workspaces/:ws/projects',
    { schema: { params: Ws, response: { 200: ProjectList } } },
    async (req) => src.listProjects(db, user(req), p<Static<typeof Ws>>(req).ws),
  );
  app.get(
    '/v1/workspaces/:ws/projects/:id/readiness',
    { schema: { params: Item, response: { 200: ProjectReadiness } } },
    async (req) => {
      const { ws, id } = p<Static<typeof Item>>(req);
      return getProjectReadiness(db, proxy, user(req), ws, id);
    },
  );
  app.delete(
    '/v1/workspaces/:ws/projects/:id',
    { schema: { params: Item, headers: ActionHeaders, querystring: DeleteProjectQuery } },
    async (req) => {
      const { ws, id } = p<Static<typeof Item>>(req);
      const q = req.query as DeleteProjectQuery;
      const { event_id } = await press(req, ws, removeProject, { project: id, ...q });
      return { ok: true, event_id };
    },
  );
  app.get(
    '/v1/workspaces/:ws/projects/:id/environments',
    { schema: { params: Item, response: { 200: EnvironmentList } } },
    async (req) => {
      const { ws, id } = p<Static<typeof Item>>(req);
      return tk.listEnvironments(db, user(req), ws, id);
    },
  );
  app.post(
    '/v1/workspaces/:ws/projects/:id/environments',
    {
      schema: {
        params: Item,
        headers: ActionHeaders,
        body: CreateEnvironmentRequest,
        response: { 201: EnvironmentRow },
      },
    },
    async (req, reply) => {
      const { ws, id } = p<Static<typeof Item>>(req);
      const { env_tier, ...more } = req.body as Static<typeof CreateEnvironmentRequest>;
      const args = { project: id, ...more };
      return reply
        .code(201)
        .send(
          env_tier === 'production'
            ? await press(req, ws, addProduction, args)
            : await press(req, ws, addEnvironment, { ...args, env_tier }),
        );
    },
  );
  // environment accounts (06 §2.4; 01 §11 step 3): saving or changing a secret lets the Bot try it
  app.get(
    '/v1/workspaces/:ws/projects/:id/env-accounts',
    { schema: { params: Item, response: { 200: EnvAccountList } } },
    async (req) => {
      const { ws, id } = p<Static<typeof Item>>(req);
      return acc.listEnvAccounts(db, user(req), ws, id);
    },
  );
  app.post(
    '/v1/workspaces/:ws/projects/:id/environments/:env/accounts',
    {
      schema: {
        params: EnvItem,
        headers: ActionHeaders,
        body: CreateEnvAccountRequest,
        response: { 201: EnvAccountSaved },
      },
    },
    async (req, reply) => {
      const { ws, id, env } = p<Static<typeof EnvItem>>(req);
      const body = req.body as Static<typeof CreateEnvAccountRequest>;
      const made = await press(req, ws, addAccount, { project: id, environment: env, ...body });
      const account = await acc.getEnvAccount(db, user(req), ws, made.account_id as string);
      return reply.code(201).send({ account, flow_id: made.flow_id });
    },
  );
  app.post(
    '/v1/workspaces/:ws/projects/:id/environments/:env/accounts/try',
    {
      schema: {
        params: EnvItem,
        body: CreateEnvAccountRequest,
        response: { 202: EnvLoginStarted },
      },
    },
    async (req, reply) => {
      const { ws, id, env } = p<Static<typeof EnvItem>>(req);
      const body = req.body as Static<typeof CreateEnvAccountRequest>;
      return reply.code(202).send(await acc.tryEnvAccount(db, s, user(req), ws, id, env, body));
    },
  );
  app.patch(
    '/v1/workspaces/:ws/projects/:id/env-accounts/:account',
    {
      schema: {
        params: AccountItem,
        headers: ActionHeaders,
        body: UpdateEnvAccountRequest,
        response: { 200: EnvAccountSaved },
      },
    },
    async (req) => {
      const { ws, account } = p<Static<typeof AccountItem>>(req);
      const body = req.body as Static<typeof UpdateEnvAccountRequest>;
      // 换密码、换登录方式要人自己填，是另一个操作
      const fills = body.secret ?? body.sealed_secret ?? body.credential_type;
      const { result } = await runOneOf(
        host,
        { userId: user(req), ws },
        async () => (fills ? accountPassword : editAccount),
        { account, ...body },
        pressed(req),
      );
      return {
        account: await acc.getEnvAccount(db, user(req), ws, account),
        flow_id: result.flow_id,
      };
    },
  );
  app.delete(
    '/v1/workspaces/:ws/projects/:id/env-accounts/:account',
    {
      schema: {
        params: AccountItem,
        headers: ActionHeaders,
        querystring: DeleteConfigQuery,
        response: { 200: DeleteResult },
      },
    },
    async (req) => {
      const { ws, account } = p<Static<typeof AccountItem>>(req);
      const q = req.query as DeleteConfigQuery;
      const { event_id } = await press(req, ws, deleteAccount, { account, ...q });
      return { ok: true, event_id };
    },
  );
  app.post(
    '/v1/workspaces/:ws/projects/:id/env-accounts/check',
    { schema: { params: Item, headers: ActionHeaders, body: CheckAccountsRequest } },
    async (req, reply) => {
      const { ws, id } = p<Static<typeof Item>>(req);
      const { ids } = req.body as Static<typeof CheckAccountsRequest>;
      return reply.code(202).send(await press(req, ws, checkAccounts, { project: id, ids }));
    },
  );
  // 「AI 体检」(01 §11 step 4; 06 §10.3 POST /v1/onboarding/health-check, under the workspace)
  app.post(
    '/v1/workspaces/:ws/onboarding/health-check',
    { schema: { params: Ws, headers: ActionHeaders, response: { 202: HealthCheckResponse } } },
    async (req, reply) =>
      reply.code(202).send(await press(req, p<Static<typeof Ws>>(req).ws, recheck, {})),
  );
  app.get(
    '/v1/workspaces/:ws/projects/:id/fixers',
    { schema: { params: Item, response: { 200: ProjectFixerList } } },
    async (req) => {
      const { ws, id } = p<Static<typeof Item>>(req);
      return tk.listProjectFixers(db, user(req), ws, id);
    },
  );
  app.get(
    '/v1/workspaces/:ws/tickets',
    { schema: { params: Ws, querystring: TicketListQuery, response: { 200: TicketList } } },
    async (req) =>
      tk.listTickets(
        db,
        user(req),
        p<Static<typeof Ws>>(req).ws,
        req.query as Static<typeof TicketListQuery>,
      ),
  );
  app.get(
    '/v1/workspaces/:ws/tickets/:id',
    { schema: { params: Item, response: Detail } },
    async (req) => {
      const { ws, id } = p<Static<typeof Item>>(req);
      return detail(req, tk.ticketDetail(db, user(req), ws, id));
    },
  );
  app.post(
    '/v1/workspaces/:ws/tickets/:id/review',
    {
      schema: { params: Item, headers: ActionHeaders, body: ReviewRequest, response: Detail },
    },
    async (req) => {
      const { ws, id } = p<Static<typeof Item>>(req);
      const r = req.body as ReviewRequest;
      if (r.decision === 'approve')
        return detail(req, tk.approveTicket(db, user(req), ws, id, r, s, loginClient()));
      await runAction(host, { userId: user(req), ws }, sendBack, sendBackArgs(id, r), {
        key: actionKey(req),
        clientSource: uiSource(),
      });
      return detail(req, tk.ticketDetail(db, user(req), ws, id));
    },
  );
  // 重新开一轮: approved, delivery not started (06 §5.1a)
  app.post(
    '/v1/workspaces/:ws/tickets/:id/reopen',
    { schema: { params: Item, body: ReopenRoundRequest, response: Detail } },
    async (req) => {
      const { ws, id } = p<Static<typeof Item>>(req);
      return detail(req, tk.reopenRound(db, user(req), ws, id, req.body as ReopenRoundRequest));
    },
  );
  // a person's files: the body is the file, read as it comes onto the disk, never whole in memory
  app.register(async (f) => {
    f.removeAllContentTypeParsers();
    f.addContentTypeParser('*', (_req, _payload, done) => done(null));
    const upload = (req: FastifyRequest): Upload => ({
      name: (req.query as Static<typeof UploadAttachmentQuery>).name,
      contentType: req.headers['content-type'] ?? '',
      body: req.raw,
    });
    const schema = (types: readonly string[]) => ({
      params: Item,
      querystring: UploadAttachmentQuery,
      body: { content: Object.fromEntries(types.map((t) => [t, { schema: Type.Any() }])) },
      response: { 200: TicketAttachment },
    });
    // a picture for a send-back or the ticket's AI (M3d-3): read back as an evidence
    f.post(
      '/v1/workspaces/:ws/tickets/:id/attachments',
      { schema: schema(ATTACHMENT_TYPES) },
      async (req) => {
        const { ws, id } = p<Static<typeof Item>>(req);
        return uploadAttachment(db, evidenceDir, user(req), ws, id, upload(req));
      },
    );
  });
  app.post(
    '/v1/workspaces/:ws/tickets/:id/send-to-pc',
    { schema: { params: Item, response: { 200: Ok } } },
    async (req) => {
      const { ws, id } = p<Static<typeof Item>>(req);
      return tk.sendToPc(db, user(req), ws, id);
    },
  );
  app.post(
    '/v1/workspaces/:ws/tickets/:id/complete',
    { schema: { params: Item, body: CompleteTicketRequest, response: Detail } },
    async (req) => {
      const { ws, id } = p<Static<typeof Item>>(req);
      return detail(
        req,
        tk.completeTicket(db, user(req), ws, id, req.body as Static<typeof CompleteTicketRequest>),
      );
    },
  );
  // 「补充后让 Bot 重试」(06 §3.1)
  app.post(
    '/v1/workspaces/:ws/tickets/:id/retry',
    { schema: { params: Item, body: RetryRoundRequest, response: Detail } },
    async (req) => {
      const { ws, id } = p<Static<typeof Item>>(req);
      return detail(
        req,
        tk.retryRound(db, user(req), ws, id, req.body as Static<typeof RetryRoundRequest>),
      );
    },
  );
  // 我来接手 (06 §3.1, §5.6)
  app.get('/v1/workspaces/:ws/tickets/:id/takeover', { schema: { params: Item } }, async (req) => {
    const { ws, id } = p<Static<typeof Item>>(req);
    return takeover.takeoverInfo(db, s, user(req), ws, id);
  });
  app.post('/v1/workspaces/:ws/tickets/:id/takeover', { schema: { params: Item } }, async (req) => {
    const { ws, id } = p<Static<typeof Item>>(req);
    return detail(req, takeover.takeOver(db, s, user(req), ws, id));
  });
  app.post(
    '/v1/workspaces/:ws/tickets/:id/takeover/cancel',
    { schema: { params: Item } },
    async (req) => {
      const { ws, id } = p<Static<typeof Item>>(req);
      return detail(req, takeover.cancelTakeover(db, user(req), ws, id));
    },
  );
  // 停止本轮 / 重新开始 (06 §3.1)
  app.post(
    '/v1/workspaces/:ws/tickets/:id/stop',
    { schema: { params: Item, response: Detail } },
    async (req) => {
      const { ws, id } = p<Static<typeof Item>>(req);
      return detail(req, takeover.stopRound(db, user(req), ws, id));
    },
  );
  app.post(
    '/v1/workspaces/:ws/tickets/:id/restart',
    { schema: { params: Item, response: Detail } },
    async (req) => {
      const { ws, id } = p<Static<typeof Item>>(req);
      return detail(req, takeover.restartStopped(db, user(req), ws, id));
    },
  );
  app.post(
    '/v1/workspaces/:ws/tickets/:id/self-delivery',
    { schema: { params: Item, body: SelfDeliveryRequest } },
    async (req) => {
      const { ws, id } = p<Static<typeof Item>>(req);
      return detail(
        req,
        takeover.selfDeliver(db, s, user(req), ws, id, req.body as SelfDeliveryRequest),
      );
    },
  );
  // 我已在原单确认 (05 step 13, 06 §2.7)
  app.post(
    '/v1/workspaces/:ws/tickets/:id/platform-confirm',
    { schema: { params: Item, body: PlatformConfirmRequest, response: Detail } },
    async (req) => {
      const { ws, id } = p<Static<typeof Item>>(req);
      const { external_id } = req.body as PlatformConfirmRequest;
      return detail(req, tk.confirmPlatform(db, user(req), ws, id, external_id));
    },
  );
  // 同一个问题合到一起 / 不是同一个（06 §16.22 第 18 条）
  app.post(
    '/v1/workspaces/:ws/tickets/:id/merge',
    { schema: { params: Item, body: MergeTicketRequest, response: Detail } },
    async (req) => {
      const { ws, id } = p<Static<typeof Item>>(req);
      return detail(
        req,
        mergeTicket(db, user(req), ws, id, req.body as MergeTicketRequest, same.tellMax),
      );
    },
  );
  app.post(
    '/v1/workspaces/:ws/tickets/:id/not-same',
    { schema: { params: Item, body: NotSameRequest, response: Detail } },
    async (req) => {
      const { ws, id } = p<Static<typeof Item>>(req);
      return detail(req, notSame(db, user(req), ws, id, req.body as NotSameRequest));
    },
  );
  // 原单撤回提醒: 仍然继续修 / 取消这张单 (M2k-1, 06 §3.1)
  app.post(
    '/v1/workspaces/:ws/tickets/:id/source-recall',
    { schema: { params: Item, body: SourceRecallRequest, response: Detail } },
    async (req) => {
      const { ws, id } = p<Static<typeof Item>>(req);
      await decideSourceRecall(db, user(req), ws, id, req.body as SourceRecallRequest);
      return detail(req, tk.ticketDetail(db, user(req), ws, id));
    },
  );
  // 独立复核: one doubt marked, a look that could not be run run again (M2g, 06 §5.7 item 6)
  app.put(
    '/v1/workspaces/:ws/tickets/:id/rounds/:no/second-review/findings/:finding',
    { schema: { params: Finding, body: MarkFindingRequest } },
    async (req) => {
      const { ws, id, no, finding } = p<Static<typeof Finding>>(req);
      await markFinding(db, user(req), ws, id, no, finding, req.body as MarkFindingRequest);
      return detail(req, tk.ticketDetail(db, user(req), ws, id));
    },
  );
  app.post(
    '/v1/workspaces/:ws/tickets/:id/rounds/:no/second-review/retry',
    { schema: { params: Round } },
    async (req) => {
      const { ws, id, no } = p<Static<typeof Round>>(req);
      await retrySecondReview(db, user(req), ws, id, no);
      return detail(req, tk.ticketDetail(db, user(req), ws, id));
    },
  );
  // what a round left for its reviewer: changes, screenshots, step logs (06 §6.2)
  app.get(
    '/v1/workspaces/:ws/tickets/:id/rounds/:no',
    { schema: { params: Round, response: { 200: RoundRecord } } },
    async (req) => {
      const { ws, id, no } = p<Static<typeof Round>>(req);
      return roundRecord(db, user(req), ws, id, no);
    },
  );
  app.put(
    '/v1/workspaces/:ws/tickets/:id/rounds/:no/marks',
    {
      schema: {
        params: Round,
        body: SetReviewMark,
        response: { 200: Type.Object({ seen: Type.Boolean() }) },
      },
    },
    async (req) => {
      const { ws, id, no } = p<Static<typeof Round>>(req);
      return setReviewMark(db, user(req), ws, id, no, req.body as Static<typeof SetReviewMark>);
    },
  );
  // evidence files (screenshots, diff snapshots, step logs): the page loads them with the session's token (fetch → blob URL)
  app.get(
    '/v1/workspaces/:ws/evidence/:id',
    { schema: { params: Item, response: Evidence } },
    async (req, reply) => {
      const { ws, id } = p<Static<typeof Item>>(req);
      const f = await evidenceFile(db, evidenceDir, user(req), ws, id);
      return reply
        .header('content-type', f.contentType)
        .header('cache-control', 'private, max-age=86400, immutable')
        .header('etag', `"${f.sha256}"`)
        .send(fs.createReadStream(f.file));
    },
  );
  app.get(
    '/v1/workspaces/:ws/flows/:id',
    { schema: { params: Item, response: { 200: FlowStatus } } },
    async (req) => {
      const { ws, id } = p<Static<typeof Item>>(req);
      return src.flowStatus(db, user(req), ws, id);
    },
  );
}
