// 服务端电脑的出网规则（docs/06 §16.2 D9、§16.13，AC4d-3）：能管空间的人改，成员只能看。带密钥的规则把真值
// 存进 secret_items（数据加密空间里由客户端封好，出口代理解不开，这条规则的请求就会被拦下）；页面上只看得到末四位。
// 出口代理记下的换值、拦截和本人打开后往代码仓库网站写的，能管空间的人看全部，成员只看自己的电脑。
import {
  AI_EGRESS_DEFAULT_UPLOAD_MB,
  AI_EGRESS_RESERVED_ENV,
  type AiEgressEvent,
  type AiEgressEventList,
  type AiEgressEventQuery,
  type AiEgressRule,
  type AiEgressView,
  type UpdateAiEgressRequest,
} from '@cloudcraft/core-protocol';
import { and, desc, eq, gte, inArray, sql } from 'drizzle-orm';
import crypto from 'node:crypto';
import type { ActorCtx, Db, Tx } from '../db/client.ts';
import {
  aiEgressEvents,
  aiEnvironments,
  aiSettings,
  aiTasks,
  secretItems,
  tickets,
  users,
  type AiEgressStored,
} from '../db/schema/index.ts';
import { insertRow, updateRow } from '../db/write.ts';
import { canEdit, rowToChange } from './ai-settings-service.ts';
import { ApiFailure } from './errors.ts';
import { tr } from './i18n.ts';
import { inWorkspace } from './iam-service.ts';
import { namedIn } from './named.ts';
import type { SecretColumns } from './secrets.ts';
import { ticketNo } from './ticket-service.ts';

const RECENT = 20;
const PAGE = 30;
const LOG_DAYS = 30;
const DAY_MS = 86_400_000;
const WEEK_MS = 7 * DAY_MS;
const RESERVED: ReadonlySet<string> = new Set(AI_EGRESS_RESERVED_ENV);

export async function getAiEgress(db: Db, userId: string, ws: string): Promise<AiEgressView> {
  return inWorkspace(db, userId, ws, (tx) => view(tx, userId));
}

/** 出网记录抽屉：最近 30 天，新的在前 */
export async function listAiEgressEvents(
  db: Db,
  userId: string,
  ws: string,
  q: AiEgressEventQuery,
): Promise<AiEgressEventList> {
  return inWorkspace(db, userId, ws, async (tx) => {
    const admin = await canEdit(tx, userId);
    const limit = q.limit ?? PAGE;
    const [at, id] = q.cursor ? q.cursor.split('|') : [];
    const e = aiEgressEvents;
    const seen = visible(userId, admin, new Date(Date.now() - LOG_DAYS * DAY_MS));
    const rows = await tx
      .select({ e })
      .from(e)
      .innerJoin(aiEnvironments, eq(aiEnvironments.id, e.envId))
      .where(
        and(
          seen,
          q.outcome ? eq(e.outcome, q.outcome) : undefined,
          at ? sql`(${e.createdAt}, ${e.id}) < (${at}::timestamptz, ${id}::uuid)` : undefined,
        ),
      )
      .orderBy(desc(e.createdAt), desc(e.id))
      .limit(limit + 1);
    const page = rows.slice(0, limit).map((r) => r.e);
    const [n] = await tx
      .select({
        all: sql<number>`count(*)::int`,
        secret: sql<number>`(count(*) filter (where ${e.outcome} = 'secret'))::int`,
        blocked: sql<number>`(count(*) filter (where ${e.outcome} = 'blocked'))::int`,
      })
      .from(e)
      .innerJoin(aiEnvironments, eq(aiEnvironments.id, e.envId))
      .where(seen);
    const last = page.at(-1);
    return {
      items: await toWire(tx, page),
      counts: { all: n?.all ?? 0, secret: n?.secret ?? 0, blocked: n?.blocked ?? 0 },
      next_cursor:
        rows.length > limit && last ? `${last.createdAt.toISOString()}|${last.id}` : null,
      has_more: rows.length > limit,
    };
  });
}

/** 能管空间的人看全部，成员只看自己的电脑 */
function visible(userId: string, admin: boolean, since: Date) {
  return and(
    admin ? undefined : eq(aiEnvironments.ownerUserId, userId),
    gte(aiEgressEvents.createdAt, since),
  );
}

async function view(tx: Tx, userId: string): Promise<AiEgressView> {
  const admin = await canEdit(tx, userId);
  const [row] = await tx
    .select({ rev: aiSettings.rev, egress: aiSettings.egress })
    .from(aiSettings);
  const stored = row?.egress ?? null;
  const ids = (stored?.rules ?? []).flatMap((r) => (r.secret_id ? [r.secret_id] : []));
  const values = ids.length
    ? await tx
        .select({ id: secretItems.id, hint: secretItems.hint })
        .from(secretItems)
        .where(inArray(secretItems.id, ids))
    : [];
  const setBy = [
    ...new Set((stored?.rules ?? []).flatMap((r) => (r.secret_set_by ? [r.secret_set_by] : []))),
  ];
  const names = setBy.length
    ? await tx
        .select({ id: users.id, name: users.displayName })
        .from(users)
        .where(inArray(users.id, setBy))
    : [];
  const e = aiEgressEvents;
  const week = visible(userId, admin, new Date(Date.now() - WEEK_MS));
  const uses = await tx
    .select({ rule: e.ruleId, n: sql<number>`count(*)::int` })
    .from(e)
    .innerJoin(aiEnvironments, eq(aiEnvironments.id, e.envId))
    .where(and(week, eq(e.outcome, 'secret')))
    .groupBy(e.ruleId);
  const [n] = await tx
    .select({
      secret: sql<number>`(count(*) filter (where ${e.outcome} = 'secret'))::int`,
      blocked: sql<number>`(count(*) filter (where ${e.outcome} = 'blocked'))::int`,
    })
    .from(e)
    .innerJoin(aiEnvironments, eq(aiEnvironments.id, e.envId))
    .where(week);
  const recent = await tx
    .select({ e })
    .from(e)
    .innerJoin(aiEnvironments, eq(aiEnvironments.id, e.envId))
    .where(admin ? undefined : eq(aiEnvironments.ownerUserId, userId))
    .orderBy(desc(e.createdAt), desc(e.id))
    .limit(RECENT);
  return {
    rev: row?.rev ?? 0,
    can_edit: admin,
    upload_limit_mb: stored?.upload_limit_mb ?? AI_EGRESS_DEFAULT_UPLOAD_MB,
    rules: (stored?.rules ?? []).map((r): AiEgressRule => {
      const v = r.secret_id ? values.find((x) => x.id === r.secret_id) : undefined;
      return {
        id: r.id,
        host: r.host,
        path_prefix: r.path_prefix,
        write: r.write,
        kinds: r.kinds,
        secret:
          r.secret_env && v
            ? {
                env: r.secret_env,
                hint: v.hint,
                set_by_name: names.find((x) => x.id === r.secret_set_by)?.name ?? null,
                set_at: r.secret_set_at,
                week_uses: uses.find((u) => u.rule === r.id)?.n ?? 0,
              }
            : null,
        note: r.note,
      };
    }),
    week: { secret: n?.secret ?? 0, blocked: n?.blocked ?? 0 },
    recent: await toWire(
      tx,
      recent.map((r) => r.e),
    ),
  };
}

/** 记录给人看：哪台电脑（单号或主人）、哪个密钥变量 */
async function toWire(
  tx: Tx,
  rows: (typeof aiEgressEvents.$inferSelect)[],
): Promise<AiEgressEvent[]> {
  if (!rows.length) return [];
  const envIds = [...new Set(rows.map((r) => r.envId))];
  const envs = await tx
    .select({ id: aiEnvironments.id, owner: users.displayName })
    .from(aiEnvironments)
    .leftJoin(users, eq(users.id, aiEnvironments.ownerUserId))
    .where(inArray(aiEnvironments.id, envIds));
  const ticketNos = await tx
    .select({ env: aiTasks.envId, ext: tickets.externalKey, seq: tickets.seqNo })
    .from(aiTasks)
    .innerJoin(tickets, eq(tickets.id, aiTasks.workItemId))
    .where(inArray(aiTasks.envId, envIds));
  const [st] = await tx.select({ egress: aiSettings.egress }).from(aiSettings);
  const envOfRule = new Map((st?.egress?.rules ?? []).map((r) => [r.id, r.secret_env]));
  return rows.map((e): AiEgressEvent => {
    const env = envs.find((x) => x.id === e.envId);
    const t = ticketNos.find((x) => x.env === e.envId);
    const ticket = t ? t.ext || ticketNo(t.seq) || null : null;
    return {
      id: e.id,
      computer_kind: e.computerKind,
      computer_ticket: ticket,
      computer_owner: ticket ? null : (env?.owner ?? null),
      method: e.method,
      host: e.host,
      path: e.path,
      outcome: e.outcome as AiEgressEvent['outcome'],
      reason: e.reason,
      reason_text: e.reason ? tr(`ai_egress.${e.reason.replace(/^egress\./, '')}`) : null,
      secret_env: (e.ruleId && envOfRule.get(e.ruleId)) || null,
      upload_bytes: e.uploadBytes,
      at: e.createdAt.toISOString(),
    };
  });
}

/** 一条规则，不带密钥的值 */
export type EgressSite = Omit<UpdateAiEgressRequest['rules'][number], 'secret_value'>;
type SiteWords = Partial<Pick<EgressSite, 'path_prefix' | 'write' | 'kinds' | 'note'>>;
/** 页面送来整张表（`rules`）；说话只说要加、要改、要删的那几条 */
export interface EgressChange {
  add?: ({ host: string } & SiteWords)[];
  change?: ({ site: string; host?: string } & SiteWords)[];
  remove?: string[];
  upload_limit_mb?: number;
  rules?: EgressSite[];
}
interface EgressTable {
  upload_limit_mb: number;
  rules: EgressSite[];
}

/** 人说的是哪一条：主机名，不是整站的连路径 */
export const siteName = (r: Pick<EgressSite, 'host' | 'path_prefix'>) =>
  `${r.host}${r.path_prefix === '/' ? '' : r.path_prefix}`;

/** 照要改的算出改完是什么样；页面和说话都从这里过 */
export async function plannedEgress(
  tx: Tx,
  a: EgressChange,
): Promise<{ now: EgressTable; next: EgressTable }> {
  const [row] = await tx.select({ egress: aiSettings.egress }).from(aiSettings);
  const now: EgressTable = {
    upload_limit_mb: row?.egress?.upload_limit_mb ?? AI_EGRESS_DEFAULT_UPLOAD_MB,
    rules: (row?.egress?.rules ?? []).map(
      ({ id, host, path_prefix, write, kinds, secret_env, note }) => ({
        id,
        host,
        path_prefix,
        write,
        kinds,
        secret_env,
        note,
      }),
    ),
  };
  const find = (said: string) =>
    namedIn(
      now.rules.map((r) => ({ id: r.id!, name: siteName(r) })),
      said,
      'ai_egress.rule',
    ).id;
  let rules = a.rules?.map((r) => ({ ...r, host: r.host.toLowerCase(), note: r.note.trim() }));
  if (!rules) {
    const gone = new Set((a.remove ?? []).map(find));
    const changed = new Map((a.change ?? []).map(({ site, ...c }) => [find(site), c]));
    rules = now.rules
      .filter((r) => !gone.has(r.id!))
      .map((r) => {
        const c = changed.get(r.id!);
        // 真的密钥会跟着发到新地址去：要人自己在页面上改
        if (c?.host && c.host !== r.host && r.secret_env)
          throw new ApiFailure(409, 'ai_egress.secret_moves', { host: r.host });
        return c ? { ...r, ...c } : r;
      });
    for (const s of a.add ?? [])
      rules.push({
        path_prefix: '/',
        write: false,
        kinds: ['task'],
        secret_env: null,
        note: '',
        ...s,
      });
  }
  const envs = new Set<string>();
  for (const { secret_env: env } of rules) {
    if (!env) continue;
    if (RESERVED.has(env) || env.startsWith('CC_'))
      throw new ApiFailure(400, 'ai_egress.env_reserved', { env });
    if (envs.has(env)) throw new ApiFailure(400, 'ai_egress.env_repeated', { env });
    envs.add(env);
  }
  return { now, next: { upload_limit_mb: a.upload_limit_mb ?? now.upload_limit_mb, rules } };
}

/** `sealed`：人这次填的密钥，封好的，按第几条；没填的留着原来的 */
export async function saveEgress(
  tx: Tx,
  ctx: ActorCtx,
  userId: string,
  { upload_limit_mb, rules: next }: EgressTable,
  sealed: Record<string, SecretColumns>,
  rev?: number,
): Promise<void> {
  const { s } = await rowToChange(tx, ctx);
  const before = s.egress?.rules ?? [];
  const kept = new Set<string>();
  const rules: AiEgressStored['rules'] = [];
  for (const [i, r] of next.entries()) {
    const id = r.id ?? crypto.randomUUID();
    const old = before.find((b) => b.id === id);
    let secret: Pick<
      AiEgressStored['rules'][number],
      'secret_id' | 'secret_set_by' | 'secret_set_at'
    > = { secret_id: null, secret_set_by: null, secret_set_at: null };
    const typed = r.secret_env ? sealed[i] : undefined;
    if (typed) {
      const { id: secret_id } = await insertRow(tx, ctx, secretItems, {
        credentialClass: 'workspace_secret',
        ...typed,
      });
      secret = { secret_id, secret_set_by: userId, secret_set_at: new Date().toISOString() };
    } else if (r.secret_env) {
      if (!old?.secret_id) throw new ApiFailure(400, 'ai_egress.secret_required', { host: r.host });
      kept.add(old.secret_id);
      const { secret_id, secret_set_by, secret_set_at } = old;
      secret = { secret_id, secret_set_by, secret_set_at };
    }
    rules.push({ ...r, id, ...secret });
  }
  await updateRow(
    tx,
    ctx,
    aiSettings,
    s.id,
    { egress: { upload_limit_mb, rules } },
    { expectedRev: rev },
  );
  // values no rule uses any more are wiped
  for (const b of before)
    if (b.secret_id && !kept.has(b.secret_id))
      await updateRow(
        tx,
        ctx,
        secretItems,
        b.secret_id,
        { ciphertext: null, wrappedDek: null, rotationState: 'revoked_purged' } as never,
        { revertMode: 'non_revertible' },
      );
}
