// 服务端电脑跑在真的 Docker 里（AC5-2）：同一套提供方测试见 server-computer-suite.ts。本机没有 Docker 时跳过。
import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { COMPUTER_LABEL, refOf } from '../src/service/computer-inside.ts';
import { dockerIsolation, dockerProvider, dockerRuntime } from '../src/service/docker-provider.ts';
import { serverComputerSuite } from './server-computer-suite.ts';

const REPO = path.resolve(import.meta.dirname, '../../..');
const hasKata = () =>
  'kata' in
  JSON.parse(execFileSync('docker', ['info', '--format', '{{json .Runtimes}}']).toString());
/** 用哪个 Docker 运行时：默认 runc；有 KVM 和 Kata 的机器上设 CC_TEST_DOCKER_RUNTIME=kata 或 auto 测 microVM（AC8） */
const RUNTIME = (process.env.CC_TEST_DOCKER_RUNTIME ?? 'runc') as
  'auto' | 'runc' | 'runsc' | 'kata';
const hasDocker = (() => {
  try {
    execFileSync('docker', ['info'], { stdio: 'ignore', timeout: 10_000 });
    return true;
  } catch {
    return false;
  }
})();

serverComputerSuite(
  hasDocker
    ? {
        title: `Docker 里的服务端电脑（${RUNTIME}）`,
        name: 'docker',
        provider: dockerProvider({ runtime: RUNTIME, executorDir: REPO }),
        isolation: () => dockerRuntime(RUNTIME)().then(dockerIsolation),
        ownKernel:
          RUNTIME === 'kata' || (RUNTIME === 'auto' && hasKata() && fs.existsSync('/dev/kvm')),
        alive: async (env) =>
          execFileSync('docker', ['ps', '-q', '--filter', `label=${COMPUTER_LABEL}=${env}`])
            .toString()
            .trim() !== '',
      }
    : null,
  'Docker 里的服务端电脑（本机没有 Docker，跳过）',
);

/** 开不起来时：说清楚为什么，起了一半的中继、网络都不留（不然电脑一直停在启动中，中继一直开着） */
describe.skipIf(!hasDocker)('Docker 里的服务端电脑开不起来', () => {
  const connect = {
    gatewayUrl: 'http://host.docker.internal:1',
    code: 'x',
    life: 'x',
    egress: { address: 'host.docker.internal:1', token: 'x', caPem: '', env: {} },
  };
  const left = (env: string) =>
    execFileSync('docker', ['ps', '-aq', '--filter', `label=${COMPUTER_LABEL}=${env}`])
      .toString()
      .trim() +
    execFileSync('docker', ['network', 'ls', '-q', '--filter', `label=${COMPUTER_LABEL}=${env}`])
      .toString()
      .trim();
  const runtimes = hasDocker
    ? Object.keys(
        JSON.parse(execFileSync('docker', ['info', '--format', '{{json .Runtimes}}']).toString()),
      )
    : [];

  it.skipIf(runtimes.includes('runsc'))('Docker 上没有 gVisor：报出来，什么都没起', async () => {
    const env = crypto.randomUUID();
    const p = dockerProvider({ runtime: 'runsc', executorDir: REPO });
    await expect(p.ensure(env, { kind: 'task', memoryMb: 512, cpus: 1 }, connect)).rejects.toThrow(
      /no "runsc" runtime.*CC_COMPUTER_DOCKER_RUNTIME=runc/,
    );
    expect(left(env)).toBe('');
  });

  it.skipIf(runtimes.includes('runsc') || runtimes.includes('kata'))(
    '自动判断时 Docker 上既没有 Kata 也没有 gVisor：报出来，不退到 runc，什么都没起',
    async () => {
      const env = crypto.randomUUID();
      const p = dockerProvider({ runtime: 'auto', executorDir: REPO });
      await expect(
        p.ensure(env, { kind: 'task', memoryMb: 512, cpus: 1 }, connect),
      ).rejects.toThrow(
        /neither Kata Containers \(with KVM\) nor gVisor.*CC_COMPUTER_DOCKER_RUNTIME=runc/,
      );
      expect(left(env)).toBe('');
    },
  );

  it('中继起来了、电脑没起来：中继和网络都删掉', async () => {
    const env = crypto.randomUUID();
    const p = dockerProvider({ runtime: 'runc', executorDir: REPO });
    // 内存给负数：中继先起来，电脑那一步 docker 拒绝
    await expect(p.ensure(env, { kind: 'task', memoryMb: -1, cpus: 1 }, connect)).rejects.toThrow(
      /docker run failed/,
    );
    expect(left(env)).toBe('');
    await p.destroy(refOf(env));
  }, 300_000);
});
