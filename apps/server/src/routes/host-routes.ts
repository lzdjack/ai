// /v1/host routes: the Host API for plugins (docs/06 §12.3). Only what its table lists is here.
import {
  HostPageQuery,
  ModuleRecordQuery,
  PostCardRequest,
  RequestConfirmRequest,
  SendNotifyRequest,
  SetBadgeRequest,
  StorageGetQuery,
  StoragePutRequest,
  TriggerReworkRequest,
} from '@cloudcraft/core-protocol';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { Type } from 'typebox';
import type { Db } from '../db/client.ts';
import * as host from '../service/host-service.ts';

const Ticket = Type.Object({ id: Type.String({ format: 'uuid' }) });

export function hostRoutes(app: FastifyInstance, db: Db, evidenceDir: string) {
  const c = (req: FastifyRequest): host.HostCall => ({
    db,
    token: /^Bearer (.+)$/.exec(req.headers.authorization ?? '')?.[1] ?? '',
    requestId: req.id,
  });
  const id = (req: FastifyRequest) => (req.params as { id: string }).id;

  app.get('/v1/host/tickets', { schema: { querystring: HostPageQuery } }, (req) =>
    host.hostTickets(c(req), req.query as HostPageQuery),
  );
  app.get('/v1/host/tickets/:id', { schema: { params: Ticket } }, (req) =>
    host.hostTicket(c(req), id(req)),
  );
  app.get('/v1/host/tickets/:id/diff', { schema: { params: Ticket } }, (req) =>
    host.hostDiff(c(req), evidenceDir, id(req)),
  );
  app.get('/v1/host/projects', (req) => host.hostProjects(c(req)));
  app.get('/v1/host/members', (req) => host.hostMembers(c(req)));

  app.put(
    '/v1/host/tickets/:id/cards',
    { schema: { params: Ticket, body: PostCardRequest } },
    (req) => host.hostPostCard(c(req), id(req), req.body as PostCardRequest),
  );
  app.put(
    '/v1/host/tickets/:id/badge',
    { schema: { params: Ticket, body: SetBadgeRequest } },
    (req) => host.hostSetBadge(c(req), id(req), req.body as SetBadgeRequest),
  );
  app.post(
    '/v1/host/tickets/:id/rework',
    { schema: { params: Ticket, body: TriggerReworkRequest } },
    (req) => host.hostRework(c(req), id(req), req.body as TriggerReworkRequest),
  );
  app.post(
    '/v1/host/tickets/:id/confirm',
    { schema: { params: Ticket, body: RequestConfirmRequest } },
    (req) => host.hostRequestConfirm(c(req), id(req), req.body as RequestConfirmRequest),
  );
  app.post('/v1/host/notify', { schema: { body: SendNotifyRequest } }, (req) =>
    host.hostNotify(c(req), req.body as SendNotifyRequest),
  );

  app.put('/v1/host/storage', { schema: { body: StoragePutRequest } }, (req) =>
    host.storagePut(c(req), req.body as StoragePutRequest),
  );
  app.get('/v1/host/storage', { schema: { querystring: StorageGetQuery } }, (req) =>
    host.storageGet(c(req), req.query as StorageGetQuery),
  );
  app.get('/v1/host/storage/query', { schema: { querystring: ModuleRecordQuery } }, (req) =>
    host.storageQuery(c(req), req.query as ModuleRecordQuery),
  );
}
