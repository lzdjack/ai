// 所有事项都能用的标签：结果、证据、执行日志。「结果」就是任务页本身，不用另外加载。
import type { TabCard } from '../card.ts';
import { later, laterView } from '../later.tsx';

const evidence = later(() => import('./ticket-evidence.tsx'));
const log = later(() => import('./ticket-log.tsx'));
export const TicketEvidence = laterView(evidence, (m) => m.TicketEvidence);
export const TicketLog = laterView(log, (m) => m.TicketLog);

export const COMMON_TABS: TabCard[] = [
  { id: 'chat', name: { key: 'pj.result' }, from: 'own', group: 'common' },
  {
    id: 'evidence',
    name: { key: 'wb.tab.evidence' },
    from: 'own',
    group: 'common',
    count: (k) => k.counts.evidence,
    hidden: (k) => !k.delivered,
    prepare: evidence.prepare,
  },
  {
    id: 'log',
    name: { key: 'wb.tab.log' },
    from: 'own',
    group: 'common',
    // Bot 停下来等人：在这里补充信息、再试、说「已经做成了」
    hidden: (k) => !k.flow.some((x) => x.kind === 'divider' && x.round),
    due: (k) => k.rail.next?.now === 'stuck',
    prepare: log.prepare,
  },
];
