// 演练用的库（AC6-7a）：AI 步由任务会话做以后，演练要起一整套服务端（含 AI 回合）。和开发库分开，开发服务端的
// AI 回合就领不到演练的会话（它接的是真实模型），演练也看不到开发库里的数据。库在同一个 PostgreSQL 里，每次演练
// 都从头建：照 infra/postgres/init/01-roles.sh 建库、迁移到最新、播演示团队的种子。上一次演练（可能半路被杀）
// 留下的任务电脑先删掉，不然它们占着任务电脑的槽位，这次的任务一直排队。
import { databaseUrls, type Config } from '@cloudcraft/config';
import { dockerProvider, ensureCheckerRole, migrateDatabase } from '@cloudcraft/server';
import pg from 'pg';
import { seedPlatform } from '../dev/seed-platform.ts';
import { ROOT } from '../fixtures/lib.ts';

export const DRILL_DATABASE = 'cc_drill';
/**
 * 演练的 demo 两仓在模拟 GitLab 的这个命名空间，每次演练重推（seedDemoRepos reset）：发布、回滚演练会把修复合进
 * 主分支，共用 demo/ 的话题目越用越少，也弄乱开发库里的 demo 项目
 */
export const DRILL_NAMESPACE = 'drill';

const superUrl = (c: Config, db: string) =>
  `postgres://postgres:${encodeURIComponent(c.CC_PG_SUPERUSER_PASSWORD)}@${c.CC_PG_HOST}:${c.CC_PG_PORT}/${db}`;

/** 演练库的配置：只换库名，别的（数据目录、密钥、模拟服务）和开发环境一样 */
export async function drillConfig(c: Config): Promise<Config> {
  const d: Config = { ...c, CC_PG_DATABASE: DRILL_DATABASE };
  const admin = new pg.Client({ connectionString: superUrl(c, 'postgres') });
  await admin.connect();
  try {
    const there = await admin.query('select 1 from pg_database where datname = $1', [
      DRILL_DATABASE,
    ]);
    if (there.rowCount) {
      await removeComputers(c);
      await admin.query(`drop database ${DRILL_DATABASE} with (force)`);
    }
    await admin.query(`create database ${DRILL_DATABASE} owner cc_migrator`);
    const t = new pg.Client({ connectionString: superUrl(c, DRILL_DATABASE) });
    await t.connect();
    try {
      await t.query(`create extension if not exists pg_bigm;
        alter schema public owner to cc_migrator;
        revoke all on schema public from public;
        grant usage on schema public to cc_app;`);
    } finally {
      await t.end();
    }
  } finally {
    await admin.end();
  }
  await ensureCheckerRole(superUrl(c, DRILL_DATABASE), c.CC_PG_CHECKER_PASSWORD);
  await migrateDatabase(databaseUrls(d).migrator);
  await seedPlatform(d);
  return d;
}

/** 上一次演练的任务电脑（Docker 提供方）：容器、中继、网络和磁盘都删掉 */
async function removeComputers(c: Config) {
  const db = new pg.Client({ connectionString: superUrl(c, DRILL_DATABASE) });
  await db.connect();
  let refs: string[] = [];
  try {
    refs = (
      await db.query<{ ref: string }>(
        `select provider_ref as ref from ai_environments where provider = 'docker' and provider_ref is not null`,
      )
    ).rows.map((r) => r.ref);
  } catch {
    // 建到一半的库：还没有这张表
  } finally {
    await db.end();
  }
  if (!refs.length) return;
  const docker = dockerProvider({
    runtime: c.CC_COMPUTER_DOCKER_RUNTIME,
    executorDir: ROOT,
  });
  for (const ref of refs) await docker.destroy(ref);
  console.log(`· 删了上一次演练的 ${refs.length} 台任务电脑`);
}
