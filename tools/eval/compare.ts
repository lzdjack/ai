// pnpm eval:compare —— 评测批次的成绩对比（docs/06 §8 第 6 项，M2f-1）：pnpm eval:cases 每跑一批，按配置
// （引擎、模型、thinking、Skill 版本、带不带记住的）记进库里；这里用 SQL 把几批的成绩并排，出一份对比报告。
//
//   pnpm eval:compare --space <空间> --list               列出评测批次
//   pnpm eval:compare --space <空间> [批次…] [--as 邮箱]   对比（批次写 id 前缀或配置名；不填比最近两批）
//
// 口径和 pnpm eval:cases 的报告一致：通过的用例按「平台判定 + 复核测试」和「只有平台判定」两栏，被打回的用例
// 只报平台判定、按当时的打回原因分开，不算修好；跑不了的用例不进成功率。逐例并排看哪几例两批结果不同：
// 同一配置重跑时应当一例都不差。报告写到 <数据目录>/eval/compare-<时间>.md。
import fs from 'node:fs';
import path from 'node:path';
import { databaseUrls, loadConfig } from '@cloudcraft/config';
import {
  createDb,
  evalCasesOfRuns,
  findEvalRuns,
  scoreEvalRuns,
  withWorkspaceTx,
} from '@cloudcraft/server';
import { fail } from '../runner/harness.ts';
import { spaceOf } from './common.ts';
import { STATUS, report, short8, when } from './compare-lib.ts';

const argv = process.argv.slice(2);
let space: string | null = null;
let as: string | null = null;
let list = false;
const refs: string[] = [];
for (let i = 0; i < argv.length; i += 1) {
  const x = argv[i]!;
  if (x === '--list') list = true;
  else if (x === '--space' || x === '--as') {
    const v = argv[(i += 1)];
    if (v === undefined || v.startsWith('--')) fail(`${x} 后面要跟值`);
    if (x === '--space') space = v!;
    else as = v!;
  } else if (x.startsWith('--')) fail(`看不懂的参数：${x}`);
  else refs.push(x);
}
if (!space) fail('要指定空间：--space <空间名或标识>');

const c = loadConfig();
const who = await spaceOf(c, space!, as);
const db = createDb(databaseUrls(c).app, { max: 2 });
try {
  await withWorkspaceTx(db, { userId: who.user, workspaceId: who.ws }, async (tx) => {
    if (list) {
      const runs = await findEvalRuns(tx, { limit: 50 });
      if (!runs.length) console.log('还没有评测批次：先跑 pnpm eval:cases');
      for (const r of runs)
        console.log(
          [
            short8(r.id),
            when(r.created_at),
            STATUS[r.status] ?? r.status,
            `${r.cases} 例`,
            r.name,
          ].join('  '),
        );
      return;
    }
    const runs = refs.length
      ? await findEvalRuns(tx, { refs })
      : await findEvalRuns(tx, { limit: 2 });
    const missing = refs.filter(
      (p) => !runs.some((r) => r.id.startsWith(p.toLowerCase()) || r.name === p),
    );
    if (missing.length) fail(`找不到评测批次：${missing.join('、')}（用 --list 看有哪些）`);
    if (runs.length < 2) fail('至少要两批才能对比（用 --list 看有哪些）');
    const ids = runs.map((r) => r.id);
    const md = report(runs, await scoreEvalRuns(tx, ids), await evalCasesOfRuns(tx, ids));
    console.log(md);
    const out = path.join(
      c.CC_DATA_DIR,
      'eval',
      `compare-${new Date().toISOString().replace(/[:.]/g, '-')}.md`,
    );
    fs.mkdirSync(path.dirname(out), { recursive: true });
    fs.writeFileSync(out, md);
    console.log(`\n· 报告另存在 ${out}`);
  });
} finally {
  await db.close();
}
