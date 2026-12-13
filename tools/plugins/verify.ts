// pnpm plugins:verify [插件编号…] [--off] —— 给插件打「官方认证」标记（docs/06 §12.6 第 2 条）：平台运营方看过
// 作者的申请后运行，打上的插件在市场里归到「官方认证」、排在前面；没有标记的公共插件标「社区」，照样能装。
// 不带编号时列出公共目录里的插件和标记；带 --off 是撤掉标记。只改平台级的插件包，不碰任何空间的数据；
// 预置市场（CC_PLUGIN_MARKET）的插件本来就是官方认证，不用打。外部市场导入的插件只在导入它的空间里，不能打标记。
import { databaseUrls } from '@cloudcraft/config';
import pg from 'pg';
import { loadConfigOrExit } from '../dev/lib.ts';

const args = process.argv.slice(2);
const off = args.includes('--off');
const ids = args.filter((a) => !a.startsWith('--'));
const c = loadConfigOrExit();

// platform tables, no workspace: as the migrator (like an operations console)
const m = new pg.Client({ connectionString: databaseUrls(c).migrator });
await m.connect();
try {
  if (!ids.length) {
    const rows = (
      await m.query<{ module_id: string; name: string; version: string; verified_at: Date | null }>(
        `select p.module_id, v.manifest_json->>'name' as name, p.version, p.verified_at
           from plugin_packages p
           join plugin_versions v on v.package_id = p.id and v.version = p.version
          where p.visibility = 'public' and p.deleted_at is null
          order by p.verified_at is null, name`,
      )
    ).rows;
    if (!rows.length) console.log('公共目录里还没有插件');
    for (const r of rows)
      console.log(
        `${r.module_id}  ${r.name}  v${r.version}  ${r.verified_at ? `官方认证（${r.verified_at.toISOString().slice(0, 10)}）` : '社区'}`,
      );
    console.log('\n用法：pnpm plugins:verify <插件编号…> [--off]');
  } else {
    const r = await m.query<{ module_id: string; name: string }>(
      `update plugin_packages p
          set verified_at = ${off ? 'null' : 'now()'}, rev = rev + 1, updated_at = now()
         from plugin_versions v
        where v.package_id = p.id and v.version = p.version
          and p.module_id = any($1) and p.deleted_at is null and p.market_id is null
        returning p.module_id, v.manifest_json->>'name' as name`,
      [ids],
    );
    for (const x of r.rows)
      console.log(`${off ? '撤掉' : '打上'}「官方认证」：${x.module_id}  ${x.name}`);
    const missed = ids.filter((id) => !r.rows.some((x) => x.module_id === id));
    if (missed.length) {
      console.error(`没有找到（或已删除、来自外部市场）：${missed.join('、')}`);
      process.exitCode = 1;
    }
  }
} finally {
  await m.end();
}
