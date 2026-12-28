// 登录钥匙（docs/10 §9.3、§6.7）：新建、列出、作废，和拿着钥匙来的请求认成谁。原文只在新建时给一次，库里只有摘要。
import {
  ACCESS_KEY_PREFIX,
  type AccessKey,
  type AccessKeyChoice,
  type AccessKeyList,
  type AccessKeySelf,
  type CreateAccessKeyRequest,
  type CreatedAccessKey,
} from '@cloudcraft/core-protocol';
import { and, desc, eq, gte, inArray, isNull, sql } from 'drizzle-orm';
import { postAiInbox } from '../ai/inbox.ts';
import type { Db, Orm, Tx } from '../db/client.ts';
import { accessKeys, aiInbox, aiSessions, aiSessionViews } from '../db/schema/index.ts';
import { recordEvent } from '../db/write.ts';
import { announceKeyEnded, hitRateLimit, useAccessKey } from '../repo/account-repo.ts';
import type { AiWaker } from '../ai/wake.ts';
import { sha256, randomToken } from './auth-crypto.ts';
import { ApiFailure } from './errors.ts';
import { inWorkspace } from './iam-service.ts';

export const DEFAULT_ACCESS_KEY_IDLE_DAYS = 90;
/** 一个人在一个空间里同时留着的钥匙最多这么多把 */
const KEYS_MAX = 50;
const TAIL = 4;
const DAY_MS = 24 * 3600_000;

interface Owner {
  userId: string;
  workspaceId: string;
}
/** 拿着钥匙来的：是谁的、在哪个空间、哪一把 */
export interface KeyWho extends Owner {
  key: string;
}
type Row = typeof accessKeys.$inferSelect;

export const isAccessKey = (token: string) => token.startsWith(ACCESS_KEY_PREFIX);

/** 这把钥匙是谁的；不认识的、作废的、过期的、太久没用的都是空 */
export async function keyWho(db: Db, token: string, idleDays: number): Promise<KeyWho | null> {
  const k = await useAccessKey(db.orm, sha256(token), idleDays);
  return k && { userId: k.user_id, workspaceId: k.workspace_id, key: k.id };
}

const viewOf = (r: Row, idleDays: number): AccessKey => ({
  id: r.id,
  name: r.name,
  use: r.use,
  tail: r.tail,
  allowed: r.allowed,
  no_ask: r.noAsk,
  use_memory: r.useMemory,
  can_confirm: r.canConfirm,
  state:
    r.expiresAt.getTime() <= Date.now()
      ? 'expired'
      : (r.lastUsedAt ?? r.createdAt).getTime() <= Date.now() - idleDays * DAY_MS
        ? 'idle'
        : 'active',
  expires_at: r.expiresAt.toISOString(),
  last_used_at: r.lastUsedAt?.toISOString() ?? null,
  created_at: r.createdAt.toISOString(),
  per_minute: r.perMinute,
  per_day: r.perDay,
});

const mine = (tx: Tx, userId: string) =>
  tx
    .select()
    .from(accessKeys)
    .where(and(eq(accessKeys.userId, userId), isNull(accessKeys.deletedAt)))
    .orderBy(desc(accessKeys.createdAt));

export async function listAccessKeys(
  db: Db,
  who: Owner,
  choices: AccessKeyChoice[],
  idleDays: number,
): Promise<AccessKeyList> {
  const rows = await inWorkspace(db, who.userId, who.workspaceId, (tx) => mine(tx, who.userId));
  return { items: rows.map((r) => viewOf(r, idleDays)), choices, idle_days: idleDays };
}

/** 三种用途各能设什么（10 §6.7）；不合的整条退回，不悄悄改掉 */
function checkRules(q: CreateAccessKeyRequest, choices: AccessKeyChoice[]) {
  const known = new Map(choices.map((c) => [c.id, c]));
  const wrong =
    (q.use === 'others' && !q.allowed?.length) ||
    q.allowed?.some((id) => !known.has(id) || (q.use !== 'others' && known.get(id)!.reads)) ||
    q.no_ask?.some(
      (id) =>
        !known.has(id) ||
        known.get(id)!.reads ||
        known.get(id)!.confirms ||
        (q.allowed && !q.allowed.includes(id)),
    ) ||
    (q.use !== 'my_ai' && (q.no_ask?.length || q.use_memory)) ||
    (q.use !== 'me' && q.can_confirm);
  if (wrong) throw new ApiFailure(422, 'access_key.bad_rules');
}

export async function createAccessKey(
  db: Db,
  who: Owner,
  q: CreateAccessKeyRequest,
  choices: AccessKeyChoice[],
  idleDays: number,
): Promise<CreatedAccessKey> {
  const name = q.name.trim();
  const key = ACCESS_KEY_PREFIX + randomToken(32);
  return inWorkspace(db, who.userId, who.workspaceId, async (tx, ctx) => {
    // 先认是不是这个空间的人，再看填得对不对
    if (!name) throw new ApiFailure(422, 'access_key.no_name');
    checkRules(q, choices);
    await tx.execute(
      sql`select pg_advisory_xact_lock(hashtext('cc:access_keys'), hashtext(${who.workspaceId + who.userId}))`,
    );
    if ((await mine(tx, who.userId)).length >= KEYS_MAX)
      throw new ApiFailure(409, 'access_key.too_many', { n: KEYS_MAX });
    const [row] = await tx
      .insert(accessKeys)
      .values({
        workspaceId: who.workspaceId,
        userId: who.userId,
        name,
        use: q.use,
        tokenHash: sha256(key),
        tail: key.slice(-TAIL),
        allowed: q.allowed && [...new Set(q.allowed)],
        noAsk: [...new Set(q.no_ask)],
        useMemory: q.use_memory ?? false,
        canConfirm: q.can_confirm ?? false,
        expiresAt: new Date(Date.now() + q.expires_in_days * DAY_MS),
        perMinute: q.per_minute,
        perDay: q.per_day,
      })
      .returning();
    const item = viewOf(row!, idleDays);
    await recordEvent(tx, ctx, {
      category: 'security_audit',
      action: 'create',
      entityType: 'access_keys',
      entityId: item.id,
      display: name,
      after: item,
    });
    return { item, key };
  });
}

/**
 * 作废，马上生效：认不出它了，连着的推送断开，它的对话里没读的话撤掉、正在做的停下（等着的确认卡跟着作废）。
 * 已经停了的，「删掉」也是这一条。
 */
export async function endAccessKey(db: Db, who: Owner, id: string, waker: AiWaker): Promise<void> {
  const woken = await inWorkspace(db, who.userId, who.workspaceId, async (tx, ctx) => {
    await oneByOne(tx, id);
    const [row] = await tx
      .update(accessKeys)
      .set({ deletedAt: sql`now()`, updatedAt: sql`now()` })
      .where(
        and(eq(accessKeys.id, id), eq(accessKeys.userId, who.userId), isNull(accessKeys.deletedAt)),
      )
      .returning();
    if (!row) throw new ApiFailure(404, 'access_key.not_found');
    await recordEvent(tx, ctx, {
      category: 'security_audit',
      action: 'soft_delete',
      entityType: 'access_keys',
      entityId: id,
      display: row.name,
      before: { name: row.name, use: row.use, tail: row.tail },
    });
    const at = await tx
      .select({
        id: aiSessions.id,
        durable: aiSessions.durableSessionId,
        view: aiSessionViews.view,
      })
      .from(aiSessions)
      .leftJoin(aiSessionViews, eq(aiSessionViews.sessionId, aiSessions.id))
      .where(and(eq(aiSessions.accessKeyId, id), isNull(aiSessions.deletedAt)));
    const wake: string[] = [];
    for (const s of at) {
      const unread = await tx
        .update(aiInbox)
        .set({ status: 'withdrawn', updatedAt: sql`now()` })
        .where(
          and(
            eq(aiInbox.sessionId, s.id),
            eq(aiInbox.status, 'queued'),
            eq(aiInbox.channel, 'sdk'),
          ),
        )
        .returning({ id: aiInbox.id });
      const view = s.view as { turn?: unknown; queued?: unknown[] } | null;
      if (!unread.length && !view?.turn && !view?.queued?.length) continue;
      // 已经交给 AI、它还没读到的那几句也撤掉，不然停下以后会接着做
      const handed = ((view?.queued ?? []) as { client_msg_id?: string; inbox_id?: string }[])
        .map((x) => x.inbox_id)
        .filter((x): x is string => !!x);
      const said = handed.length
        ? await tx
            .select({ id: aiInbox.clientMsgId })
            .from(aiInbox)
            .where(and(eq(aiInbox.channel, 'sdk'), inArray(aiInbox.id, handed)))
        : [];
      for (const m of said)
        await postAiInbox(tx, {
          sessionId: s.id,
          clientMsgId: `key_ended:${m.id}`,
          kind: 'withdraw',
          payload: { client_msg_id: m.id },
        });
      await postAiInbox(tx, { sessionId: s.id, clientMsgId: `key_ended:${id}`, kind: 'stop' });
      wake.push(s.durable);
    }
    await announceKeyEnded(tx, id);
    return wake;
  });
  for (const d of woken) waker.wake(d);
}

/** 现在这把钥匙的规则；请求中途作废了就是空 */
export async function keyIn(tx: Tx | Orm, id: string): Promise<Row | null> {
  const [row] = await tx
    .select()
    .from(accessKeys)
    .where(and(eq(accessKeys.id, id), isNull(accessKeys.deletedAt)));
  return row ?? null;
}

export async function readKeySelf(db: Db, who: KeyWho): Promise<AccessKeySelf> {
  const k = await inWorkspace(db, who.userId, who.workspaceId, (tx) => keyIn(tx, who.key));
  if (!k) throw new ApiFailure(401, 'auth.unauthenticated');
  return {
    workspace_id: k.workspaceId,
    name: k.name,
    use: k.use,
    can_confirm: k.canConfirm,
    expires_at: k.expiresAt.toISOString(),
  };
}

/** 同一把钥匙的几句话一条一条数；作废也排在里面，不会有一句正好在作废以后才登记上 */
const oneByOne = (tx: Tx, keyId: string) =>
  tx.execute(sql`select pg_advisory_xact_lock(hashtext('cc:key_says'), hashtext(${keyId}))`);

/** 说一句话之前（10 §9.3）：每分钟、每天的句数，到了就先不接 */
export async function spendMessage(tx: Tx, keyId: string): Promise<void> {
  await oneByOne(tx, keyId);
  const k = await keyIn(tx, keyId);
  if (!k) throw new ApiFailure(401, 'auth.unauthenticated');
  const [n] = await tx
    .select({
      day: sql<number>`count(*)::int`,
      minute: sql<number>`(count(*) filter (where ${aiInbox.createdAt} > now() - interval '1 minute'))::int`,
    })
    .from(aiInbox)
    .innerJoin(aiSessions, eq(aiSessions.id, aiInbox.sessionId))
    .where(
      and(
        eq(aiSessions.accessKeyId, keyId),
        eq(aiInbox.channel, 'sdk'),
        inArray(aiInbox.kind, ['message', 'steer']),
        gte(aiInbox.createdAt, sql`now() - interval '1 day'`),
      ),
    );
  if (n!.day >= k.perDay) throw new ApiFailure(429, 'access_key.day_full', { n: k.perDay }, 3600);
  if (n!.minute >= k.perMinute)
    throw new ApiFailure(429, 'access_key.too_fast', { n: k.perMinute }, 60);
}

/** 开对话、传附件也有数：一小时里不超过它一天能说的句数，免得拿着它把库和磁盘占满 */
export async function spendRoom(db: Db, who: KeyWho, what: 'session' | 'file'): Promise<void> {
  const k = await inWorkspace(db, who.userId, who.workspaceId, (tx) => keyIn(tx, who.key));
  if (!k) throw new ApiFailure(401, 'auth.unauthenticated');
  if ((await hitRateLimit(db.orm, [sha256(`access_key:${what}:${k.id}`)])) > k.perDay)
    throw new ApiFailure(429, 'access_key.day_full', { n: k.perDay }, 3600);
}
