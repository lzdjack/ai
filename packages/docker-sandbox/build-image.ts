// 构建代码沙箱镜像（有了就不建），给 .github/actions/setup 存缓存用
import path from 'node:path';
import { ensureSandboxImage } from './src/index.ts';

const { tag, builtMs } = await ensureSandboxImage(
  path.resolve(import.meta.dirname, '../../infra/sandbox'),
);
console.log(`${tag}, built in ${Math.round(builtMs / 1000)}s`);
