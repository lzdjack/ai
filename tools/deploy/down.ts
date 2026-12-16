// pnpm prod:down：停掉单机部署的容器，数据保留。
import path from 'node:path';
import { ROOT, compose, loadConfigOrExit, must } from '../dev/lib.ts';

must(
  '停止容器',
  compose(loadConfigOrExit(), ['down'], path.join(ROOT, 'infra', 'deploy', 'compose.yaml')),
);
console.log('✓ 已停止（数据保留在数据目录，prod:up 可恢复）');
