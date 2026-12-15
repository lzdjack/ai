// pnpm dev:lan：在本机局域网地址的 443 端口起 HTTPS 入口（docs/07 §4.6），
// 演练「服务端和执行器分在两台机器上」：另一台机器上的执行器直连 https://<CC_LAN_HOST>，不走任何隧道。
import fs from 'node:fs';
import path from 'node:path';
import { compose, loadConfigOrExit, must } from './lib.ts';

const c = loadConfigOrExit();
if (!c.CC_LAN_HOST) {
  console.error(
    '✗ 先在 ~/.cloudcraft-dev/.env 填 CC_LAN_HOST=本机的局域网地址（如 10.128.8.52），再重起模拟服务',
  );
  process.exit(1);
}
must('启动 HTTPS 入口', compose(c, ['--profile', 'lan', 'up', '-d', '--wait', 'gateway']));

const ca = path.join(c.CC_DATA_DIR, 'gateway', 'caddy', 'pki', 'authorities', 'local', 'root.crt');
const url = `https://${c.CC_LAN_HOST}`;
// the CA is made on the first request that needs a certificate
for (let i = 0; i < 50 && !fs.existsSync(ca); i++) {
  await fetch(`${url}/`, { signal: AbortSignal.timeout(2000) }).catch(() => {});
  await new Promise((r) => setTimeout(r, 200));
}
if (!fs.existsSync(ca)) {
  console.error(`✗ 入口起来了，但没等到它的根证书 ${ca}`);
  process.exit(1);
}
console.log(`✓ HTTPS 入口 ${url} → 本机 127.0.0.1:${c.CC_APP_PORT}`);
console.log(`  根证书（相当于公司自己的 CA）：${ca}`);
console.log('  另一台机器上的执行器：把根证书拷过去，然后');
console.log(`    CC_RUNNER_SERVER=${url} CC_RUNNER_CA_FILE=<拷过去的 root.crt>`);
console.log(
  `  模拟 GitLab、测试环境：http://${c.CC_LAN_HOST}:${c.CC_SIM_PORT}、:${c.CC_SIM_ENV_PORT}（模拟服务要带着 CC_LAN_HOST 重起）`,
);
