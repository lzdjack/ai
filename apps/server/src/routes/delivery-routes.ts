// /v1 routes of the delivery segment (docs/06 §3.3; 05 steps 5–12), personal accounts (设置 → 我的账号)
// and a project's release settings (06 §2.4 release_configs).
import {
  ActionHeaders,
  ApprovalRequest,
  DeliveryQuery,
  MergeReviewRequest,
  ReleaseConfigRequest,
  RetestRequest,
  RetryDeliveryRequest,
  SavePersonalAccountRequest,
  StartTestReleaseRequest,
  DeliveryView,
  Ok,
  PersonalAccountList,
  ReleaseList,
  ReleaseSettingsView,
  SavedPersonalAccount,
  StartedTestRelease,
} from '@cloudcraft/core-protocol';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { Type, type Static, type TSchema } from 'typebox';
import type { Action, ActionHost } from '../actions/define.ts';
import { runAction } from '../actions/run.ts';
import { saveAccount } from '../actions/me/platform-accounts.ts';
import { letGo, retest } from '../actions/release/decide.ts';
import { approveMerge, rejectMerge } from '../actions/release/merge.ts';
import { mergeMain, retryStep, toProduction } from '../actions/release/production.ts';
import { toTest } from '../actions/release/to-test.ts';
import type { AccountSettings } from '../service/account-service.ts';
import { verifyAccessToken } from '../service/auth-crypto.ts';
import * as dl from '../service/delivery-service.ts';
import { ApiFailure } from '../service/errors.ts';
import { listPersonalAccounts } from '../service/personal-accounts.ts';
import { releaseSetup } from '../actions/settings/release.ts';
import { actionKey, pressed } from './action-routes.ts';
import { releaseSettings } from '../service/release-config-service.ts';
import { releaseList } from '../service/release-list-service.ts';
import { uiSource } from '../service/request-source.ts';
import type { SourceSettings } from '../service/source-service.ts';

const Ws = Type.Object({ ws: Type.String({ format: 'uuid' }) });
const Item = Type.Object({
  ws: Type.String({ format: 'uuid' }),
  id: Type.String({ format: 'uuid' }),
});
export function deliveryRoutes(
  app: FastifyInstance,
  host: ActionHost,
  a: AccountSettings,
  s: SourceSettings,
) {
  const { db } = host;
  const user = (req: FastifyRequest): string => {
    const m = /^Bearer (.+)$/.exec(req.headers.authorization ?? '');
    const id = m ? verifyAccessToken(a, m[1]!) : null;
    if (!id) throw new ApiFailure(401, 'auth.unauthenticated');
    return id;
  };
  const item = (req: FastifyRequest) => req.params as Static<typeof Item>;
  const T = '/v1/workspaces/:ws/tickets/:id/delivery';
  const Done = { 200: Ok };

  app.get(
    '/v1/workspaces/:ws/releases',
    { schema: { params: Ws, response: { 200: ReleaseList } } },
    async (req) => releaseList(db, user(req), (req.params as Static<typeof Ws>).ws),
  );
  app.get(
    T,
    { schema: { params: Item, querystring: DeliveryQuery, response: { 200: DeliveryView } } },
    async (req) => {
      const { ws, id } = item(req);
      const { round_no } = req.query as Static<typeof DeliveryQuery>;
      return dl.deliveryView(db, user(req), ws, id, round_no);
    },
  );
  app.post(
    `${T}/test`,
    {
      schema: {
        params: Item,
        headers: ActionHeaders,
        body: StartTestReleaseRequest,
        response: { 200: StartedTestRelease },
      },
    },
    async (req) => {
      const { ws, id } = item(req);
      const r = req.body as Static<typeof StartTestReleaseRequest>;
      const args = {
        item: id,
        round: r.round_no,
        straight: true,
        ...(r.environment_id ? { environment: r.environment_id } : {}),
        ...(r.tester_id ? { tester: r.tester_id } : {}),
      };
      const { result } = await runAction(host, { userId: user(req), ws }, toTest, args, {
        key: actionKey(req),
        clientSource: uiSource(),
      });
      return result as Static<typeof StartedTestRelease>;
    },
  );
  /** 发布里等人点的几步：和说话做的是同一个操作 */
  const button = (
    path: string,
    body: TSchema | null,
    pick: (body: Record<string, unknown>) => readonly [Action, Record<string, unknown>],
  ) =>
    app.post(
      `${T}/${path}`,
      {
        schema: { params: Item, headers: ActionHeaders, ...(body ? { body } : {}), response: Done },
      },
      async (req) => {
        const { ws, id } = item(req);
        const [action, args] = pick((req.body ?? {}) as Record<string, unknown>);
        await runAction(
          host,
          { userId: user(req), ws },
          action,
          { item: id, ...args },
          { key: actionKey(req), clientSource: uiSource() },
        );
        return { ok: true as const };
      },
    );
  button('merge-review', MergeReviewRequest, (b) => {
    const { decision, expected_head_sha, comment, restart_from } = b as Static<
      typeof MergeReviewRequest
    >;
    const seen = { head: expected_head_sha };
    return decision === 'approve'
      ? [approveMerge, { ...seen, comment }]
      : [rejectMerge, { ...seen, comment: comment ?? '', restart_from }];
  });
  button('retest', RetestRequest, (b) => [retest, b]);
  button('approval', ApprovalRequest, (b) => [letGo, b]);
  button('main', null, () => [mergeMain, {}]);
  button('production', null, () => [toProduction, {}]);
  button('retry', RetryDeliveryRequest, (b) => [retryStep, b]);

  app.get(
    '/v1/workspaces/:ws/me/accounts',
    { schema: { params: Ws, response: { 200: PersonalAccountList } } },
    async (req) => ({
      items: await listPersonalAccounts(db, s, user(req), (req.params as Static<typeof Ws>).ws),
    }),
  );
  app.put(
    '/v1/workspaces/:ws/me/accounts/:id',
    {
      schema: {
        params: Item,
        headers: ActionHeaders,
        body: SavePersonalAccountRequest,
        response: { 200: SavedPersonalAccount },
      },
    },
    async (req) => {
      const { ws, id } = item(req);
      const { credential } = req.body as Static<typeof SavePersonalAccountRequest>;
      const { result } = await runAction(
        host,
        { userId: user(req), ws },
        saveAccount,
        { connector: id, credential },
        pressed(req),
      );
      return { connector_id: id, identity: result.identity };
    },
  );
  const RC = '/v1/workspaces/:ws/projects/:id/release-config';
  app.get(RC, { schema: { params: Item, response: { 200: ReleaseSettingsView } } }, async (req) => {
    const { ws, id } = item(req);
    return releaseSettings(db, user(req), ws, id);
  });
  app.put(
    RC,
    {
      schema: {
        params: Item,
        headers: ActionHeaders,
        body: ReleaseConfigRequest,
        response: Done,
      },
    },
    async (req) => {
      const { ws, id } = item(req);
      const { repo_id, provider_connector_id, target_ref, ...rest } =
        req.body as ReleaseConfigRequest;
      const args = {
        project: id,
        repo: repo_id,
        ...(provider_connector_id === undefined ? {} : { connector: provider_connector_id }),
        ...(provider_connector_id ? { target_ref: target_ref ?? {} } : {}),
        ...rest,
      };
      await runAction(host, { userId: user(req), ws }, releaseSetup, args, pressed(req));
      return { ok: true as const };
    },
  );
}
