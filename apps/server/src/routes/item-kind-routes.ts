import {
  ActionHeaders,
  AddItemKind,
  ItemFieldFilters,
  ItemFieldsUsed,
  ItemKindChanged,
  ItemKindList,
  ItemKindOpen,
  ItemKindVersions,
  ItemKindVersionsQuery,
  RevertItemKind,
  SaveItemKind,
  SwitchItemKind,
  TicketKind,
} from '@cloudcraft/core-protocol';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { Type, type Static } from 'typebox';
import type { Action, ActionHost } from '../actions/define.ts';
import { kindAdd, kindDelete, kindEdit, kindRevert, kindSwitch } from '../actions/item/kinds.ts';
import { runAction } from '../actions/run.ts';
import type { AccountSettings } from '../service/account-service.ts';
import { verifyAccessToken } from '../service/auth-crypto.ts';
import { ApiFailure } from '../service/errors.ts';
import { kindFilters } from '../service/item-field-service.ts';
import { fieldsUsed, kindOpen, kindVersions, listKinds } from '../service/item-kind-service.ts';
import { pressed } from './action-routes.ts';

const ws = Type.Object({ ws: Type.String({ format: 'uuid' }) });
const one = Type.Object({ ...ws.properties, kind: TicketKind });
const B = '/v1/workspaces/:ws/item-kinds';

export function itemKindRoutes(app: FastifyInstance, host: ActionHost, a: AccountSettings) {
  const params = (r: FastifyRequest) => r.params as Static<typeof one>;
  const who = (r: FastifyRequest) => {
    const m = /^Bearer (.+)$/.exec(r.headers.authorization ?? '');
    const userId = m ? verifyAccessToken(a, m[1]!) : null;
    if (!userId) throw new ApiFailure(401, 'auth.unauthenticated');
    return { userId, ws: params(r).ws };
  };
  const act = async (r: FastifyRequest, action: Action, args: object) => {
    const done = await runAction(host, who(r), action, { ...args }, pressed(r));
    return { kind: String(done.result.kind), run_id: done.runId };
  };
  const changing = { headers: ActionHeaders, response: { 200: ItemKindChanged } };

  app.get(B, { schema: { params: ws, response: { 200: ItemKindList } } }, (r) => {
    const w = who(r);
    return listKinds(host.db, w.userId, w.ws);
  });
  app.post(B, { schema: { params: ws, body: AddItemKind, ...changing } }, (r) =>
    act(r, kindAdd, r.body as AddItemKind),
  );
  app.put(B + '/:kind', { schema: { params: one, body: SaveItemKind, ...changing } }, (r) =>
    act(r, kindEdit, { ...(r.body as SaveItemKind), kind: params(r).kind }),
  );
  app.put(B + '/:kind/on', { schema: { params: one, body: SwitchItemKind, ...changing } }, (r) =>
    act(r, kindSwitch, { ...(r.body as SwitchItemKind), kind: params(r).kind }),
  );
  app.delete(B + '/:kind', { schema: { params: one, ...changing } }, (r) =>
    act(r, kindDelete, { kind: params(r).kind }),
  );
  app.post(
    B + '/:kind/revert',
    { schema: { params: one, body: RevertItemKind, ...changing } },
    (r) => act(r, kindRevert, { ...(r.body as RevertItemKind), kind: params(r).kind }),
  );
  app.get(B + '/:kind/open', { schema: { params: one, response: { 200: ItemKindOpen } } }, (r) => {
    const w = who(r);
    return kindOpen(host.db, w.userId, w.ws, params(r).kind);
  });
  app.get(
    B + '/:kind/fields',
    { schema: { params: one, response: { 200: ItemFieldsUsed } } },
    (r) => {
      const w = who(r);
      return fieldsUsed(host.db, w.userId, w.ws, params(r).kind);
    },
  );
  app.get(
    B + '/:kind/filters',
    { schema: { params: one, response: { 200: ItemFieldFilters } } },
    (r) => {
      const w = who(r);
      return kindFilters(host.db, w.userId, w.ws, params(r).kind);
    },
  );
  app.get(
    B + '/:kind/versions',
    {
      schema: {
        params: one,
        querystring: ItemKindVersionsQuery,
        response: { 200: ItemKindVersions },
      },
    },
    (r) => {
      const w = who(r);
      const { cursor } = r.query as Static<typeof ItemKindVersionsQuery>;
      return kindVersions(host.db, w.userId, w.ws, params(r).kind, cursor);
    },
  );
}
