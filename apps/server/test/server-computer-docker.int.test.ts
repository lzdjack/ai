// 服务端电脑跑在真的 Docker 里（AC5-2）：同一套提供方测试见 server-computer-suite.ts。本机没有 Docker 时跳过。
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { COMPUTER_LABEL } from '../src/service/computer-inside.ts';
import { dockerProvider } from '../src/service/docker-provider.ts';
import { serverComputerSuite } from './server-computer-suite.ts';

const REPO = path.resolve(import.meta.dirname, '../../..');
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
        title: 'Docker 里的服务端电脑',
        name: 'docker',
        provider: dockerProvider({ runtime: 'runc', executorDir: REPO }),
        alive: async (env) =>
          execFileSync('docker', ['ps', '-q', '--filter', `label=${COMPUTER_LABEL}=${env}`])
            .toString()
            .trim() !== '',
      }
    : null,
  'Docker 里的服务端电脑（本机没有 Docker，跳过）',
);
