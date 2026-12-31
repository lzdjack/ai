// 操作清单给页面用的两处（docs/10 §3.5、§4.3）：「能做的操作」列表，点了卡上的按钮。
import crypto from 'node:crypto';
import {
  ACTION_KEY_HEADER,
  ActionHeaders,
  ActionList,
  CardPressRequest,
  CardPressResult,
  DidList,
  DidQuery,
  SwitchActionRequest,
  UndoRunsRequest,
} from '@cloudcraft/core-protocol';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { Type, type Static } from 'typebox';
import type { ActionHost } from '../actions/define.ts';
import { didOf, switchAiAction, undoAll } from '../actions/index.ts';
import { runAction } from '../actions/run.ts';
import { listActions } from '../actions/view.ts';
import { pressCard } from '../ai/card-press.ts';
import type { AccountSettings } from '../service/account-service.ts';
import { verifyAccessToken } from '../service/auth-crypto.ts';
import { ApiFailure } from '../service/errors.ts';
import { localeOf } from '../service/i18n.ts';
import type { LayoutContext } from '../service/layout-resolve.ts';
import { uiSource } from '../service/request-source.ts';
import { inWorkspace } from '../service/iam-service.ts';

const Ws = Type.Object({ ws: Type.String({ format: 'uuid' }) });

/** 这次操作的编号（docs/10 §13.2）：客户端每次点击带一个，网络不好重送时不变；没带的当成一次新的 */
export function actionKey(req: FastifyRequest): string {
  const key = req.headers[ACTION_KEY_HEADER];
  if (key === undefined) return crypto.randomUUID();
  if (typeof key !== 'string' || !key.trim() || key.length > 200)
    throw new ApiFailure(400, 'action.bad_key');
  return key;
}

/** 人在页面上点的 */
export const pressed = (req: FastifyRequest) => ({ key: actionKey(req), clientSource: uiSource() });

export function actionRoutes(
  app: FastifyInstance,
  a: AccountSettings,
  deps: Omit<LayoutContext, 'userId' | 'ws'> & ActionHost,
) {
  const who = (req: FastifyRequest) => {
    const m = /^Bearer (.+)$/.exec(req.headers.authorization ?? '');
    const userId = m ? verifyAccessToken(a, m[1]!) : null;
    if (!userId) throw new ApiFailure(401, 'auth.unauthenticated');
    return { userId, ws: (req.params as Static<typeof Ws>).ws };
  };
  const locale = (req: FastifyRequest) => localeOf(req.headers['accept-language']);

  app.get(
    '/v1/workspaces/:ws/actions',
    { schema: { params: Ws, response: { 200: ActionList } } },
    async (req) => {
      const { userId, ws } = who(req);
      return inWorkspace(deps.db, userId, ws, (tx) => listActions(tx, userId, locale(req)));
    },
  );
  app.put(
    '/v1/workspaces/:ws/actions/:id/ai',
    {
      schema: {
        params: Type.Object({ ...Ws.properties, id: Type.String({ maxLength: 160 }) }),
        headers: ActionHeaders,
        body: SwitchActionRequest,
        response: { 200: ActionList },
      },
    },
    async (req) => {
      const { userId, ws } = who(req);
      const { id: action } = req.params as { id: string };
      const { on } = req.body as SwitchActionRequest;
      await runAction(deps, { userId, ws }, switchAiAction, { action, on }, pressed(req));
      return inWorkspace(deps.db, userId, ws, (tx) => listActions(tx, userId, locale(req)));
    },
  );
  app.post(
    '/v1/workspaces/:ws/card-press',
    {
      schema: {
        params: Ws,
        headers: ActionHeaders,
        body: CardPressRequest,
        response: { 200: CardPressResult },
      },
    },
    async (req) =>
      pressCard(
        { ...deps, ...who(req) },
        (req.body as CardPressRequest).ref,
        { key: actionKey(req), clientSource: uiSource() },
        locale(req),
      ),
  );
  app.get(
    '/v1/workspaces/:ws/action-runs',
    { schema: { params: Ws, querystring: DidQuery, response: { 200: DidList } } },
    async (req) => {
      const { userId, ws } = who(req);
      const q = req.query as Static<typeof DidQuery>;
      const of = q.session_id ? { sessionId: q.session_id } : q.key_id ? { keyId: q.key_id } : null;
      if (!of) throw new ApiFailure(400, 'action.bad_args');
      return inWorkspace(deps.db, userId, ws, (tx) => didOf(tx, ws, userId, of, locale(req)));
    },
  );
  app.post(
    '/v1/workspaces/:ws/action-runs/undo',
    {
      schema: {
        params: Ws,
        headers: ActionHeaders,
        body: UndoRunsRequest,
        response: { 200: DidList },
      },
    },
    async (req) => {
      const { userId, ws } = who(req);
      const { runs } = req.body as UndoRunsRequest;
      await runAction(deps, { userId, ws }, undoAll, { runs }, pressed(req));
      return inWorkspace(deps.db, userId, ws, (tx) =>
        didOf(tx, ws, userId, { ids: runs }, locale(req)),
      );
    },
  );
}
