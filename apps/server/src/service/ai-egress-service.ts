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
import type { Db, Tx } from '../db/client.ts';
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
import { canEdit, need, rowToChange } from './ai-settings-service.ts';
import { ApiFailure } from './errors.ts';
import { tr } from './i18n.ts';
import { inWorkspace } from './iam-service.ts';
import { secretColumns } from './secrets.ts';
import { ticketNo } from './ticket-service.ts';

const RECENT = 20;
const PAGE = 30;
const LOG_DAYS = 30;
const DAY_MS = 86_400_000;
const WEEK_MS = 7 * DAY_MS;
const UUID = /^[0-9a-f-]{36}$/i;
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
  const envs = await tx
    .select({ id: aiEnvironments.id, key: aiEnvironments.envKey, owner: users.displayName })
    .from(aiEnvironments)
    .leftJoin(users, eq(users.id, aiEnvironments.ownerUserId))
    .where(inArray(aiEnvironments.id, [...new Set(rows.map((r) => r.envId))]));
  const taskOf = (key: string) => {
    const [kind, id] = key.split(':');
    return kind !== 'personal' && id && UUID.test(id) ? id : null;
  };
  const taskIds = [...new Set(envs.flatMap((x) => taskOf(x.key) ?? []))];
  const ticketNos = taskIds.length
    ? await tx
        .select({ task: aiTasks.id, ext: tickets.externalKey, seq: tickets.seqNo })
        .from(aiTasks)
        .innerJoin(
          tickets,
          and(eq(aiTasks.workItemKind, 'ticket'), eq(tickets.id, aiTasks.workItemId)),
        )
        .where(inArray(aiTasks.id, taskIds))
    : [];
  const [st] = await tx.select({ egress: aiSettings.egress }).from(aiSettings);
  const envOfRule = new Map((st?.egress?.rules ?? []).map((r) => [r.id, r.secret_env]));
  return rows.map((e): AiEgressEvent => {
    const env = envs.find((x) => x.id === e.envId);
    const task = env ? taskOf(env.key) : null;
    const t = task ? ticketNos.find((x) => x.task === task) : undefined;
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

export async function updateAiEgress(
  db: Db,
  masterKey: Buffer,
  userId: string,
  ws: string,
  req: UpdateAiEgressRequest,
): Promise<AiEgressView> {
  const envs = new Set<string>();
  for (const r of req.rules) {
    if (!r.secret_env) continue;
    if (RESERVED.has(r.secret_env) || r.secret_env.startsWith('CC_'))
      throw new ApiFailure(400, 'ai_egress.env_reserved', { env: r.secret_env });
    if (envs.has(r.secret_env))
      throw new ApiFailure(400, 'ai_egress.env_repeated', { env: r.secret_env });
    envs.add(r.secret_env);
  }
  return inWorkspace(db, userId, ws, async (tx, ctx) => {
    await need(tx, userId);
    const { s } = await rowToChange(tx, ctx);
    const before = s.egress?.rules ?? [];
    const kept = new Set<string>();
    const rules: AiEgressStored['rules'] = [];
    for (const r of req.rules) {
      const id = r.id ?? crypto.randomUUID();
      const old = before.find((b) => b.id === id);
      let secretId: string | null = null;
      let setBy: string | null = null;
      let setAt: string | null = null;
      if (r.secret_env) {
        if (r.secret_value) {
          const cols = await secretColumns(tx, masterKey, { value: r.secret_value });
          secretId = (
            await insertRow(tx, ctx, secretItems, {
              credentialClass: 'workspace_secret',
              ...cols,
            })
          ).id;
          setBy = userId;
          setAt = new Date().toISOString();
        } else if (old?.secret_id) {
          secretId = old.secret_id;
          setBy = old.secret_set_by;
          setAt = old.secret_set_at;
          kept.add(secretId);
        } else throw new ApiFailure(400, 'ai_egress.secret_required', { host: r.host });
      }
      rules.push({
        id,
        host: r.host.toLowerCase(),
        path_prefix: r.path_prefix,
        write: r.write,
        kinds: r.kinds,
        secret_env: r.secret_env,
        secret_id: secretId,
        secret_set_by: setBy,
        secret_set_at: setAt,
        note: r.note.trim(),
      });
    }
    await updateRow(
      tx,
      ctx,
      aiSettings,
      s.id,
      { egress: { upload_limit_mb: req.upload_limit_mb, rules } },
      { expectedRev: req.rev },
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
    return view(tx, userId);
  });
}
