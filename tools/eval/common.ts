// 评测共用（pnpm eval 题库、pnpm eval:cases 用例回放、pnpm eval:compare 对比）：用量与花费的算法和写法，
// 按名字找空间。
import { databaseUrls, type Config } from '@cloudcraft/config';
import pg from 'pg';
import { fail } from '../runner/harness.ts';

/** 模型用量：请求次数、输入（其中缓存命中）、输出 token */
export interface Usage {
  requests: number;
  input: number;
  output: number;
  cacheRead: number;
}

export interface Pricing {
  input: number;
  cached: number;
  output: number;
}

/** 美元 / 百万 token；没配单价时 null */
export function pricing(cfg: Config): Pricing | null {
  if (cfg.CC_LLM_PRICE_INPUT === undefined || cfg.CC_LLM_PRICE_OUTPUT === undefined) return null;
  return {
    input: cfg.CC_LLM_PRICE_INPUT,
    cached: cfg.CC_LLM_PRICE_CACHED ?? cfg.CC_LLM_PRICE_INPUT,
    output: cfg.CC_LLM_PRICE_OUTPUT,
  };
}

/** 美元；没配单价时 null。OpenAI 两种协议的输入含缓存命中，Anthropic 的不含 */
export function costOf(u: Usage | null, price: Pricing | null, api: string): number | null {
  if (!u || !price) return null;
  const uncached = api === 'anthropic-messages' ? u.input : Math.max(0, u.input - u.cacheRead);
  return (uncached * price.input + u.cacheRead * price.cached + u.output * price.output) / 1e6;
}

export const k = (n: number) => (n >= 10_000 ? `${(n / 10_000).toFixed(1)} 万` : String(n));
export const usd = (v: number | null) => (v === null ? '—' : `$${v.toFixed(3)}`);
export const pct = (a: number, b: number) => (b ? `${Math.round((a / b) * 100)}%` : '—');
export const avg = (xs: number[]) => (xs.length ? xs.reduce((s, x) => s + x, 0) / xs.length : 0);

/** 几轮用量相加 */
export function addUsage(us: (Usage | null)[]): Usage {
  const sum = (f: (u: Usage) => number) => us.reduce((s, u) => s + (u ? f(u) : 0), 0);
  return {
    requests: sum((u) => u.requests),
    input: sum((u) => u.input),
    output: sum((u) => u.output),
    cacheRead: sum((u) => u.cacheRead),
  };
}

/** 「N 次请求，输入 …（缓存 …），输出 …」 */
export const usageText = (u: Usage) =>
  `${k(u.requests)} 次请求，输入 ${k(u.input)}（缓存命中 ${pct(u.cacheRead, u.input)}），输出 ${k(u.output)}`;

/**
 * 空间和读写评测的身份（不填 as 用最早的成员，即建空间的人）：只查编号（迁移账号，和演练找演示团队一样），
 * 读写评测本身走空间自己的事务
 */
export async function spaceOf(cfg: Config, space: string, as: string | null) {
  const m = new pg.Client({ connectionString: databaseUrls(cfg).migrator });
  await m.connect();
  try {
    const r = await m.query<{ ws: string; user: string }>(
      `select w.id as ws, u.id as user
         from workspaces w
         join workspace_members wm on wm.workspace_id = w.id and wm.status = 'active'
              and wm.account_type = 'human' and wm.deleted_at is null
         join users u on u.id = wm.user_id
        where (w.slug = $1 or w.name = $1) and ($2::text is null or u.email = $2)
        order by wm.created_at
        limit 1`,
      [space, as],
    );
    return (
      r.rows[0] ??
      fail(as ? `空间「${space}」里没有 ${as}` : `没有叫「${space}」的空间，或它没有成员`)
    );
  } finally {
    await m.end();
  }
}
