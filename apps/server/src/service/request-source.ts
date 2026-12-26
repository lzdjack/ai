// Which app a person's request came from, for the operation log (docs/06 §2.8). The services open their
// transactions far from the route, so the request's own context carries it instead of every call.
import { AsyncLocalStorage } from 'node:async_hooks';
import { CLIENT_HEADER } from '@cloudcraft/core-protocol';
import type { FastifyInstance } from 'fastify';
import type { ClientSource } from '../db/events.ts';

const source = new AsyncLocalStorage<ClientSource>();

/** What a write a person made is recorded as coming from: the phone app says so itself. */
export const uiSource = (): ClientSource => source.getStore() ?? 'pc_ui';

export function trackSource(app: FastifyInstance): void {
  // after the body is read: reading it leaves the context of an earlier hook
  app.addHook('preHandler', (req, _reply, done) => {
    source.run(req.headers[CLIENT_HEADER] === 'mobile' ? 'mobile_ui' : 'pc_ui', done);
  });
}
