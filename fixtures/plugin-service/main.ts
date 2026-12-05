// 走查用：把测试插件单独挂成 MCP 服务，核心的 CC_INTEGRATIONS_MCP_URL / _TOKEN 指过来就能在插件市场装上
// （docs/07 交接栏）。用法：
//   CI_PORT=4410 CI_TOKEN=<≥16 位> node fixtures/plugin-service/main.ts fixtures/plugins/test-plugin/index.ts …
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { startPluginService, type TestPlugin } from './index.ts';

const files = process.argv.slice(2);
if (!files.length) {
  console.error('usage: node fixtures/plugin-service/main.ts <plugin file>…');
  process.exit(1);
}
const plugins = await Promise.all(
  files.map(
    async (f) =>
      ((await import(pathToFileURL(path.resolve(f)).href)) as { default: TestPlugin }).default,
  ),
);
const s = await startPluginService(plugins, {
  port: Number(process.env.CI_PORT ?? 4410),
  ...(process.env.CI_TOKEN ? { token: process.env.CI_TOKEN } : {}),
});
console.log(`test plugins on ${s.url}${process.env.CI_TOKEN ? '' : ` (token ${s.token})`}`);
