// /v1 routes of intake (docs/06 §4, §10.3): triggers and their preview, collection state, unmatched
// reports, external identities and identity issues.
import {
  BindIdentityRequest,
  CollectStatusList,
  PreviewTriggerRequest,
  ResolveIdentityIssueRequest,
  IdentityIssueList,
  IdentityIssueRow,
  ResolveUnmatchedRequest,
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
import type { Db } from '../db/client.ts';
import type { AccountSettings } from '../service/account-service.ts';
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

export function intakeRoutes(app: FastifyInstance, db: Db, a: AccountSettings, s: SourceSettings) {
  const user = (req: FastifyRequest): string => {
    const m = /^Bearer (.+)$/.exec(req.headers.authorization ?? '');
    const id = m ? verifyAccessToken(a, m[1]!) : null;
    if (!id) throw new ApiFailure(401, 'auth.unauthenticated');
    return id;
  };
  const p = <T>(req: FastifyRequest) => req.params as T;

  // triggers of one ticket-source connector (connector drawer, section 2)
  app.get(
    '/v1/workspaces/:ws/connectors/:id/triggers',
    { schema: { params: Item, response: { 200: TriggerList } } },
    async (req) => ik.listTriggers(db, s, user(req), p<ItemP>(req).ws, p<ItemP>(req).id),
  );
  app.put(
    '/v1/workspaces/:ws/connectors/:id/triggers',
    { schema: { params: Item, body: SaveTriggerRequest } },
    async (req) =>
      ik.saveTrigger(db, s, user(req), p<ItemP>(req).ws, p<ItemP>(req).id, req.body as never),
  );
  app.delete(
    '/v1/workspaces/:ws/triggers/:id',
    { schema: { params: Item, querystring: DeleteConfigQuery } },
    async (req) =>
      ik.deleteTrigger(db, user(req), p<ItemP>(req).ws, p<ItemP>(req).id, req.query as never),
  );
  app.post(
    '/v1/workspaces/:ws/connectors/:id/triggers/preview',
    { schema: { params: Item, body: PreviewTriggerRequest } },
    async (req) =>
      ik.previewTrigger(
        db,
        s,
        user(req),
        p<ItemP>(req).ws,
        p<ItemP>(req).id,
        req.body as PreviewTriggerRequest,
      ),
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
        body: SaveTicketFieldsRequest,
        response: { 200: SaveTicketFieldsResponse },
      },
    },
    async (req) =>
      sf.saveTicketFields(
        db,
        s,
        user(req),
        p<ItemP>(req).ws,
        p<ItemP>(req).id,
        req.body as SaveTicketFieldsRequest,
      ),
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
  app.post('/v1/workspaces/:ws/connectors/:id/collect', { schema: { params: Item } }, async (req) =>
    ik.collectNow(db, s, user(req), p<ItemP>(req).ws, p<ItemP>(req).id),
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
  app.get('/v1/workspaces/:ws/intake/unmatched', { schema: { params: Ws } }, async (req) =>
    ik.listUnmatched(db, user(req), p<Static<typeof Ws>>(req).ws),
  );
  app.post(
    '/v1/workspaces/:ws/intake/unmatched/:id/resolve',
    { schema: { params: Item, body: ResolveUnmatchedRequest } },
    async (req) =>
      ik.resolveUnmatched(db, user(req), p<ItemP>(req).ws, p<ItemP>(req).id, req.body as never),
  );

  // 成员与身份
  app.get('/v1/workspaces/:ws/identities', { schema: { params: Ws } }, async (req) =>
    ik.listIdentities(db, user(req), p<Static<typeof Ws>>(req).ws),
  );
  app.post(
    '/v1/workspaces/:ws/identities',
    { schema: { params: Ws, body: BindIdentityRequest } },
    async (req) => ik.bindIdentity(db, user(req), p<Static<typeof Ws>>(req).ws, req.body as never),
  );
  app.delete('/v1/workspaces/:ws/identities/:id', { schema: { params: Item } }, async (req) =>
    ik.unbindIdentity(db, user(req), p<ItemP>(req).ws, p<ItemP>(req).id),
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
        body: ResolveIdentityIssueRequest,
        response: { 200: IdentityIssueRow },
      },
    },
    async (req) =>
      ik.resolveIdentityIssue(db, user(req), p<ItemP>(req).ws, p<ItemP>(req).id, req.body as never),
  );
}
