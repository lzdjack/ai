import { defineConfig } from 'vitest/config';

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
  },
});
