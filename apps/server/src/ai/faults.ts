// 故障注入（docs/06 §16.15 第 1 项、§16.17）：在会话的每个步骤边界埋一个具名的点，配置了就在那里把进程杀掉或
// 停住，用来验证「任一步骤杀 worker，同一不可逆工具不执行第二次、没有会话同时在两处写」。
//
// 配置写法（逗号分隔）：`<点>[@第几次][:kill|:stop|:drain]`
//   storage:after             第一次走到「记录提交以后」就杀掉（SIGKILL，不给进程收尾的机会）
//   outlet:claimed@2:stop     第二次走到「出口认领以后」就停住（SIGSTOP），留给测试再放行，模拟卡死的旧 worker
//   storage:commit:drain      走到这里时收到退出信号（SIGTERM），和发版一样：不再接新的，交出手上的再退
// 写事务各有 `:before`（开事务前）、`:commit`（事务里、提交前，杀掉等于回滚）、`:after`（提交以后）：
//   storage 会话记录、business 业务表、release 还会话；出口有 outlet:before、claimed、executed、done。
// 没配置时 faultPoint 什么都不做。只给测试和演练用，正式环境不配。

import fs from 'node:fs';

/** 上面写的全部故障点；随机演练从这里挑 */
export const FAULT_POINTS = [
  ...['storage', 'business', 'release'].flatMap((s) => [
    `${s}:before`,
    `${s}:commit`,
    `${s}:after`,
  ]),
  ...['before', 'claimed', 'executed', 'done'].map((s) => `outlet:${s}`),
];

export type FaultAction = 'kill' | 'stop' | 'drain';
const SIGNALS = { kill: 'SIGKILL', stop: 'SIGSTOP', drain: 'SIGTERM' } as const;

interface Rule {
  point: string;
  hit: number;
  action: FaultAction;
}

let rules: Rule[] = [];
const hits = new Map<string, number>();
/** 停住前打出这一行，测试据此知道进程停在了哪个点 */
export const FAULT_MARK = 'cc-fault';

export function parseFaults(spec: string): Rule[] {
  return spec
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean)
    .map((s) => {
      const m = /^([a-z_]+:[a-z_]+)(?:@(\d+))?(?::(kill|stop|drain))?$/.exec(s);
      if (!m) throw new Error(`bad fault point: ${s}`);
      return { point: m[1]!, hit: Number(m[2] ?? 1), action: (m[3] ?? 'kill') as FaultAction };
    });
}

/** 进程启动时按配置装上；不传就清空 */
export function configureFaults(spec?: string): void {
  rules = spec ? parseFaults(spec) : [];
  hits.clear();
}

export function faultPoint(point: string): void {
  if (!rules.length) return;
  const n = (hits.get(point) ?? 0) + 1;
  hits.set(point, n);
  const rule = rules.find((r) => r.point === point && r.hit === n);
  if (!rule) return;
  // synchronous: the line must be out before the process is gone or stopped
  fs.writeSync(1, `${FAULT_MARK} ${rule.action} ${point}@${n} pid=${process.pid}\n`);
  process.kill(process.pid, SIGNALS[rule.action]);
}
