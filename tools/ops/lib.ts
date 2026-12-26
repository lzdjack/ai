// 备份与恢复演练的公共部分（docs/06 §13.5、07 §4）：目录、超级账号连接、按快照导出数据库、文件增量复制。
import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { Config } from '@cloudcraft/config';
import pg from 'pg';
import { COMPOSE_FILE, ROOT, composeEnv } from '../dev/lib.ts';
import { keptBackups, stampTime, type Retention } from './retention.ts';

/** `--deploy`：备份单机部署（prod:up 起的那套容器），不带就是开发环境的 */
export const DEPLOY = process.argv.includes('--deploy');
const composeFile = DEPLOY ? path.join(ROOT, 'infra', 'deploy', 'compose.yaml') : COMPOSE_FILE;

/** 跟着数据库一起备份的文件目录：证据截图、打包产物、附件 */
export const FILE_DIRS = ['evidence', 'artifacts', 'storage'];

export interface Manifest {
  /** 备份格式版本，演练脚本据此读 */
  version: 1;
  created_at: string;
  database: string;
  /** 和导出用的是同一个快照：恢复后逐表对数 */
  row_counts: Record<string, number>;
  /** db.dump 的 sha256：拉到另一台机器以后核对 */
  dump_sha256: string;
  /** 相对 files/ 的路径 → sha256 */
  files: Record<string, string>;
  /** 密钥备份在哪（单独的目录，不和数据库放一起） */
  keys_dir: string;
  /** 备份那一刻对账就发现的问题：恢复后应该一模一样，多了才是恢复造成的 */
  findings: Findings;
}

export interface Findings {
  /** 漏写操作记录的表（每条探针一项） */
  unmatched_probes: string[];
  /** 进行中却没有下一步的轮次 */
  stuck_rounds: number;
}

/** 对账（06 §2.1 漏写检测、§3.6 不变式）：备份时在快照里查一次，恢复后在演练库里再查一次 */
export async function reconcile(q: pg.Client): Promise<Findings> {
  const probes = await q.query<{ t: string }>(
    `select p.table_name as t from audit_probe p
      where not exists (select 1 from events e where e.entity_id = p.row_id and e.txid = p.txid)
      order by 1`,
  );
  const stuck = await q.query<{ n: number }>(
    `select count(*)::int as n from rounds r
      where r.status = 'fixing' and r.deleted_at is null and not exists (
        select 1 from node_runs n where n.flow_instance_id = r.flow_instance_id
           and n.status in ('pending', 'running', 'waiting_human'))`,
  );
  return { unmatched_probes: probes.rows.map((r) => r.t), stuck_rounds: stuck.rows[0]!.n };
}

export const backupRoot = (c: Config) => c.CC_BACKUP_DIR ?? path.join(c.CC_DATA_DIR, 'backups');
export const keysRoot = (c: Config) =>
  c.CC_BACKUP_KEYS_DIR ?? path.join(c.CC_DATA_DIR, 'backups-keys');

/** 超级账号连本机数据库（只在运维脚本里用，像管理后台一样跨空间） */
export function superClient(c: Config, database = c.CC_PG_DATABASE) {
  return new pg.Client({
    host: c.CC_PG_HOST,
    port: c.CC_PG_PORT,
    user: 'postgres',
    password: c.CC_PG_SUPERUSER_PASSWORD,
    database,
  });
}

/** 已有的备份，旧的在前（目录名就是时间） */
export function listBackups(root: string): string[] {
  if (!fs.existsSync(root)) return [];
  return fs
    .readdirSync(root)
    .filter((d) => stampTime(d) !== null && fs.existsSync(path.join(root, d, 'manifest.json')))
    .sort()
    .map((d) => path.join(root, d));
}

/** public 下每张表的行数（分区表的父表和各分区各算一次，两边算法一样就能对上） */
export async function rowCounts(q: pg.Client): Promise<Record<string, number>> {
  const tables = (
    await q.query<{ t: string }>(
      `select tablename as t from pg_tables where schemaname = 'public' order by 1`,
    )
  ).rows.map((r) => r.t);
  const out: Record<string, number> = {};
  for (const t of tables)
    out[t] = Number((await q.query(`select count(*) as n from public."${t}"`)).rows[0].n);
  return out;
}

/** 在容器里跑 postgres 自带的命令，stdin / stdout 接到文件上（导出是二进制，不经过内存字符串） */
export function inContainer(
  c: Config,
  args: string[],
  io: { stdin?: string; stdout?: string } = {},
): { ok: boolean; err: string } {
  const inFd = io.stdin ? fs.openSync(io.stdin, 'r') : 'ignore';
  const outFd = io.stdout ? fs.openSync(io.stdout, 'w', 0o600) : 'ignore';
  try {
    const r = spawnSync(
      'docker',
      ['compose', '-f', composeFile, 'exec', '-T', 'postgres', ...args],
      { cwd: ROOT, env: composeEnv(c), stdio: [inFd, outFd, 'pipe'], encoding: 'utf8' },
    );
    return { ok: r.status === 0, err: (r.stderr ?? '').trim() };
  } finally {
    if (typeof inFd === 'number') fs.closeSync(inFd);
    if (typeof outFd === 'number') fs.closeSync(outFd);
  }
}

export const sha256File = (f: string) =>
  crypto.createHash('sha256').update(fs.readFileSync(f)).digest('hex');

function walk(dir: string, base = dir): string[] {
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) return walk(p, base);
    // 写到一半的临时文件不备份
    return e.isFile() && !e.name.endsWith('.tmp') ? [path.relative(base, p)] : [];
  });
}

/**
 * 把 src 下的文件放进 dest：上一份备份里同路径、同大小、同修改时间的文件直接硬链接（增量，不占新空间），
 * 其余复制。返回 相对路径 → sha256。
 */
export function copyIncremental(src: string, dest: string, prev?: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const rel of walk(src)) {
    const from = path.join(src, rel);
    const to = path.join(dest, rel);
    fs.mkdirSync(path.dirname(to), { recursive: true });
    const st = fs.statSync(from);
    const old = prev ? path.join(prev, rel) : null;
    const same =
      old &&
      fs.existsSync(old) &&
      fs.statSync(old).size === st.size &&
      // a copy keeps the time to about a millisecond only
      Math.abs(fs.statSync(old).mtimeMs - st.mtimeMs) < 2;
    if (same) fs.linkSync(old, to);
    else {
      fs.copyFileSync(from, to);
      fs.utimesSync(to, st.atime, st.mtime);
    }
    out[rel] = sha256File(to);
  }
  return out;
}

export const retention = (c: Config): Retention => ({
  hours: c.CC_BACKUP_KEEP_HOURS,
  days: c.CC_BACKUP_KEEP_DAYS,
  months: c.CC_BACKUP_KEEP_MONTHS,
});

/** 按保留规则清掉旧的（retention.ts）；名字不是备份时间的目录不碰 */
export function prune(root: string, keep: Retention): string[] {
  const all = fs.existsSync(root) ? fs.readdirSync(root).filter((d) => stampTime(d) !== null) : [];
  const kept = keptBackups(all, keep);
  const gone = all.filter((d) => !kept.has(d));
  for (const d of gone) fs.rmSync(path.join(root, d), { recursive: true, force: true });
  return gone;
}
