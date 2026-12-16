// pnpm prod:up：单机部署的数据库与数据目录（docs/06 §16.14「客户自部署：单机」，docs/07 §4.7）。可重复执行。
// 和 dev:up 的区别：必须明确给 CC_DATA_DIR；不起测试邮箱、不写演示数据和模拟服务的配置；容器随 Docker 开机自动起来。
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { GENERATED_SECRETS, databaseUrls, envFilePath, readEnvFile } from '@cloudcraft/config';
import { ensureCheckerRole, migrateDatabase } from '@cloudcraft/server';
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

const COMPOSE_FILE = path.join(ROOT, 'infra', 'deploy', 'compose.yaml');
const SUBDIRS = ['pg', 'evidence', 'logs', 'keys'];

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
      '# 只能凭邀请注册（对公网开放前必须是 invite_only）',
      'CC_REGISTER_MODE=invite_only',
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
if (ensureMasterKey(dir)) console.log('· 已生成凭据信封主密钥 keys/dev-master.key');

const c = loadConfigOrExit();
must('启动 PostgreSQL', compose(c, ['up', '-d', '--wait', '--quiet-pull'], COMPOSE_FILE));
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
