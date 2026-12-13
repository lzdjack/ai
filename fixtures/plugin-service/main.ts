// 走查用：把测试插件单独挂成插件服务，核心的预置市场 CC_PLUGIN_MARKET 指向它的市场文件就能在插件
// 市场装上（docs/07 交接栏）。服务密钥是核心的预置市场密钥（pnpm plugins:keys）。用法：
//   CI_PORT=4410 CI_SIGNING_KEY=<pnpm plugins:keys 的输出> node fixtures/plugin-service/main.ts fixtures/plugins/test-plugin/index.ts …
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { startPluginService, type TestPlugin } from './index.ts';

const files = process.argv.slice(2);
const signingKey = process.env.CI_SIGNING_KEY ?? '';
if (!files.length || !signingKey) {
  console.error('usage: CI_SIGNING_KEY=… node fixtures/plugin-service/main.ts <plugin file>…');
  process.exit(1);
}
const plugins = await Promise.all(
  files.map(
    async (f) =>
      ((await import(pathToFileURL(path.resolve(f)).href)) as { default: TestPlugin }).default,
  ),
);
const s = await startPluginService(plugins, {
  signingKey,
  port: Number(process.env.CI_PORT ?? 4410),
});
console.log(`test plugins: CC_PLUGIN_MARKET=${s.market}`);
