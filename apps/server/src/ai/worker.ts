// AI 会话的工作进程（docs/06 §16.4）：一个进程同时带多个会话，谁都可以接手任何一个会话，进程里没有别处找不到的
// 状态。有活的通知一来就认领，通知丢了每秒也会看一次；发版时不再认领，手上的每个会话做完当前一步就还回去。
import os from 'node:os';
import { AI_QUEUES, type AiQueue } from '@cloudcraft/core-protocol';
import type { Notifications } from '../realtime/notifications.ts';
import { driveAiSession, type Drive, type DriveDeps } from './drive.ts';
import { claimAiSession } from './sessions.ts';
import { onAiWake } from './wake.ts';

/** 升级 pi-durable 或改了记录格式时加一；记录里 min_worker_version 更高的会话不认领 */
export const AI_WORKER_VERSION = 1;

/** 排空最多比一次模型请求多等这么久 */
const DRAIN_MARGIN_MS = 30_000;

export interface AiWorkerDeps extends DriveDeps {
  notifications: Notifications;
  /** 写进 lease_owner，排查时看是谁持有 */
  name?: string;
}

export interface AiWorker {
  /** 排空后返回；`graceMs` 到了还没排完就直接停手，会话交给别的进程重跑那一步 */
  stop(graceMs?: number): Promise<void>;
}

export async function startAiWorker(d: AiWorkerDeps): Promise<AiWorker> {
  const s = d.settings;
  const owner = d.name ?? `${os.hostname()}:${process.pid}`;
  const drives = new Map<string, { drive: Drive; queue: AiQueue }>();
  let stopping = false;
  let timer: NodeJS.Timeout | undefined;
  let looking: Promise<void> | undefined;
  let again = false;

  const taken = (queue: AiQueue) => [...drives.values()].filter((x) => x.queue === queue).length;
  const claim = async () => {
    do {
      again = false;
      for (const queue of AI_QUEUES)
        while (!stopping && taken(queue) < s.slots[queue]) {
          const lease = await claimAiSession(d.db, {
            owner,
            workerVersion: AI_WORKER_VERSION,
            leaseMs: s.leaseMs,
            stopAnswerMs: s.stopAnswerMs,
            queue,
          });
          if (!lease) break;
          const id = lease.durableSessionId;
          const drive = driveAiSession(lease, d);
          // 自己手上的会话也可能换了令牌回来（停止太久没处理），旧的那个发现租约没了会自己退
          drives.set(id, { drive, queue });
          void drive.done.then(() => {
            if (drives.get(id)?.drive === drive) drives.delete(id);
            look();
          });
        }
    } while (again && !stopping);
  };
  const look = () => {
    if (stopping) return;
    if (looking) {
      again = true;
      return;
    }
    clearTimeout(timer);
    looking = claim()
      .catch((e: unknown) => d.onError(e, ''))
      .finally(() => {
        looking = undefined;
        if (!stopping) timer = setTimeout(look, s.pollMs);
      });
  };
  await onAiWake(d.notifications, (id) => {
    const mine = drives.get(id)?.drive;
    if (mine) return mine.poke();
    look();
    // 别人手上的会话被点了停止而那边冻住了：到了能接手的时候马上再看一次，不等下一次轮询
    setTimeout(look, s.stopAnswerMs + 20).unref();
  });
  look();

  return {
    async stop(graceMs = s.modelCallMs + DRAIN_MARGIN_MS) {
      stopping = true;
      clearTimeout(timer);
      await looking;
      const all = [...drives.values()].map((x) => x.drive);
      for (const x of all) x.drain();
      const late = setTimeout(() => all.forEach((x) => x.cut()), graceMs);
      await Promise.all(all.map((x) => x.done));
      clearTimeout(late);
    },
  };
}
