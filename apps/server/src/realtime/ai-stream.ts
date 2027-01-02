// WebSocket 上的 AI 同事（docs/06 §16.9）：客户端说「我在看这些会话、各收到第几号」，服务端补上之后的条目、回合现状，
// 并转发 worker 发来的逐字输出。读都以这个连接的用户身份只读进行，别人的会话在这里读不到也订不上。
//
// 逐字输出不落库：worker 经 NOTIFY 发给所有接口进程（drive.ts textRelay），每个进程记着正在生成的那段到目前为止的
// 文字，客户端重连时同一次生成就从它说的位置接着发，换了尝试或纪元先发快照。进程是在生成中途才起来的，前面那段
// 没收到，就不发快照，等这一轮答完由会话事件给出全文。
import type { AiWatch, AiWsEvent } from '@cloudcraft/core-protocol';
import { and, asc, eq, gt, inArray, isNull, max, sql } from 'drizzle-orm';
import type { Db } from '../db/client.ts';
import { aiSessions, userChanges } from '../db/schema/index.ts';
import { inSeenProject } from '../repo/ai-session-repo.ts';
import { doneTurns } from '../ai/done.ts';
import { asReader } from '../ai/read.ts';
import { AI_DELTA_CHANNEL, onAiChanged } from '../ai/wake.ts';
import { liveState } from '../service/ai-colleague-service.ts';
import { fillHandoffs } from '../service/handoff-service.ts';
import { fillForms } from '../service/ai-form-service.ts';
import { fillLookups } from '../service/log-lookup-service.ts';
import { fillUndos } from '../service/action-undo-view.ts';
import { fillTaught } from '../service/teach-service.ts';
import { transcript } from '../ai/read.ts';
import type { Notifications } from './notifications.ts';
import { ofSessions, workUpdated } from './work-updated.ts';

/** 落后超过这么多条就让客户端重新读整个会话 */
export const AI_RESYNC_ENTRIES = 2000;
/** 刚打开的页面最多补这么久以前的会话列表事件 */
const RECENT_MAX_MS = 60_000;

export interface AiSocket {
  send(data: string): void;
}

interface Watched {
  durableSessionId: string;
  conversationId: number;
  last: number;
  /** 这个连接上已经发到哪了 */
  streamed?: { turn: number; attempt: number; epoch: number; len: number };
}

export interface AiConn {
  userId: string;
  workspaceId: string;
  /** 拿哪把登录钥匙连的：只收得到这把钥匙自己的会话 */
  key?: string;
  socket: AiSocket;
  ai?: { sessions: Map<string, Watched>; userLast: number; pumping: Promise<void> };
}

interface Generation {
  turn: number;
  attempt: number;
  epoch: number;
  /** 这个进程收到的第一段从哪开始；不是 0 就拼不出全文 */
  start: number;
  text: string;
}

const mine = (c: AiConn) =>
  and(
    eq(aiSessions.ownerUserId, c.userId),
    isNull(aiSessions.deletedAt),
    inSeenProject,
    c.key ? eq(aiSessions.accessKeyId, c.key) : undefined,
  );

const send = (c: AiConn, e: AiWsEvent) =>
  c.socket.send(JSON.stringify({ v: 1, ts: new Date().toISOString(), ...e }));

export async function startAiStream(db: Db, notes: Notifications, conns: () => Iterable<AiConn>) {
  const generations = new Map<string, Generation>();

  const watching = function* (pred: (c: AiConn, w: Watched, sessionId: string) => boolean) {
    for (const c of conns())
      for (const [sessionId, w] of c.ai?.sessions ?? [])
        if (pred(c, w, sessionId)) yield { c, w, sessionId };
  };

  const queue = (c: AiConn, fn: () => Promise<void>) => {
    if (!c.ai) return;
    c.ai.pumping = c.ai.pumping.then(fn).catch(() => {});
  };

  /** 把一个会话 last 之后的补给这个连接 */
  const pump = (c: AiConn, sessionId: string) =>
    queue(c, async () => {
      const w = c.ai?.sessions.get(sessionId);
      if (!w) return;
      const out = await asReader(db, c, async (r) => {
        const [row] = await r.orm
          .select()
          .from(aiSessions)
          .where(and(eq(aiSessions.id, sessionId), mine(c)));
        if (!row) return null;
        if (row.conversationId !== w.conversationId) return { switched: row.conversationId };
        const t = await transcript(r, {
          workspaceId: c.workspaceId,
          durableSessionId: row.durableSessionId,
          sessionId,
          conversationId: row.conversationId,
          forkedFrom: row.forkedFromEntry,
          afterSeq: w.last,
          limit: AI_RESYNC_ENTRIES,
        });
        await fillTaught(r.orm, c.userId, t);
        await fillLookups(r.orm, c.userId, t);
        await fillForms(r.orm, c.userId, t);
        await fillHandoffs(r.orm, c.userId, t);
        await fillUndos(r.orm, t);
        const live = await liveState(r, sessionId);
        return { t, live, ...(row.accessKeyId ? { done: await doneTurns(r, row) } : {}) };
      });
      if (!out) {
        c.ai?.sessions.delete(sessionId);
        return;
      }
      if ('switched' in out) {
        // 重答、换版本：话题改看另一条对话了，整段重读
        w.conversationId = out.switched!;
        w.streamed = undefined;
        send(c, { op: 'ai.resync', data: { session_id: sessionId } });
        return;
      }
      const { t, live } = out;
      // 草稿在会话里不留数。让两端重读会话，按查看者此时的权限填预览。
      if (t.hasMore || t.items.some((x) => x.layout_draft)) {
        send(c, { op: 'ai.resync', data: { session_id: sessionId } });
        w.last = t.headSeq;
        return;
      }
      w.last = Math.max(w.last, t.headSeq);
      if (!live.turn) w.streamed = undefined;
      send(c, {
        op: 'ai.ev',
        data: {
          session_id: sessionId,
          items: t.items,
          head_seq: w.last,
          turn: live.turn,
          last_end: live.last_end,
          queued: live.queued,
          approvals: live.approvals,
          ...('done' in out ? { done: out.done } : {}),
        },
      });
    });

  const pumpUser = (c: AiConn) =>
    queue(c, async () => {
      if (!c.ai || c.key) return;
      const { rows, places } = await asReader(db, c, async (r) => {
        const changes = await r.orm
          .select({ seq: userChanges.userSeq, kind: userChanges.kind, ref: userChanges.refId })
          .from(userChanges)
          .where(and(eq(userChanges.userId, c.userId), gt(userChanges.userSeq, c.ai!.userLast)))
          .orderBy(asc(userChanges.userSeq))
          .limit(500);
        return { rows: changes, places: await ofSessions(r.orm, changes) };
      });
      for (const x of rows) {
        c.ai.userLast = x.seq!;
        send(c, { op: 'ai.user', data: { user_seq: x.seq!, kind: x.kind, ref_id: x.ref } });
      }
      for (const m of workUpdated(places)) c.socket.send(m);
    });

  /** 正在生成的那段：从 offset 接着发，接不上就发快照 */
  const stream = (c: AiConn, w: Watched, sessionId: string, g: Generation) => {
    const s = w.streamed;
    const same = s && s.turn === g.turn && s.attempt === g.attempt && s.epoch === g.epoch;
    const end = g.start + g.text.length;
    if (same && s.len >= g.start && s.len < end) {
      send(c, {
        op: 'ai.delta',
        data: {
          session_id: sessionId,
          turn_id: g.turn,
          attempt: g.attempt,
          run_epoch: g.epoch,
          offset: s.len,
          text: g.text.slice(s.len - g.start),
        },
      });
      s.len = end;
    } else if (!same && g.start === 0) {
      send(c, {
        op: 'ai.snapshot',
        data: {
          session_id: sessionId,
          turn_id: g.turn,
          attempt: g.attempt,
          run_epoch: g.epoch,
          text: g.text,
          authoritative: true,
        },
      });
      w.streamed = { turn: g.turn, attempt: g.attempt, epoch: g.epoch, len: end };
    }
  };

  await notes.on(AI_DELTA_CHANNEL, (payload) => {
    const d = JSON.parse(payload) as {
      s: string;
      t: number;
      a: number;
      e: number;
      o: number;
      x: string;
    };
    let g = generations.get(d.s);
    // 旧纪元、旧尝试的增量丢掉
    if (g && (d.e < g.epoch || (d.e === g.epoch && d.a < g.attempt))) return;
    if (!g || g.turn !== d.t || g.attempt !== d.a || g.epoch !== d.e) {
      g = { turn: d.t, attempt: d.a, epoch: d.e, start: d.o, text: '' };
      generations.set(d.s, g);
    }
    const end = g.start + g.text.length;
    if (d.o > end) return; // 中间丢了一段：等这一轮的会话事件
    g.text = g.text.slice(0, d.o - g.start) + d.x;
    for (const { c, w, sessionId } of watching((_c, _w, id) => id === d.s))
      stream(c, w, sessionId, g);
  });

  await onAiChanged(notes, (durableSessionId) => {
    for (const { c, sessionId } of watching((_c, w) => w.durableSessionId === durableSessionId))
      pump(c, sessionId);
  });

  await notes.on('cc_user_change', (payload) => {
    const [ws, user] = payload.split(':');
    for (const c of conns()) if (c.workspaceId === ws && c.userId === user && c.ai) pumpUser(c);
  });

  return {
    /** 客户端发来 ai.watch：登记它在看的会话，补上缺的 */
    async watch(c: AiConn, m: AiWatch) {
      if (!c.ai) {
        const recent = Math.min(Math.max(Number(m.recent_ms) || 0, 0), RECENT_MAX_MS);
        const [at] = await asReader(db, c, (r) =>
          r.orm
            .select({
              top: max(userChanges.userSeq),
              before: recent
                ? sql<number | null>`min(${userChanges.userSeq}) filter (
                    where ${userChanges.createdAt} >= now() - ${recent} * interval '1 millisecond') - 1`.mapWith(
                    Number,
                  )
                : sql<null>`null`,
            })
            .from(userChanges)
            .where(eq(userChanges.userId, c.userId)),
        );
        const top = at?.top ?? 0;
        c.ai = {
          sessions: new Map(),
          userLast: at?.before ?? top,
          pumping: Promise.resolve(),
        };
        if (c.ai.userLast < top) pumpUser(c);
      }
      if (m.user_seq !== undefined && m.user_seq < c.ai.userLast) {
        c.ai.userLast = m.user_seq;
        pumpUser(c);
      }
      const ids = m.sessions.map((x) => x.session_id);
      const rows = ids.length
        ? await asReader(db, c, (r) =>
            r.orm
              .select({
                id: aiSessions.id,
                durableSessionId: aiSessions.durableSessionId,
                conversationId: aiSessions.conversationId,
              })
              .from(aiSessions)
              .where(and(inArray(aiSessions.id, ids), mine(c))),
          )
        : [];
      const seen = new Map(rows.map((x) => [x.id, x]));
      c.ai.sessions.clear();
      for (const x of m.sessions) {
        const row = seen.get(x.session_id);
        if (!row) continue;
        const w: Watched = {
          durableSessionId: row.durableSessionId,
          conversationId: row.conversationId,
          last: x.last_seq,
        };
        if (x.turn_id !== undefined && x.attempt !== undefined && x.run_epoch !== undefined)
          w.streamed = {
            turn: x.turn_id,
            attempt: x.attempt,
            epoch: x.run_epoch,
            len: x.offset ?? 0,
          };
        c.ai.sessions.set(x.session_id, w);
        pump(c, x.session_id);
        const g = generations.get(x.session_id);
        if (g) queue(c, async () => stream(c, w, x.session_id, g));
      }
    },
  };
}
