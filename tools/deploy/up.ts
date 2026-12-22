// pnpm prod:up：单机部署（docs/06 §16.14「客户自部署：单机」，docs/07 §4.7）。可重复执行，升级也是它：换好代码
// 再跑一次，构建网页、迁移数据库、按新代码重起服务端；旁边放了官方集成服务的代码就一起装好、起来（integrations.ts）。
// 和 dev:up 的区别：必须明确给 CC_DATA_DIR；不起测试邮箱、不写演示数据和模拟服务的配置；容器随 Docker 开机自动起来。
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { GENERATED_SECRETS, databaseUrls, envFilePath, readEnvFile } from '@cloudcraft/config';
import { ensureCheckerRole, migrateDatabase, presetKey, sourceSettings } from '@cloudcraft/server';
import {
  LLM_BLOCK,
  ROOT,
  SMTP_BLOCK,
  checkDatabase,
  compose,
  ensureMasterKey,
  loadConfigOrExit,
  must,
} from '../dev/lib.ts';
import { applyIntegrations, planIntegrations } from './integrations.ts';

const COMPOSE_FILE = path.join(ROOT, 'infra', 'deploy', 'compose.yaml');
const SUBDIRS = ['pg', 'evidence', 'logs', 'keys', 'run'];
const SERVER = ['vault', 'llm-proxy', 'app', 'sys', 'ai'];
// 接口服务直接提供的网页（apps/server/src/main.ts 里的 adminWebDir、desktopWebDir 和插件界面的手机外壳）
const WEB = ['@cloudcraft/web', '@cloudcraft/desktop', '@cloudcraft/workbench-ui'];

const dir = process.env.CC_DATA_DIR;
if (!dir || !path.isAbsolute(dir)) {
  console.error(
    '✗ 请用 CC_DATA_DIR 指定数据目录的绝对路径，例如 CC_DATA_DIR=/opt/cloudcraft/data pnpm prod:up',
  );
  process.exit(1);
}
fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
fs.chmodSync(dir, 0o700);
for (const sub of SUBDIRS) fs.mkdirSync(path.join(dir, sub), { recursive: true });

// .env 不存在就生成；已存在只补缺失的自动生成密钥，不动已写的值
const file = envFilePath(dir);
const existing = readEnvFile(file);
const created = !fs.existsSync(file);
const lines: string[] = created
  ? [
      '# 云匠单机部署配置（docs/07 §4.7）。这个文件只在这台机器上，不进仓库。',
      ...LLM_BLOCK,
      '',
      ...SMTP_BLOCK,
      '',
      '# 没有发信服务：不发邮件，成员凭邀请链接设密码加入，忘了密码找管理员要一次性重置链接。填好上面的发信配置后改成 true',
      'CC_SMTP_ENABLED=false',
      '',
      '# 只能凭邀请注册（对公网开放前必须是 invite_only）',
      'CC_REGISTER_MODE=invite_only',
      '',
      '# 反向代理（Tailscale Funnel、nginx）在这台机器上时不用改；代理在别的机器上，把它的地址填进来（逗号分隔），限流和失败锁定才认得出真实来源',
      '# CC_TRUST_PROXY=loopback',
      '',
      '# 首位管理员：库里还没有账号时用这对邮箱和密码建出来（至少 8 位），由你自己填，登录后先改密码。填好后再跑一次 prod:up',
      'CC_INIT_ADMIN_EMAIL=',
      'CC_INIT_ADMIN_PASSWORD=',
      'CC_INIT_WORKSPACE_NAME=',
      '',
      '# 服务端电脑：不在这台机器上开（AI 用接入的执行器）。要开改成 docker，并先装好 gVisor（06 §16.14）',
      'CC_COMPUTER_PROVIDER=none',
      '',
      '# 官方插件市场：把 cloudcraft-integrations 的代码放在这份代码旁边（别处用 CC_INTEGRATIONS_DIR 指），prod:up 会一起起来。',
      '# 用自己的市场就改成它的地址，不要市场就留空',
      '# CC_PLUGIN_MARKET=http://127.0.0.1:4400/cloudcraft-market.json',
      '',
      '# 以下由 prod:up 自动生成，数据库初始化后不要再改',
    ]
  : [];
const added = GENERATED_SECRETS.filter((k) => !existing[k]);
for (const k of added) lines.push(`${k}=${crypto.randomBytes(24).toString('base64url')}`);
if (lines.length) fs.appendFileSync(file, `${lines.join('\n')}\n`, { mode: 0o600 });
fs.chmodSync(file, 0o600);
if (created) console.log(`· 已生成 ${file}（模型接入 CC_LLM_*、真实发信 CC_SMTP_* 请你自己填）`);
else if (added.length) console.log(`· .env 补上了 ${added.join('、')}`);
if (ensureMasterKey(dir)) console.log('· 已生成凭据信封主密钥 keys/master.key');

const c = loadConfigOrExit();
must(
  '启动 PostgreSQL',
  compose(c, ['up', '-d', '--wait', '--quiet-pull', 'postgres'], COMPOSE_FILE),
);
checkDatabase(c, COMPOSE_FILE);
console.log('✓ PostgreSQL：运行账号可登录，pg_bigm 可用，不能绕过 RLS；随 Docker 开机自动起来');

await ensureCheckerRole(
  `postgres://postgres:${encodeURIComponent(c.CC_PG_SUPERUSER_PASSWORD)}@${c.CC_PG_HOST}:${c.CC_PG_PORT}/${c.CC_PG_DATABASE}`,
  c.CC_PG_CHECKER_PASSWORD,
).catch((e: Error) => must('检查运行器账号', { ok: false, out: e.message }));
await migrateDatabase(databaseUrls(c).migrator).catch((e: Error) =>
  must('数据库迁移', { ok: false, out: e.message }),
);
console.log(`✓ 数据库已迁移；数据目录 ${dir}（证据存储在 evidence/）`);

const build = spawnSync('pnpm', [...WEB.flatMap((w) => ['--filter', w]), 'build'], {
  cwd: ROOT,
  encoding: 'utf8',
});
must('构建网页', { ok: build.status === 0, out: `${build.stdout}${build.stderr}` });

// 排在服务端前面：cc-sys 一起来就读市场文件，读到的是新的（读到了要隔 CC_MARKET_SYNC_HOURS 才再读）
const integrations = planIntegrations(
  c.CC_PLUGIN_MARKET,
  path.resolve(
    process.env.CC_INTEGRATIONS_DIR ||
      readEnvFile(file).CC_INTEGRATIONS_DIR ||
      path.join(ROOT, '../cloudcraft-integrations'),
  ),
);
// 装依赖会跑第三方包的脚本：只给它认路和出网要的变量
const PNPM_ENV = ['PATH', 'HOME', 'HTTP_PROXY', 'HTTPS_PROXY', 'NO_PROXY'];
const pnpmEnv = Object.fromEntries(
  [...PNPM_ENV, ...PNPM_ENV.map((k) => k.toLowerCase())].flatMap((k) =>
    process.env[k] ? [[k, process.env[k]]] : [],
  ),
);
const problem = applyIntegrations(integrations, {
  pnpm: (cwd, args) => {
    const r = spawnSync('pnpm', args, {
      cwd,
      encoding: 'utf8',
      env: { ...pnpmEnv, CI: 'true' },
      timeout: 10 * 60_000,
    });
    return { ok: r.status === 0, out: `${r.stdout ?? ''}${r.stderr ?? ''}${r.error ?? ''}` };
  },
  compose: (args, env) => compose(c, args, COMPOSE_FILE, env),
  key: () => presetKey(sourceSettings(c).masterKey),
});
if (integrations.run && !problem)
  console.log(`✓ 官方集成服务已启动，插件市场在 ${integrations.origin}，随 Docker 开机自动起来`);
else if (!integrations.run) console.log(`· 没有起官方集成服务：${integrations.why}`);

must(
  '启动服务端',
  compose(c, ['up', '-d', '--wait', '--force-recreate', '--no-build', ...SERVER], COMPOSE_FILE),
);
console.log(
  `✓ 服务端已启动（${SERVER.join('、')}），接口服务在 http://127.0.0.1:${c.CC_APP_PORT}，随 Docker 开机自动起来`,
);
if (problem) {
  console.error(`✗ 官方插件用不了，核心不受影响：${problem}`);
  process.exitCode = 1;
}
