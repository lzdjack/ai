// 把单机部署的备份拉到另一台机器（docs/06 §13.5，装法见 docs/07 §4.7）。只用 Node 自带的模块：那台机器上放这个
// 文件和 retention.ts，用 `node pull.ts <SSH 主机名> <放哪>` 直接跑，不用装依赖。
//   1. rsync 拉过来，没变的文件不重传；不带 --delete，服务器上的备份没了，这里的也不会跟着没；
//   2. 核对最新一份的每个文件；
//   3. 告诉服务器核对过了（巡检看这个时间，太久没来就提醒管理员）；
//   4. 按和服务器一样的规则清掉旧的。
// 那台机器的钥匙在服务器上只能做这两件事：读备份目录、报告核对过了（infra/backup/serve.sh）。
import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { keptBackups, stampTime } from './retention.ts';

const [host, dest] = process.argv.slice(2);
if (!host || !dest) {
  console.error('用法：node pull.ts <SSH 主机名> <放备份的目录>');
  process.exit(2);
}
// 和服务器的默认值一样（packages/config 的 CC_BACKUP_KEEP_*），那边改了这边也要改
const num = (name: string, byDefault: number) => Number(process.env[name] || byDefault);
const keep = {
  hours: num('CC_BACKUP_KEEP_HOURS', 48),
  days: num('CC_BACKUP_KEEP_DAYS', 30),
  months: num('CC_BACKUP_KEEP_MONTHS', 12),
};

fs.mkdirSync(dest, { recursive: true, mode: 0o700 });
// 那边只让看备份目录，点就是它（红帽系自带的 rrsync 不认 ./ 和 /）。点开头的是写了一半的备份和服务器自己的记号
execFileSync('rsync', ['-aH', '--timeout=120', '--exclude=/.*', `${host}:.`, `${dest}/`], {
  stdio: 'inherit',
});

const backups = () =>
  fs
    .readdirSync(dest)
    .filter((d) => stampTime(d) !== null)
    .sort();
const newest = backups().at(-1);
if (!newest) {
  console.error('✗ 服务器上还没有备份');
  process.exit(1);
}
const dir = path.join(dest, newest);
const manifest = JSON.parse(fs.readFileSync(path.join(dir, 'manifest.json'), 'utf8')) as {
  dump_sha256: string;
  files: Record<string, string>;
};
const sha = (f: string) =>
  fs.existsSync(f) ? crypto.createHash('sha256').update(fs.readFileSync(f)).digest('hex') : null;
const bad = [
  ...(sha(path.join(dir, 'db.dump')) === manifest.dump_sha256 ? [] : ['db.dump']),
  ...Object.entries(manifest.files)
    .filter(([rel, want]) => sha(path.join(dir, 'files', rel)) !== want)
    .map(([rel]) => rel),
];
if (bad.length) {
  console.error(`✗ ${newest} 有 ${bad.length} 个文件对不上（例如 ${bad[0]}），这次不清旧的`);
  process.exit(1);
}
execFileSync('ssh', [host, `copied ${newest}`], { stdio: 'inherit' });

const kept = keptBackups(backups(), keep);
const gone = backups().filter((d) => !kept.has(d));
for (const d of gone) fs.rmSync(path.join(dest, d), { recursive: true, force: true });
console.log(`✓ ${newest} 已拉到并核对，共 ${kept.size} 份，清掉 ${gone.length} 份旧的`);
