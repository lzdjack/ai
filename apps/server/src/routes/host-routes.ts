// /v1/host routes: the Host API for plugins (docs/06 §12.3). Only what its table lists is here.
import {
  HostItemDataRequest,
  HostNeedQuery,
  HostNeedRequest,
  HostPageQuery,
  HostUsageQuery,
  ModuleRecordQuery,
  PostCardRequest,
  RequestConfirmRequest,
  RollbackQuery,
  SendNotifyRequest,
  SetBadgeRequest,
  StartRollbackReadRequest,
  StartRollbackRequest,
  StorageGetQuery,
  StoragePutRequest,
  TriggerReworkRequest,
  VerifyRollbackRequest,
} from '@cloudcraft/core-protocol';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { Type } from 'typebox';
import type { Db } from '../db/client.ts';
import * as host from '../service/host-service.ts';
import type { PluginSettings } from '../service/plugin-event-service.ts';
import type { SourceSettings } from '../service/source-service.ts';
import { asSent } from './as-sent.ts';

const Id = Type.Object({ id: Type.String({ format: 'uuid' }) });
const Key = Type.Object({ key: Type.String({ pattern: '^[a-z][a-z0-9_]{0,39}$' }) });
const IdKey = Type.Object({ ...Id.properties, ...Key.properties });

export function hostRoutes(
  app: FastifyInstance,
  db: Db,
  evidenceDir: string,
  sources: SourceSettings,
  plugins: PluginSettings | undefined,
) {
  const c = (req: FastifyRequest): host.HostCall => ({
    db,
    token: /^Bearer (.+)$/.exec(req.headers.authorization ?? '')?.[1] ?? '',
    requestId: req.id,
  });
  const id = (req: FastifyRequest) => (req.params as { id: string }).id;

  app.get('/v1/host/tickets', { schema: { querystring: HostPageQuery } }, (req) =>
    host.hostTickets(c(req), req.query as HostPageQuery),
  );
  app.get('/v1/host/tickets/:id', { schema: { params: Id } }, (req) =>
    host.hostTicket(c(req), id(req)),
  );
  app.get('/v1/host/tickets/:id/diff', { schema: { params: Id } }, (req) =>
    host.hostDiff(c(req), evidenceDir, id(req)),
  );
  app.get('/v1/host/projects', (req) => host.hostProjects(c(req)));
  app.get('/v1/host/members', (req) => host.hostMembers(c(req)));

  app.put('/v1/host/tickets/:id/cards', { schema: { params: Id, body: PostCardRequest } }, (req) =>
    host.hostPostCard(c(req), id(req), req.body as PostCardRequest),
  );
  app.put('/v1/host/tickets/:id/badge', { schema: { params: Id, body: SetBadgeRequest } }, (req) =>
    host.hostSetBadge(c(req), id(req), req.body as SetBadgeRequest),
  );
  app.post(
    '/v1/host/tickets/:id/rework',
    { schema: { params: Id, body: TriggerReworkRequest } },
    (req) => host.hostRework(c(req), id(req), req.body as TriggerReworkRequest),
  );
  app.post(
    '/v1/host/tickets/:id/confirm',
    { schema: { params: Id, body: RequestConfirmRequest } },
    (req) => host.hostRequestConfirm(c(req), id(req), req.body as RequestConfirmRequest),
  );
  app.post('/v1/host/notify', { schema: { body: SendNotifyRequest } }, (req) =>
    host.hostNotify(c(req), req.body as SendNotifyRequest),
  );

  // what it needs of others, never whose (docs/10 §7.4)
  const key = (req: FastifyRequest) => (req.params as { key: string }).key;
  app.get('/v1/host/needs/:key', { schema: { params: Key, querystring: HostNeedQuery } }, (req) =>
    host.hostNeed(c(req), key(req), req.query as HostNeedQuery),
  );
  app.get(
    '/v1/host/needs/:key/data',
    { schema: { params: Key, querystring: HostNeedQuery } },
    (req) => host.hostNeedData(c(req), key(req), req.query as HostNeedQuery),
  );
  app.post('/v1/host/needs/:key/run', { schema: { params: Key, body: HostNeedRequest } }, (req) =>
    host.hostRunNeed(c(req), sources, plugins, key(req), req.body as HostNeedRequest),
  );
  app.put(
    '/v1/host/tickets/:id/data/:key',
    { schema: { params: IdKey, body: HostItemDataRequest }, ...asSent },
    (req) => host.hostItemData(c(req), id(req), key(req), req.body as HostItemDataRequest),
  );

  app.put('/v1/host/storage', { schema: { body: StoragePutRequest } }, (req) =>
    host.storagePut(c(req), req.body as StoragePutRequest),
  );
  app.get('/v1/host/storage', { schema: { querystring: StorageGetQuery } }, (req) =>
    host.storageGet(c(req), req.query as StorageGetQuery),
  );
  app.get('/v1/host/usage', { schema: { querystring: HostUsageQuery } }, (req) =>
    host.hostUsage(c(req), req.query as HostUsageQuery),
  );
  app.get('/v1/host/storage/query', { schema: { querystring: ModuleRecordQuery } }, (req) =>
    host.storageQuery(c(req), req.query as ModuleRecordQuery),
  );

  const R = '/v1/host/rollbacks';
  app.get(`${R}/targets`, (req) => host.hostRollbackTargets(c(req), sources));
  app.post(`${R}/reads`, { schema: { body: StartRollbackReadRequest } }, (req) =>
    host.hostStartRollbackRead(c(req), sources, req.body as StartRollbackReadRequest),
  );
  app.get(`${R}/reads/:id`, { schema: { params: Id } }, (req) =>
    host.hostRollbackRead(c(req), sources, id(req)),
  );
  app.get(R, { schema: { querystring: RollbackQuery } }, (req) =>
    host.hostRollbacks(c(req), req.query as RollbackQuery),
  );
  app.post(R, { schema: { body: StartRollbackRequest } }, (req) =>
    host.hostStartRollback(c(req), sources, req.body as StartRollbackRequest),
  );
  app.get(`${R}/:id`, { schema: { params: Id } }, (req) => host.hostRollback(c(req), id(req)));
  app.post(`${R}/:id/cancel`, { schema: { params: Id } }, (req) =>
    host.hostCancelRollback(c(req), id(req)),
  );
  app.post(
    `${R}/:id/verification`,
    { schema: { params: Id, body: VerifyRollbackRequest } },
    (req) => host.hostVerifyRollback(c(req), id(req), req.body as VerifyRollbackRequest),
  );
}
