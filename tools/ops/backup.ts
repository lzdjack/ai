// pnpm ops:backup（本机）/ pnpm prod:backup（单机部署，由定时任务每小时跑）—— 备份数据（docs/06 §13.5）：
//   1. 数据库全量：开一个可重复读事务导出快照，同一快照里数每张表的行数，再用 pg_dump --snapshot 导出，
//      恢复演练拿行数逐表对；
//   2. 文件增量：证据、打包产物、附件，和上一份相同的文件硬链接，不重复占空间；
//   3. 密钥单独放：凭据主密钥放进另一个目录（CC_BACKUP_KEYS_DIR），只拿到数据库备份解不开凭据。
//      .env 里的其他密钥（数据库口令、登录签名、模型密钥）不复制：丢了只是会话失效或要重填，由你自己保管。
// 先写在隐藏的临时目录里，全部写完才改成正式名字：另一台机器来拉的时候看不到写了一半的。
// 旧的按 CC_BACKUP_KEEP_* 分级清掉（retention.ts）。服务不用停，导出期间照常读写。
import fs from 'node:fs';
import path from 'node:path';
import { loadConfigOrExit } from '../dev/lib.ts';
import {
  DEPLOY,
  FILE_DIRS,
  backupRoot,
  copyIncremental,
  inContainer,
  keysRoot,
  listBackups,
  prune,
  reconcile,
  retention,
  rowCounts,
  sha256File,
  superClient,
  type Manifest,
} from './lib.ts';

const c = loadConfigOrExit();
const stamp = new Date().toISOString().replace(/[:.]/g, '-');
const root = backupRoot(c);
const done = path.join(root, stamp);
const dir = path.join(root, `.${stamp}.part`);
const keysDir = path.join(keysRoot(c), stamp);
const prev = listBackups(root).at(-1);
fs.mkdirSync(root, { recursive: true, mode: 0o700 });
// 上次中途断掉（断电、换代码）留下的半份，隔一天清掉
for (const d of fs.readdirSync(root)) {
  if (!/^\..+\.part$/.test(d)) continue;
  const half = path.join(root, d);
  if (Date.now() - fs.statSync(half).mtimeMs > 24 * 3600_000)
    fs.rmSync(half, { recursive: true, force: true });
}
fs.mkdirSync(dir, { mode: 0o700 });
const t0 = Date.now();

// ---------- 数据库 ----------
const su = superClient(c);
await su.connect();
await su.query('begin isolation level repeatable read read only');
const snapshot = (await su.query<{ s: string }>('select pg_export_snapshot() as s')).rows[0]!.s;
const counts = await rowCounts(su);
const findings = await reconcile(su);
const dumpFile = path.join(dir, 'db.dump');
const dump = inContainer(
  c,
  ['pg_dump', '-U', 'postgres', '-d', c.CC_PG_DATABASE, '-Fc', `--snapshot=${snapshot}`],
  { stdout: dumpFile },
);
await su.query('commit');
await su.end();
if (!dump.ok) {
  console.error('✗ 数据库导出失败');
  console.error(dump.err.split('\n').slice(-20).join('\n'));
  fs.rmSync(dir, { recursive: true, force: true });
  process.exit(1);
}
const rows = Object.values(counts).reduce((a, b) => a + b, 0);
if (findings.unmatched_probes.length || findings.stuck_rounds)
  console.log(
    `! 对账：现在的数据里有 ${findings.unmatched_probes.length} 条漏写操作记录、` +
      `${findings.stuck_rounds} 个没有下一步的轮次（照原样备份，恢复演练会再核对）`,
  );
console.log(
  `✓ 数据库：${Object.keys(counts).length} 张表 ${rows} 行，${(fs.statSync(dumpFile).size / 1e6).toFixed(1)} MB`,
);

// ---------- 文件 ----------
const files: Record<string, string> = {};
let linked = 0;
for (const sub of FILE_DIRS) {
  const got = copyIncremental(
    path.join(c.CC_DATA_DIR, sub),
    path.join(dir, 'files', sub),
    prev ? path.join(prev, 'files', sub) : undefined,
  );
  for (const [rel, sha] of Object.entries(got)) {
    files[path.join(sub, rel)] = sha;
    if (fs.statSync(path.join(dir, 'files', sub, rel)).nlink > 1) linked += 1;
  }
}
console.log(`✓ 文件：${Object.keys(files).length} 个（${linked} 个和上一份相同，没有再占空间）`);

// ---------- 密钥（单独的目录） ----------
fs.mkdirSync(keysDir, { recursive: true, mode: 0o700 });
fs.cpSync(path.join(c.CC_DATA_DIR, 'keys'), path.join(keysDir, 'keys'), { recursive: true });
for (const f of fs.readdirSync(keysDir, { recursive: true, withFileTypes: true }))
  if (f.isFile()) fs.chmodSync(path.join(f.parentPath, f.name), 0o600);
console.log(`✓ 密钥：单独放在 ${keysDir}`);

const manifest: Manifest = {
  version: 1,
  created_at: new Date().toISOString(),
  database: c.CC_PG_DATABASE,
  row_counts: counts,
  dump_sha256: sha256File(dumpFile),
  files,
  keys_dir: keysDir,
  findings,
};
fs.writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify(manifest, null, 2), {
  mode: 0o600,
});

fs.renameSync(dir, done);

const gone = prune(root, retention(c));
prune(keysRoot(c), retention(c));
console.log(
  `✓ 备份完成（${((Date.now() - t0) / 1000).toFixed(1)} 秒）：${done}` +
    (gone.length ? `；按保留规则清掉了 ${gone.length} 份旧的` : ''),
);
console.log(`  恢复演练：pnpm ${DEPLOY ? 'prod' : 'ops'}:restore-drill`);
