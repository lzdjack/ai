// AI 会话的模型请求经模型代理发出（docs/06 §16.2 D14、§16.5 第 4 条）：每次请求登记一张只用一次的令牌，带着会话
// 和它的租约令牌。换手之后新 worker 一登记，代理就掐断旧 worker 还在跑的请求，旧的也登记不了新的。
import crypto from 'node:crypto';
import { proxiedStreams, type ProviderStreams } from '@cloudcraft/durable-session';
import type { Db } from '../db/client.ts';
import { gatewayOf, visionModels } from '../service/ai-settings-service.ts';
import { ModelProxyError, type ModelProxy } from '../service/model-proxy.ts';
import { sessionStep } from '../service/ai-node-service.ts';
import { DEFAULT_TRIAGE_SETTINGS, triageSessionStep } from '../service/triage-service.ts';
import { withAiSessionTx, type AiLeaseSettings, type AiSessionLease } from './sessions.ts';
import { NO_MODEL, STEP_REQUESTS } from './turn-end.ts';

export function sessionStreams(
  db: Db,
  lease: AiSessionLease,
  proxy: ModelProxy,
  settings: AiLeaseSettings & { triageMaxModelCalls?: number },
): ProviderStreams {
  const triageMaxCalls = settings.triageMaxModelCalls ?? DEFAULT_TRIAGE_SETTINGS.maxModelCalls;
  return proxiedStreams(async () => {
    const info = await proxy.info().catch((e: unknown) => {
      // 代理没起来或正在重启：这样写会按重试规则再来
      throw new Error('model proxy service unavailable', { cause: e });
    });
    // 做工作流 AI 节点的任务用这一轮按规则选出的模型和思考深浅（M2f-2），团队同事分诊用团队同事配置的模型与
    // 请求上限（AC9b）；网关的凭据不变。这一步请求模型的次数到了上限就不再请求，停下交给人或按超限结束。
    const [gateway, step, vision] = await withAiSessionTx(
      db,
      lease,
      async (tx) => {
        const [gw, nodeStep] = await Promise.all([
          gatewayOf(tx),
          sessionStep(tx, lease.workspaceId, lease.durableSessionId),
        ]);
        const activeStep =
          nodeStep ?? (await triageSessionStep(tx, lease.durableSessionId, triageMaxCalls));
        return [gw, activeStep, await visionModels(tx, info)] as const;
      },
      settings,
    );
    if (step?.over) throw new Error(STEP_REQUESTS);
    const model = step?.model;
    const token = crypto.randomBytes(32).toString('hex');
    try {
      const round = await proxy.openRound(token, {
        ...(gateway ? { gateway: model ? { ...gateway, model } : gateway } : {}),
        ...(!gateway && model ? { model } : {}),
        holder: { id: lease.durableSessionId, epoch: lease.token },
      });
      return {
        api: round.api,
        model: round.model,
        // anthropic 的 SDK 自己加 /v1，代理的三个地址就是按各家 SDK 拼出来的样子定的
        baseUrl: `http://127.0.0.1:${info.port}/llm`,
        apiKey: token,
        images: vision.includes(round.model),
        ...(step?.thinking ? { reasoning: step.thinking } : {}),
        close: () => void proxy.closeRound(token).catch(() => {}),
      };
    } catch (e) {
      if (e instanceof ModelProxyError && e.status === 409) throw new Error(NO_MODEL, { cause: e });
      if (e instanceof ModelProxyError) throw e;
      throw new Error('model proxy service unavailable', { cause: e });
    }
  });
}
