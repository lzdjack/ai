// 只有要改代码的事项才用的标签：代码改动、发布。
import type { TabCard } from '../card.ts';
import { later, laterView } from '../later.tsx';

const code = later(() => import('./ticket-code.tsx'));
const preview = later(() => import('./preview-dialog.tsx'));
export const releaseTab = later(() => import('./release.ts'));
export const TicketCode = laterView(code, (m) => m.TicketCode);
/** 大图和整个文件，从「代码改动」和「证据」里打开 */
export const PreviewDialog = laterView(preview, (m) => m.PreviewDialog);
export type { PreviewStart } from './preview-dialog.tsx';
export type { ReleaseVM } from './release-map.ts';
export type { ReleaseActions } from './release-view.tsx';
export type { DiffBase, LineAi } from './ticket-code.tsx';

export const CODE_TABS: TabCard[] = [
  {
    id: 'code',
    name: { key: 'wb.tab.code' },
    from: 'own',
    group: 'code',
    step: 'human_gate',
    count: (k) => k.counts.code,
    hidden: (k) => !k.counts.code,
    prepare: code.prepare,
  },
  {
    id: 'release',
    name: { key: 'wb.tab.release' },
    from: 'own',
    group: 'code',
    step: 'release_deploy',
    hidden: (k) => !!k.noCode || !k.delivered,
    prepare: releaseTab.prepare,
  },
];
