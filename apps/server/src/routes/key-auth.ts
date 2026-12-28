// 拿登录钥匙来的请求（docs/10 §9.3）：只有这里点名的几个接口认钥匙，别的接口只认登录，钥匙到了那里就是没登录。
import type { FastifyRequest } from 'fastify';
import type { Db } from '../db/client.ts';
import {
  DEFAULT_ACCESS_KEY_IDLE_DAYS,
  isAccessKey,
  keyWho,
  type KeyWho,
} from '../service/access-key-service.ts';
import type { AccountSettings } from '../service/account-service.ts';
import { verifyAccessToken } from '../service/auth-crypto.ts';
import { ApiFailure } from '../service/errors.ts';

const bearer = (req: FastifyRequest) => /^Bearer (.+)$/.exec(req.headers.authorization ?? '')?.[1];

export async function keyOf(db: Db, a: AccountSettings, req: FastifyRequest): Promise<KeyWho> {
  const token = bearer(req);
  const k =
    token && isAccessKey(token)
      ? await keyWho(db, token, a.accessKeyIdleDays ?? DEFAULT_ACCESS_KEY_IDLE_DAYS)
      : null;
  if (!k) throw new ApiFailure(401, 'auth.unauthenticated');
  return k;
}

/** 登录的人，或者拿着他的钥匙的程序；钥匙只在它自己那个空间里有用 */
export async function personOrKey(
  db: Db,
  a: AccountSettings,
  req: FastifyRequest,
  workspaceId: string,
): Promise<{ userId: string; workspaceId: string; key?: string }> {
  const token = bearer(req);
  if (token && isAccessKey(token)) {
    const k = await keyOf(db, a, req);
    if (k.workspaceId !== workspaceId) throw new ApiFailure(404, 'workspace.not_found');
    return k;
  }
  const userId = token ? verifyAccessToken(a, token) : null;
  if (!userId) throw new ApiFailure(401, 'auth.unauthenticated');
  return { userId, workspaceId };
}
