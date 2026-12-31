// /v1 routes of the settings pages 执行器, 我的账号 and 全局 AI (docs/01 §10; 06 §2.3, §2.4, §5.4), and
// 项目 → 截图和录像保留 (06 §2.10).
import {
  AI_CAPABILITIES,
  ActionHeaders,
  AiBlockedItem,
  AiBlockedList,
  AiBlockedQuery,
  ReleaseAiBlockedRequest,
  AiEgressEventList,
  AiEgressEventQuery,
  AiEgressView,
  AiSettingsView,
  AiUsageView,
  AiGuardView,
  SetMyAiCapabilitiesRequest,
  SetMyCodeHostWriteRequest,
  UpdateAiEgressRequest,
  UpdateAiGuardRequest,
  CreateRunnerRequest,
  CheckRunnerConnectRequest,
  RunnerConnectCheck,
  RunnerConnectInfo,
  SaveRunnerConnectRequest,
  CreateThisComputerRequest,
  EvidenceRetentionPreviewQuery,
  ProjectNoOwnerPolicyView,
  SaveEvidenceRetentionRequest,
  SaveProjectNoOwnerPolicyRequest,
  EngineScoreQuery,
  SaveEngineRouteRequest,
  RenameRunnerRequest,
  RevokeRunnerRequest,
  RunnerEnrollment,
  RunnerList,
  RunnerSummary,
  SetAiBackupRequest,
  SetAiGatewayRequest,
  SetAiVisionRequest,
  SetRunnerDrainRequest,
  UpdateAiSettingsRequest,
  UpdateRunnerComputersRequest,
  MyCapabilities,
  RevokeRunnerResult,
} from '@cloudcraft/core-protocol';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { Type, type Static } from 'typebox';
import type { Action, ActionHost } from '../actions/define.ts';
import { aiReach } from '../actions/me/account.ts';
import { checkAccount, removeAccount } from '../actions/me/platform-accounts.ts';
import { runAction } from '../actions/run.ts';
import { keepEvidence, noOwner } from '../actions/settings/project.ts';
import {
  addAiRoute,
  changeAiGuard,
  changeAiSettings,
  backupModel,
  modelService,
  noBackupModel,
  serverModel,
  deleteAiRoute,
  editAiRoute,
  revokeAiRule,
} from '../actions/settings/ai.ts';
import {
  aiSites,
  aiVision,
  releaseAiAction,
  sitesArgs,
  tryAi,
} from '../actions/settings/ai-reach.ts';
import {
  checkRunnerAddress,
  drainRunner,
  addRunner,
  renameRunnerAction,
  revokeRunnerAction,
  runnerAddress,
  runnerComputers,
} from '../actions/settings/runners.ts';
import type { AiWaker } from '../ai/wake.ts';
import type { AccountSettings } from '../service/account-service.ts';
import * as egress from '../service/ai-egress-service.ts';
import * as guard from '../service/ai-guard-service.ts';
import * as ai from '../service/ai-settings-service.ts';
import { readAiUsage } from '../service/ai-usage-service.ts';
import * as routes from '../service/engine-route-service.ts';
import { verifyAccessToken } from '../service/auth-crypto.ts';
import { myCapabilities } from '../service/capability-service.ts';
import { ApiFailure } from '../service/errors.ts';
import * as retention from '../service/evidence-retention-service.ts';
import * as ownerPolicy from '../service/project-owner-policy-service.ts';
import type { ModelProxy } from '../service/model-proxy.ts';
import * as admin from '../service/runner-admin-service.ts';
import * as connect from '../service/runner-connect-service.ts';
import type { SourceSettings } from '../service/source-service.ts';
import { pressed } from './action-routes.ts';

const uuid = Type.String({ format: 'uuid' });
const Ws = Type.Object({ ws: uuid });
const Item = Type.Object({ ws: uuid, id: uuid });
type P = Static<typeof Item>;

export function settingsRoutes(
  app: FastifyInstance,
  host: ActionHost,
  a: AccountSettings,
  s: SourceSettings,
  waker: AiWaker,
  proxy?: ModelProxy,
) {
  const { db } = host;
  const user = (req: FastifyRequest): string => {
    const m = /^Bearer (.+)$/.exec(req.headers.authorization ?? '');
    const id = m ? verifyAccessToken(a, m[1]!) : null;
    if (!id) throw new ApiFailure(401, 'auth.unauthenticated');
    return id;
  };
  const p = (req: FastifyRequest) => req.params as P;
  /** 人点了按钮：走操作清单里的那一个 */
  const act = async (req: FastifyRequest, action: Action, args: object) =>
    (await runAction(host, { userId: user(req), ws: p(req).ws }, action, { ...args }, pressed(req)))
      .result;

  // ---------- 执行器 ----------
  const R = '/v1/workspaces/:ws/runners';
  app.get(R, { schema: { params: Ws, response: { 200: RunnerList } } }, async (req) =>
    admin.listRunners(db, user(req), p(req).ws),
  );
  // 执行器连的地址 (01 §14.5)
  const deployment = a.deploymentUrl ?? null;
  app.get(`${R}/connect`, { schema: { params: Ws, response: { 200: RunnerConnectInfo } } }, (req) =>
    connect.runnerConnect(db, deployment, user(req), p(req).ws),
  );
  app.put(
    `${R}/connect`,
    {
      schema: {
        params: Ws,
        headers: ActionHeaders,
        body: SaveRunnerConnectRequest,
        response: { 200: RunnerConnectInfo },
      },
    },
    async (req) => {
      await act(req, runnerAddress, req.body as SaveRunnerConnectRequest);
      return connect.runnerConnect(db, deployment, user(req), p(req).ws);
    },
  );
  app.post(
    `${R}/connect/check`,
    {
      schema: {
        params: Ws,
        headers: ActionHeaders,
        body: CheckRunnerConnectRequest,
        response: { 200: RunnerConnectCheck },
      },
    },
    async (req) =>
      (await act(req, checkRunnerAddress, req.body as CheckRunnerConnectRequest)).found,
  );
  /** 安装命令里的令牌只在这一次的回答里；同一个编号再来，没有第二份可给 */
  const enrolled = async (req: FastifyRequest, args: object): Promise<RunnerEnrollment> => {
    const who = { userId: user(req), ws: p(req).ws };
    const done = await runAction(host, who, addRunner, { ...args }, pressed(req));
    if (done.again) throw new ApiFailure(409, 'runner.already_added');
    const runner = await admin.getRunner(db, who.userId, who.ws, done.result.runner_id as string);
    return { runner, token: done.prepared as string, expires_at: runner.enroll_expires_at! };
  };
  app.post(
    R,
    {
      schema: {
        params: Ws,
        headers: ActionHeaders,
        body: CreateRunnerRequest,
        response: { 201: RunnerEnrollment },
      },
    },
    async (req, reply) =>
      reply.code(201).send(await enrolled(req, req.body as CreateRunnerRequest)),
  );
  app.post(
    `${R}/this-computer`,
    {
      schema: {
        params: Ws,
        headers: ActionHeaders,
        body: CreateThisComputerRequest,
        response: { 201: RunnerEnrollment },
      },
    },
    async (req, reply) => {
      const body = req.body as CreateThisComputerRequest;
      return reply.code(201).send(await enrolled(req, { ...body, this_computer: true }));
    },
  );
  const Changed = { 200: RunnerSummary };
  const runnerAfter = async (req: FastifyRequest, action: Action, args: object) => {
    const { ws, id } = p(req);
    await act(req, action, { runner: id, ...args });
    return admin.getRunner(db, user(req), ws, id);
  };
  app.patch(
    `${R}/:id`,
    {
      schema: {
        params: Item,
        headers: ActionHeaders,
        body: RenameRunnerRequest,
        response: Changed,
      },
    },
    async (req) => runnerAfter(req, renameRunnerAction, req.body as RenameRunnerRequest),
  );
  app.put(
    `${R}/:id/computers`,
    {
      schema: {
        params: Item,
        headers: ActionHeaders,
        body: UpdateRunnerComputersRequest,
        response: Changed,
      },
    },
    async (req) => runnerAfter(req, runnerComputers, req.body as UpdateRunnerComputersRequest),
  );
  app.post(
    `${R}/:id/drain`,
    {
      schema: {
        params: Item,
        headers: ActionHeaders,
        body: SetRunnerDrainRequest,
        response: Changed,
      },
    },
    async (req) =>
      runnerAfter(req, drainRunner, { pause: (req.body as SetRunnerDrainRequest).drain_mode }),
  );
  app.post(
    `${R}/:id/revoke`,
    {
      schema: {
        params: Item,
        headers: ActionHeaders,
        body: RevokeRunnerRequest,
        response: { 200: RevokeRunnerResult },
      },
    },
    async (req) => {
      const args = { runner: p(req).id, ...(req.body as RevokeRunnerRequest) };
      const { exposed } = await act(req, revokeRunnerAction, args);
      return { ok: true, exposed };
    },
  );
  app.get(`${R}/:id/steps`, { schema: { params: Item } }, async (req) =>
    admin.runnerSteps(db, user(req), p(req).ws, p(req).id),
  );

  // ---------- 我的账号 (listing and saving: delivery-routes) ----------
  const Mine = { schema: { params: Item, headers: ActionHeaders } };
  app.post(
    '/v1/workspaces/:ws/me/accounts/:id/verify',
    Mine,
    async (req) => (await act(req, checkAccount, { connector: p(req).id })).check,
  );
  app.delete('/v1/workspaces/:ws/me/accounts/:id', Mine, async (req) => {
    await act(req, removeAccount, { connector: p(req).id });
    return { ok: true };
  });
  app.get(
    '/v1/workspaces/:ws/me/capabilities',
    { schema: { params: Ws, response: { 200: MyCapabilities } } },
    async (req) => myCapabilities(db, user(req), p(req).ws),
  );

  // ---------- 全局 AI ----------
  const AI = '/v1/workspaces/:ws/ai-settings';
  const Ai = { 200: AiSettingsView };
  app.get(AI, { schema: { params: Ws, response: Ai } }, async (req) =>
    ai.getAiSettings(db, proxy, user(req), p(req).ws),
  );
  app.get(
    '/v1/workspaces/:ws/ai-usage',
    { schema: { params: Ws, response: { 200: AiUsageView } } },
    async (req) => readAiUsage(db, user(req), p(req).ws),
  );
  app.patch(
    AI,
    {
      schema: { params: Ws, headers: ActionHeaders, body: UpdateAiSettingsRequest, response: Ai },
    },
    async (req) => {
      await act(req, changeAiSettings, req.body as UpdateAiSettingsRequest);
      return ai.getAiSettings(db, proxy, user(req), p(req).ws);
    },
  );
  app.put(
    `${AI}/gateway`,
    { schema: { params: Ws, headers: ActionHeaders, body: SetAiGatewayRequest, response: Ai } },
    async (req) => {
      const { gateway, rev } = req.body as SetAiGatewayRequest;
      await act(req, gateway ? modelService : serverModel, { ...gateway, rev });
      return ai.getAiSettings(db, proxy, user(req), p(req).ws);
    },
  );
  app.put(
    `${AI}/backup`,
    { schema: { params: Ws, headers: ActionHeaders, body: SetAiBackupRequest, response: Ai } },
    async (req) => {
      const { backup, rev } = req.body as SetAiBackupRequest;
      if (backup) await act(req, backupModel, { ...backup, rev });
      else await act(req, noBackupModel, { rev });
      return ai.getAiSettings(db, proxy, user(req), p(req).ws);
    },
  );
  app.post(
    `${AI}/try`,
    { schema: { params: Ws, headers: ActionHeaders } },
    async (req) => (await act(req, tryAi, {})).try,
  );
  app.put(
    `${AI}/vision`,
    { schema: { params: Ws, headers: ActionHeaders, body: SetAiVisionRequest } },
    async (req) => {
      const { error, said } = await act(req, aiVision, req.body as SetAiVisionRequest);
      return { settings: await ai.getAiSettings(db, proxy, user(req), p(req).ws), error, said };
    },
  );

  // ---------- 全局 AI · 服务端电脑的出网规则 (AC4d-3) ----------
  const E = '/v1/workspaces/:ws/ai-egress';
  const Egress = { 200: AiEgressView };
  app.get(E, { schema: { params: Ws, response: Egress } }, async (req) =>
    egress.getAiEgress(db, user(req), p(req).ws),
  );
  app.put(
    E,
    {
      schema: { params: Ws, headers: ActionHeaders, body: UpdateAiEgressRequest, response: Egress },
    },
    async (req) => {
      await act(req, aiSites, sitesArgs(req.body as UpdateAiEgressRequest));
      return egress.getAiEgress(db, user(req), p(req).ws);
    },
  );

  app.get(
    `${E}/events`,
    {
      schema: { params: Ws, querystring: AiEgressEventQuery, response: { 200: AiEgressEventList } },
    },
    async (req) =>
      egress.listAiEgressEvents(db, user(req), p(req).ws, req.query as AiEgressEventQuery),
  );

  // ---------- 全局 AI · AI 同事能做什么 (AC4) ----------
  const G = '/v1/workspaces/:ws/ai-guard';
  const Guard = { 200: AiGuardView };
  app.get(G, { schema: { params: Ws, response: Guard } }, async (req) =>
    guard.getAiGuard(db, user(req), p(req).ws),
  );
  app.put(
    G,
    { schema: { params: Ws, headers: ActionHeaders, body: UpdateAiGuardRequest, response: Guard } },
    async (req) => {
      const { rev, guard: g } = req.body as UpdateAiGuardRequest;
      await act(req, changeAiGuard, { ...g, rev });
      return guard.getAiGuard(db, user(req), p(req).ws);
    },
  );
  app.put(
    `${G}/mine`,
    {
      schema: {
        params: Ws,
        headers: ActionHeaders,
        body: SetMyAiCapabilitiesRequest,
        response: Guard,
      },
    },
    async (req) => {
      const { off } = req.body as SetMyAiCapabilitiesRequest;
      const on = Object.fromEntries(AI_CAPABILITIES.map((c) => [c, !off.includes(c)]));
      await act(req, aiReach, on);
      return guard.getAiGuard(db, user(req), p(req).ws);
    },
  );
  app.put(
    `${G}/mine/code-host-write`,
    {
      schema: {
        params: Ws,
        headers: ActionHeaders,
        body: SetMyCodeHostWriteRequest,
        response: Guard,
      },
    },
    async (req) => {
      const { on, acknowledged } = req.body as SetMyCodeHostWriteRequest;
      if (on && !acknowledged) throw new ApiFailure(400, 'ai.code_host_write_unacknowledged');
      await act(req, aiReach, { code_host_write: on });
      return guard.getAiGuard(db, user(req), p(req).ws);
    },
  );
  app.delete(
    `${G}/rules/:id`,
    { schema: { params: Item, headers: ActionHeaders, response: Guard } },
    async (req) => {
      await act(req, revokeAiRule, { rule: p(req).id });
      return guard.getAiGuard(db, user(req), p(req).ws);
    },
  );
  app.get(
    `${G}/blocked`,
    { schema: { params: Ws, querystring: AiBlockedQuery, response: { 200: AiBlockedList } } },
    async (req) => guard.listAiBlocked(db, user(req), p(req).ws, req.query as AiBlockedQuery),
  );
  app.post(
    `${G}/blocked/:id/release`,
    {
      schema: {
        params: Item,
        headers: ActionHeaders,
        body: ReleaseAiBlockedRequest,
        response: { 200: AiBlockedItem },
      },
    },
    async (req) => {
      const { id } = p(req);
      await act(req, releaseAiAction, { blocked: id, ...(req.body as ReleaseAiBlockedRequest) });
      return guard.aiBlockedItem(db, user(req), p(req).ws, id);
    },
  );

  // ---------- 全局 AI · 按单选模型 (M2f-2) ----------
  const RT = '/v1/workspaces/:ws/engine-routes';
  const RevQuery = Type.Object({ rev: Type.Integer({ minimum: 0 }) });
  app.get(RT, { schema: { params: Ws } }, async (req) =>
    routes.listEngineRoutes(db, proxy, user(req), p(req).ws),
  );
  app.get(`${RT}/score`, { schema: { params: Ws, querystring: EngineScoreQuery } }, async (req) =>
    routes.compareEngineScores(db, proxy, user(req), p(req).ws, req.query as EngineScoreQuery),
  );
  const routeAfter = async (req: FastifyRequest, action: Action, args: object) => {
    await act(req, action, args);
    return routes.listEngineRoutes(db, proxy, user(req), p(req).ws);
  };
  const saved = (req: FastifyRequest) => {
    const { rev, project_id, repo_id, ...r } = req.body as SaveEngineRouteRequest;
    return { rev, project: project_id, repo: repo_id, ...r };
  };
  app.post(
    RT,
    { schema: { params: Ws, headers: ActionHeaders, body: SaveEngineRouteRequest } },
    async (req) => routeAfter(req, addAiRoute, saved(req)),
  );
  app.put(
    `${RT}/:id`,
    { schema: { params: Item, headers: ActionHeaders, body: SaveEngineRouteRequest } },
    async (req) => routeAfter(req, editAiRoute, { route: p(req).id, ...saved(req) }),
  );
  app.delete(
    `${RT}/:id`,
    { schema: { params: Item, headers: ActionHeaders, querystring: RevQuery } },
    async (req) =>
      routeAfter(req, deleteAiRoute, {
        route: p(req).id,
        rev: (req.query as Static<typeof RevQuery>).rev,
      }),
  );

  // ---------- 项目 → 截图和录像保留 ----------
  const ER = '/v1/workspaces/:ws/projects/:id/evidence-retention';
  app.get(ER, { schema: { params: Item } }, async (req) =>
    retention.evidenceRetention(db, user(req), p(req).ws, p(req).id),
  );
  app.get(
    `${ER}/preview`,
    { schema: { params: Item, querystring: EvidenceRetentionPreviewQuery } },
    async (req) =>
      retention.previewEvidenceRetention(
        db,
        user(req),
        p(req).ws,
        p(req).id,
        req.query as Static<typeof EvidenceRetentionPreviewQuery>,
      ),
  );
  app.put(
    ER,
    { schema: { params: Item, headers: ActionHeaders, body: SaveEvidenceRetentionRequest } },
    async (req) => {
      const { ws, id } = p(req);
      const args = { project: id, ...(req.body as Static<typeof SaveEvidenceRetentionRequest>) };
      await act(req, keepEvidence, args);
      return retention.evidenceRetention(db, user(req), ws, id);
    },
  );

  // ---------- 项目 → 没负责人的单（06 §16.18.3、§16.18.9） ----------
  const NO = '/v1/workspaces/:ws/projects/:id/no-owner-policy';
  app.get(
    NO,
    { schema: { params: Item, response: { 200: ProjectNoOwnerPolicyView } } },
    async (req) => ownerPolicy.getProjectNoOwnerPolicy(db, user(req), p(req).ws, p(req).id),
  );
  app.put(
    NO,
    {
      schema: {
        params: Item,
        headers: ActionHeaders,
        body: SaveProjectNoOwnerPolicyRequest,
        response: { 200: ProjectNoOwnerPolicyView },
      },
    },
    async (req) => {
      const { ws, id } = p(req);
      const { policy, fallback_owner_user_id, rev } = req.body as SaveProjectNoOwnerPolicyRequest;
      const args = { project: id, policy, owner: fallback_owner_user_id ?? undefined, rev };
      await act(req, noOwner, args);
      return ownerPolicy.getProjectNoOwnerPolicy(db, user(req), ws, id);
    },
  );
}
