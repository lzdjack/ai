// pnpm ops:reset-link <邮箱> —— 管理员忘了密码时的服务器端重置命令（docs/06 §17.1 第 12 条，07 §4.7）：
// 仅在自托管且未开启 SMTP（CC_SMTP_ENABLED=false）时可用。复用 account-service.ts 的 createResetLink
// 生成一次性重置链接（30 分钟有效、用过一次失效，同时作废该账号旧的未用重置链接）并记安全审计日志。
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { databaseUrls } from '@cloudcraft/config';
import { accountSettings, createDb, opsResetLink, type AccountSettings } from '@cloudcraft/server';
import pg from 'pg';
import { loadConfigOrExit } from '../dev/lib.ts';

export interface OpsResetLinkResult {
  user_id: string;
  email: string;
  url: string;
  expires_at: string;
}

export async function issueOpsResetLink(opts: {
  appUrl: string;
  migratorUrl: string;
  settings: AccountSettings;
  email: string;
}): Promise<OpsResetLinkResult> {
  const norm = opts.email.trim().toLowerCase();
  // Look up the user's earliest workspace via migrator (like tools/ops/drain.ts) so the audit log
  // lands in their workspace while token creation runs through the standard app connection.
  const m = new pg.Client({ connectionString: opts.migratorUrl });
  await m.connect();
  let ws: string | null;
  try {
    const r = await m.query<{ ws: string | null }>(
      `select wm.workspace_id as ws
         from users u
         left join workspace_members wm on wm.user_id = u.id
        where lower(u.email) = $1
        order by wm.created_at nulls last
        limit 1`,
      [norm],
    );
    ws = r.rows[0]?.ws ?? null;
  } finally {
    await m.end();
  }

  const db = createDb(opts.appUrl, { max: 1 });
  try {
    return await opsResetLink(db, opts.settings, norm, ws);
  } finally {
    await db.close();
  }
}

async function main() {
  const email = process.argv[2]?.trim();
  if (!email) {
    console.error('用法：pnpm ops:reset-link <邮箱>');
    process.exit(1);
  }
  const c = loadConfigOrExit();
  const urls = databaseUrls(c);
  try {
    const r = await issueOpsResetLink({
      appUrl: urls.app,
      migratorUrl: urls.migrator,
      settings: accountSettings(c),
      email,
    });
    console.log(`账号：${r.email}`);
    console.log(`一次性重置链接：${r.url}`);
    console.log(`过期时间：${r.expires_at}（仅可用一次，切勿发到公开群聊）`);
  } catch (e) {
    const code = (e as { code?: string }).code;
    if (code === 'auth.reset_link_forbidden') {
      console.error('当前实例已开启邮件服务或不是私有部署，请改用登录页的邮件找回密码。');
    } else if (code === 'member.not_found') {
      console.error(`未找到可用账号：${email}`);
    } else {
      console.error((e as Error).message);
    }
    process.exit(1);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  await main();
}
