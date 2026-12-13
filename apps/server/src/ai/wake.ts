// 叫醒 AI 工作进程（docs/06 §16.4）。有没有活以 ai_durable_sessions.wake_at 为准，通知只是让人少等：提交之后
// 再发，攒 50 毫秒一批（NOTIFY 在提交时要拿全库一把锁，不放进业务事务）；丢了也有每秒一次的轮询兜着。
import type { Db } from '../db/client.ts';
import type { Notifications } from '../realtime/notifications.ts';

const CHANNEL = 'cc_ai';
const BATCH_MS = 50;
/** 一条通知最多 8000 字节，一个编号 37 */
const PER_NOTICE = 200;

export interface AiWaker {
  /** 写入 ai_inbox 的事务提交之后调用 */
  wake(durableSessionId: string): void;
}

export function aiWaker(db: Db): AiWaker {
  const due = new Set<string>();
  let timer: NodeJS.Timeout | undefined;
  const send = () => {
    timer = undefined;
    const ids = [...due];
    due.clear();
    for (let i = 0; i < ids.length; i += PER_NOTICE)
      db.pool
        .query('select pg_notify($1, $2)', [CHANNEL, ids.slice(i, i + PER_NOTICE).join(',')])
        .catch(() => {});
  };
  return {
    wake(id) {
      due.add(id);
      timer ??= setTimeout(send, BATCH_MS);
    },
  };
}

export const onAiWake = (n: Notifications, fn: (durableSessionId: string) => void) =>
  n.on(CHANNEL, (payload) => payload.split(',').forEach(fn));
