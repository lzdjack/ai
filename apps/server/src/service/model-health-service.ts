// 没有回答的模型每分钟试一次（docs/10 §13.5）：好了就拿掉，从下一句话起换回来。记下哪个没回答的是正在问它的会话
// （ai/models.ts），试的活排在 work_items 里，几个进程一起跑也只试一遍。
import { completeWork, claimWork, enqueueWork } from '../orchestrator/queue.ts';
import {
  withLeaseTx,
  type ActorCtx,
  type Db,
  type Lease,
  type Orm,
  type Tx,
} from '../db/client.ts';
import { downModels, modelsTried } from './ai-settings-service.ts';
import type { ModelProxy } from './model-proxy.ts';

const MODEL_CHECK = 'model_check';

export interface ModelHealthSettings {
  proxy: ModelProxy;
  everyMs: number;
}

/** 有模型没有回答：排上马上试的一次；没好的由试的那一次排下一次 */
export const watchDownModel = (tx: Tx | Orm, workspaceId: string) =>
  enqueueWork(tx, { workspaceId } as ActorCtx, { kind: MODEL_CHECK, singletonKey: MODEL_CHECK });

export async function runModelChecks(db: Db, o: ModelHealthSettings, owner: string): Promise<void> {
  const leases = await claimWork(db, {
    kinds: [MODEL_CHECK],
    limit: 20,
    owner,
    leaseSeconds: 120,
  });
  await Promise.all(leases.map((lease) => checkSpace(db, o, lease)));
}

async function checkSpace(db: Db, o: ModelHealthSettings, lease: Lease): Promise<void> {
  const down = await withLeaseTx(db, lease, (tx) => downModels(tx));
  const tried = await Promise.all(
    down.map(async ({ model, route }) => {
      const r = await o.proxy.try(route).catch(() => null);
      return r?.ok ? [model] : [];
    }),
  );
  await withLeaseTx(db, lease, async (tx, ctx) => {
    const left = await modelsTried(tx, new Set(tried.flat()));
    await completeWork(tx, lease, 'done');
    if (left)
      await enqueueWork(tx, ctx, {
        kind: MODEL_CHECK,
        singletonKey: MODEL_CHECK,
        runAfter: new Date(Date.now() + o.everyMs),
      });
  });
}
