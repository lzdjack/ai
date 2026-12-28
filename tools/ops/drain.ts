// pnpm ops:drain <邮箱> [执行器名或 ID…|--all] [--off] —— 升级或重启执行器前先排空（docs/06 §13.5）：
// 不带执行器时列出这个账号第一个空间的执行器；带上就把它们设为排空（不再接新步骤，手上的步骤照常写回），
// 等到手上没有在跑的步骤，提示可以重启。重启后用 --off 取消排空，执行器接着领活，单子从下一个节点继续。
// 需要能管理空间的账号；和页面上的操作一样记进操作记录。
import { databaseUrls } from '@cloudcraft/config';
import { createDb, inWorkspace, listRunners, setRunnerDrain } from '@cloudcraft/server';
import pg from 'pg';
import { loadConfigOrExit } from '../dev/lib.ts';

const [email, ...rest] = process.argv.slice(2);
if (!email) {
  console.error('用法：pnpm ops:drain <邮箱> [执行器名或 ID…|--all] [--off]');
  process.exit(1);
}
const off = rest.includes('--off');
const all = rest.includes('--all');
const names = rest.filter((a) => !a.startsWith('--'));
const c = loadConfigOrExit();

// the account and its first workspace, looked up as the migrator (like an admin console)
const m = new pg.Client({ connectionString: databaseUrls(c).migrator });
await m.connect();
const row = (
  await m.query<{ user: string; ws: string; name: string }>(
    `select u.id as user, w.id as ws, w.name
       from users u
       join workspace_members wm on wm.user_id = u.id
       join workspaces w on w.id = wm.workspace_id
      where u.email = $1
      order by wm.created_at limit 1`,
    [email.toLowerCase()],
  )
).rows[0];
await m.end();
if (!row) {
  console.error(`没有找到 ${email} 的空间`);
  process.exit(1);
}

const db = createDb(databaseUrls(c).app, { max: 1 });
const list = async () =>
  (await listRunners(db, row.user, row.ws)).items.filter((r) => r.status !== 'revoked');
const show = (r: Awaited<ReturnType<typeof list>>[number]) =>
  `  ${r.name}（${r.id.slice(0, 8)}）${r.online ? '在线' : '离线'}` +
  `${r.drain_mode ? ' · 排空中' : ''} · 在跑 ${r.running_steps} 步`;

try {
  const runners = await list();
  if (!names.length && !all) {
    console.log(`「${row.name}」的执行器：`);
    for (const r of runners) console.log(show(r));
    if (!runners.length) console.log('  （还没有）');
    process.exit(0);
  }
  const picked = all
    ? runners
    : runners.filter((r) => names.some((n) => r.name === n || r.id.startsWith(n)));
  if (!picked.length) {
    console.error('没有对上的执行器；不带名字运行可以先列出来');
    process.exit(1);
  }
  for (const r of picked)
    await inWorkspace(db, row.user, row.ws, (tx, ctx) => setRunnerDrain(tx, ctx, r.id, !off));
  if (off) {
    console.log(`✓ 已取消排空：${picked.map((r) => r.name).join('，')}，接着领活`);
    process.exit(0);
  }
  console.log(`· 已设为排空：${picked.map((r) => r.name).join('，')}；等手上的步骤写回…`);
  const ids = new Set(picked.map((r) => r.id));
  for (;;) {
    const now = (await list()).filter((r) => ids.has(r.id));
    const busy = now.filter((r) => r.running_steps > 0);
    if (!busy.length) break;
    console.log(`  还在跑：${busy.map((r) => `${r.name} ${r.running_steps} 步`).join('，')}`);
    await new Promise((ok) => setTimeout(ok, 3000));
  }
  console.log('✓ 手上没有在跑的步骤了，可以重启执行器；重启后运行：');
  console.log(`  pnpm ops:drain ${email} ${all ? '--all' : names.join(' ')} --off`);
} finally {
  await db.close();
}
