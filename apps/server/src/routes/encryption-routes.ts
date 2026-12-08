// 数据加密 (docs/06 §2.10 end-to-end tier, M3r). The holders' work is on the admin pages (/admin, cookie):
// the workspace key lives in the browser there. The workbench and the phone read the key to seal a
// secret to, the release executors to seal a personal account to, and the state (组织 · 数据加密).
import {
  ConfirmHolderRequest,
  DisableEncryptionRequest,
  EnableEncryptionRequest,
  EncryptionStatus,
  GrantRunnerRequest,
  HolderKeyRequest,
  InviteHolderRequest,
  MyHolderKey,
  ReleaseRunnerKeyList,
  RotateWorkspaceKeyRequest,
  SealedSecretList,
  WorkspaceKey,
} from '@cloudcraft/core-protocol';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { Type } from 'typebox';
import type { Db } from '../db/client.ts';
import type { AccountSettings } from '../service/account-service.ts';
import { verifyAccessToken } from '../service/auth-crypto.ts';
import * as e2e from '../service/encryption-service.ts';
import { ApiFailure } from '../service/errors.ts';
import { adminAuth } from './admin-routes.ts';

const Uuid = Type.String({ format: 'uuid' });
const Ws = Type.Object({ ws: Uuid });
const UserParams = Type.Object({ user_id: Uuid });
const RunnerParams = Type.Object({ runner_id: Uuid });

export function encryptionRoutes(
  app: FastifyInstance,
  db: Db,
  a: AccountSettings,
  masterKey: Buffer,
) {
  // ---------- the workbench and the phone ----------
  const user = (req: FastifyRequest): string => {
    const m = /^Bearer (.+)$/.exec(req.headers.authorization ?? '');
    const id = m ? verifyAccessToken(a, m[1]!) : null;
    if (!id) throw new ApiFailure(401, 'auth.unauthenticated');
    return id;
  };
  const ws = (req: FastifyRequest) => (req.params as { ws: string }).ws;
  const W = '/v1/workspaces/:ws/encryption';
  app.get(W, { schema: { params: Ws, response: { 200: EncryptionStatus } } }, async (req) =>
    e2e.encryptionOverview(db, user(req), ws(req)),
  );
  app.get(`${W}/key`, { schema: { params: Ws, response: { 200: WorkspaceKey } } }, async (req) =>
    e2e.workspaceKeyOf(db, user(req), ws(req)),
  );
  app.get(
    `${W}/release-runners`,
    {
      schema: {
        params: Ws,
        querystring: Type.Object({ connector_id: Type.Optional(Uuid) }),
        response: { 200: ReleaseRunnerKeyList },
      },
    },
    async (req) =>
      e2e.releaseRunnerKeys(
        db,
        user(req),
        ws(req),
        (req.query as { connector_id?: string }).connector_id,
      ),
  );

  // ---------- 管理后台 · 数据加密 ----------
  const auth = adminAuth(db, a);
  const A = '/admin/api/encryption';
  const id = (req: FastifyRequest, k: 'user_id' | 'runner_id') =>
    (req.params as Record<string, string>)[k]!;
  app.get(A, { schema: { response: { 200: EncryptionStatus } } }, async (req) => {
    const s = await auth(req);
    return e2e.encryptionStatus(db, s.userId, s.workspaceId);
  });
  app.post(`${A}/enable`, { schema: { body: EnableEncryptionRequest } }, async (req) => {
    const s = await auth(req);
    return e2e.enableEncryption(
      db,
      masterKey,
      s.userId,
      s.workspaceId,
      req.body as EnableEncryptionRequest,
    );
  });
  app.post(`${A}/disable`, { schema: { body: DisableEncryptionRequest } }, async (req) => {
    const s = await auth(req);
    return e2e.disableEncryption(
      db,
      masterKey,
      s.userId,
      s.workspaceId,
      req.body as DisableEncryptionRequest,
    );
  });
  app.get(`${A}/secrets`, { schema: { response: { 200: SealedSecretList } } }, async (req) => {
    const s = await auth(req);
    return e2e.sealedSecrets(db, s.userId, s.workspaceId);
  });
  app.post(`${A}/rotate`, { schema: { body: RotateWorkspaceKeyRequest } }, async (req) => {
    const s = await auth(req);
    return e2e.rotateWorkspaceKey(
      db,
      s.userId,
      s.workspaceId,
      req.body as RotateWorkspaceKeyRequest,
    );
  });

  app.post(`${A}/holders`, { schema: { body: InviteHolderRequest } }, async (req) => {
    const s = await auth(req);
    return e2e.inviteHolder(db, s.userId, s.workspaceId, (req.body as InviteHolderRequest).user_id);
  });
  app.delete(`${A}/holders/:user_id`, { schema: { params: UserParams } }, async (req) => {
    const s = await auth(req);
    return e2e.removeHolder(db, s.userId, s.workspaceId, id(req, 'user_id'));
  });
  app.post(`${A}/holders/:user_id/remind`, { schema: { params: UserParams } }, async (req) => {
    const s = await auth(req);
    return e2e.remindHolder(db, s.userId, s.workspaceId, id(req, 'user_id'));
  });
  app.post(
    `${A}/holders/:user_id/confirm`,
    { schema: { params: UserParams, body: ConfirmHolderRequest } },
    async (req) => {
      const s = await auth(req);
      return e2e.confirmHolder(
        db,
        s.userId,
        s.workspaceId,
        id(req, 'user_id'),
        req.body as ConfirmHolderRequest,
      );
    },
  );
  app.get(`${A}/me`, { schema: { response: { 200: MyHolderKey } } }, async (req) => {
    const s = await auth(req);
    return e2e.myHolderKey(db, s.userId, s.workspaceId);
  });
  app.put(`${A}/me`, { schema: { body: HolderKeyRequest } }, async (req) => {
    const s = await auth(req);
    return e2e.setHolderKey(db, s.userId, s.workspaceId, req.body as HolderKeyRequest);
  });
  app.post(
    `${A}/me/device`,
    { schema: { body: Type.Object({ lost: Type.Boolean() }) } },
    async (req) => {
      const s = await auth(req);
      return e2e.markMyDevice(db, s.userId, s.workspaceId, (req.body as { lost: boolean }).lost);
    },
  );

  app.post(
    `${A}/runners/:runner_id/grant`,
    { schema: { params: RunnerParams, body: GrantRunnerRequest } },
    async (req) => {
      const s = await auth(req);
      return e2e.grantRunner(
        db,
        s.userId,
        s.workspaceId,
        id(req, 'runner_id'),
        req.body as GrantRunnerRequest,
      );
    },
  );
  app.post(`${A}/runners/:runner_id/reject`, { schema: { params: RunnerParams } }, async (req) => {
    const s = await auth(req);
    return e2e.rejectRunner(db, s.userId, s.workspaceId, id(req, 'runner_id'));
  });
}
