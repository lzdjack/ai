// Model rounds of executors on other machines (docs/06 §5.3a, M3j): a team server or the executor
// built into someone's desktop client has no model proxy beside it, and the model credential must not
// go there. Such an executor opens its round through the tunnel while it holds the AI step's lease;
// its sandbox's model requests then come in over HTTPS (runner-routes.ts) and the server hands them to
// its own model proxy with the round token they carry.
import type {
  CloseModelRoundRequest,
  ModelRoundUsage,
  OpenModelRoundRequest,
  OpenModelRoundResponse,
} from '@cloudcraft/core-protocol';
import { LeaseLostError, withRunnerTx, type Db } from '../db/client.ts';
import { lockHeldLease } from '../repo/runner-repo.ts';
import { ApiFailure } from './errors.ts';
import { ModelProxyError, type ModelProxy } from './model-proxy.ts';
import type { RunnerAuth } from '../routes/runner-tunnel.ts';

export async function openModelRound(
  db: Db,
  proxy: ModelProxy | undefined,
  auth: RunnerAuth,
  b: OpenModelRoundRequest,
): Promise<OpenModelRoundResponse> {
  await withRunnerTx(db, auth, async (tx) => {
    if (!(await lockHeldLease(tx, auth.runnerId, b))) throw new LeaseLostError();
  });
  if (!proxy) throw new ApiFailure(503, 'model.proxy_unreachable');
  try {
    return await proxy.openRound(b.token, {
      ...(b.max_requests ? { max_requests: b.max_requests } : {}),
      ...(b.max_tokens !== undefined ? { max_tokens: b.max_tokens } : {}),
      ...(b.gateway ? { gateway: b.gateway } : {}),
      ...(b.model ? { model: b.model } : {}),
    });
  } catch (e) {
    if (e instanceof ModelProxyError && e.status === 409)
      throw new ApiFailure(409, 'model.not_available');
    throw new ApiFailure(503, 'model.proxy_unreachable');
  }
}

export async function closeModelRound(
  db: Db,
  proxy: ModelProxy | undefined,
  auth: RunnerAuth,
  b: CloseModelRoundRequest,
): Promise<ModelRoundUsage> {
  await withRunnerTx(db, auth, async () => {});
  return (await proxy?.closeRound(b.token).catch(() => null)) ?? null;
}
