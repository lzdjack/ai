// /v1 route of the search box in the top bar (docs/06 §18).
import { SearchQuery, SearchResult } from '@cloudcraft/core-protocol';
import type { FastifyInstance } from 'fastify';
import { Type, type Static } from 'typebox';
import type { Db } from '../db/client.ts';
import type { AccountSettings } from '../service/account-service.ts';
import { verifyAccessToken } from '../service/auth-crypto.ts';
import { ApiFailure } from '../service/errors.ts';
import { search } from '../service/search-service.ts';

const Ws = Type.Object({ ws: Type.String({ format: 'uuid' }) });

export function searchRoutes(app: FastifyInstance, db: Db, a: AccountSettings) {
  app.get(
    '/v1/workspaces/:ws/search',
    { schema: { params: Ws, querystring: SearchQuery, response: { 200: SearchResult } } },
    async (req) => {
      const m = /^Bearer (.+)$/.exec(req.headers.authorization ?? '');
      const user = m ? verifyAccessToken(a, m[1]!) : null;
      if (!user) throw new ApiFailure(401, 'auth.unauthenticated');
      const { ws } = req.params as Static<typeof Ws>;
      return search(db, user, ws, (req.query as SearchQuery).q);
    },
  );
}
