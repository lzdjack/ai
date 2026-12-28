// /v1 routes of intake (docs/06 §4, §10.3): triggers and their preview, collection state,
// external identities and identity issues.
import {
  ActionHeaders,
  BindIdentityRequest,
  CollectStatusList,
  PreviewTriggerRequest,
  ResolveIdentityIssueRequest,
  IdentityIssueList,
  IdentityIssueRow,
  SaveTicketFieldsRequest,
  SaveTicketFieldsResponse,
  SaveTriggerRequest,
  SourceFieldList,
  TicketFieldFilters,
  TriggerList,
  DeleteConfigQuery,
} from '@cloudcraft/core-protocol';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { Type, type Static } from 'typebox';
import type { Action, ActionHost } from '../actions/define.ts';
import { linkIdentity, unknownPerson, unlinkIdentity } from '../actions/members/identities.ts';
import { runAction } from '../actions/run.ts';
import { collectNowAction, deleteTriggerAction } from '../actions/settings/connectors.ts';
import { saveRule, ticketFields, trialCollect } from '../actions/settings/intake.ts';
import type { AccountSettings } from '../service/account-service.ts';
import { pressed } from './action-routes.ts';
import { verifyAccessToken } from '../service/auth-crypto.ts';
import { ApiFailure } from '../service/errors.ts';
import * as ik from '../service/intake-service.ts';
import * as sf from '../service/source-field-service.ts';
import type { SourceSettings } from '../service/source-service.ts';

const Ws = Type.Object({ ws: Type.String({ format: 'uuid' }) });
const Item = Type.Object({
  ws: Type.String({ format: 'uuid' }),
  id: Type.String({ format: 'uuid' }),
});
type ItemP = Static<typeof Item>;
const DeleteTriggerQuery = Type.Pick(DeleteConfigQuery, ['reason'], {
  additionalProperties: false,
});

export function intakeRoutes(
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
  const p = <T>(req: FastifyRequest) => req.params as T;
  const act = async (req: FastifyRequest, action: Action, args: object) =>
    (
      await runAction(
        host,
        { userId: user(req), ws: p<{ ws: string }>(req).ws },
        action,
        { ...args },
        pressed(req),
      )
    ).result;

  // triggers of one ticket-source connector (connector drawer, section 2)
  app.get(
    '/v1/workspaces/:ws/connectors/:id/triggers',
    { schema: { params: Item, response: { 200: TriggerList } } },
    async (req) => ik.listTriggers(db, s, user(req), p<ItemP>(req).ws, p<ItemP>(req).id),
  );
  app.put(
    '/v1/workspaces/:ws/connectors/:id/triggers',
    { schema: { params: Item, headers: ActionHeaders, body: SaveTriggerRequest } },
    async (req) => {
      const { ws, id } = p<ItemP>(req);
      const saved = await act(req, saveRule, { connector: id, rule: req.body });
      const { items } = await ik.listTriggers(db, s, user(req), ws, id);
      return items.find((t) => t.id === saved.id);
    },
  );
  app.delete(
    '/v1/workspaces/:ws/triggers/:id',
    { schema: { params: Item, headers: ActionHeaders, querystring: DeleteTriggerQuery } },
    async (req) => {
      const { event_id } = await act(req, deleteTriggerAction, {
        rule: p<ItemP>(req).id,
        ...(req.query as object),
      });
      return { ok: true, event_id };
    },
  );
  app.post(
    '/v1/workspaces/:ws/connectors/:id/triggers/preview',
    { schema: { params: Item, headers: ActionHeaders, body: PreviewTriggerRequest } },
    async (req) =>
      (await act(req, trialCollect, { connector: p<ItemP>(req).id, rule: req.body })).preview,
  );
  // the platform's custom fields brought with its reports (06 §4.8)
  app.get(
    '/v1/workspaces/:ws/connectors/:id/source-fields',
    { schema: { params: Item, response: { 200: SourceFieldList } } },
    async (req) => sf.listSourceFields(db, s, user(req), p<ItemP>(req).ws, p<ItemP>(req).id),
  );
  app.put(
    '/v1/workspaces/:ws/connectors/:id/ticket-fields',
    {
      schema: {
        params: Item,
        headers: ActionHeaders,
        body: SaveTicketFieldsRequest,
        response: { 200: SaveTicketFieldsResponse },
      },
    },
    async (req) =>
      (
        await act(req, ticketFields, {
          connector: p<ItemP>(req).id,
          ...(req.body as SaveTicketFieldsRequest),
        })
      ).saved,
  );
  app.get(
    '/v1/workspaces/:ws/tickets/field-filters',
    { schema: { params: Ws, response: { 200: TicketFieldFilters } } },
    async (req) => sf.ticketFieldFilters(db, user(req), p<Static<typeof Ws>>(req).ws),
  );
  app.get(
    '/v1/workspaces/:ws/connectors/:id/remote-projects',
    { schema: { params: Item } },
    async (req) => ik.remoteProjects(db, s, user(req), p<ItemP>(req).ws, p<ItemP>(req).id),
  );
  app.post(
    '/v1/workspaces/:ws/connectors/:id/collect',
    { schema: { params: Item, headers: ActionHeaders } },
    async (req) => {
      await act(req, collectNowAction, { connector: p<ItemP>(req).id });
      return { ok: true };
    },
  );

  // 设置 → 来源采集
  app.get(
    '/v1/workspaces/:ws/intake/sources',
    { schema: { params: Ws, response: { 200: CollectStatusList } } },
    async (req) => ik.collectStatus(db, user(req), p<Static<typeof Ws>>(req).ws),
  );
  app.get('/v1/workspaces/:ws/intake/recent', { schema: { params: Ws } }, async (req) =>
    ik.recentIntake(db, user(req), p<Static<typeof Ws>>(req).ws),
  );

  // 成员与身份
  app.get('/v1/workspaces/:ws/identities', { schema: { params: Ws } }, async (req) =>
    ik.listIdentities(db, user(req), p<Static<typeof Ws>>(req).ws),
  );
  app.post(
    '/v1/workspaces/:ws/identities',
    { schema: { params: Ws, headers: ActionHeaders, body: BindIdentityRequest } },
    async (req) => {
      const { user_id, connector_id, ...account } = req.body as Static<typeof BindIdentityRequest>;
      const args = { member: user_id, connector: connector_id, ...account };
      const { identity_id } = await act(req, linkIdentity, args);
      return ik.readIdentity(db, user(req), p<ItemP>(req).ws, identity_id as string);
    },
  );
  app.delete(
    '/v1/workspaces/:ws/identities/:id',
    { schema: { params: Item, headers: ActionHeaders } },
    async (req) => {
      await act(req, unlinkIdentity, { identity: p<ItemP>(req).id });
      return { ok: true };
    },
  );
  app.get(
    '/v1/workspaces/:ws/identity-issues',
    { schema: { params: Ws, response: { 200: IdentityIssueList } } },
    async (req) => ik.listIdentityIssues(db, user(req), p<Static<typeof Ws>>(req).ws),
  );
  app.post(
    '/v1/workspaces/:ws/identity-issues/:id/resolve',
    {
      schema: {
        params: Item,
        headers: ActionHeaders,
        body: ResolveIdentityIssueRequest,
        response: { 200: IdentityIssueRow },
      },
    },
    async (req) => {
      const { ws, id } = p<ItemP>(req);
      const { action, user_id, reason } = req.body as {
        action: string;
        user_id?: string;
        reason?: string;
      };
      await act(req, unknownPerson, { issue: id, do: action, member: user_id, reason });
      return ik.readIdentityIssue(db, user(req), ws, id);
    },
  );
}
