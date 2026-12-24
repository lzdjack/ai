// The browser sandbox (docs/06 §5.2, §16.21 第 14 条): the code image, which has the browser of the
// driver's version and CJK fonts, with the driver and container/runner.mjs mounted read-only; the
// runner loads the driver from where its mount is. The caller adds network none, limits and labels.
import { createRequire } from 'node:module';
import path from 'node:path';

const require = createRequire(import.meta.url);
const PW_DIR = path.dirname(require.resolve('playwright-core/package.json'));
const RUNNER = path.join(import.meta.dirname, 'container', 'runner.mjs');

/** Mounts and command for the browser sandbox; the caller adds network none, limits, labels. */
export const browserContainer = {
  mounts: [
    {
      host: PW_DIR,
      container: '/opt/pw/node_modules/playwright-core',
      readonly: true,
      env: 'CC_PW_DRIVER',
    },
    { host: RUNNER, container: '/opt/pw/runner.mjs', readonly: true, env: 'CC_PW_RUNNER' },
  ],
  command: 'node "$CC_PW_RUNNER"',
};
