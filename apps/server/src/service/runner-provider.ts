// 团队执行器电脑提供方（docs/06 §16.8「设计（AC8c）」）：环境控制器不直接碰执行器机器的 Docker，经执行器现有的
// 出站 WebSocket 隧道发 env.ensure / suspend / destroy / status，执行器在自己机器上做完回结果。
// provider_ref 写成 `<runner_id>:<容器名>`：电脑的磁盘在哪台执行器上，之后就一直固定在那台开。
import type { ComputerIsolation } from '@cloudcraft/core-protocol';
import type { EnvConnect, EnvSpec } from '@cloudcraft/docker-sandbox';
import { relayEnvCall } from './runner-relay.ts';

const ENSURE_TIMEOUT_MS = 120_000;
const CONTROL_TIMEOUT_MS = 60_000;
const STATUS_TIMEOUT_MS = 15_000;

export const formatRunnerRef = (runnerId: string, containerRef: string) =>
  `${runnerId}:${containerRef}`;

export function parseRunnerRef(ref: string): { runnerId: string; containerRef: string } | null {
  const i = ref.indexOf(':');
  if (i <= 0 || i === ref.length - 1) return null;
  return { runnerId: ref.slice(0, i), containerRef: ref.slice(i + 1) };
}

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
  suspend(providerRef: string): Promise<void>;
  destroy(providerRef: string): Promise<void>;
  status(providerRef: string): Promise<'running' | 'stopped' | 'missing'>;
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
      return { ref: formatRunnerRef(runnerId, r.ref), isolation: r.isolation };
    },
    async suspend(providerRef) {
      const p = parseRunnerRef(providerRef);
      if (!p) return;
      await relayEnvCall(
        p.runnerId,
        'env.suspend',
        { ref: p.containerRef },
        AbortSignal.timeout(CONTROL_TIMEOUT_MS),
      );
    },
    async destroy(providerRef) {
      const p = parseRunnerRef(providerRef);
      if (!p) return;
      await relayEnvCall(
        p.runnerId,
        'env.destroy',
        { ref: p.containerRef },
        AbortSignal.timeout(CONTROL_TIMEOUT_MS),
      );
    },
    async status(providerRef) {
      const p = parseRunnerRef(providerRef);
      if (!p) return 'missing';
      const r = await relayEnvCall<{ status: 'running' | 'stopped' | 'missing' }>(
        p.runnerId,
        'env.status',
        { ref: p.containerRef },
        AbortSignal.timeout(STATUS_TIMEOUT_MS),
      );
      return r.status;
    },
  };
}
