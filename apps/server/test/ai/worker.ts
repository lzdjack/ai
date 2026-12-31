// 故障演练用的工作进程（`tsx worker.ts '<json 配置>'`）：正式的工作进程代码，只有模型和工具是假的。配了故障点就在
// 那里把自己杀掉或停住。
import { computerTools } from '../../src/ai/computer-tools.ts';
import { configureFaults } from '../../src/ai/faults.ts';
import { AI_WORKER_DEFAULTS, type AiWorkerSettings } from '../../src/ai/settings.ts';
import { startAiWorker } from '../../src/ai/worker.ts';
import { createDb } from '../../src/db/client.ts';
import { notifications } from '../../src/realtime/notifications.ts';
import { relayAcross } from '../../src/service/runner-relay.ts';
import { scriptedModel, testTools } from './model.ts';

export interface WorkerConfig {
  appUrl: string;
  name: string;
  settings: Partial<AiWorkerSettings>;
  faults?: string;
  /** 用真的电脑工具（验收的停止那条），不用扣款、查询那一套 */
  computer?: boolean;
}

const cfg = JSON.parse(process.argv[2]!) as WorkerConfig;
const log = (...a: unknown[]) => console.log(cfg.name, ...a);
configureFaults(cfg.faults);
const settings = { ...AI_WORKER_DEFAULTS, ...cfg.settings };
const db = createDb(`${cfg.appUrl}?application_name=${cfg.name}`, {
  max: settings.slots.talk + settings.slots.work + 4,
});

// 出口没放行的记一笔，测试据此知道旧进程醒来后确实走到了出口
const query = db.pool.query.bind(db.pool) as (...a: unknown[]) => Promise<{ rows: unknown[] }>;
db.pool.query = (async (text: unknown, values?: unknown[]) => {
  const r = await query(text, values);
  const answer = (r.rows?.[0] as { answer?: string } | undefined)?.answer;
  if (answer && answer !== 'claimed') log('refused', answer, values?.[1]);
  return r;
}) as never;

process.on('unhandledRejection', (e) => log('UNHANDLED', e));
const notes = notifications(db);
// 命令经接口进程手上的连接下发，和正式的 ai-worker 一样
if (cfg.computer) await relayAcross(db, notes, { serve: false });
const worker = startAiWorker({
  db,
  settings,
  name: cfg.name,
  notifications: notes,
  // 这里测换进程和续租，不测审批：工具都当只读，不出卡
  tools: (cfg.computer ? computerTools(db) : testTools(db, cfg.name)).map((t) => ({
    ...t,
    classify: () => ({ tier: 'read' as const }),
  })),
  reviewer: null,
  streams: () => scriptedModel,
  onError: (e, id) => log('error', id, e),
});
// 和正式进程一样：收到退出信号就交出手上的会话再退
process.once('SIGTERM', () => {
  void worker.then((w) => w.stop()).then(() => process.exit(0));
});
await worker;
log('up', process.pid);
// 启动它的测试没了就退出，免得混进下一次测试
const parent = process.ppid;
setInterval(() => process.ppid !== parent && process.exit(), 500);
