// 测试里改「AI 能访问的网址」、看图的模型、AI 替本人能做的事，放行被拦下的一次：和页面上点按钮走同一个操作。
import crypto from 'node:crypto';
import type { SetAiVisionRequest, UpdateAiEgressRequest } from '@cloudcraft/core-protocol';
import type { Action } from '../src/actions/define.ts';
import { runAction } from '../src/actions/run.ts';
import { aiReach } from '../src/actions/me/account.ts';
import { aiSites, aiVision, releaseAiAction, sitesArgs } from '../src/actions/settings/ai-reach.ts';
import type { Db } from '../src/db/client.ts';
import { getAiEgress } from '../src/service/ai-egress-service.ts';
import { aiBlockedItem, getAiGuard } from '../src/service/ai-guard-service.ts';
import type { ModelProxy } from '../src/service/model-proxy.ts';
import { localVault } from '../src/service/vault.ts';
import { testSources } from './fixtures.ts';

const press = (
  db: Db,
  userId: string,
  ws: string,
  a: Action,
  args: Record<string, unknown>,
  o: { masterKey?: Buffer; proxy?: ModelProxy } = {},
) => {
  const sources = testSources();
  return runAction(
    {
      db,
      vault: localVault(
        db,
        o.masterKey ? { ...sources, masterKey: o.masterKey } : sources,
        undefined,
      ),
      ...(o.proxy ? { proxy: o.proxy } : {}),
    },
    { userId, ws },
    a,
    args,
    { key: crypto.randomUUID(), clientSource: 'pc_ui' },
  );
};

export async function updateAiEgress(
  db: Db,
  masterKey: Buffer,
  userId: string,
  ws: string,
  req: UpdateAiEgressRequest,
) {
  await press(db, userId, ws, aiSites, sitesArgs(req), { masterKey });
  return getAiEgress(db, userId, ws);
}

export async function releaseAiBlocked(db: Db, userId: string, ws: string, id: string) {
  await press(db, userId, ws, releaseAiAction, { blocked: id });
  return aiBlockedItem(db, userId, ws, id);
}

export const setAiVision = (
  db: Db,
  proxy: ModelProxy,
  userId: string,
  ws: string,
  req: SetAiVisionRequest,
) => press(db, userId, ws, aiVision, { ...req }, { proxy });

/** 我的账号里「AI 能替我做什么」的开关 */
export async function setMyAiReach(
  db: Db,
  userId: string,
  ws: string,
  on: Record<string, boolean>,
) {
  await press(db, userId, ws, aiReach, on);
  return getAiGuard(db, userId, ws);
}
