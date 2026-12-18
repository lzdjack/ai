// 团队执行器电脑提供方（docs/06 §16.8「设计（AC8c）」）：环境控制器不直接碰执行器机器的 Docker，经执行器现有的
// 出站 WebSocket 隧道发 env.ensure / suspend / destroy / status，执行器在自己机器上做完回结果。
// 电脑绑在哪台执行器上记在 `ai_environments.runner_id`，`provider_ref` 只是那台机器上的容器名。
import type { ComputerIsolation } from '@cloudcraft/core-protocol';
import type { EnvConnect, EnvSpec } from '@cloudcraft/docker-sandbox';
import { relayEnvCall } from './runner-relay.ts';

const ENSURE_TIMEOUT_MS = 120_000;
const CONTROL_TIMEOUT_MS = 60_000;
const STATUS_TIMEOUT_MS = 15_000;

export type RunnerEnvConnect = Omit<EnvConnect, 'gatewayUrl' | 'egress'> & {
  egress: Omit<EnvConnect['egress'], 'address'>;
};

export interface RunnerEnvProvider {
  ensureOn(
    runnerId: string,
    envId: string,
    spec: EnvSpec,
    connect: RunnerEnvConnect,
  ): Promise<{ ref: string; isolation: ComputerIsolation }>;
  suspend(runnerId: string, ref: string): Promise<void>;
  destroy(runnerId: string, ref: string): Promise<void>;
  status(runnerId: string, ref: string): Promise<'running' | 'stopped' | 'missing'>;
}

export function runnerProvider(): RunnerEnvProvider {
  return {
    async ensureOn(runnerId, envId, spec, connect) {
      const r = await relayEnvCall<{ ref: string; isolation: ComputerIsolation }>(
        runnerId,
        'env.ensure',
        { env_id: envId, spec, connect },
        AbortSignal.timeout(ENSURE_TIMEOUT_MS),
      );
      return r;
    },
    async suspend(runnerId, ref) {
      await relayEnvCall(runnerId, 'env.suspend', { ref }, AbortSignal.timeout(CONTROL_TIMEOUT_MS));
    },
    async destroy(runnerId, ref) {
      await relayEnvCall(runnerId, 'env.destroy', { ref }, AbortSignal.timeout(CONTROL_TIMEOUT_MS));
    },
    async status(runnerId, ref) {
      const r = await relayEnvCall<{ status: 'running' | 'stopped' | 'missing' }>(
        runnerId,
        'env.status',
        { ref },
        AbortSignal.timeout(STATUS_TIMEOUT_MS),
      );
      return r.status;
    },
  };
}
