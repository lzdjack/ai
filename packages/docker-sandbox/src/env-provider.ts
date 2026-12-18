// 电脑的控制面（docs/06 §16.8 `EnvProvider`，AC5-2、AC8c）：环境控制器经它起、休眠、删受管电脑（服务端电脑和
// 团队执行器上的电脑），按电脑幂等，日志只记 `provider_ref`。快照、分叉等有提供方支持时再加（二期 firecracker）；
// 成员自己的电脑不经这里。
import type { ComputerIsolation, ComputerProvider } from '@cloudcraft/core-protocol';

export type ServerComputerKind = 'personal' | 'task' | 'verify' | 'scratch';

export interface EnvCapabilities {
  isolation: ComputerIsolation;
  /** 休眠留下什么：disk = 只留磁盘，醒来是重新开机 */
  suspend: 'none' | 'disk' | 'memory';
}

export interface EnvSpec {
  kind: ServerComputerKind;
  memoryMb: number;
  cpus: number;
}

/** 电脑里的执行器怎么连回来：网关在哪、这次开机的一次性登记码、这次开机的编号；出网怎么走（AC4d-3） */
export interface EnvConnect {
  gatewayUrl: string;
  code: string;
  life: string;
  egress: EnvEgress;
}

/** 电脑只连得到它的中继，中继把出网交给出口代理（egress-proxy.ts） */
export interface EnvEgress {
  /** 出口代理在哪（host:port，中继能连到的地址） */
  address: string;
  /** 中继报给出口代理的令牌：不进电脑 */
  token: string;
  /** 电脑要认的 CA */
  caPem: string;
  /** 进每个命令的环境：密钥的占位符 */
  env: Record<string, string>;
}

export interface EnvProvider {
  readonly name: ComputerProvider;
  capabilities(): EnvCapabilities;
  /** 没有就建、休眠了就叫醒、在跑直接返回；返回提供方那边叫它什么 */
  ensure(envId: string, spec: EnvSpec, connect: EnvConnect): Promise<string>;
  suspend(ref: string): Promise<void>;
  /** 连磁盘一起删 */
  destroy(ref: string): Promise<void>;
  status(ref: string): Promise<'running' | 'stopped' | 'missing'>;
}
