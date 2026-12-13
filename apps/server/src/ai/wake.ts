// 叫醒 AI 工作进程（docs/06 §16.4）。有没有活以 ai_durable_sessions.wake_at 为准，通知只是让人少等：提交之后
// 再发，攒 50 毫秒一批（NOTIFY 在提交时要拿全库一把锁，不放进业务事务）；丢了也有每秒一次的轮询兜着。
import type { Db } from '../db/client.ts';
import type { Notifications } from '../realtime/notifications.ts';

const CHANNEL = 'cc_ai';
/** 会话记录或它的投影变了，看着它的客户端该补新内容了（realtime/hub.ts） */
const CHANGED = 'cc_ai_ev';
/** 逐字输出：worker 发，接口进程转给客户端（drive.ts textRelay） */
export const AI_DELTA_CHANNEL = 'cc_ai_delta';
const BATCH_MS = 50;
/** 一条通知最多 8000 字节，一个编号 37 */
const PER_NOTICE = 200;

export interface AiWaker {
  /** 写入 ai_inbox 的事务提交之后调用 */
  wake(durableSessionId: string): void;
}

/** 提交之后发、攒一批再发的通知 */
function batched(db: Db, channel: string): (id: string) => void {
  const due = new Set<string>();
  let timer: NodeJS.Timeout | undefined;
  const send = () => {
    timer = undefined;
    const ids = [...due];
    due.clear();
    for (let i = 0; i < ids.length; i += PER_NOTICE)
      db.pool
        .query('select pg_notify($1, $2)', [channel, ids.slice(i, i + PER_NOTICE).join(',')])
        .catch(() => {});
  };
  return (id) => {
    due.add(id);
    timer ??= setTimeout(send, BATCH_MS);
  };
}

export function aiWaker(db: Db): AiWaker {
  const wake = batched(db, CHANNEL);
  const changed = batched(db, CHANGED);
  // 收件箱多了一条，别的端也要看到「排队中」
  return {
    wake(id) {
      wake(id);
      changed(id);
    },
  };
}

/** 会话记录、确认卡、投影提交之后调用：参数是写入单位的编号 */
export const aiChanged = (db: Db) => batched(db, CHANGED);

export const onAiWake = (n: Notifications, fn: (durableSessionId: string) => void) =>
  n.on(CHANNEL, (payload) => payload.split(',').forEach(fn));

export const onAiChanged = (n: Notifications, fn: (durableSessionId: string) => void) =>
  n.on(CHANGED, (payload) => payload.split(',').forEach(fn));
