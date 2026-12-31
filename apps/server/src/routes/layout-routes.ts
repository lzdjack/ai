import {
  ActionHeaders,
  LayoutCatalog,
  LayoutCatalogQuery,
  LayoutView,
  LayoutViewQuery,
  LayoutSource,
  LayoutSave,
  LayoutSaved,
  LayoutRevert,
  LayoutVersions,
  LayoutVersionsQuery,
  LayoutPreview,
  LayoutDraft,
  ItemPageView,
} from '@cloudcraft/core-protocol';
import { Type, type Static } from 'typebox';
import type { Action, ActionHost } from '../actions/define.ts';
import { defaultLayout, revertLayout, saveLayout } from '../actions/layout/layouts.ts';
import { runAction } from '../actions/run.ts';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { AccountSettings } from '../service/account-service.ts';
import { verifyAccessToken } from '../service/auth-crypto.ts';
import { ApiFailure } from '../service/errors.ts';
import * as ly from '../service/layout-service.ts';
import type { LayoutContext } from '../service/layout-resolve.ts';
import { pressed } from './action-routes.ts';

const uuid = Type.String({ format: 'uuid' });
const ws = Type.Object({ ws: uuid }),
  slot = Type.Object({ ws: uuid, slot: Type.String() }),
  version = Type.Object({ ...slot.properties, no: Type.Integer({ minimum: 1 }) }),
  draft = Type.Object({ ws: uuid, id: uuid });
const B = '/v1/workspaces/:ws/layouts';
export function layoutRoutes(
  app: FastifyInstance,
  a: AccountSettings,
  deps: Omit<LayoutContext, 'userId' | 'ws'> & ActionHost,
) {
  const params = (r: FastifyRequest) => r.params as Static<typeof version>;
  const ctx = (r: FastifyRequest) => {
    const m = /^Bearer (.+)$/.exec(r.headers.authorization ?? '');
    const userId = m ? verifyAccessToken(a, m[1]!) : null;
    if (!userId) throw new ApiFailure(401, 'auth.unauthenticated');
    return { ...deps, userId, ws: params(r).ws };
  };
  const act = async (r: FastifyRequest, action: Action, args: object) =>
    (await runAction(deps, ctx(r), action, { ...args, slot: params(r).slot }, pressed(r))).result;
  app.get(
    '/v1/workspaces/:ws/item-page',
    { schema: { params: ws, response: { 200: ItemPageView } } },
    async (r) => ly.itemPageView(ctx(r)),
  );
  app.get(
    B + '/catalog',
    { schema: { params: ws, querystring: LayoutCatalogQuery, response: { 200: LayoutCatalog } } },
    async (r) => ly.layoutCatalog(ctx(r), (r.query as Static<typeof LayoutCatalogQuery>).slot),
  );
  app.get(
    B + '/drafts/:id',
    { schema: { params: draft, response: { 200: LayoutDraft } } },
    async (r) => ly.draft(ctx(r), (r.params as Static<typeof draft>).id),
  );
  app.get(
    B + '/:slot/view',
    { schema: { params: slot, querystring: LayoutViewQuery, response: { 200: LayoutView } } },
    async (r) => ly.layoutView(ctx(r), params(r).slot, r.query as Static<typeof LayoutViewQuery>),
  );
  app.get(
    B + '/:slot/source',
    { schema: { params: slot, response: { 200: LayoutSource } } },
    async (r) => ly.source(ctx(r), params(r).slot),
  );
  app.get(
    B + '/:slot/versions',
    {
      schema: { params: slot, querystring: LayoutVersionsQuery, response: { 200: LayoutVersions } },
    },
    async (r) =>
      ly.versions(ctx(r), params(r).slot, (r.query as Static<typeof LayoutVersionsQuery>).cursor),
  );
  app.get(
    B + '/:slot/versions/:no',
    { schema: { params: version, response: { 200: LayoutSource } } },
    async (r) => ly.source(ctx(r), params(r).slot, params(r).no),
  );
  app.post(
    B + '/:slot/preview',
    { schema: { params: slot, body: LayoutPreview, response: { 200: LayoutView } } },
    async (r) => ly.layoutPreview(ctx(r), params(r).slot, r.body as LayoutPreview),
  );
  app.put(
    B + '/:slot',
    {
      schema: {
        params: slot,
        headers: ActionHeaders,
        body: LayoutSave,
        response: { 200: LayoutSaved },
      },
    },
    async (r) => {
      const { spec, note, base_version_no, draft_id } = r.body as LayoutSave;
      return act(r, saveLayout, { spec, note, base_version_no, draft_id });
    },
  );
  app.post(
    B + '/:slot/revert',
    {
      schema: {
        params: slot,
        headers: ActionHeaders,
        body: LayoutRevert,
        response: { 200: LayoutSaved },
      },
    },
    async (r) => act(r, revertLayout, r.body as object),
  );
  app.delete(
    B + '/:slot',
    { schema: { params: slot, headers: ActionHeaders, response: { 204: Type.Null() } } },
    async (r, reply) => {
      await act(r, defaultLayout, {});
      return reply.code(204).send();
    },
  );
}
