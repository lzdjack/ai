import path from 'node:path';
import { defineConfig } from 'vitest/config';
import { BaseSequencer, type TestSpecification } from 'vitest/node';
// @ts-expect-error 没有类型声明的脚本
import * as sharding from './tools/ci/shard.mjs';

// git 调钩子时会导出 GIT_DIR 等变量（推送前钩子跑 verify 时就是这样）。测试里在临时目录跑 git
// 会继承它们，`git init` 就会落到本仓库上，把它改成裸仓。测试只用自己建的仓库，这里一律清掉。
for (const name of [
  'GIT_DIR',
  'GIT_WORK_TREE',
  'GIT_COMMON_DIR',
  'GIT_INDEX_FILE',
  'GIT_OBJECT_DIRECTORY',
  'GIT_ALTERNATE_OBJECT_DIRECTORIES',
  'GIT_PREFIX',
]) {
  delete process.env[name];
}

const { seconds } = sharding as { seconds(file: string): number };
/** 久的先跑。Vitest 默认按上次的耗时排，GitHub 上每次都是新机器，没有上次 */
class LongestFirst extends BaseSequencer {
  override sort(files: TestSpecification[]) {
    const s = (f: TestSpecification) => seconds(path.relative(import.meta.dirname, f.moduleId));
    return Promise.resolve([...files].sort((a, b) => s(b) - s(a)));
  }
}

export default defineConfig({
  test: {
    include: [
      'apps/*/src/**/*.test.{ts,tsx}',
      'apps/*/test/**/*.test.ts',
      'packages/*/src/**/*.test.{ts,tsx}',
      'plugins/*/src/**/*.test.ts',
      'sim/src/**/*.test.ts',
      'tools/**/*.test.ts',
    ],
    passWithNoTests: true,
    ...(process.env.GITHUB_ACTIONS ? { sequence: { sequencer: LongestFirst } } : {}),
    // Vitest 默认开「核数 − 1」个进程，而每个集成测试文件还要占一份 PostgreSQL 的 CPU。8 核的开发机上
    // 4 个比 7 个更快（约 115 秒对 140～175 秒），单条用例的耗时也短一截（docs/07 §7.1）。
    // GitHub 的机器是 4 核、每台只跑一份（tools/ci/shard.mjs），开 3 个。
    maxWorkers: process.env.GITHUB_ACTIONS ? 3 : '50%',
    // 集成用例是几百到几千次串行的库往返，耗时随机器负载成比例变长：两个工作目录同时跑全量、另有 8 个
    // 线程占满 CPU 时，没单独写超时的最慢一条约 9.5 秒，这里取它的 3 倍。真要更久的用例自己写。
    testTimeout: 30_000,
    hookTimeout: 30_000,
  },
});
