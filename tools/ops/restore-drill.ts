// pnpm ops:restore-drill [备份目录] [--keep] [--keys=<密钥目录>]（单机部署用 pnpm prod:restore-drill）——
// 恢复演练（docs/06 §13.5）：把一份备份恢复到旁边的
// 演练库和临时目录，不碰正在用的库，然后对账：
//   1. 每张表的行数和备份时同一快照里数的一致；
//   2. 每个文件的 sha256 和备份清单一致，每条证据记录的截图都在；
//   3. 用单独备份的密钥解得开库里的每条凭据（只数个数，不打印内容）；
//   4、5. 对账：漏写探针都有对应的操作记录、进行中的轮次都有在走或等人的节点；备份时就查过一次，
//      恢复后结果要一模一样（备份前就有的问题照样列出来，但不算恢复失败）；
//   6. 外部副作用不会重复执行：已完成的副作用都有唯一键，恢复后再跑会被认出来跳过；没投递的消息、
//      没到期的租约列出来，恢复后由投递和租约回收接手，不重新做已经做完的事。
// 演练库不接任何后台任务和执行器。不带参数用最近一份备份；没有备份就先备份一份。默认演练完删掉演练库。
// 备份是从别的机器拉来的时候，用 --keys 指单独保管的密钥放在哪。
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { evidenceFileName } from '@cloudcraft/core-protocol';
import { DRILLED_FILE, openSecret } from '@cloudcraft/server';
import { ROOT, loadConfigOrExit } from '../dev/lib.ts';
import {
  DEPLOY,
  backupRoot,
  inContainer,
  listBackups,
  reconcile,
  rowCounts,
  sha256File,
  superClient,
  type Manifest,
} from './lib.ts';

const c = loadConfigOrExit();
const args = process.argv.slice(2);
const keep = args.includes('--keep');
const keysArg = args.find((a) => a.startsWith('--keys='))?.slice('--keys='.length);
let dir = args.find((a) => !a.startsWith('--'));
if (!dir) {
  dir = listBackups(backupRoot(c)).at(-1);
  if (!dir) {
    console.log('· 还没有备份，先备份一份');
    const r = spawnSync(
      process.execPath,
      ['--import', 'tsx', 'tools/ops/backup.ts', ...(DEPLOY ? ['--deploy'] : [])],
      { cwd: ROOT, stdio: 'inherit' },
    );
    if (r.status !== 0) process.exit(1);
    dir = listBackups(backupRoot(c)).at(-1)!;
  }
}
const manifest = JSON.parse(fs.readFileSync(path.join(dir, 'manifest.json'), 'utf8')) as Manifest;
const drillDb = `${c.CC_PG_DATABASE}_drill`;
const drillFiles = path.join(c.CC_DATA_DIR, 'drill', path.basename(dir));
console.log(`· 演练备份 ${dir}（${manifest.created_at}）→ 演练库 ${drillDb}`);
const t0 = Date.now();

const problems: string[] = [];
const notes: string[] = [];
const check = (ok: boolean, good: string, bad: string) => {
  if (ok) console.log(`✓ ${good}`);
  else {
    console.log(`✗ ${bad}`);
    problems.push(bad);
  }
};

check(
  sha256File(path.join(dir, 'db.dump')) === manifest.dump_sha256,
  '数据库导出文件和备份时一致',
  '数据库导出文件坏了或被改过',
);

// ---------- 恢复数据库 ----------
const admin = superClient(c, 'postgres');
await admin.connect();
await admin.query(`drop database if exists "${drillDb}" with (force)`);
await admin.query(`create database "${drillDb}"`);
const restored = inContainer(
  c,
  ['pg_restore', '-U', 'postgres', '-d', drillDb, '--exit-on-error', '--single-transaction'],
  { stdin: path.join(dir, 'db.dump') },
);
if (!restored.ok) {
  console.error('✗ 数据库恢复失败');
  console.error(restored.err.split('\n').slice(-20).join('\n'));
  await admin.query(`drop database if exists "${drillDb}" with (force)`);
  await admin.end();
  process.exit(1);
}
console.log(`✓ 数据库恢复（${((Date.now() - t0) / 1000).toFixed(1)} 秒）`);

const q = superClient(c, drillDb);
await q.connect();
try {
  // 1. 行数
  const now = await rowCounts(q);
  const tables = new Set([...Object.keys(now), ...Object.keys(manifest.row_counts)]);
  const diff = [...tables].filter((t) => now[t] !== manifest.row_counts[t]);
  check(
    diff.length === 0,
    `行数：${tables.size} 张表和备份时一致`,
    `行数对不上：${diff.map((t) => `${t} ${manifest.row_counts[t] ?? '-'}→${now[t] ?? '-'}`).join('，')}`,
  );

  // 2. 文件
  fs.rmSync(drillFiles, { recursive: true, force: true });
  fs.cpSync(path.join(dir, 'files'), drillFiles, { recursive: true });
  const bad = Object.entries(manifest.files).filter(([rel, sha]) => {
    const f = path.join(drillFiles, rel);
    return !fs.existsSync(f) || sha256File(f) !== sha;
  });
  check(
    bad.length === 0,
    `文件：${Object.keys(manifest.files).length} 个校验一致`,
    `文件缺失或内容不对：${bad.length} 个（例如 ${bad[0]?.[0]}）`,
  );
  const evidence = await q.query<{ ws: string; sha256: string; content_type: string }>(
    `select workspace_id as ws, sha256, content_type from evidences where deleted_at is null`,
  );
  const missing = evidence.rows.filter(
    (e) =>
      !fs.existsSync(
        path.join(drillFiles, 'evidence', e.ws, evidenceFileName(e.sha256, e.content_type)),
      ),
  );
  check(
    missing.length === 0,
    `证据：${evidence.rows.length} 个文件都在`,
    `证据文件缺 ${missing.length} 个`,
  );

  // 3. 凭据用单独备份的密钥解得开
  const keyFile = path.join(keysArg ?? path.join(manifest.keys_dir, 'keys'), 'master.key');
  if (!fs.existsSync(keyFile)) problems.push(`密钥备份不在：${path.dirname(keyFile)}`);
  else {
    const masterKey = Buffer.from(fs.readFileSync(keyFile, 'utf8').trim(), 'base64');
    const secrets = await q.query<{ ciphertext: string; wrapped_dek: string }>(
      `select ciphertext, wrapped_dek from secret_items
        where ciphertext is not null and wrapped_dek is not null`,
    );
    let failed = 0;
    for (const s of secrets.rows) {
      try {
        openSecret(masterKey, { ciphertext: s.ciphertext, wrappedDek: s.wrapped_dek });
      } catch {
        failed += 1;
      }
    }
    check(
      failed === 0,
      `凭据：${secrets.rows.length} 条都能用单独备份的密钥解开`,
      `凭据：${failed}/${secrets.rows.length} 条解不开`,
    );
  }

  // 4、5. 对账：漏写的操作记录、没有下一步的轮次，和备份那一刻一样就不是恢复造成的
  const found = await reconcile(q);
  const before = manifest.findings;
  const sameProbes = found.unmatched_probes.join() === before.unmatched_probes.join();
  check(
    sameProbes && found.stuck_rounds === before.stuck_rounds,
    '对账：操作记录和流程状态与备份时一致',
    `对账结果和备份时不同：漏写 ${before.unmatched_probes.length}→${found.unmatched_probes.length}，` +
      `没有下一步的轮次 ${before.stuck_rounds}→${found.stuck_rounds}`,
  );
  if (before.unmatched_probes.length)
    notes.push(
      `备份时就有 ${before.unmatched_probes.length} 条漏写操作记录（${[...new Set(before.unmatched_probes)].join('、')}），` +
        '不是恢复造成的，要另外查写入的代码',
    );
  if (before.stuck_rounds)
    notes.push(`备份时就有 ${before.stuck_rounds} 个进行中却没有下一步的轮次`);

  // 6. 外部副作用
  const dup = await q.query<{ n: number }>(
    `select count(*)::int as n from (
       select workspace_id, effect_key from effects group by 1, 2 having count(*) > 1) d`,
  );
  const done = await q.query<{ n: number }>(
    `select count(*)::int as n from effects where status = 'succeeded'`,
  );
  check(
    dup.rows[0]!.n === 0,
    `副作用：${done.rows[0]!.n} 个已完成的都有唯一键，恢复后不会再做一遍`,
    `副作用登记有 ${dup.rows[0]!.n} 个重复键`,
  );
  const pending = await q.query<{ outbox: number; leased: number; effects: number }>(
    `select (select count(*)::int from outbox where delivered_at is null) as outbox,
            (select count(*)::int from work_items where status = 'leased') as leased,
            (select count(*)::int from effects where status = 'pending') as effects`,
  );
  const p = pending.rows[0]!;
  notes.push(
    `恢复后接手：${p.outbox} 条消息待投递，${p.leased} 个租约由租约回收接管，` +
      `${p.effects} 个副作用先回读对方现状再决定（06 §5.8）`,
  );
} finally {
  await q.end();
  if (!keep) {
    await admin.query(`drop database if exists "${drillDb}" with (force)`);
    fs.rmSync(drillFiles, { recursive: true, force: true });
  }
  await admin.end();
}

for (const n of notes) console.log(`· ${n}`);
const secs = ((Date.now() - t0) / 1000).toFixed(1);
if (keep) console.log(`· 演练库 ${drillDb} 和 ${drillFiles} 留着，看完自己删`);
if (problems.length) {
  console.error(`✗ 恢复演练没通过（${secs} 秒），${problems.length} 项要处理`);
  process.exit(1);
}
// 巡检看这个文件的时间：太久没通过就提醒（apps/server/src/service/ops-service.ts）
const root = backupRoot(c);
if (path.dirname(path.resolve(dir)) === path.resolve(root))
  fs.writeFileSync(path.join(root, DRILLED_FILE), `${path.basename(dir)}\n`, { mode: 0o600 });
console.log(`✓ 恢复演练通过（${secs} 秒）`);
